/** Generic self-output cycle suppression and Concatenate metadata-language contract. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Ctx2,
  ctx2EvalEnvironment,
  observeCtx2DerivedNode,
  observeCtx2AsyncDerivedNode,
} from '../dist/context2/index.js';
import {
  compileExpression,
  evaluateCompiledExpression,
  evaluateCompiledExpressionAsync,
  evaluateExpression,
  evaluateExpressionAsync,
  recordEvalEnvironment,
  expressionFunctions,
} from '../dist/index.js';

const caller = {
  source: 'test',
  purpose: 'self-reference and concatenate behavioral preservation',
};
const fixture = () => {
  const ctx = new Ctx2(),
    root = ctx.getRoot(),
    scope = root.addChild('record');
  return { ctx, root, scope };
};
const tick = () => new Promise((resolve) => setImmediate(resolve));
const evaluate = (compiled, root, scope) =>
  evaluateCompiledExpression(compiled, root, scope, caller, { environment: ctx2EvalEnvironment });
const evalAsync = (compiled, root, scope) =>
  evaluateCompiledExpressionAsync(
    compiled,
    { owner: 'self-test', root, scope, capabilities: [] },
    caller,
    { environment: ctx2EvalEnvironment },
  );

// These fail against the untouched baseline despite correct value publication:
// a self-reference sees the calculation's own output event as a false cycle.
test('sync Step10: self-reference inside function arguments is a skipped A -> A, not an error', () => {
  const t = fixture(),
    First = t.scope.addChild('First', 'x'),
    Name = t.scope.addChild('Name', 'old');
  const compiled = compileExpression('First == null ? Name : Capitalize(Name)');
  let evaluations = 0;
  const errors = [];
  const binding = observeCtx2DerivedNode(
    t.ctx,
    Name,
    compiled,
    () => {
      evaluations++;
      Name.setValue(evaluate(compiled, t.root, t.scope));
    },
    { scope: t.scope, onError: (error) => errors.push(String(error)) },
  );
  assert.deepEqual(binding.getPlan().dependencies, [First.getPath(), Name.getPath()]);
  First.setValue(null);
  First.setValue('new');
  assert.equal(Name.getValue(), 'Old');
  assert.equal(evaluations, 2);
  assert.deepEqual(errors, []);
  assert.equal(binding.getLastError(), null);
  binding.dispose();
});

test('async Step10: own publication is skipped without incrementing generation or poisoning status', async () => {
  const t = fixture(),
    First = t.scope.addChild('First', 'x'),
    Name = t.scope.addChild('Name', 'old');
  const compiled = compileExpression('First == null ? Name : Capitalize(Name)');
  let evaluations = 0;
  const errors = [];
  const binding = observeCtx2AsyncDerivedNode(
    t.ctx,
    Name,
    compiled,
    async () => {
      evaluations++;
      return evalAsync(compiled, t.root, t.scope);
    },
    { scope: t.scope, onError: (error) => errors.push(String(error)) },
  );
  assert.deepEqual(binding.getPlan().dependencies, [First.getPath(), Name.getPath()]);
  First.setValue('NEW');
  await tick();
  await tick();
  assert.equal(Name.getValue(), 'Old');
  assert.equal(evaluations, 1);
  assert.equal(binding.isPending(), false);
  assert.equal(binding.getLastError(), null);
  assert.deepEqual(errors, []);
  binding.dispose();
});

test('direct self A -> A independent edit causes no further calculation', () => {
  const t = fixture(),
    Name = t.scope.addChild('Name', 'before');
  let evaluations = 0;
  const binding = observeCtx2DerivedNode(
    t.ctx,
    Name,
    'Capitalize(Name)',
    () => {
      evaluations++;
      Name.setValue('bad');
    },
    { scope: t.scope },
  );
  Name.setValue('direct');
  assert.equal(Name.getValue(), 'direct');
  assert.equal(evaluations, 0);
  assert.equal(binding.getLastError(), null);
  binding.dispose();
});

test('Concatenate is a pure function with explicit empty/null and separator semantics', async () => {
  const context = { a: 'Ada', b: 'Lovelace', blank: '', nil: null };
  const opts = { environment: recordEvalEnvironment };
  const sync = (expr) => evaluateExpression(expr, context, context, caller, opts);
  const asyncEval = (expr) =>
    evaluateExpressionAsync(
      expr,
      { owner: 'concatenate-contract', root: context, scope: context, capabilities: [] },
      caller,
      opts,
    );
  for (const [expression, expected] of [
    ["Concatenate([a, b], ' ')", 'Ada Lovelace'],
    ["Concatenate([a, null], ' ')", 'Ada'],
    ["Concatenate([blank, b], ' ')", 'Lovelace'],
    ["Concatenate([blank, null], ' ')", ''],
    ["Concatenate(['  ', b], '-')", '  -Lovelace'],
    ["Concatenate(['Αθήνα', 'Ελλάδα'], ' / ')", 'Αθήνα / Ελλάδα'],
    ["Concatenate(['A', 'B', 'C'], '-')", 'A-B-C'],
  ]) {
    assert.equal(sync(expression), expected, expression);
    assert.equal(await asyncEval(expression), expected, expression + ' async');
  }
  assert.equal(expressionFunctions.Concatenate.capability, 'pure');
  for (const expression of [
    "Concatenate('A','-')",
    "Concatenate(['A', 5],'-')",
    "Concatenate([true, 'B'],'-')",
    "Concatenate(['A'], 3)",
    "Concatenate(['A'])",
  ]) {
    assert.throws(() => sync(expression), /Concatenate|argument/i, expression);
    await assert.rejects(asyncEval(expression), /Concatenate|argument/i, expression + ' async');
  }
});

test('CTX2 array function arguments track own-field and source dependencies exactly', () => {
  const t = fixture(),
    First = t.scope.addChild('First', 'A'),
    Name = t.scope.addChild('Name', 'Prior');
  const compiled = compileExpression("Concatenate([First, Name], ' ')");
  let evaluations = 0;
  const errors = [];
  const binding = observeCtx2DerivedNode(
    t.ctx,
    Name,
    compiled,
    () => {
      evaluations++;
      Name.setValue(evaluate(compiled, t.root, t.scope));
    },
    { scope: t.scope, onError: (e) => errors.push(String(e)) },
  );
  assert.deepEqual(binding.getPlan().dependencies, [First.getPath(), Name.getPath()]);
  First.setValue('B');
  assert.equal(Name.getValue(), 'B Prior');
  assert.equal(evaluations, 1);
  assert.deepEqual(errors, []);
  assert.equal(binding.getLastError(), null);
  binding.dispose();
});

test('Principal expression replacement preserves original Person/Company values across nullable inputs', async () => {
  const old =
    "principalType === 'Person' ? (firstName != null && firstName !== '' ? (lastName != null && lastName !== '' ? firstName + ' ' + lastName : firstName) : lastName != null && lastName !== '' ? lastName : '') : name";
  const current = "principalType === 'Person' ? Concatenate([firstName, lastName], ' ') : name";
  const combos = [
    ['Ada', 'Lovelace'],
    ['Ada', ''],
    ['', 'Lovelace'],
    ['', ''],
    [null, 'Lovelace'],
    ['Ada', null],
    [null, null],
    ['  ', 'Brown'],
    ['Α', 'Β'],
  ];
  for (const principalType of ['Person', 'Company', 'Organization'])
    for (const [firstName, lastName] of combos) {
      const values = { principalType, firstName, lastName, name: 'Existing Name' };
      const baseline = evaluateExpression(old, values, values, caller, {
        environment: recordEvalEnvironment,
      });
      const latest = evaluateExpression(current, values, values, caller, {
        environment: recordEvalEnvironment,
      });
      assert.equal(latest, baseline, JSON.stringify(values));
      assert.equal(
        await evaluateExpressionAsync(
          current,
          { owner: 'comparison', root: values, scope: values, capabilities: [] },
          caller,
          { environment: recordEvalEnvironment },
        ),
        baseline,
        'async record ' + JSON.stringify(values),
      );
      const t = fixture();
      for (const [key, value] of Object.entries(values)) t.scope.addChild(key, value);
      assert.equal(
        evaluate(compileExpression(current), t.root, t.scope),
        baseline,
        'native ' + JSON.stringify(values),
      );
    }
  // Historical EJS0-facing evaluator facade still sees the new pure function.
  const scalar = { firstName: 'A', lastName: 'B' };
  assert.equal(
    evaluateExpression("Concatenate([firstName,lastName], ' ')", scalar, scalar, caller),
    'A B',
  );
  // Conditional laziness: invalid Person argument is ignored for Company mode.
  const company = { principalType: 'Company', firstName: 123, lastName: 'B', name: 'Existing' };
  assert.equal(
    evaluateExpression(current, company, company, caller, { environment: recordEvalEnvironment }),
    'Existing',
  );
});

test('async CTX2 self-reference inside Concatenate array arguments uses the same cycle rule', async () => {
  const t = fixture(),
    First = t.scope.addChild('First', 'A'),
    Name = t.scope.addChild('Name', 'Prior');
  const compiled = compileExpression("Concatenate([First, Name], ' ')");
  const errors = [];
  let evaluations = 0;
  const binding = observeCtx2AsyncDerivedNode(
    t.ctx,
    Name,
    compiled,
    async () => {
      evaluations++;
      return evalAsync(compiled, t.root, t.scope);
    },
    { scope: t.scope, onError: (error) => errors.push(String(error)) },
  );
  assert.deepEqual(binding.getPlan().dependencies, [First.getPath(), Name.getPath()]);
  First.setValue('B');
  await tick();
  await tick();
  assert.equal(Name.getValue(), 'B Prior');
  assert.equal(evaluations, 1);
  assert.equal(binding.isPending(), false);
  assert.equal(binding.getLastError(), null);
  assert.deepEqual(errors, []);
  binding.dispose();
});

test('ordinary causal writes back to a prior B are already suppressed by the CTX2 core', () => {
  const t = fixture(),
    A = t.scope.addChild('A', 0),
    B = t.scope.addChild('B', 0),
    C = t.scope.addChild('C', 0);
  const errors = [];
  let evaluations = 0;
  const binding = observeCtx2DerivedNode(
    t.ctx,
    B,
    'B',
    () => {
      evaluations++;
    },
    { scope: t.scope, onError: (e) => errors.push(String(e)) },
  );
  const revision = t.ctx.getRevision();
  t.ctx.withCausalContext(
    {
      originPath: A.getPath(),
      originRevision: revision,
      calculationLineage: [B.getPath(), C.getPath()],
    },
    () => B.setValue(7),
  );
  assert.equal(B.getValue(), 0, 'Ctx2Node rejects B -> C -> B before publishing');
  assert.equal(t.ctx.getRevision(), revision);
  assert.equal(evaluations, 0);
  assert.deepEqual(errors, []);
  binding.dispose();
});

test('a self-reading B with dependent C does not re-enter B or corrupt its value', () => {
  const t = fixture(),
    A = t.scope.addChild('A', 0),
    B = t.scope.addChild('B', 0),
    C = t.scope.addChild('C', 0);
  let bRuns = 0,
    cRuns = 0;
  const errors = [];
  const b = observeCtx2DerivedNode(
    t.ctx,
    B,
    'A + B + C',
    () => {
      bRuns++;
      B.setValue(A.getValue() + B.getValue() + C.getValue() + 1);
    },
    { scope: t.scope, onError: (e) => errors.push(String(e)) },
  );
  const c = observeCtx2DerivedNode(
    t.ctx,
    C,
    'B',
    () => {
      cRuns++;
      C.setValue(B.getValue() + 1);
    },
    { scope: t.scope },
  );
  A.setValue(3);
  assert.equal(bRuns, 1);
  assert.equal(cRuns, 1);
  assert.equal(B.getValue(), 4);
  assert.equal(C.getValue(), 5);
  assert.deepEqual(errors, [], 'self-publication is not an error or a retry');
  assert.equal(b.getLastError(), null);
  b.dispose();
  c.dispose();
});
