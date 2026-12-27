import { describe, expect, it } from 'vitest';
import { allManatOSObjectMetadata, resolveMetadataText } from '@manatos/shared/modern';
import { Ctx2UiRoot } from '../src/runtime/ctx2-ui-root.js';
import { createUiFieldBehavior, uiFieldBehavior } from '../src/components/fields/registry.js';
import {
  deriveEntryFieldState,
  entryAvailableOptions,
} from '../src/components/entry/EntryEditState.js';
import { uiListFilterFields } from '../src/components/list/ListMetadata.js';

/** Acceptance: adding a Field requires only a registered component, not a host type switch. */
describe('registered Field policy contract', () => {
  it('every installed behavior implements editing, validation and filter capabilities', () => {
    const usedTypes = new Set(
      Object.values(allManatOSObjectMetadata).flatMap((entity) =>
        Object.values(entity.fieldDefinition)
          .filter((field) => !field.sensitive)
          .map((field) => field.type),
      ),
    );
    expect(usedTypes.size).toBeGreaterThan(0);
    for (const type of usedTypes) expect(uiFieldBehavior.has(type), type).toBe(true);
    for (const [type, constructor] of uiFieldBehavior) {
      const instance = new constructor();
      expect(instance.type).toBe(type);
      expect(typeof instance.editable).toBe('boolean');
      expect(typeof instance.validate).toBe('function');
      expect(typeof instance.filterOptions).toBe('function');
    }
  });

  it('an Entry delegates editing policy and validation to its Field', () => {
    const original = { name: 'Tester', email: 'a@b.com', enabled: true, role: 'User' };
    const options = entryAvailableOptions('sys-users', 'EN');
    const state = deriveEntryFieldState(
      'sys-users',
      original,
      { ...original, email: '' },
      'edit',
      { update: true },
      options,
    );
    expect(createUiFieldBehavior('sys-users', 'email').editable).toBe(true);
    expect(state.fields.email).toMatchObject({
      editable: true,
      valid: false,
      issues: ['Required value'],
    });
    expect(
      createUiFieldBehavior('sys-users', 'role').validate('Unknown', false, options.role ?? []),
    ).toContain('Invalid option');
  });

  it('List options originate from the same per-type policies, including translations', () => {
    const root = new Ctx2UiRoot({
      clientKind: 'filter-policy-test',
      clientVersion: '1',
      runtimeMode: 'test',
    });
    try {
      const fields = ['role', 'enabled'];
      const runtime = {
        entityMetadata: (key: string) => root.entityMetadata(key),
        entityUIMetadata: (key: string) => {
          const ui = root.entityUIMetadata(key)!;
          return {
            ...ui,
            superFilters: [],
            list: {
              common: { ...ui.list.common, filterFields: fields },
              views: { main: { label: 'Fixture' } },
            },
          };
        },
        enumItems: (key: string) => root.enumItems(key),
      };
      for (const language of ['EN', 'EL'] as const) {
        const options = uiListFilterFields('sys-users', language, 'main', runtime);
        expect(options.map((item) => item.field)).toEqual(fields);
        for (const field of fields) {
          expect(options.find((item) => item.field === field)?.options).toEqual(
            createUiFieldBehavior('sys-users', field, runtime).filterOptions(language),
          );
        }
        expect(
          createUiFieldBehavior('sys-users', 'enabled', runtime).filterOptions(language),
        ).toEqual([
          { value: 'true', label: resolveMetadataText('@CM.Yes', language) },
          { value: 'false', label: resolveMetadataText('@CM.No', language) },
        ]);
      }
    } finally {
      root.dispose();
    }
  });
});
