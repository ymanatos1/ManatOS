/** Real CTX2 Entry: original Principal input policy and user-visible calculation status. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';
import { deriveEntryFieldState } from '../../dist/components/entry/EntryEditState.js';
import { allSysBOMetadata, compileExpression, expressionVariables } from '@manatos/shared/modern';
const ID = '123e4567-e89b-42d3-a456-426614174000';
const tick = () => new Promise((resolve) => setImmediate(resolve));
const source = () => ({
  id: ID,
  name: 'Root Person',
  firstName: 'Root',
  lastName: 'Person',
  principalType: 'Person',
  parentId: null,
  rootId: null,
  __surfaceCapabilities: { update: true },
});
const port = (row) => ({
  async request(q) {
    if (q.kind === 'sysbo.entry') return row;
    if (q.kind === 'sysbo.expression-function') return { value: null };
    if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
    throw Error('Unexpected ' + q.kind);
  },
});
const mount = async (row) => {
  const root = new Ctx2UiRoot({
    clientKind: 'selfref-audit',
    clientVersion: '1',
    runtimeMode: 'test',
  });
  const page = new Ctx2UiEntryPageRuntime(root, 'sys-principals', undefined, {
    invocation: { purpose: 'edit', recordId: ID },
    resourcePort: port(row),
  });
  for (
    let i = 0;
    i < 80 &&
    (page.content.level.state.entry.loading || page.content.level.state.entry.calcsPending);
    i++
  )
    await tick();
  assert.equal(page.content.level.state.entry.loading, false);
  return {
    root,
    page,
    close: () => {
      page.dispose();
      root.dispose();
    },
  };
};
const status = (page) => {
  const entry = page.content.level.state.entry;
  assert.equal(entry.error, null, 'normal self-return cannot mark Entry error');
  assert.equal(entry.blocked, false, 'normal self-return cannot block Entry');
  assert.equal(entry.calcsPending, false, 'calculation must settle');
};

test('Principal name uses generic Concatenate and tracks argument dependencies, not literal-expression exception', () => {
  const definition = allSysBOMetadata['sys-principals'].fieldDefinition.name;
  assert.equal(
    definition.calculation.expression,
    "principalType === 'Person' ? Concatenate([firstName, lastName], ' ') : name",
  );
  const compiled = compileExpression(definition.calculation.expression);
  assert.deepEqual(
    expressionVariables(compiled)
      .map((v) => v.path)
      .sort(),
    ['firstName', 'lastName', 'name', 'principalType'],
  );
});

test('Person edit recalculates name without a false Entry error; Company self-fallback remains stable', async () => {
  const r = source();
  const old = deriveEntryFieldState('sys-principals', r, r, 'edit', { read: true, update: true });
  const mounted = await mount(r);
  const { page } = mounted;
  try {
    status(page);
    assert.equal(page.content.level.state.fields.firstName.editable, old.fields.firstName.editable);
    const name = page.records.field('current', 'name'),
      original = page.records.field('original', 'name');
    const events = [];
    const stop = name.subscribe('change', () => events.push(name.getValue()));
    await page.content.setField('firstName', 'New');
    await tick();
    status(page);
    assert.equal(name.getValue(), 'New Person');
    assert.equal(original.getValue(), 'Root Person');
    assert.deepEqual(events, ['New Person'], 'one output event; never self-repeat');
    await page.content.setField('principalType', 'Company');
    await tick();
    status(page);
    await page.content.setField('firstName', 'Other');
    await tick();
    status(page);
    assert.equal(name.getValue(), 'New Person');
    await page.content.setField('principalType', 'Person');
    await tick();
    status(page);
    assert.equal(name.getValue(), 'Other Person');
    assert.deepEqual(events, ['New Person', 'Other Person']);
    stop();
  } finally {
    mounted.close();
  }
});

test('Principal Concatenate ignores empty and null names without creating duplicate spaces', async () => {
  const mounted = await mount({ ...source(), name: 'Initial', lastName: '' });
  const { page } = mounted;
  try {
    await page.content.setField('firstName', 'A');
    await tick();
    status(page);
    assert.equal(page.records.field('current', 'name').getValue(), 'A');
    await page.content.setField('lastName', 'B');
    await tick();
    status(page);
    assert.equal(page.records.field('current', 'name').getValue(), 'A B');
  } finally {
    mounted.close();
  }
});
