import {
  equivalentCalculatedValue,
  resolveMetadataText,
  type MetadataLanguage,
  type SysBOUIComponentMetadata,
  isRecordSavingField,
  relatedRecordIdentity,
  type RelatedCollectionWriteBinding,
  type RelatedRecordIdentity,
  type SysBOMetadata,
  type SysBOEntity,
} from '@manatos/shared/modern';
import { deriveEntryFieldState, type UiEntryFieldsState } from './EntryEditState.js';
import { normalizeUiFieldEditValue } from '../fields/field-types.js';
import type { UiRuntimeCatalogue } from '../../runtime/ctx2-ui-root.js';

type Row = Readonly<Record<string, unknown>>;
type Metadata = SysBOMetadata<SysBOEntity>;

export interface CollectionItemBinding {
  readonly target: Metadata;
  readonly identity: RelatedRecordIdentity;
}

export interface UiCollectionItemDraft {
  readonly collectionKey: string;
  readonly entityKey: string;
  /** Natural identity of the selected membership, not an array index or a target mutation ID. */
  readonly itemKey: string | null;
  readonly original: Row;
  readonly current: Row;
  readonly fields: UiEntryFieldsState;
  readonly issue?: 'invalid' | 'duplicate' | 'stale';
}

/** An open editor is a workflow guard, not necessarily an unsaved change. */
export function collectionItemDraftModified(
  draft: { readonly original: unknown; readonly current: unknown } | null | undefined,
): boolean {
  return !!draft && !equivalentCalculatedValue(draft.original, draft.current);
}

export interface CollectionItemMember {
  readonly key: string;
  readonly values: Row;
  readonly intent: Row;
}

/** Only the existing owner-mediated resolve-or-create junction form is admitted.
 * Other relationship write forms continue to use their existing staging mechanism. */
export function collectionItemBinding(
  binding: RelatedCollectionWriteBinding | null,
): CollectionItemBinding | null {
  if (
    !binding?.target ||
    binding.policy.kind !== 'junction' ||
    binding.policy.authority !== 'owner' ||
    !binding.policy.resolveOrCreate
  )
    return null;
  const identity = binding.policy.resolveOrCreate;
  if (
    !identity.inputFields.length ||
    identity.inputFields.some((key) => {
      const field = binding.target!.fieldDefinition[key];
      return (
        !field ||
        !isRecordSavingField(field) ||
        field.sensitive ||
        field.type === 'picture' ||
        field.type === 'pictures' ||
        field.type === 'reference' ||
        field.persistent === false
      );
    })
  )
    return null;
  return { target: binding.target, identity };
}

function itemKey(binding: CollectionItemBinding, values: Row): string {
  const identity = relatedRecordIdentity(binding.identity, values);
  if (typeof identity !== 'string' || !identity)
    throw new Error('Invalid collection item identity.');
  return identity;
}

/** Project accepted membership without retaining a second collection array.
 * An ID-only intent borrows its already authorized input values from the baseline. */
export function collectionItemMembers(
  binding: CollectionItemBinding,
  original: readonly Row[],
  pending?: readonly Row[],
): readonly CollectionItemMember[] {
  const byId = new Map(original.map((row) => [row.id, row]));
  const keys = new Set<string>();
  return (pending ?? original).map((intent) => {
    const baseline = intent.id === undefined ? undefined : byId.get(intent.id);
    if ((pending === undefined || intent.id !== undefined) && !baseline)
      throw new Error('Collection item is unavailable.');
    const values = Object.fromEntries(
      binding.identity.inputFields.map((key) => {
        const field = binding.target.fieldDefinition[key]!;
        const value = Object.hasOwn(intent, key) ? intent[key] : baseline?.[key];
        if (value === undefined && field.required) throw new Error('Incomplete collection item.');
        return [key, value === undefined ? null : value];
      }),
    );
    const key = itemKey(binding, values);
    if (keys.has(key)) throw new Error('Duplicate collection membership.');
    keys.add(key);
    return {
      key,
      values,
      intent: pending === undefined ? { id: intent.id } : intent,
    };
  });
}

/** An item is a candidate for canonical resolution, not a directly edited target Entry.
 * Owner write admission is supplied by the existing collection capability. */
export function collectionItemFields(
  binding: CollectionItemBinding,
  original: Row,
  current: Row,
  runtime?: UiRuntimeCatalogue,
): UiEntryFieldsState {
  const derived = deriveEntryFieldState(
    binding.target.key,
    original,
    current,
    'create',
    { create: true },
    undefined,
    undefined,
    undefined,
    runtime,
  ).fields;
  return Object.fromEntries(binding.identity.inputFields.map((field) => [field, derived[field]!]));
}

export function createCollectionItemDraft(
  collectionKey: string,
  binding: CollectionItemBinding,
  member: CollectionItemMember | undefined,
  runtime?: UiRuntimeCatalogue,
): UiCollectionItemDraft {
  const values = Object.fromEntries(
    binding.identity.inputFields.map((key) => {
      const field = binding.target.fieldDefinition[key]!;
      // No target draft endpoint or second permission grant. Existing primitive BO defaults.
      const value = field.createDefaultValue;
      if (!member && value !== undefined && value !== null && typeof value === 'object')
        throw new Error('Unsupported collection item default.');
      return [key, member ? member.values[key] : (value ?? null)];
    }),
  );
  const fields = collectionItemFields(binding, values, values, runtime);
  if (Object.values(fields).some((field) => !field || !field.editable))
    throw new Error('Collection item Field is not editable.');
  return {
    collectionKey,
    entityKey: binding.target.key,
    itemKey: member?.key ?? null,
    original: values,
    current: structuredClone(values),
    fields,
  };
}

export function editCollectionItemField(
  binding: CollectionItemBinding,
  draft: UiCollectionItemDraft,
  field: string,
  value: unknown,
  runtime?: UiRuntimeCatalogue,
): UiCollectionItemDraft | null {
  if (
    !binding.identity.inputFields.includes(field) ||
    value === undefined ||
    !collectionItemFields(binding, draft.original, draft.current, runtime)[field]?.editable
  )
    return null;
  const current = { ...draft.current, [field]: structuredClone(value) };
  const fields = collectionItemFields(binding, draft.original, current, runtime);
  return { ...draft, current, fields, issue: undefined };
}

export function prepareCollectionItemAcceptance(
  binding: CollectionItemBinding,
  draft: UiCollectionItemDraft,
  baseline: readonly Row[],
  pending: readonly Row[] | undefined,
  runtime?: UiRuntimeCatalogue,
): { readonly rows?: readonly Row[]; readonly draft: UiCollectionItemDraft } {
  const validFields = (fields: UiEntryFieldsState) =>
    Object.values(fields).every((field) => field?.valid && field.editable);
  if (!validFields(draft.fields)) return { draft: { ...draft, issue: 'invalid' } };
  try {
    const current = Object.fromEntries(
      binding.identity.inputFields.map((key) => [
        key,
        normalizeUiFieldEditValue(binding.target.fieldDefinition[key]!, draft.current[key]),
      ]),
    );
    const fields = collectionItemFields(binding, draft.original, current, runtime);
    const prepared = { ...draft, current, fields, issue: undefined };
    if (!validFields(fields)) return { draft: { ...draft, issue: 'invalid' } };
    const members = collectionItemMembers(binding, baseline, pending);
    const index =
      draft.itemKey === null ? -1 : members.findIndex((member) => member.key === draft.itemKey);
    if (
      draft.itemKey !== null &&
      (index < 0 || !equivalentCalculatedValue(members[index]!.values, draft.original))
    )
      return { draft: { ...draft, issue: 'stale' } };
    const key = itemKey(binding, current);
    if (members.some((member, i) => i !== index && member.key === key))
      return { draft: { ...draft, issue: 'duplicate' } };
    // Preserve the existing canonical target whenever its natural identity matches.
    const existing = collectionItemMembers(binding, baseline).find((member) => member.key === key);
    const intent = existing?.intent ?? current;
    const rows = members.map((member, i) => (i === index ? intent : member.intent));
    if (index < 0) rows.push(intent);
    return { rows, draft: prepared };
  } catch {
    return { draft: { ...draft, issue: 'invalid' } };
  }
}

/** One stable semantic occurrence per declared collection and Field. Never use
 * a contact value (which can be sensitive) as a DOM/CTX layout identifier. */
export function collectionItemFieldLayoutId(layoutId: string, field: string): string {
  if (!/^[a-zA-Z0-9-]+$/.test(layoutId) || !/^[a-zA-Z][a-zA-Z0-9]*$/.test(field))
    throw new Error('Invalid collection item Field layout identity.');
  return `${layoutId}-item-${field}`;
}

/** Only presentation options are consumed from the legacy declaration. Field
 * semantics, identity and write admission remain canonical BO/Entry policies. */
export function collectionItemFieldPresentationOptions(
  component: SysBOUIComponentMetadata,
  field: string,
  language: MetadataLanguage,
): {
  span: number;
  placeholder?: string;
  inputType?: 'tel';
  choices?: readonly { value: string; label: string; imageUrl?: string }[];
} {
  const overrides = component.options?.['fieldOverrides'];
  const override = Array.isArray(overrides)
    ? overrides.find(
        (item) =>
          item &&
          typeof item === 'object' &&
          !Array.isArray(item) &&
          'key' in item &&
          item.key === field,
      )
    : undefined;
  if (!override || typeof override !== 'object' || Array.isArray(override)) return { span: 12 };
  const span =
    'inputSpan' in override &&
    typeof override.inputSpan === 'number' &&
    Number.isInteger(override.inputSpan) &&
    override.inputSpan >= 1 &&
    override.inputSpan <= 12
      ? override.inputSpan
      : 12;
  const choices =
    'inputType' in override &&
    override.inputType === 'select' &&
    'options' in override &&
    Array.isArray(override.options)
      ? (override.options as readonly unknown[]).flatMap((option) => {
          if (
            !option ||
            typeof option !== 'object' ||
            Array.isArray(option) ||
            !('value' in option) ||
            typeof option.value !== 'string' ||
            !option.value
          )
            return [];
          const label = resolveMetadataText(
            'label' in option && typeof option.label === 'string' ? option.label : option.value,
            language,
          );
          const imageUrl =
            'flagSrc' in option &&
            typeof option.flagSrc === 'string' &&
            /^\/assets\/flags\/[a-zA-Z0-9_-]+\.svg$/.test(option.flagSrc)
              ? option.flagSrc
              : undefined;
          return [
            {
              value: option.value,
              label: label === option.value ? label : `${label} (${option.value})`,
              ...(imageUrl ? { imageUrl } : {}),
            },
          ];
        })
      : undefined;
  // Flagged catalogue choices preserve the language-first presentation of the
  // reference editor. Unflagged declared choice lists retain their own order.
  if (choices?.some((choice) => choice.imageUrl)) {
    const preferredFlag = `/assets/flags/${language.toLowerCase()}.svg`;
    const rank = (choice: { imageUrl?: string }) =>
      choice.imageUrl === preferredFlag ? 0 : choice.imageUrl ? 1 : 2;
    const collator = new Intl.Collator(language === 'EL' ? 'el' : 'en');
    choices.sort(
      (left, right) => rank(left) - rank(right) || collator.compare(left.label, right.label),
    );
  }
  const placeholder =
    'placeholder' in override && typeof override.placeholder === 'string'
      ? resolveMetadataText(override.placeholder, language)
      : undefined;
  return {
    span,
    ...(placeholder ? { placeholder } : {}),
    ...('inputType' in override && override.inputType === 'tel'
      ? { inputType: 'tel' as const }
      : {}),
    ...(choices?.length ? { choices } : {}),
  };
}
