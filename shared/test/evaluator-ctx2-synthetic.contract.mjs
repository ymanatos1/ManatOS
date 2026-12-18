/**
 * Stage D permanent CTX2 replay of the established independent evaluator oracles.
 * EXACTLY the same seeded scalar records, 39 formulas, 13x13 Enum values and
 * known-answer formulas are imported from the two original permanent tests'
 * shared pure fixture module; results are never derived from legacy evaluation.
 *
 * Every evaluation uses LIVE Ctx2Node children, not a legacy ContextTreeRuntime,
 * raw-object projection or stand-in resolver. This is a pure direct-evaluation
 * gate, not an assertion about future contextual functions or subscriptions.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2, ctx2EvalEnvironment } from '../dist/context2/index.js';
import { evaluateExpression, evaluateExpressionAsync } from '../dist/index.js';
import {
  syntheticScalarRows,
  enumCatalogueEntries,
  enumExpressions,
  enumStatusValues,
  enumCandidates,
} from './support/evaluator-oracle-fixtures.mjs';

const caller = { source: 'test', purpose: 'Stage D CTX2 synthetic known-answer regression' };
const options = { environment: ctx2EvalEnvironment };
const run = (root, scope, expression) =>
  evaluateExpression(expression, root, scope, caller, options);
const runAsync = (root, scope, expression) =>
  evaluateExpressionAsync(
    expression,
    {
      owner: 'ctx2-synthetic',
      root,
      scope,
      capabilities: [],
    },
    caller,
    options,
  );

function typedChild(owner, key, value, type = null) {
  return owner.addChild(key, value, type);
}

// Reuse one physical CTX2 tree across the synthetic stream. Changing field
// values through setValue() (not replacing nodes) also exercises live reads
// after prior formulas and ensures raw parent own values remain irrelevant.
test('Stage D CTX2: SAME 58,500 independently expected scalar/operator sync+async evaluations', async (t) => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const ownSnapshot = { a: -9999, b: 9999, flag: false };
  const scope = root.addChild('data').addChild('current', ownSnapshot);
  const nodes = new Map();
  const observed = [];
  const unsubscribe = ctx.subscribe((event) => observed.push(event));
  let checks = 0;
  let rows = 0;
  try {
    for (const { i, record, cases } of syntheticScalarRows()) {
      for (const [key, value] of Object.entries(record)) {
        if (nodes.has(key)) nodes.get(key).setValue(value);
        else nodes.set(key, typedChild(scope, key, value));
      }
      const revision = ctx.getRevision();
      const events = observed.length;
      assert.equal(cases.length, 39, `row ${i}: expected the original 39 expressions`);
      for (const [source, expected] of cases) {
        assert.deepStrictEqual(run(root, scope, source), expected, `CTX2 sync row=${i}: ${source}`);
        checks++;
        assert.deepStrictEqual(
          await runAsync(root, scope, source),
          expected,
          `CTX2 async row=${i}: ${source}`,
        );
        checks++;
      }
      assert.equal(ctx.getRevision(), revision, `row ${i}: evaluator wrote CTX2`);
      assert.equal(observed.length, events, `row ${i}: evaluator published a CTX2 event`);
      assert.strictEqual(
        scope.getValue(),
        ownSnapshot,
        'raw own value must not be replaced or traversed',
      );
      rows++;
    }
  } finally {
    unsubscribe();
  }
  assert.equal(rows, 750);
  assert.equal(checks, 750 * 39 * 2, 'entire original scalar oracle replayed on real CTX2');
  assert.deepStrictEqual(ownSnapshot, { a: -9999, b: 9999, flag: false });
  t.diagnostic(
    `${checks} independent CTX2 scalar results; ${rows} live-node records; no evaluator CTX2 writes`,
  );
});

// One live structural Enum catalogue with typed status Field and untyped
// candidate. No legacy `root.enums` or copied comparison algorithm exists.
test('Stage D CTX2: SAME 3,549 live Enum oracle checks, sync+async and no CTX2 writes', async (t) => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const values = root.addChild('runtime').addChild('enums').addChild('Status').addChild('values');
  for (const [key, name, code] of enumCatalogueEntries) {
    const entry = values.addChild(key);
    typedChild(entry, 'name', name);
    typedChild(entry, 'value', code);
  }
  const scope = root.addChild('data').addChild('scope', { status: 'obsolete', other: -1 });
  const field = typedChild(scope, 'status', null, 'enum.Status');
  const candidate = typedChild(scope, 'other', null);
  const observed = [];
  const unsubscribe = ctx.subscribe((event) => observed.push(event));
  let checks = 0;
  let pairs = 0;
  try {
    for (const status of enumStatusValues)
      for (const other of enumCandidates) {
        field.setValue(status);
        candidate.setValue(other);
        const revision = ctx.getRevision();
        const events = observed.length;
        for (const [source, oracle] of enumExpressions) {
          const expected = oracle(status, other);
          assert.strictEqual(
            run(root, scope, source),
            expected,
            `CTX2 sync ${source}: status=${String(status)} other=${String(other)}`,
          );
          checks++;
          assert.strictEqual(
            await runAsync(root, scope, source),
            expected,
            `CTX2 async ${source}: status=${String(status)} other=${String(other)}`,
          );
          checks++;
        }
        assert.equal(ctx.getRevision(), revision, 'Enum comparison must not write CTX2');
        assert.equal(observed.length, events, 'Enum comparison must not emit CTX2 events');
        assert.equal(field.getType(), 'enum.Status', 'declared Type must remain unchanged');
        checks++; // The original oracle counts ONE no-write check per value/candidate pair.
        pairs++;
      }
  } finally {
    unsubscribe();
  }
  assert.equal(pairs, 13 * 13);
  assert.equal(checks, 13 * 13 * (10 * 2 + 1), 'entire original Enum oracle replayed on CTX2');
  assert.deepStrictEqual(scope.getValue(), { status: 'obsolete', other: -1 });
  assert.equal(
    values.getChildren().length,
    enumCatalogueEntries.length,
    'evaluation must not modify Enum catalogue structure',
  );
  t.diagnostic(`${checks} independent CTX2 Enum/no-write checks, ${pairs} live-node pairs`);
});

test('Stage D CTX2: live nested/lexical/path/nullish and error contracts both drivers', async () => {
  const ctx = new Ctx2();
  const root = ctx.getRoot();
  const ancestor = root.addChild('outer');
  typedChild(ancestor, 'a', 7);
  const scope = ancestor.addChild('nested');
  typedChild(scope, 'a', 11);
  const items = root.addChild('items');
  typedChild(items.addChild(0), 'code', 'A');
  typedChild(items.addChild(1), 'code', 'B');
  typedChild(scope, 'blank', undefined);
  typedChild(root, 'a', 2);
  for (const [source, expected] of [
    ['a', 11],
    ['$.a', 2],
    ['ctx.a', 2],
    ['outer.a', 7],
    ['$outer.a', 7],
    ['items[0].code', 'A'],
    ['items[1].code', 'B'],
    ['blank ?? a', 11],
    ['true || missing', true],
  ]) {
    assert.deepStrictEqual(run(root, scope, source), expected, `sync ${source}`);
    assert.deepStrictEqual(await runAsync(root, scope, source), expected, `async ${source}`);
  }
  assert.throws(() => run(root, scope, 'missing + 1'), /Expression variable not found: missing/);
  await assert.rejects(
    runAsync(root, scope, 'missing + 1'),
    /Expression variable not found: missing/,
  );
});
