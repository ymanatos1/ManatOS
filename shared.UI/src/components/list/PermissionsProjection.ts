import {
  allManatOSObjectMetadata,
  permissionContextEntityKeys,
  enumItemsForField,
  isPermissionReportRows,
  isPermissionExplanationNote,
  MANATOS_COMPANY,
  objectSubsystemOwner,
  ownerCollectionPaths,
  permissionOperations,
  resolveMetadataText,
  type EntityOperationScope,
  type MetadataLanguage,
  type OwnerCollectionPath,
  type OwnerCollectionPermission,
  type PermissionExplanations,
  type SysBOFieldMetadata,
} from '@manatos/shared/modern';
import {
  isUiRichTooltipContent,
  type UiRichTooltipBadge,
  type UiRichTooltipContent,
  type UiRichTooltipSection,
} from '../../browser/rich-tooltip-content.js';
import { permissionExplanationPresentation } from '../fields/PermissionExplanationPresentation.js';
import type { UiRelatedProjectionRows } from './RelatedMultiViewProjections.js';

type Operation = (typeof permissionOperations)[number];
type Summary = EntityOperationScope | 'varies' | 'unavailable';
type Decision = Readonly<{ scope: EntityOperationScope; explanations: PermissionExplanations }>;
type Context = Readonly<{
  row: Readonly<Record<string, unknown>>;
  id: string;
  label: string;
  keys: ReadonlySet<string>;
  entities: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
}>;
type Detail = Readonly<{
  contextLabel: string;
  path: 'direct' | 'membership' | 'initial' | 'junction';
  headingSuffix?: string;
  decision?: Decision;
}>;
const entityFields = allManatOSObjectMetadata['user-entity-permissions']!
  .fieldDefinition as Readonly<Record<string, SysBOFieldMetadata>>;
const platformFields = allManatOSObjectMetadata['user-platform-permissions']!
  .fieldDefinition as Readonly<Record<string, SysBOFieldMetadata>>;
const literal = (key: string, language: MetadataLanguage) =>
  resolveMetadataText(`@CM.${key}`, language);

function badge(
  field: SysBOFieldMetadata,
  value: string | boolean | null,
  language: MetadataLanguage,
): UiRichTooltipBadge {
  if (typeof value === 'boolean')
    return {
      label: literal(value ? 'Yes' : 'No', language),
      tone: value ? 'success' : 'secondary',
    };
  if (value === null)
    return { label: literal('PermissionNotApplicable', language), tone: 'secondary' };
  const item = enumItemsForField(field).find((option) => option.value === value);
  if (!item?.label || !item.tone) throw new Error('Unknown permission presentation value.');
  return { label: resolveMetadataText(item.label, language), tone: item.tone };
}

/** Compare public facts only, never translated labels or private scope IDs.
 * Normalize unordered keys, enum sets and fact order. No equivalence is guessed
 * from matching organization names or from identical context-dependent codes. */
function normalizedFacts(facts: PermissionExplanations): string {
  // Preserve all validated public parameters, including future additions. Only
  // the two canonical enum value sets are unordered; branch paths are ordered.
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object')
      return Object.fromEntries(
        Object.entries(value)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, item]) => [key, canonical(item)]),
      );
    return value;
  };
  return JSON.stringify(
    facts
      .map((fact) =>
        JSON.stringify(
          canonical({
            ...fact,
            ...(fact.allowedValues ? { allowedValues: [...fact.allowedValues].sort() } : {}),
            ...(fact.field?.condition?.kind === 'principalType'
              ? {
                  field: {
                    ...fact.field,
                    condition: {
                      ...fact.field.condition,
                      values: [...fact.field.condition.values].sort(),
                      ...(fact.field.condition.companyRole
                        ? {
                            companyRole: {
                              ...fact.field.condition.companyRole,
                              values: [...fact.field.condition.companyRole.values].sort(),
                            },
                          }
                        : {}),
                    },
                  },
                }
              : {}),
          }),
        ),
      )
      .sort(),
  );
}

function aggregate(details: readonly Detail[]): Summary {
  const first = details[0]?.decision;
  if (!first || details.some(({ decision }) => !decision)) return 'unavailable';
  if (details.length === 1) return first.scope;
  if (details.some(({ decision }) => decision!.scope !== first.scope)) return 'varies';
  if (first.scope === 'none') return 'none';
  // Only fully disclosed, context-independent self predicates can establish
  // Scoped equivalence from these public facts. Creator/org/member conditions
  // have committed/context dependencies which the report deliberately omits.
  const decisive = first.explanations.filter(
    ({ code }) => !isPermissionExplanationNote(code) && code !== 'collectionReadDenied',
  );
  const self =
    decisive.length === 1 &&
    !decisive[0]?.alternativePath &&
    ['selfRead', 'selfUpdate', 'allExceptSelf'].includes(decisive[0]!.code);
  if (
    (first.scope !== 'full' && !self) ||
    details.some(({ decision }) =>
      decision!.explanations.some(
        ({ code, organizationName }) =>
          code === 'scopeDetailsWithheld' || organizationName !== undefined,
      ),
    )
  )
    return 'varies';
  const signature = normalizedFacts(first.explanations);
  return details.every(({ decision }) => normalizedFacts(decision!.explanations) === signature)
    ? first.scope
    : 'varies';
}

/** Consolidate only public descriptions, not authorization decisions. A row and
 * operation fix the entity and collection; path keeps distinct phases separate.
 * Retain the first presentation order and every context, without storing a
 * merged permission or assuming equivalence of the underlying record scopes. */
function sections(
  details: readonly Detail[],
  field: SysBOFieldMetadata,
  language: MetadataLanguage,
): UiRichTooltipSection[] {
  const groups: {
    contexts: string[];
    detail: Detail;
    facts: ReturnType<typeof permissionExplanationPresentation>;
  }[] = [];
  const byDescription = new Map<string, (typeof groups)[number]>();
  for (const detail of details) {
    const decision = detail.decision;
    const signature =
      decision && !decision.explanations.some(({ code }) => code === 'scopeDetailsWithheld')
        ? JSON.stringify([detail.path, decision.scope, normalizedFacts(decision.explanations)])
        : undefined;
    const existing = signature === undefined ? undefined : byDescription.get(signature);
    if (existing) {
      existing.contexts.push(detail.contextLabel);
      continue;
    }
    const facts = decision
      ? permissionExplanationPresentation(decision.explanations, language)
      : null;
    const group = { contexts: [detail.contextLabel], detail, facts };
    groups.push(group);
    // Missing, withheld or unrenderable explanations remain individual.
    if (signature !== undefined && facts) byDescription.set(signature, group);
  }
  return groups.map(({ contexts, detail, facts }) => ({
    heading: [contexts.join(', '), detail.headingSuffix].filter(Boolean).join(' — '),
    badge: badge(field, detail.decision?.scope ?? 'unavailable', language),
    ...(facts ?? { bullets: [literal('PermissionExplanation.unavailable', language)] }),
  }));
}

function operationRow(
  id: string,
  label: string,
  details: (action: Operation) => readonly Detail[],
  language: MetadataLanguage,
  kind: 'entity' | 'owner' | 'combined' = 'entity',
): Record<string, unknown> {
  const row: Record<string, unknown> = { id, entityName: label };
  const tooltips: Record<string, UiRichTooltipContent> = {};
  for (const action of permissionOperations) {
    const field = entityFields[action]!;
    const choices = details(action);
    const primary = choices.filter((choice) => choice.path !== 'initial');
    const scope = aggregate(primary);
    row[action] = scope;
    const sameScope =
      primary.length > 1 &&
      primary.every(({ decision }) => decision?.scope === primary[0]?.decision?.scope);
    const notes: string[] = [];
    if (scope === 'varies' && sameScope)
      notes.push(
        literal(
          kind === 'combined'
            ? 'PermissionPathEquivalenceUnverified'
            : 'PermissionEquivalenceUnverified',
          language,
        ),
      );
    if (kind === 'combined' && action === 'create')
      notes.push(literal('PermissionCombinedCreateSummary', language));
    tooltips[action] = {
      title: `${resolveMetadataText(label, language)} — ${resolveMetadataText(field.label, language)}${kind === 'owner' && action === 'create' ? ` (${literal('PermissionExisting', language)})` : ''}`,
      badge: badge(field, scope, language),
      sections: sections(choices, field, language),
      ...(notes.length ? { notes } : {}),
    };
    if (!isUiRichTooltipContent(tooltips[action]))
      throw new Error('Invalid structured permission explanation.');
  }
  row.__fieldTooltips = tooltips;
  return row;
}

function directDecision(context: Context, key: string, action: Operation): Decision | undefined {
  const row = context.entities.get(key);
  if (!row) return undefined;
  return {
    scope: row[action] as EntityOperationScope,
    explanations: (row.__fieldExplanations as Record<Operation, PermissionExplanations>)[action],
  };
}

function ownershipContextId(key: string): string {
  const owner = objectSubsystemOwner(key);
  return owner?.kind === 'platform' ? owner.platformId : 'common';
}

/** A junction can move under its master only when this represents its entire
 * direct authority exactly once, in the same canonical ownership context.
 * Ambiguous/shared masters, nested owners or different applicability retain
 * their standalone rows; an absent report fact never changes placement. */
function combinedJunctionKeys(contexts: readonly Context[]): ReadonlySet<string> {
  const bySource = new Map<string, OwnerCollectionPath[]>();
  for (const paths of ownerCollectionPaths.values()) {
    for (const path of paths) {
      const key = path.binding.source.key;
      const group = bySource.get(key) ?? [];
      group.push(path);
      bySource.set(key, group);
    }
  }
  const combined = new Set<string>();
  for (const [key, paths] of bySource) {
    if (paths.length !== 1 || ownerCollectionPaths.has(key)) continue;
    const { binding } = paths[0]!;
    const masterKey = binding.relationship.references.objectKey;
    const ownerId = ownershipContextId(masterKey);
    if (ownershipContextId(key) !== ownerId) continue;
    const applicable = contexts.filter((context) => context.keys.has(key));
    if (
      applicable.some((context) => context.id === ownerId) &&
      applicable.every(
        (context) => context.keys.has(masterKey) && context.keys.has(binding.target.key),
      )
    )
      combined.add(key);
  }
  return combined;
}

/** Preserve each resolved decision, its conditions and its phase. CRUD on
 * the junction and membership operations are different authorities, not a
 * logical union/intersection or an independent grant on the shared value. */
function ownerPathDetails(
  context: Context,
  masterKey: string,
  path: OwnerCollectionPath,
  action: Operation,
  language: MetadataLanguage,
  combined: boolean,
): Detail[] {
  const paths = context.entities.get(masterKey)?.__ownerCollectionPermissions as
    readonly OwnerCollectionPermission[] | undefined;
  const fact = paths?.find((item) => item.collectionKey === path.collectionKey);
  const membershipAction = {
    read: 'PermissionRead',
    create: 'Add',
    update: 'Edit',
    delete: 'CollectionItemRemove',
  }[action];
  const headingSuffix = [
    ...(combined
      ? [literal('PermissionViaMaster', language), literal(membershipAction, language)]
      : []),
    ...(action === 'read' ? [] : [literal('PermissionExisting', language)]),
  ].join(' — ');
  const details: Detail[] = [
    {
      contextLabel: context.label,
      path: 'membership',
      headingSuffix,
      decision: action === 'read' ? fact?.read : fact?.edit,
    },
  ];
  // Initial master Create remains a supplemental phase, not another context
  // or part of the existing-master/direct-junction operation summary.
  if (action === 'create')
    details.push({
      contextLabel: context.label,
      path: 'initial',
      headingSuffix: literal('PermissionInitial', language),
      decision: fact?.initial,
    });
  if (combined) {
    const source = path.binding.source;
    details.push({
      contextLabel: context.label,
      path: 'junction',
      headingSuffix: `${literal('PermissionDirectJunction', language)} — ${resolveMetadataText(source.pluralLabel ?? source.label, language)}`,
      decision: directDecision(context, source.key, action),
    });
  }
  return details;
}

function entityRow(
  key: string,
  contexts: readonly Context[],
  language: MetadataLanguage,
  combinedJunctions: ReadonlySet<string>,
) {
  const entity = allManatOSObjectMetadata[key]!;
  const row = operationRow(
    key,
    entity.pluralLabel ?? entity.label,
    (action) =>
      contexts.map((context) => ({
        contextLabel: context.label,
        path: 'direct',
        headingSuffix: literal('PermissionDirect', language),
        decision: directDecision(context, key, action),
      })),
    language,
  );
  const paths = (ownerCollectionPaths.get(key) ?? []).flatMap((path) => {
    const applicable = contexts.filter(
      (context) =>
        context.keys.has(path.binding.source.key) && context.keys.has(path.binding.target.key),
    );
    if (!applicable.length) return [];
    const combined = combinedJunctions.has(path.binding.source.key);
    const label = combined
      ? path.label
      : `${resolveMetadataText(path.label, language)} — ${literal('PermissionViaMaster', language)}`;
    return [
      operationRow(
        combined ? path.binding.source.key : `path:${key}:${path.collectionKey}`,
        label,
        (action) =>
          applicable.flatMap((context) =>
            ownerPathDetails(context, key, path, action, language, combined),
          ),
        language,
        combined ? 'combined' : 'owner',
      ),
    ];
  });
  return paths.length ? { ...row, __permissionPaths: paths } : row;
}

function platformRow(
  context: Context,
  entities: readonly Record<string, unknown>[],
  language: MetadataLanguage,
) {
  const row = { ...context.row, entities } as Record<string, unknown>;
  const tooltips: Record<string, UiRichTooltipContent> = {};
  for (const key of [
    'execution',
    'inspection',
    'modification',
    'administration',
    'principalsAndLicenses',
  ]) {
    const field = platformFields[key]!;
    const reasons = (context.row.__fieldExplanations as Record<string, PermissionExplanations>)[
      key
    ];
    const raw = row[key];
    const na = raw === null && field.type === 'boolean';
    const value = raw === null && !na ? 'unavailable' : (raw as string | boolean | null);
    row[key] = value;
    const facts = reasons && permissionExplanationPresentation(reasons, language);
    tooltips[key] = {
      title: `${context.label} — ${resolveMetadataText(field.label, language)}`,
      badge: badge(field, value, language),
      sections: [
        facts ?? {
          bullets: [
            literal(
              na ? 'PermissionCommonNotApplicable' : 'PermissionExplanation.unavailable',
              language,
            ),
          ],
        },
      ],
    };
    if (!isUiRichTooltipContent(tooltips[key]))
      throw new Error('Invalid platform permission explanation.');
  }
  row.__fieldTooltips = tooltips;
  return row;
}

/** A pure view of an already authorized, saved-subject report. INVARIANT:
 * permission descriptions must reflect 100% of actual functional authorization.
 * Derive both together at Sign In from the same canonical API rules and refresh
 * them together on authority changes. Never independently infer grants or
 * explanations here. Metadata supplies applicability/ownership/placement only;
 * concrete record and final-state conditions are still checked at execution. */
export function projectPermissions(
  rows: UiRelatedProjectionRows,
  ownership: boolean,
  language: MetadataLanguage,
): UiRelatedProjectionRows {
  if (!isPermissionReportRows(rows)) throw new Error('Invalid canonical permissions report.');
  const contexts: Context[] = [];
  for (const platform of [null, ...MANATOS_COMPANY.platforms]) {
    const id = platform?.id ?? 'common';
    const row = rows.find((item) => item.id === id);
    if (!row) continue; // Do not infer platform entitlement from the inspecting session.
    const keys = permissionContextEntityKeys(platform);
    contexts.push({
      id,
      row,
      keys,
      label: resolveMetadataText(String(row.platformName), language),
      entities: new Map(
        (row.entities as UiRelatedProjectionRows).map((entity) => [String(entity.id), entity]),
      ),
    });
  }
  const combinedJunctions = ownership ? combinedJunctionKeys(contexts) : new Set<string>();
  return contexts.map((context) => {
    const keys = [...context.keys].filter(
      (key) =>
        !ownership || (context.id === ownershipContextId(key) && !combinedJunctions.has(key)),
    );
    const entities = keys.map((key) =>
      entityRow(
        key,
        ownership ? contexts.filter((candidate) => candidate.keys.has(key)) : [context],
        language,
        combinedJunctions,
      ),
    );
    return platformRow(context, entities, language);
  });
}
