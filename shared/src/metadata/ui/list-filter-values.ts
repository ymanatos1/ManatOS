import type { FavoredListFilterPreset } from '../../domain/favored-lists.js';
import { isCanonicalGuidFieldValue } from '../field-normalization.js';
import type { SysBOEnumItemMetadata, SysBOFieldMetadata } from '../bo/types.js';
import type { SysBOUIMetadata } from './types.js';

type FilterChoice = { readonly value: string | number | boolean };

export function listFilterValueAllowed(
  field: { type: string; maxLength?: number; options: readonly FilterChoice[] } | undefined,
  value: unknown,
): value is string {
  if (!field || typeof value !== 'string' || value.length > (field.maxLength ?? 512)) return false;
  if (value === '') return true;
  if (field.type === 'reference') return isCanonicalGuidFieldValue(value);
  if (field.type === 'enum' || (field.type === 'string' && field.options.length))
    return field.options.some((option) => String(option.value) === value);
  return true;
}

/** Applicable entity groups, independent of host presentation and invocation locks. */
export function listEnumSuperFilterGroups(
  fields: Readonly<Record<string, SysBOFieldMetadata | undefined>>,
  declarations: SysBOUIMetadata['superFilters'],
  enumItems: (key: string) => readonly SysBOEnumItemMetadata[],
) {
  const seen = new Set<string>();
  return (declarations ?? []).flatMap((declaration) => {
    const key = typeof declaration === 'string' ? declaration : declaration.field;
    if (key === 'platform' || key === 'platformId' || seen.has(key)) return [];
    seen.add(key);
    const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
    if (
      field?.type !== 'enum' ||
      field.sensitive ||
      field.persistent === false ||
      field.inverseRelationship ||
      !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)
    )
      return [];
    const options = field.enum ? enumItems(field.enum) : (field.enumItems ?? []);
    return options.length
      ? [
          {
            id: key,
            field: key,
            options,
            ...(typeof declaration === 'string' ? {} : { activeWhen: declaration.activeWhen }),
          },
        ]
      : [];
  });
}

/** Validate saved choices before applying caller-specific locks or making a query. */
export function listSuperFilterSelectionsIssue(
  groups: readonly { readonly id: string; readonly options: readonly FilterChoice[] }[],
  selections: unknown,
): 'group' | 'option' | undefined {
  if (!Array.isArray(selections)) return 'group';
  const seen = new Set<string>();
  for (const item of selections as FavoredListFilterPreset['superFilters']) {
    if (!item || typeof item.id !== 'string' || seen.has(item.id)) return 'group';
    const group = groups.find(({ id }) => id === item.id);
    if (!group) return 'group';
    seen.add(item.id);
    const selected = item.selected;
    if (
      !Array.isArray(selected) ||
      new Set(selected).size !== selected.length ||
      selected.some(
        (value: unknown) => !group.options.some((option) => Object.is(option.value, value)),
      )
    )
      return 'option';
  }
  return undefined;
}
