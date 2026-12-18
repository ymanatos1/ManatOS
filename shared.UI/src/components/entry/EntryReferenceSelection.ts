import { entryFieldOptionAllowed } from './EntryEditState.js';
import { referenceSelectionRules } from './reference-selection-rules.js';
import type { UiEntityInvocationOpening } from '../../runtime/surface/invocation.js';
import {
  composeUiEntryCallerRules,
  uiInvocationEntityKey,
} from '../../runtime/surface/invocation.js';
/**
 * One server-authorized reference-selection policy shared by legacy and CTX2
 * Entry presentation owners. The existing Entry business runtime remains the
 * only Field-edit authority; this helper never creates CTX nodes or grants.
 */
import { allSysBOMetadata, relationshipForField } from '@manatos/shared/modern';
import { entryPolicyReferenceMatches } from '../../policies/platform-entry-policy.js';
import {
  uiReferencePlatformExceptions,
  uiReferencePlatformMatches,
} from '../list/ListSuperFilters.js';
import type { UiSurfaceResourcePort } from '../../runtime/surface/resource-port.js';
import type { UiEntryContentRuntime, UiEntryLevel } from './EntryContentRuntime.js';
import { sortReferenceRecords } from './sort-reference-records.js';
import type { UiRuntimeCatalogue } from '../../runtime/ctx2-ui-root.js';

export interface UiEntryReferenceOwner {
  runtime?: UiRuntimeCatalogue;
  level(): UiEntryLevel;
  content(): UiEntryContentRuntime;
  resourcePort(): UiSurfaceResourcePort | undefined;
  active(): boolean;
  evaluateSourceFilter(
    expression: string,
    record: Readonly<Record<string, unknown>>,
    source: string,
    field: string,
  ): boolean;
  publishReferences(references: UiEntryLevel['data']['references']): void;
}

export class UiEntryReferenceSelection {
  constructor(private readonly owner: UiEntryReferenceOwner) {}
  private get level(): UiEntryLevel {
    return this.owner.level();
  }
  private get content(): UiEntryContentRuntime {
    return this.owner.content();
  }
  private get resourcePort(): UiSurfaceResourcePort | undefined {
    return this.owner.resourcePort();
  }

  /** Resolve the caller's applicability from the same metadata as quick choices. */
  private listScope(field: string, relatedEntityKey: string) {
    if (!this.owner.active()) return null;
    const level = this.level;
    const current = level.data.current;
    const baseline = level.data.original;
    const source = uiInvocationEntityKey(level.control.invocation.entityName) ?? '';
    const metadata = (key: string) =>
      this.owner.runtime
        ? this.owner.runtime.entityMetadata(key)
        : allSysBOMetadata[key as keyof typeof allSysBOMetadata];
    const entity = metadata(source);
    const target = metadata(relatedEntityKey);
    const definition = entity?.fieldDefinition[field];
    const direct = entity && relationshipForField(entity, field);
    const port = this.resourcePort;
    if (
      !current ||
      !entity ||
      !target ||
      !port ||
      definition?.type !== 'reference' ||
      definition.sensitive ||
      (direct?.relationship.references.objectKey ?? definition.inverseRelationship?.objectKey) !==
        relatedEntityKey
    )
      return null;
    const revision = this.content.referenceRevision(field);
    const catalogueRevision = this.content.referenceCatalogueRevision;
    const active = () =>
      this.owner.active() &&
      this.content.referenceOperationActive(field, revision, baseline, catalogueRevision) &&
      this.level.data.current === current;
    if (!active()) return null;
    const sourceId =
      level.state.entry.mode === 'create'
        ? 'new'
        : String(baseline?.id ?? level.control.invocation.recordId ?? '');
    const rules = referenceSelectionRules(entity, field, target, current, this.owner.runtime);
    const predicates = [...rules.predicates];
    const scope = uiReferencePlatformExceptions(relatedEntityKey, this.owner.runtime);
    if (scope) predicates.push(`!(${scope.source})`);
    const fieldState = level.state.fields[field];
    if (fieldState?.allowedValues)
      predicates.push(
        fieldState.allowedValues.length
          ? `id IN ${JSON.stringify(fieldState.allowedValues)}`
          : 'false',
      );
    if (fieldState?.excludedValues?.length)
      predicates.push(`!(id IN ${JSON.stringify(fieldState.excludedValues)})`);
    const restriction = fieldState?.referenceRestriction;
    if (restriction)
      predicates.push(
        restriction.values.length
          ? `${restriction.field} IN ${JSON.stringify(restriction.values)}`
          : 'false',
      );
    const filter =
      predicates.length > 1 ? predicates.map((item) => `(${item})`).join(' && ') : predicates[0];
    return { current, sourceId, rules, filter, active, port };
  }

  /** Reference creation enriches the ordinary Entry invocation using the
   * relationship's existing EJS0 caller declaration. No host-specific rules. */
  createInvocation(field: string, relatedEntityKey: string): UiEntityInvocationOpening | null {
    const scope = this.listScope(field, relatedEntityKey);
    if (!scope) return null;
    return { rules: composeUiEntryCallerRules(scope.rules.createRelated, scope.current) };
  }

  /** Prepare the complete invocation before mounting a generic List selector.
   * For unique relationships the exclusion IDs are resolved across all authorized
   * pages, not inferred from the quick-choice catalogue. */
  async listInvocation(
    field: string,
    relatedEntityKey: string,
    canCommit: () => boolean = () => true,
  ): Promise<UiEntityInvocationOpening | null> {
    const scope = this.listScope(field, relatedEntityKey);
    if (!scope || !canCommit()) return null;
    const { current, sourceId, rules, filter, port } = scope;
    const generation = this.nextReferenceRequest(field);
    const active = () =>
      scope.active() && canCommit() && generation === this.referenceRequests.get(field);
    const exclude = new Set<string>();
    if (rules.excludesCurrent && sourceId !== 'new') exclude.add(sourceId);
    if (rules.unique) {
      try {
        let pageNumber = 1;
        let totalPages = 1;
        do {
          const page = await port.request<{
            readonly items: readonly Readonly<Record<string, unknown>>[];
            readonly paging: { readonly page: number; readonly totalPages: number };
          }>(
            {
              kind: 'sysbo.list',
              entityKey: relatedEntityKey,
              query: {
                page: String(pageNumber),
                pageSize: '100',
                sort: 'id',
                direction: 'asc',
                ...(filter ? { listExceptions: `!(${filter})` } : {}),
              },
            },
            { shouldContinue: active, expectedUserId: this.content.resourceUserId ?? undefined },
          );
          if (
            !active() ||
            page.paging.page !== pageNumber ||
            !Number.isSafeInteger(page.paging.totalPages) ||
            page.paging.totalPages < 0 ||
            !Array.isArray(page.items)
          )
            return null;
          totalPages = page.paging.totalPages;
          for (const row of page.items) {
            if (typeof row.id === 'string' && rules.disabledReason(row, sourceId))
              exclude.add(row.id);
          }
          pageNumber++;
        } while (pageNumber <= totalPages);
      } catch {
        return null;
      }
    }
    if (!active()) return null;
    const selected = current[field];
    return {
      purpose: 'select',
      behavior: {
        selection: 'single',
        allowClear: this.level.state.fields[field]?.required === false,
      },
      rules: { query: { ...(filter ? { filter } : {}), exclude: [...exclude] } },
      initialSelection: typeof selected === 'string' && selected ? [selected] : [],
    };
  }

  /** Check the user's actual applicable List result, not a local candidate count. */
  async hasBrowsableRelatedEntries(field: string, relatedEntityKey: string): Promise<boolean> {
    const scope = this.listScope(field, relatedEntityKey);
    if (!scope) return false;
    const { port, filter, active } = scope;
    try {
      const page = await port.request<{
        readonly items: readonly Readonly<Record<string, unknown>>[];
      }>(
        {
          kind: 'sysbo.list',
          entityKey: relatedEntityKey,
          query: {
            page: '1',
            pageSize: '2',
            ...(filter ? { listExceptions: `!(${filter})` } : {}),
          },
        },
        { shouldContinue: active, expectedUserId: this.content.resourceUserId ?? undefined },
      );
      return (
        active() &&
        Array.isArray(page.items) &&
        page.items.some(
          (row) =>
            !!row &&
            typeof row === 'object' &&
            typeof row.id === 'string' &&
            uiReferencePlatformMatches(relatedEntityKey, row, this.owner.runtime),
        )
      );
    } catch {
      return false;
    }
  }

  private readonly referenceRequests = new Map<string, number>();

  private nextReferenceRequest(field: string): number {
    const next = (this.referenceRequests.get(field) ?? 0) + 1;
    this.referenceRequests.set(field, next);
    return next;
  }

  /** Resolve a browsed GUID through the authenticated eligibility boundary.
   * A page of the convenience catalogue never limits valid selections. */
  async selectAuthorizedReference(
    field: string,
    relatedEntityKey: string,
    id: string | null,
    canCommit: () => boolean = () => true,
  ): Promise<boolean> {
    if (!this.owner.active()) return false;
    const level = this.level;
    const current = level.data.current;
    const baseline = level.data.original;
    const fieldRevision = this.content.referenceRevision(field);
    const catalogueRevision = this.content.referenceCatalogueRevision;
    const requestGeneration = this.nextReferenceRequest(field);
    const source = String(uiInvocationEntityKey(level.control.invocation.entityName) ?? '');
    const sourceId =
      level.state.entry.mode === 'create'
        ? 'new'
        : String(baseline?.id ?? level.control.invocation.recordId ?? '');
    const owner = this.owner.runtime
      ? this.owner.runtime.entityMetadata(source)
      : allSysBOMetadata[source as keyof typeof allSysBOMetadata];
    const metadata = owner?.fieldDefinition[field];
    const direct = owner ? relationshipForField(owner, field) : null;
    const target =
      direct?.relationship.references.objectKey ?? metadata?.inverseRelationship?.objectKey;
    if (
      !this.resourcePort ||
      !current ||
      this.content.level.state.entry.recoveryFailed ||
      this.content.level.state.entry.switching ||
      !level.state.fields[field]?.editable ||
      !entryFieldOptionAllowed(level.state.fields[field], id) ||
      metadata?.type !== 'reference' ||
      metadata.sensitive ||
      target !== relatedEntityKey ||
      (id !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
    )
      return false;
    if (id === null) {
      if (
        level.state.fields[field]?.required !== false ||
        !canCommit() ||
        !this.content.referenceOperationActive(field, fieldRevision, baseline, catalogueRevision)
      )
        return false;
      await this.content.setField(field, null);
      return this.level.data.current?.[field] === null;
    }
    const sourceFilter = direct?.relationship.sourceFilterExpression;
    const evaluateSourceFilter = (record: Readonly<Record<string, unknown>>): boolean =>
      !sourceFilter || this.owner.evaluateSourceFilter(sourceFilter, record, source, field);
    try {
      const sourceApplicable = evaluateSourceFilter(current);
      const record = await this.resourcePort.request<Record<string, unknown>>(
        {
          kind: 'sysbo.reference-choice',
          sourceEntity: source,
          sourceId,
          field,
          candidateId: id,
          sourceDraft: Object.fromEntries(
            Object.entries(current).filter(([key, value]) => {
              const definition = owner?.fieldDefinition[key];
              return (
                definition &&
                (sourceId === 'new' || !Object.is(value, baseline?.[key])) &&
                !definition.sensitive &&
                !definition.generated &&
                !definition.readOnly &&
                !definition.applicationManaged &&
                definition.persistent !== false &&
                (value === null || ['string', 'number', 'boolean'].includes(typeof value))
              );
            }),
          ),
        },
        {
          shouldContinue: () =>
            this.owner.active() &&
            canCommit() &&
            requestGeneration === this.referenceRequests.get(field) &&
            this.content.referenceOperationActive(
              field,
              fieldRevision,
              baseline,
              catalogueRevision,
            ),
          expectedUserId: this.content.resourceUserId ?? undefined,
        },
      );
      // Closing the List/quick selector invalidates its pending authorization
      // response. An accepted server check must never mutate a dismissed draft.
      if (
        !this.owner.active() ||
        !canCommit() ||
        this.level.state.entry.switching ||
        this.level.state.entry.recoveryFailed ||
        requestGeneration !== this.referenceRequests.get(field)
      )
        return false;
      if (
        !this.owner.active() ||
        evaluateSourceFilter(this.level.data.current ?? {}) !== sourceApplicable ||
        !this.content.referenceOperationActive(field, fieldRevision, baseline, catalogueRevision) ||
        String(record.id ?? '').toLowerCase() !== id.toLowerCase() ||
        !uiReferencePlatformMatches(relatedEntityKey, record, this.owner.runtime) ||
        !entryFieldOptionAllowed(this.level.state.fields[field], id) ||
        !entryPolicyReferenceMatches(
          this.level.state.fields[field]?.referenceRestriction,
          record,
        ) ||
        (record.__referenceFieldAvailability as Record<string, unknown> | undefined)?.[field] !==
          true
      )
        return false;
      const refs = this.level.data.references[relatedEntityKey] ?? [];
      const previous = refs.find((row) => String(row.id ?? '').toLowerCase() === id.toLowerCase());
      const priorAvailability = previous?.__referenceFieldAvailability;
      const priorReasons = previous?.__referenceFieldDisabledReason;
      // A single target can serve multiple source Fields. Accepting one Field
      // must not erase the other Field's catalogue provenance or disabled hint.
      const reasons =
        priorReasons && typeof priorReasons === 'object' && !Array.isArray(priorReasons)
          ? { ...(priorReasons as Record<string, unknown>) }
          : {};
      delete reasons[field];
      const verified = {
        ...previous,
        ...record,
        __referenceFieldAvailability: {
          ...(priorAvailability &&
          typeof priorAvailability === 'object' &&
          !Array.isArray(priorAvailability)
            ? priorAvailability
            : {}),
          [field]: true,
        },
        ...(Object.keys(reasons).length ? { __referenceFieldDisabledReason: reasons } : {}),
      };
      if (!Object.keys(reasons).length) delete verified.__referenceFieldDisabledReason;
      this.owner.publishReferences({
        ...this.level.data.references,
        [relatedEntityKey]: sortReferenceRecords([
          ...refs.filter((row) => String(row.id ?? '').toLowerCase() !== id.toLowerCase()),
          verified,
        ]),
      });
      await this.content.setField(field, id);
      return true;
    } catch {
      return false;
    }
  }

  /** A caller cannot mint a selectable GUID; created and browsed references share verification. */
  async acceptCreatedReference(
    field: string,
    relatedEntityKey: string,
    created: Readonly<Record<string, unknown>>,
  ): Promise<boolean> {
    const id = created.id;
    if (typeof id !== 'string') return false;
    return this.selectAuthorizedReference(field, relatedEntityKey, id);
  }
}
