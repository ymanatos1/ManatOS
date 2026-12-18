import { describe, expect, it } from 'vitest';

import { EnumFieldBehavior } from '../src/components/fields/types/EnumFieldBehavior.js';
import type { UiFieldMetadataContext } from '../src/components/fields/field-types.js';

function createBehavior() {
  const behavior = new EnumFieldBehavior();
  // Entirely synthetic metadata; neither a business entity nor UI fixtures are required.
  behavior.prepare({
    entityKey: 'Synthetic',
    fieldKey: 'status',
    entity: { primaryField: 'id' },
    field: {
      key: 'status',
      type: 'enum',
      enumItems: [
        { value: 1, label: 'Active' },
        { value: 2, label: 'Inactive' },
      ],
    },
    ui: null,
  } as unknown as UiFieldMetadataContext);
  return behavior;
}

describe('Enum control numeric member values', () => {
  it('decodes an HTML select key to the declared numeric Enum value', () => {
    const behavior = createBehavior();
    expect(behavior.filterOptions('EN').map((option) => option.value)).toEqual(['1', '2']);
    expect(behavior.decodeControl({ type: 'control-input', control: 'select', value: '1' })).toBe(
      1,
    );
    expect(behavior.decodeControl({ type: 'control-input', control: 'select', value: '2' })).toBe(
      2,
    );
    expect(behavior.decodeControl({ type: 'control-input', control: 'select', value: '3' })).toBe(
      undefined,
    );
    expect(behavior.decodeControl({ type: 'control-input', control: 'select', value: '' })).toBe(
      null,
    );
  });

  it('keeps an ordinary string-valued Enum member as a string', () => {
    const behavior = new EnumFieldBehavior();
    behavior.prepare({
      entityKey: 'Synthetic',
      fieldKey: 'status',
      entity: { primaryField: 'id' },
      field: { key: 'status', type: 'enum', enumItems: [{ value: 'Active' }] },
      ui: null,
    } as unknown as UiFieldMetadataContext);
    expect(
      behavior.decodeControl({ type: 'control-input', control: 'select', value: 'Active' }),
    ).toBe('Active');
  });
});
