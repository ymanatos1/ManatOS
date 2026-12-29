import {
  equivalentCalculatedValue,
  resolveMetadataText,
  type MetadataLanguage,
  type SysBOUIComponentMetadata,
  isRecordSavingField,
  isCanonicalGuidFieldValue,
  relatedRecordIdentity,
  type RelatedCollectionWriteBinding,
  type RelatedRecordIdentity,
  type SysBOMetadata,
  type SysBOFieldMetadata,
  type SysBOEntity,
} from '@manatos/shared/modern';
import { deriveEntryFieldState, type UiEntryFieldsState } from './EntryEditState.js';
import { normalizeUiFieldEditValue } from '../fields/field-types.js';
import type { UiRuntimeCatalogue } from '../../runtime/ctx2-ui-root.js';

type Row = Readonly<Record<string, unknown>>;
type Metadata = SysBOMetadata<SysBOEntity>;

interface CollectionItemBindingBase {
  readonly target: Metadata;
  readonly inputFields: readonly string[];
}

/** Junctions resolve/reuse targets by natural identity. Direct children retain record identity. */
export type CollectionItemBinding =
  | (CollectionItemBindingBase & {
      readonly kind: 'junction';
      readonly identity: RelatedRecordIdentity;
    })
  | (CollectionItemBindingBase & {
      readonly kind: 'children';
    });

type JunctionItemBinding = Extract<CollectionItemBinding, { kind: 'junction' }>;

export interface UiCollectionItemDraft {
  readonly collectionKey: string;
  readonly entityKey: string;
  /** Stable membership identity, not an array index or an editable record value. */
  readonly itemKey: string | null;
  readonly original: Row;
  readonly current: Row;
  readonly fields: UiEntryFieldsState;
  /** Authorized non-input context for an existing child; never a write intent. */
  readonly recordContext?: Row;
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
  /** Authorized persisted baseline of a direct child; not another data owner. */
  readonly baseline?: Row;
}

/** Inline item controls admit ordinary persisted values, never reference selection,
 * picture operations or private fields. These are structural checks, not grants. */
export function inlineItemField(
  field: SysBOFieldMetadata | undefined,
): field is SysBOFieldMetadata {
  return (
    !!field &&
    isRecordSavingField(field) &&
    field.type !== 'picture' &&
    field.type !== 'pictures' &&
    field.type !== 'reference' &&
    field.persistent !== false
  );
}

/** Use the canonical relationship policy for both membership kinds. No UI option
 * can make a protected Field writable or grant authority over a child. */
export function collectionItemBinding(
  binding: RelatedCollectionWriteBinding | null,
): CollectionItemBinding | null {
  if (!binding) return null;
  if (binding.policy.kind === 'children') {
    const target = binding.source;
    const writable = Object.entries(target.fieldDefinition)
      .filter(
        ([key, field]) =>
          key !== 'id' && !binding.relationship.fields.includes(key) && isRecordSavingField(field),
      )
      .sort(([, left], [, right]) => left.order - right.order);
    // This first direct-child editor supports ordinary scalar Fields. A required
    // unsupported Field cannot silently disappear from the create form.
    const supported = (field: SysBOFieldMetadata) =>
      inlineItemField(field) && field.type !== 'duration';
    if (writable.some(([, field]) => field.required && !supported(field))) return null;
    const inputFields = writable.filter(([, field]) => supported(field)).map(([key]) => key);
    return inputFields.length ? { kind: 'children', target, inputFields } : null;
  }

  if (!binding.target || binding.policy.authority !== 'owner' || !binding.policy.resolveOrCreate)
    return null;
  const identity = binding.policy.resolveOrCreate;
  if (
    !identity.inputFields.length ||
    identity.inputFields.some((key) => !inlineItemField(binding.target!.fieldDefinition[key]))
  )
    return null;
  return { kind: 'junction', target: binding.target, inputFields: identity.inputFields, identity };
}

function junctionItemKey(binding: JunctionItemBinding, values: Row): string {
  const identity = relatedRecordIdentity(binding.identity, values);
  if (typeof identity !== 'string' || !identity)
    throw new Error('Invalid collection item identity.');
  return identity;
}

/** The owner allocates this sequence; it is never a database ID or a row field. */
export function collectionChildNewKey(sequence: number): string {
  if (!Number.isSafeInteger(sequence) || sequence < 1)
    throw new Error('Invalid collection item sequence.');
  return `new:${sequence}`;
}

/** Validate persisted IDs and local keys without deriving identity from mutable values. */
export function collectionChildRowKey(row: Row, localKey?: string): string {
  if (row.id !== undefined) {
    if (!isCanonicalGuidFieldValue(row.id)) throw new Error('Invalid child record identity.');
    const key = `id:${row.id}`;
    if (localKey !== undefined && localKey !== key) throw new Error('Child identity mismatch.');
    return key;
  }
  const match = typeof localKey === 'string' ? /^new:([1-9]\d*)$/.exec(localKey) : null;
  if (!match || collectionChildNewKey(Number(match[1])) !== localKey)
    throw new Error('New child lacks admitted local identity.');
  return localKey;
}

/** Project accepted membership without retaining a second collection array.
 * An ID-only intent borrows its already authorized input values from the baseline.
 * Direct child keys are separate from transport values and verified against membership. */
export function collectionItemMembers(
  binding: CollectionItemBinding,
  original: readonly Row[],
  pending?: readonly Row[],
  pendingRowKeys?: readonly string[],
): readonly CollectionItemMember[] {
  const children = binding.kind === 'children';
  if (
    pendingRowKeys !== undefined &&
    (!children || pending === undefined || pendingRowKeys.length !== pending.length)
  )
    throw new Error('Invalid collection item keys.');
  const byId = new Map(original.map((row) => [row.id, row]));
  if (
    children &&
    (byId.size !== original.length || original.some((row) => !isCanonicalGuidFieldValue(row.id)))
  )
    throw new Error('Invalid child collection baseline.');
  const keys = new Set<string>();
  return (pending ?? original).map((intent, index) => {
    const baseline = intent.id === undefined ? undefined : byId.get(intent.id);
    if ((pending === undefined || intent.id !== undefined) && !baseline)
      throw new Error('Collection item is unavailable.');
    if (
      children &&
      pending !== undefined &&
      Object.keys(intent).some((field) => field !== 'id' && !binding.inputFields.includes(field))
    )
      throw new Error('Unsupported child collection intent.');
    const values = Object.fromEntries(
      binding.inputFields.map((key) => {
        const field = binding.target.fieldDefinition[key]!;
        const value = Object.hasOwn(intent, key) ? intent[key] : baseline?.[key];
        if (value === undefined && field.required) throw new Error('Incomplete collection item.');
        return [key, value === undefined ? null : value];
      }),
    );
    const localKey = pendingRowKeys?.[index];
    if (pendingRowKeys !== undefined && typeof localKey !== 'string')
      throw new Error('Invalid collection item key.');
    const key =
      binding.kind === 'children'
        ? collectionChildRowKey(intent, localKey)
        : junctionItemKey(binding, values);
    if (keys.has(key)) throw new Error('Duplicate collection membership.');
    keys.add(key);
    return {
      key,
      values,
      intent: pending === undefined ? { id: intent.id } : intent,
      ...(children && baseline ? { baseline } : {}),
    };
  });
}

type ItemContext = Pick<UiCollectionItemDraft, 'itemKey' | 'recordContext'>;

function itemMode(binding: CollectionItemBinding, itemKey: string | null | undefined) {
  return binding.kind === 'children' && itemKey?.startsWith('id:') ? 'edit' : 'create';
}

/** Evaluate against the actual authorized child context, without adding protected
 * or read-only values to the editable Field set. */
function childRecordContext(
  binding: CollectionItemBinding,
  member?: CollectionItemMember,
): Row | undefined {
  if (binding.kind !== 'children' || !member?.baseline) return undefined;
  return Object.fromEntries(
    Object.entries(member.baseline).filter(
      ([key, value]) =>
        value !== undefined &&
        !binding.inputFields.includes(key) &&
        !!binding.target.fieldDefinition[key] &&
        !binding.target.fieldDefinition[key]!.sensitive,
    ),
  );
}

/** Junctions still resolve a create candidate. Existing direct children use
 * their edit Field policy. The calling Entry owns write admission. */
export function collectionItemFields(
  binding: CollectionItemBinding,
  original: Row,
  current: Row,
  runtime?: UiRuntimeCatalogue,
  item?: ItemContext,
): UiEntryFieldsState {
  const mode = itemMode(binding, item?.itemKey);
  const context = item?.recordContext;
  const derived = deriveEntryFieldState(
    binding.target.key,
    context ? { ...context, ...original } : original,
    context ? { ...context, ...current } : current,
    mode,
    mode === 'edit' ? { update: true } : { create: true },
    undefined,
    undefined,
    undefined,
    runtime,
  ).fields;
  return Object.fromEntries(binding.inputFields.map((field) => [field, derived[field]!]));
}

export function createCollectionItemDraft(
  collectionKey: string,
  binding: CollectionItemBinding,
  member: CollectionItemMember | undefined,
  runtime?: UiRuntimeCatalogue,
): UiCollectionItemDraft {
  const values = Object.fromEntries(
    binding.inputFields.map((key) => {
      const field = binding.target.fieldDefinition[key]!;
      const value = field.createDefaultValue;
      if (!member && value !== undefined && value !== null && typeof value === 'object')
        throw new Error('Unsupported collection item default.');
      return [key, member ? member.values[key] : (value ?? null)];
    }),
  );
  const recordContext = childRecordContext(binding, member);
  const item: ItemContext = {
    itemKey: member?.key ?? null,
    ...(recordContext ? { recordContext } : {}),
  };
  const fields = collectionItemFields(binding, values, values, runtime, item);
  if (
    Object.values(fields).some((field) => !field) ||
    (itemMode(binding, item.itemKey) === 'create'
      ? Object.values(fields).some((field) => !field.editable)
      : !Object.values(fields).some((field) => field.editable && field.visible))
  )
    throw new Error('Collection item Field is not editable.');
  return {
    collectionKey,
    entityKey: binding.target.key,
    ...item,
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
  if (!binding.inputFields.includes(field) || value === undefined) return null;
  const state = collectionItemFields(binding, draft.original, draft.current, runtime, draft)[field];
  if (!state?.editable || (binding.kind === 'children' && !state.visible)) return null;
  const current = { ...draft.current, [field]: structuredClone(value) };
  const fields = collectionItemFields(binding, draft.original, current, runtime, draft);
  return { ...draft, current, fields, issue: undefined };
}

export interface CollectionChildIdentityState {
  readonly pendingRowKeys?: readonly string[];
  /** Next unused sequence in the owning Entry resource. */
  readonly nextItemSequence?: number;
}

/** Build or verify the owner's sidecar as a unit. Imported replacement rows have
 * no local identity; only the owner may allocate new keys for them. */
export function collectionChildIdentityState(
  rows: readonly Row[] | null,
  first: number,
  proposed?: CollectionChildIdentityState,
): CollectionChildIdentityState {
  collectionChildNewKey(first);
  const start = proposed ? proposed.nextItemSequence : first;
  if (start === undefined || start < first) throw new Error('Invalid collection item sequence.');
  collectionChildNewKey(start);
  let next = start;
  if (rows === null) {
    if (proposed?.pendingRowKeys !== undefined) throw new Error('Unexpected collection item keys.');
    return { nextItemSequence: next };
  }
  const supplied = proposed?.pendingRowKeys;
  if (proposed && (!Array.isArray(supplied) || supplied.length !== rows.length))
    throw new Error('Invalid collection item keys.');
  const keys = rows.map((row, index) => {
    const localKey = supplied
      ? supplied[index]
      : row.id === undefined
        ? collectionChildNewKey(next++)
        : undefined;
    if (supplied && typeof localKey !== 'string') throw new Error('Invalid collection item key.');
    return collectionChildRowKey(row, localKey);
  });
  collectionChildNewKey(next);
  if (
    new Set(keys).size !== keys.length ||
    keys.some((key) => key.startsWith('new:') && Number(key.slice(4)) >= next)
  )
    throw new Error('Invalid collection item identity.');
  return { pendingRowKeys: keys, nextItemSequence: next };
}

export interface CollectionItemMembershipIntent extends CollectionChildIdentityState {
  readonly rows: readonly Row[];
}

type CollectionItemAcceptance = {
  readonly draft: UiCollectionItemDraft;
  readonly rows?: readonly Row[];
  readonly pendingRowKeys?: readonly string[];
  readonly nextItemSequence?: number;
};

/** Pure proposal: only the Entry owner may commit its rows, identities and sequence. */
export function prepareCollectionItemAcceptance(
  binding: CollectionItemBinding,
  draft: UiCollectionItemDraft,
  baseline: readonly Row[],
  pending: readonly Row[] | undefined,
  runtime?: UiRuntimeCatalogue,
  identityState?: CollectionChildIdentityState,
): CollectionItemAcceptance {
  const mode = itemMode(binding, draft.itemKey);
  const validFields = (fields: UiEntryFieldsState) =>
    Object.values(fields).every(
      (field) => field?.valid && (field.editable || (mode === 'edit' && !field.dirty)),
    );
  const invalid = (): CollectionItemAcceptance => ({ draft: { ...draft, issue: 'invalid' } });
  if (!validFields(draft.fields) || draft.entityKey !== binding.target.key) return invalid();
  try {
    const members = collectionItemMembers(
      binding,
      baseline,
      pending,
      identityState?.pendingRowKeys,
    );
    const index =
      draft.itemKey === null ? -1 : members.findIndex((member) => member.key === draft.itemKey);
    const member = index < 0 ? undefined : members[index];
    if (
      draft.itemKey !== null &&
      (!member || !equivalentCalculatedValue(member.values, draft.original))
    )
      return { draft: { ...draft, issue: 'stale' } };
    const recordContext = childRecordContext(binding, member);
    if (!equivalentCalculatedValue(recordContext, draft.recordContext))
      return { draft: { ...draft, issue: 'stale' } };
    const current = Object.fromEntries(
      binding.inputFields.map((key) => [
        key,
        // Existing children submit actual changes, never normalize untouched Fields
        // into unintended mutations. Keep the existing junction normalization.
        mode === 'edit' && equivalentCalculatedValue(draft.current[key], draft.original[key])
          ? draft.current[key]
          : normalizeUiFieldEditValue(binding.target.fieldDefinition[key]!, draft.current[key]),
      ]),
    );
    const fields = collectionItemFields(binding, draft.original, current, runtime, draft);
    const prepared = { ...draft, current, fields, issue: undefined };
    if (!validFields(fields)) return invalid();

    if (binding.kind === 'junction') {
      const key = junctionItemKey(binding, current);
      if (members.some((item, i) => i !== index && item.key === key))
        return { draft: { ...draft, issue: 'duplicate' } };
      // Preserve the existing canonical target whenever natural identity matches.
      const existing = collectionItemMembers(binding, baseline).find((item) => item.key === key);
      const intent = existing?.intent ?? current;
      const rows = members.map((item, i) => (i === index ? intent : item.intent));
      if (index < 0) rows.push(intent);
      return { rows, draft: prepared };
    }

    // Child identity is independent of editable values. Existing members
    // retain their IDs; returning to baseline produces an ID-only intent.
    let intent = current;
    if (member?.baseline) {
      const original = member.baseline;
      const changes = binding.inputFields.filter(
        (key) => !equivalentCalculatedValue(current[key], original[key] ?? null),
      );
      if (changes.some((key) => !fields[key]?.editable)) return invalid();
      intent = {
        id: original.id,
        ...Object.fromEntries(changes.map((key) => [key, current[key]])),
      };
    }
    const next = identityState?.nextItemSequence ?? 1;
    collectionChildNewKey(next);
    if (members.some((item) => item.key.startsWith('new:') && Number(item.key.slice(4)) >= next))
      return invalid();
    const key = member?.key ?? collectionChildNewKey(next);
    const nextItemSequence = member ? next : next + 1;
    collectionChildNewKey(nextItemSequence);
    const rows = members.map((item, i) => (i === index ? intent : item.intent));
    const pendingRowKeys = members.map((item, i) => (i === index ? key : item.key));
    if (index < 0) {
      rows.push(intent);
      pendingRowKeys.push(key);
    }
    return { rows, pendingRowKeys, nextItemSequence, draft: prepared };
  } catch {
    return invalid();
  }
}

/** Removal is a desired-membership proposal, not an immediate target deletion. */
export function prepareCollectionItemRemoval(
  binding: CollectionItemBinding,
  members: readonly CollectionItemMember[],
  itemKey: string,
): CollectionItemMembershipIntent | null {
  if (!members.some((member) => member.key === itemKey)) return null;
  const retained = members.filter((member) => member.key !== itemKey);
  return {
    rows: retained.map((member) => member.intent),
    ...(binding.kind === 'children'
      ? { pendingRowKeys: retained.map((member) => member.key) }
      : {}),
  };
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
