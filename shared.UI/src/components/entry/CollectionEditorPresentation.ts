import {
  allSysBOMetadata,
  evaluateExpressionScoped,
  prepareEntryRepresentation,
  recordEvalEnvironment,
  resolveMetadataText,
  resolveRelatedCollectionWriteBinding,
  resolveOwnedRecordBinding,
  allSysBOUIMetadata,
  type MetadataLanguage,
  type SysBOMetadata,
  type SysBOEntity,
} from '@manatos/shared/modern';
import type { UiRuntimeCatalogue } from '../../runtime/ctx2-ui-root.js';
import type { UiEntryLevel } from './EntryContentRuntime.js';
import {
  uiEntryFieldPresentation,
  type UiEntryFieldPresentation,
  type UiEntryLayoutItem,
} from './EntryMetadata.js';
import { uiEntryRelatedCollection } from './EntrySections.js';
import { ownedRecordCollections } from './OwnedRecordEditor.js';
import { createUiFieldBehavior } from '../fields/registry.js';
import {
  collectionItemBinding,
  collectionItemDraftModified,
  collectionItemFieldLayoutId,
  collectionItemFieldPresentationOptions,
  collectionItemMembers,
  prepareCollectionItemAcceptance,
  type CollectionItemMember,
} from './CollectionItemEditor.js';

type ComponentItem = Extract<UiEntryLayoutItem, { kind: 'component' }>;
export type UiCollectionEditorAction =
  | { readonly kind: 'add' | 'accept' | 'cancel' }
  | { readonly kind: 'edit' | 'remove'; readonly itemKey: string };

/** A projection, not another collection or Field state owner. */
export interface UiCollectionEditorPresentation {
  readonly key: string;
  readonly label: string;
  readonly icon: string;
  readonly collapsible: boolean;
  readonly rows: readonly { readonly key: string; readonly text: string }[];
  readonly canAdd: boolean;
  readonly canEdit: boolean;
  readonly canRemove: boolean;
  readonly draft: null | {
    readonly fields: readonly { readonly span: number; readonly field: UiEntryFieldPresentation }[];
    readonly modified: boolean;
    readonly canAccept: boolean;
    readonly issue: string | null;
  };
  readonly message: string;
  readonly labels: Readonly<
    Record<'add' | 'edit' | 'remove' | 'accept' | 'cancel' | 'expand' | 'collapse', string>
  >;
}

export function uiCollectionEditorKey(item: ComponentItem): string {
  const key = item.component.options?.['sourceKey'];
  if (item.component.key !== 'collection-editor' || typeof key !== 'string' || !key)
    throw new Error('Invalid Collection Editor declaration.');
  return key;
}

export function uiCollectionEditorPresentation(
  item: ComponentItem,
  entityKey: string,
  level: UiEntryLevel,
  language: MetadataLanguage,
  admittedMembers: readonly CollectionItemMember[] | null,
  runtime?: UiRuntimeCatalogue,
  readOnly = false,
  ownedRelationshipKey?: string,
): UiCollectionEditorPresentation | null {
  const key = uiCollectionEditorKey(item);
  if (!level.data.current || level.state.entry.authorizationRefreshPending) return null;
  const metadataFor = (name: string) =>
    (runtime
      ? runtime.entityMetadata(name)
      : allSysBOMetadata[
          name as keyof typeof allSysBOMetadata
        ]) as SysBOMetadata<SysBOEntity> | null;
  const scope =
    ownedRelationshipKey === undefined
      ? null
      : resolveOwnedRecordBinding(entityKey, ownedRelationshipKey, metadataFor);
  const owned =
    ownedRelationshipKey === undefined
      ? undefined
      : level.data.ownedRecords?.[ownedRelationshipKey];
  if (
    ownedRelationshipKey !== undefined &&
    (!scope || owned?.status !== 'ready' || !owned.current || owned.entityKey !== scope.target.key)
  )
    return null;
  const resource =
    ownedRelationshipKey === undefined
      ? level.data.relatedCollections?.[key]
      : owned?.relatedCollections[key];
  const scopedCollection = scope
    ? ownedRecordCollections(
        scope,
        runtime
          ? runtime.entityUIMetadata(scope.target.key)
          : allSysBOUIMetadata[scope.target.key as keyof typeof allSysBOUIMetadata],
        metadataFor,
      ).get(key)
    : undefined;
  const collection =
    ownedRelationshipKey === undefined
      ? uiEntryRelatedCollection(entityKey, key, level.state.entry.uiViewKey, runtime)
      : scopedCollection?.definition;
  if (!collection) return null;
  const binding = collectionItemBinding(
    ownedRelationshipKey === undefined
      ? resolveRelatedCollectionWriteBinding(entityKey, collection, metadataFor)
      : (scopedCollection?.binding ?? null),
  );
  if (!binding) return null;
  const { target } = binding;
  const declaredIcon = item.component.options?.['rowIcon'];
  const icon =
    typeof declaredIcon === 'string' && /^[a-z][a-z0-9-]*$/.test(declaredIcon)
      ? declaredIcon
      : createUiFieldBehavior(target.key, target.primaryField, runtime).control.icon;
  const labels = Object.fromEntries(
    Object.entries({
      add: '@CM.Add',
      edit: '@CM.Edit',
      remove: '@CM.CollectionItemRemove',
      accept: '@CM.CollectionItemAccept',
      cancel: '@CM.Cancel',
      expand: '@CM.RelatedRowsExpand',
      collapse: '@CM.RelatedRowsCollapse',
    }).map(([name, text]) => [name, resolveMetadataText(text, language)]),
  ) as UiCollectionEditorPresentation['labels'];
  const allowed = admittedMembers !== null && !readOnly && item.component.readOnly !== true;
  const active =
    ownedRelationshipKey === undefined
      ? level.data.collectionItemDraft
      : owned?.collectionItemDraft;
  const draft = active?.collectionKey === key ? active : null;
  const anyActive =
    !!level.data.collectionItemDraft ||
    Object.values(level.data.ownedRecords ?? {}).some((resource) => !!resource.collectionItemDraft);
  const canAct = allowed && !anyActive;
  // Use only current authorized rows, plus locally staged membership if it can
  // still be projected against that baseline. Never fetch target records here.
  const original = resource?.rows ?? [];
  let members = admittedMembers;
  if (
    !members &&
    resource?.pendingRows &&
    resource.draftBaselineRows === undefined &&
    binding.kind === 'junction'
  ) {
    try {
      members = collectionItemMembers(
        binding,
        original,
        resource.pendingRows,
        resource.pendingRowKeys,
      );
    } catch {
      /* unavailable membership */
    }
  }
  const representation = prepareEntryRepresentation(target, null);
  const primary = target.fieldDefinition[target.primaryField];
  const summarize = (record: Readonly<Record<string, unknown>>): string => {
    if (binding.kind === 'children') {
      const display = binding.inputFields.flatMap((field) => {
        const value = createUiFieldBehavior(target.key, field, runtime).formatDisplayText(
          record[field],
          language,
        );
        if (!value) return [];
        const definition = target.fieldDefinition[field]!;
        return [`${resolveMetadataText(definition.label, language)}: ${value}`];
      });
      // Server-maintained technical names are not child-row display labels.
      return display.join(' · ') || resolveMetadataText(target.label, language);
    }
    let projected = record;
    // New local candidates lack persisted display Fields. Evaluate the declared
    // local primary display expression using the same canonical evaluator.
    if (record[target.primaryField] == null && primary?.calculation?.expression) {
      try {
        const value = evaluateExpressionScoped(
          primary.calculation.expression,
          record,
          record,
          { source: 'renderer', purpose: 'project collection item display' },
          { environment: recordEvalEnvironment, relativeScopeOnly: true },
        );
        projected = { ...record, [target.primaryField]: value };
      } catch {
        /* fall back to the canonical input presentation */
      }
    }
    return (
      representation(projected, { language }).name ||
      binding.inputFields
        .map((field) => String(record[field] ?? ''))
        .filter(Boolean)
        .join(', ')
    );
  };
  const byId = new Map(original.map((row) => [row.id, row]));
  const rows = members
    ? members.map((member) => ({
        key: member.key,
        text: summarize(
          binding.kind === 'children'
            ? member.values
            : member.intent.id === undefined
              ? member.values
              : (byId.get(member.intent.id) ?? member.values),
        ),
      }))
    : original.map((row, index) => ({ key: `read-${index}`, text: summarize(row) }));
  // The same pure preparation used at acceptance checks normalized values,
  // current membership and natural identity. No staging or draft mutation.
  const acceptance =
    draft && allowed && resource && draft.entityKey === target.key
      ? prepareCollectionItemAcceptance(binding, draft, original, resource.pendingRows, runtime, {
          pendingRowKeys: resource.pendingRowKeys,
          nextItemSequence: resource.nextItemSequence,
        })
      : null;
  const issue = acceptance?.draft.issue;
  const fields =
    draft && resource?.draftBaselineRows === undefined && (binding.kind === 'junction' || allowed)
      ? Object.entries(draft.fields).flatMap(([field, state]) => {
          const presentation = uiEntryFieldPresentation(
            draft.entityKey,
            field,
            draft.current[field],
            language,
            undefined,
            undefined,
            undefined,
            { ...state, editable: allowed && state.editable },
            undefined,
            undefined,
            undefined,
            runtime,
            false,
          );
          if (!presentation || !presentation.visible) return [];
          const layout = collectionItemFieldPresentationOptions(item.component, field, language);
          const choices = presentation.type === 'string' ? layout.choices : undefined;
          const current = draft.current[field];
          const options =
            choices &&
            typeof current === 'string' &&
            current &&
            !choices.some((choice) => choice.value === current)
              ? [...choices, { value: current, label: current }]
              : choices;
          return [
            {
              span: layout.span,
              field: {
                ...presentation,
                ...(options ? { options } : {}),
                ...(layout.placeholder ? { placeholder: layout.placeholder } : {}),
                ...(presentation.type === 'string' && !options && layout.inputType
                  ? { inputType: layout.inputType }
                  : {}),
                layoutId: collectionItemFieldLayoutId(item.layoutId, field),
              },
            },
          ];
        })
      : [];
  return {
    key,
    label: item.label,
    icon,
    collapsible: item.component.options?.['collapsible'] !== false,
    rows,
    canAdd: canAct && item.component.options?.['allowAdd'] !== false,
    canEdit: canAct,
    canRemove: canAct && item.component.options?.['allowRemove'] !== false,
    draft: draft
      ? {
          fields,
          modified: collectionItemDraftModified(draft),
          canAccept: acceptance?.rows !== undefined,
          issue: !acceptance
            ? resolveMetadataText('@CM.CollectionItemUnavailable', language)
            : issue &&
                (issue !== 'invalid' ||
                  draft.issue === 'invalid' ||
                  Object.values(draft.fields).every((field) => field.valid))
              ? resolveMetadataText(
                  `@CM.CollectionItem${issue === 'duplicate' ? 'Duplicate' : issue === 'stale' ? 'Stale' : 'Invalid'}`,
                  language,
                )
              : null,
        }
      : null,
    message: resource?.error
      ? resource.error
      : resource?.loading || !resource
        ? resolveMetadataText('@CM.CollectionItemLoading', language)
        : resource.complete === false
          ? resolveMetadataText('@CM.RelatedCollectionIncomplete', language)
          : !rows.length
            ? resolveMetadataText('@UIS.ListNoRelatedEntries', language)
            : '',
    labels,
  };
}
