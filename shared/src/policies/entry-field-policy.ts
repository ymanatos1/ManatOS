import type { SysBOFieldMetadata } from '../metadata/bo/index.js';
import { enumItemsForField } from '../metadata/subsystems/enum-registry.js';
import type { SysBOUIFieldOverrideMetadata } from '../metadata/ui/index.js';

export interface StaticEntryFieldUx {
  readonly visible: boolean;
  readonly editable: boolean;
}

/**
 * Pure, host-neutral entry-field policy rules shared by the TypeScript semantic
 * runtime and the production browser adapter. This module deliberately performs
 * no expression evaluation and no mutation; hosts own those mechanics.
 */
export function isEmptyEntryFieldValue(value: unknown): boolean {
  return value === null || value === undefined || value === '';
}

export function staticEntryFieldUx(
  mode: string,
  canonicalReadOnly: boolean,
  override: Pick<SysBOUIFieldOverrideMetadata, 'visible' | 'editable'> | undefined,
): StaticEntryFieldUx {
  return {
    visible: typeof override?.visible === 'boolean' ? override.visible : true,
    editable:
      mode !== 'view' &&
      canonicalReadOnly !== true &&
      (typeof override?.editable === 'boolean' ? override.editable : true),
  };
}

export function allowedInvocationOptionValues(
  field: Pick<SysBOFieldMetadata, 'type' | 'enum' | 'enumItems'> | undefined,
  restriction:
    Readonly<{ allowedValues?: readonly unknown[]; allowedEnumItemTrait?: string }> | undefined,
): readonly string[] | null {
  if (field?.type !== 'enum' || !restriction) return null;
  if (Array.isArray(restriction.allowedValues)) return restriction.allowedValues.map(String);
  if (typeof restriction.allowedEnumItemTrait !== 'string') return null;
  const trait = restriction.allowedEnumItemTrait;
  return enumItemsForField(field)
    .filter((item) => item[trait] === true)
    .map((item) => String(item.value));
}

export function reconcileRestrictedOptionValue(
  current: unknown,
  allowed: readonly string[] | null,
): unknown {
  if (!allowed) return current;
  if (current !== null && current !== undefined && allowed.includes(String(current)))
    return current;
  return allowed[0] ?? null;
}

export interface EntryPolicySubject {
  readonly platformId: string;
  readonly independentEndCustomerCreate?: boolean;
  readonly role: string;
  readonly userId: string;
  readonly referenceRestrictions?: EntryReferenceRestrictionMap;
}

export type EntryPolicyMode = 'create' | 'edit' | 'view';
export type EntryPolicyRecord = Readonly<Record<string, unknown>>;

export interface EntryReferenceRestriction {
  readonly field: string;
  readonly values: readonly string[];
}

/** Account-scoped reference eligibility, keyed by source entity and Field. */
export type EntryReferenceRestrictionMap = Readonly<
  Record<string, Readonly<Record<string, EntryReferenceRestriction>>>
>;

export interface EntryFieldRestriction {
  /** Operation-local restrictions, never changes to canonical BO metadata. */
  readonly visible?: boolean;
  readonly editable?: boolean;
  readonly required?: boolean;
  /** Optional value on an editable -> read-only transition; locking alone preserves the value. */
  readonly readOnlyValue?: string | number | boolean | null;
  readonly allowedValues?: readonly string[];
  readonly reference?: EntryReferenceRestriction;
}

/** The operation-local requiredness takes precedence over the ordinary Field rule. */
export function entryPolicyRequired(
  field: Pick<SysBOFieldMetadata, 'required'>,
  restriction: EntryFieldRestriction | undefined,
): boolean {
  return restriction?.required ?? field.required === true;
}

/** Locking preserves the baseline except for an explicit transition value. */
export function entryPolicyLockedValue(
  original: EntryFieldRestriction | undefined,
  current: EntryFieldRestriction,
  value: unknown,
): unknown {
  return original?.editable !== false && current.readOnlyValue !== undefined
    ? current.readOnlyValue
    : value;
}

/** Additional contextual value constraints; canonical type/protection checks still apply. */
export function entryPolicyValueMatches(
  restriction: EntryFieldRestriction | undefined,
  value: unknown,
): boolean {
  if (!restriction) return true;
  if (isEmptyEntryFieldValue(value)) return restriction.required !== true;
  return (
    restriction.allowedValues === undefined ||
    (typeof value === 'string' && restriction.allowedValues.includes(value))
  );
}

export function entryPolicyReferenceMatches(
  restriction: EntryReferenceRestriction | undefined,
  candidate: EntryPolicyRecord,
): boolean {
  if (!restriction) return true;
  const value = candidate[restriction.field];
  return typeof value === 'string' && restriction.values.includes(value);
}
