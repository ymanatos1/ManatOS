/** Focused defensive contracts for CTX2 population and calculated-output failures. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2 } from '../dist/context2/ctx2.js';
import {
  observeCtx2DerivedNode,
  observeCtx2AsyncDerivedNode,
} from '../dist/context2/ctx2-propagation.js';

const rowsFixture = () => {
  const ctx = new Ctx2();
  const rows = ctx.getRoot().addChild('rows');
  rows.populate(
    [
      { Id: 'A', Name: 'old' },
      { Id: 'B', Name: 'second' },
    ],
    false,
    undefined,
    'Id',
  );
  return { ctx, rows };
};
const derivedFixture = () => {
  const ctx = new Ctx2();
  const source = ctx.getRoot().addChild('source', 0);
  const output = ctx.getRoot().addChild('output', 0);
  return { ctx, source, output };
};
const flush = () => new Promise((resolve) => setImmediate(resolve));

test('invalid named population and throwing source getters reject before any mutation', () => {
  const { ctx, rows } = rowsFixture();
  const previousA = rows.getChild('A');
  const previousB = rows.getChild('B');
  const startRevision = ctx.getRevision();
  let events = 0;
  const off = ctx.subscribe(() => events++);
  assert.throws(() => rows.populate([{ Id: 'A' }, { Id: 'A' }]), /duplicate/i);
  const bad = [
    { Id: 'A', Name: 'next' },
    {
      Id: 'B',
      get Name() {
        throw Error('source getter failed');
      },
    },
  ];
  assert.throws(() => rows.populate(bad), /source getter failed/);
  assert.equal(ctx.getRevision(), startRevision);
  assert.equal(events, 0);
  assert.strictEqual(rows.getChild('A'), previousA);
  assert.strictEqual(rows.getChild('B'), previousB);
  assert.equal(previousA.getChild('Name').getValue(), 'old');
  off();
});

test('reentrant named replacement cannot revive detached rows after outer population fails', () => {
  const { rows } = rowsFixture();
  const rowA = rows.getChild('A');
  const off = rowA.getChild('Name').subscribe('change', () => {
    rows.populate([{ Code: 'X', Name: 'new' }], true, undefined, 'Code');
  });
  assert.throws(
    () =>
      rows.populate([
        { Id: 'A', Name: 'outer' },
        { Id: 'B', Name: 'outerB' },
      ]),
    /deleted|addressing changed|named subtree/i,
  );
  assert.equal(rowA.getParent(), null);
  assert.deepEqual(
    rows.getChildren().map((node) => node.getName()),
    ['X'],
  );
  assert.equal(rows.getChild('X').getChild('Name').getValue(), 'new');
  assert.equal(rows.getChild('A'), null);
  off();
});

test('sync calculated error remains observable when onError itself throws; later recalculation recovers', () => {
  const { ctx, source, output } = derivedFixture();
  let calls = 0;
  const seen = [];
  const binding = observeCtx2DerivedNode(
    ctx,
    output,
    'source',
    () => {
      if (++calls === 1) throw Error('original sync failure');
      output.setValue(source.getValue() + 10);
    },
    {
      onError: (error) => {
        seen.push(error.message);
        throw Error('error handler failed');
      },
    },
  );
  source.setValue(1);
  assert.deepEqual(seen, ['original sync failure']);
  assert.match(String(binding.getLastError()), /original sync failure/);
  assert.equal(output.getValue(), 0);
  source.setValue(2);
  assert.equal(output.getValue(), 12);
  assert.equal(binding.getLastError(), null);
  binding.dispose();
});

test('async calculated synchronous evaluation failure is isolated and a later update still publishes', async () => {
  const { ctx, source, output } = derivedFixture();
  let calls = 0;
  const errors = [];
  const binding = observeCtx2AsyncDerivedNode(
    ctx,
    output,
    'source',
    () => {
      if (++calls === 1) throw Error('original async-evaluation failure');
      return Promise.resolve(source.getValue() + 100);
    },
    {
      onError: (error) => {
        errors.push(error.message);
        throw Error('handler failure');
      },
    },
  );
  source.setValue(1);
  assert.equal(binding.isPending(), false);
  assert.match(String(binding.getLastError()), /original async-evaluation failure/);
  source.setValue(2);
  await flush();
  assert.equal(output.getValue(), 102);
  assert.equal(binding.getLastError(), null);
  assert.deepEqual(errors, ['original async-evaluation failure']);
  binding.dispose();
});

test('failed async binding setup removes its output identity subscription', () => {
  const { ctx, output } = derivedFixture();
  const other = new Ctx2();
  const foreignScope = other.getRoot().addChild('foreign');
  const before = ctx.subscriptionInfo(output.getPath()).length;
  assert.throws(
    () => observeCtx2AsyncDerivedNode(ctx, output, 'source', () => 1, { scope: foreignScope }),
    /scope|root|foreign|owner|CTX2/i,
  );
  assert.equal(ctx.subscriptionInfo(output.getPath()).length, before);
});
