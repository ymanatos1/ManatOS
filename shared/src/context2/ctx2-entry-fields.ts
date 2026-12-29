import type { SysBOFieldMetadata } from '../metadata/bo/types.js';
import { Ctx2Node, type Ctx2, type CtxValue } from './ctx2.js';

/** The two independently owned native record branches of one Entry UI level. */
export type Ctx2EntryFields = Readonly<{ original: Ctx2Node; current: Ctx2Node }>;

/** Actual values supplied by an Entry owner; absent keys are NOT created. */
export type Ctx2EntryRecords = Readonly<{
  original: Readonly<object>;
  current: Readonly<object>;
}>;

type PreparedField = Readonly<{ key: string; type: string; collectionKey?: string }>;

/** Validate all BO Field declarations before creating any nodes. */
function prepareFields(
  metadata: Readonly<{ fieldDefinition: Readonly<Record<string, SysBOFieldMetadata>> }>,
): readonly PreparedField[] {
  const metadataProperty =
    metadata && typeof metadata === 'object'
      ? Object.getOwnPropertyDescriptor(metadata, 'fieldDefinition')
      : undefined;
  const definitions =
    metadataProperty && 'value' in metadataProperty ? metadataProperty.value : undefined;
  if (!definitions || typeof definitions !== 'object' || Array.isArray(definitions)) {
    throw new Error('Invalid BO Field metadata');
  }
  const prepared: PreparedField[] = [];
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(definitions))) {
    if (
      !('value' in descriptor) ||
      !descriptor.value ||
      typeof descriptor.value !== 'object' ||
      Array.isArray(descriptor.value)
    ) {
      throw new Error(`Invalid BO Field metadata: ${key}`);
    }
    // Inspect declared values without executing metadata accessors.
    const props = Object.getOwnPropertyDescriptors(descriptor.value);
    const declaredKey = props.key && 'value' in props.key ? props.key.value : undefined;
    const declaredType = props.type && 'value' in props.type ? props.type.value : undefined;
    const declaredEnum = props.enum && 'value' in props.enum ? props.enum.value : undefined;
    if (
      !key ||
      declaredKey !== key ||
      typeof declaredType !== 'string' ||
      !declaredType.trim() ||
      (props.enum !== undefined && !('value' in props.enum)) ||
      (declaredEnum !== undefined && (typeof declaredEnum !== 'string' || !declaredEnum.trim()))
    ) {
      throw new Error(`Invalid BO Field metadata key/type: ${key}`);
    }
    const keyProperty = props.collectionKey;
    const collectionKey = keyProperty && 'value' in keyProperty ? keyProperty.value : undefined;
    if (keyProperty && (typeof collectionKey !== 'string' || !collectionKey.trim()))
      throw new Error(`Invalid CTX2 collection key: ${key}`);
    prepared.push({
      key,
      type: declaredType === 'enum' && declaredEnum ? `enum.${declaredEnum}` : declaredType,
      ...(collectionKey ? { collectionKey } : {}),
    });
  }
  if (Reflect.ownKeys(definitions).some((key) => typeof key === 'symbol')) {
    throw new Error('Invalid BO Field metadata: symbol key');
  }
  return prepared;
}

/** Read own data properties only; no getters, inherited values or implicit conversions. */
function prepareRecord(
  record: Readonly<object>,
  allowed: ReadonlySet<string>,
): ReadonlyMap<string, CtxValue> {
  const prototype =
    record && typeof record === 'object' ? Object.getPrototypeOf(record) : undefined;
  if (
    !record ||
    typeof record !== 'object' ||
    Array.isArray(record) ||
    (prototype !== Object.prototype && prototype !== null)
  ) {
    throw new Error('Entry record must be a plain object');
  }
  const values = new Map<string, CtxValue>();
  const descriptors = Object.getOwnPropertyDescriptors(record);
  for (const key of Reflect.ownKeys(descriptors)) {
    if (typeof key !== 'string') throw new Error('Entry record contains a symbol key');
    const descriptor = descriptors[key]!;
    if (!Object.prototype.hasOwnProperty.call(descriptor, 'value')) {
      throw new Error(`Entry record accessor is not supported: ${key}`);
    }
    if (!allowed.has(key)) throw new Error(`Unknown Entry Field: ${key}`);
    values.set(key, descriptor.value as CtxValue);
  }
  return values;
}

/**
 * Construct only present BO Fields beneath an existing, host-owned UI level.
 * Their semantic Type/Kind is immutable at creation; `original` and `current`
 * have NO own raw-record value and never mirror their structural children.
 *
 * Construction uses CTX2's existing consolidated publication, not a new
 * transaction mechanism. Prevalidation avoids ordinary partial writes; an
 * exceptional insertion failure removes the branches owned by this call.
 */
export function createCtx2EntryFields(
  context: Ctx2,
  level: Ctx2Node,
  metadata: Readonly<{ fieldDefinition: Readonly<Record<string, SysBOFieldMetadata>> }>,
  records: Ctx2EntryRecords,
): Ctx2EntryFields {
  return createCtx2RecordFields(context, entryRecordData(context, level), metadata, records);
}

/** An inline record is owned by a direct, live child of the host Entry's data.
 * It uses precisely the same Field construction, not a second UI level. */
export function createCtx2EmbeddedEntryFields(
  context: Ctx2,
  level: Ctx2Node,
  owner: Ctx2Node,
  metadata: Readonly<{ fieldDefinition: Readonly<Record<string, SysBOFieldMetadata>> }>,
  records: Ctx2EntryRecords,
  ownedRelationshipKey?: string,
): Ctx2EntryFields {
  const data = entryRecordData(context, level);
  // A scoped collection editor must be a physical child of the exact owned
  // relationship. The native host independently admits its collection metadata.
  const scope =
    ownedRelationshipKey === undefined
      ? data
      : data.getChild('ownedRecords')?.getChild(ownedRelationshipKey);
  if (
    !scope ||
    owner.getParent() !== scope ||
    (ownedRelationshipKey !== undefined && owner.getName() !== 'collectionItemDraft')
  )
    throw new Error('Embedded record must belong to its Entry data owner');
  return createCtx2RecordFields(context, owner, metadata, records);
}

/** A private singular record belongs to an admitted relationship resource of
 * the Entry, not an independent ui-level. Reuse the canonical typed Fields. */
export function createCtx2OwnedRecordFields(
  context: Ctx2,
  level: Ctx2Node,
  owner: Ctx2Node,
  metadata: Readonly<{ fieldDefinition: Readonly<Record<string, SysBOFieldMetadata>> }>,
  records: Ctx2EntryRecords,
): Ctx2EntryFields {
  const data = entryRecordData(context, level);
  const resources = data.getChild('ownedRecords');
  if (!resources || owner.getParent() !== resources)
    throw new Error('Owned record must belong to its Entry relationship resources');
  return createCtx2RecordFields(context, owner, metadata, records);
}

function entryRecordData(context: Ctx2, level: Ctx2Node): Ctx2Node {
  if (!level || level.getKind() !== 'ui-level' || context.getNode(level.getPath()) !== level) {
    throw new Error('Entry owner must be a live CTX2 UI level in this tree');
  }
  // A matching Kind outside the host's actual UI chain is not an Entry owner.
  const ui = context.getRoot().getChild('ui');
  let owner: Ctx2Node | null = level;
  while (owner && owner !== ui) {
    if (owner.getKind() !== 'ui-level' || owner.getName() !== 'level') {
      throw new Error('Entry owner must belong to the host UI chain');
    }
    owner = owner.getParent();
  }
  if (!ui || owner !== ui) throw new Error('Entry owner must belong to the host UI chain');
  const data = level.getChild('data');
  if (!data || data.getKind() !== 'ui-data' || data.getParent() !== level) {
    throw new Error('Entry owner requires the host-created UI data namespace');
  }
  return data;
}

/** Typed record branches within an existing, live data owner (including inline item editors). */
function createCtx2RecordFields(
  context: Ctx2,
  data: Ctx2Node,
  metadata: Readonly<{ fieldDefinition: Readonly<Record<string, SysBOFieldMetadata>> }>,
  records: Ctx2EntryRecords,
): Ctx2EntryFields {
  if (context.getNode(data.getPath()) !== data) throw new Error('Record data owner must be live');
  if (data.getChild('original') || data.getChild('current')) {
    throw new Error('Entry record branches already exist');
  }
  const fields = prepareFields(metadata);
  const allowed = new Set(fields.map((field) => field.key));
  const input: PropertyDescriptorMap =
    records && typeof records === 'object' ? Object.getOwnPropertyDescriptors(records) : {};
  if (
    !input.original ||
    !('value' in input.original) ||
    !input.current ||
    !('value' in input.current)
  ) {
    throw new Error('Entry records require original and current data properties');
  }
  const originalValues = prepareRecord(input.original.value as object, allowed);
  const currentValues = prepareRecord(input.current.value as object, allowed);

  for (const field of fields) {
    for (const record of [originalValues, currentValues]) {
      if (!record.has(field.key)) continue;
      const value = record.get(field.key);
      if (field.collectionKey && value !== null && !Array.isArray(value))
        throw new Error(`Entry collection must be an array or null: ${field.key}`);
      Ctx2Node.validateReconciliation(
        field.collectionKey ? (value ?? []) : value,
        field.collectionKey,
      );
    }
  }

  return context.mutate('consolidated', () => {
    let original: Ctx2Node | null = null;
    let current: Ctx2Node | null = null;
    try {
      original = data.addChild('original').reconcile({});
      current = data.addChild('current').reconcile({});
      for (const field of fields) {
        for (const [parent, values] of [
          [original, originalValues],
          [current, currentValues],
        ] as const) {
          if (!values.has(field.key)) continue;
          const value = values.get(field.key);
          const child = parent.addChild(
            field.key,
            value !== null && typeof value === 'object' ? undefined : value,
            field.type,
            'field',
          );
          if (field.collectionKey || (value !== null && typeof value === 'object'))
            child.reconcile(field.collectionKey ? (value ?? []) : value, field.collectionKey);
        }
      }
      return { original, current };
    } catch (error) {
      current?.delete();
      original?.delete();
      throw error;
    }
  });
}
