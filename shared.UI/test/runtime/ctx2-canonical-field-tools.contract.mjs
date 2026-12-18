import test from 'node:test';
import assert from 'node:assert/strict';
import { createUiFieldBehavior } from '../../dist/components/fields/registry.js';
import {
  uiEntryFieldPresentation,
  uiEntryFieldTools,
} from '../../dist/components/entry/EntryMetadata.js';

const guid = '11111111-1111-4111-8111-111111111111';

test('GUID Copy is a canonical Field tool, including read-only presentation', () => {
  const behavior = createUiFieldBehavior('sys-licenses', 'id');
  assert.ok(behavior.control.tools.includes('copy'));
  assert.equal(behavior.copyText(guid, 'EN'), guid);
  const model = uiEntryFieldPresentation('sys-licenses', 'id', guid, 'EN');
  assert.ok(model);
  assert.deepEqual(
    uiEntryFieldTools({ ...model, readOnly: true })
      .filter((action) => action.enabled)
      .map((action) => action.id),
    ['copy'],
  );
});

test('Email and Telephone have no manual trim tool', () => {
  for (const [entity, field, expectedType] of [
    ['sys-users', 'email', 'email'],
    ['sys-users', 'telephoneNumber', 'telephone'],
  ]) {
    const behavior = createUiFieldBehavior(entity, field);
    assert.equal(behavior.type, expectedType);
    assert.equal(behavior.control.tools.includes('trim'), false);
  }
});
