import test from 'node:test';
import assert from 'node:assert/strict';
import { compileExpression } from '../dist/expressions/parser.js';
import { expressionVariables } from '../dist/expressions/variable-analysis.js';

const variablePaths = (expression) =>
  expressionVariables(compileExpression(expression)).map((v) => v.path);

test('Step9 shared AST traversal: variable paths and nested dynamic selectors', () => {
  assert.deepEqual(variablePaths('$.rows.(#data.selectedId).Amount + #data.Tax'), [
    '$.rows.(#data.selectedId).Amount',
    '#data.selectedId',
    '#data.Tax',
  ]);
});

test('Step9 shared AST traversal: conditional, arrays, unary/group and function arguments', () => {
  assert.deepEqual(variablePaths('(#state.flag ? [#data.A, #data.B] : -#data.C)'), [
    '#state.flag',
    '#data.A',
    '#data.B',
    '#data.C',
  ]);
});

test('Step9 shared AST traversal: function metadata discovery, including nested selector functions', () => {
  const names = [];
  const result = expressionVariables(
    compileExpression('CurrentUiLevel() == #data.current + $.rows.(CurrentUiLevel()).Amount'),
    (n) => names.push(n),
  );
  assert.deepEqual(
    result.map((v) => v.path),
    ['#data.current', '$.rows.(CurrentUiLevel()).Amount'],
  );
  assert.deepEqual(names, ['CurrentUiLevel', 'CurrentUiLevel']);
});

test('Step9 shared AST traversal: quoted keys remain untouched and traversal has no mutation', () => {
  const compiled = compileExpression('$.rows["0"].Amount + $.rows[0].Amount');
  const before = JSON.stringify(compiled.ast);
  assert.deepEqual(
    expressionVariables(compiled).map((v) => v.members),
    [
      ['$', 'rows', '0', 'Amount'],
      ['$', 'rows', 0, 'Amount'],
    ],
  );
  assert.equal(JSON.stringify(compiled.ast), before);
});
