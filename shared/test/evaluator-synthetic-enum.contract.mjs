/** Permanent independently expected live Enum oracle using the real legacy CTX environment. */
import test from 'node:test';
import {
  enumExpressions,
  enumStatusValues,
  enumCandidates,
  enumCatalogueEntries,
} from './support/evaluator-oracle-fixtures.mjs';
import assert from 'node:assert/strict';
import { ContextTreeRuntime, compileExpression } from '../dist/index.js';

const caller = { source: 'test', purpose: 'permanent synthetic Enum oracle' };
const compiledExpressions = enumExpressions.map(([source, oracle]) => [
  source,
  compileExpression(source),
  oracle,
]);

test('Evaluator Enum oracle: live Type, literal/name/code, operand order, IN, sync/async, no writes', async (t) => {
  let checks = 0;
  for (const status of enumStatusValues)
    for (const other of enumCandidates) {
      const root = {
        enums: {
          Status: {
            values: {
              ...Object.fromEntries(
                enumCatalogueEntries.map(([key, name, value]) => [key, { name, value }]),
              ),
            },
          },
        },
        data: { scope: { status, other } },
      };
      const ctx = new ContextTreeRuntime(root);
      ctx.registerDeclaredType('ctx.data.scope.status', 'enum.Status');
      const previousRevision = ctx.revision;
      const previousRoot = structuredClone(root);
      for (const [source, compiled, oracle] of compiledExpressions) {
        const expected = oracle(status, other);
        assert.strictEqual(
          ctx.evaluateCompiledExpression(compiled, root.data.scope, caller),
          expected,
          `sync ${source}: status=${String(status)} other=${String(other)}`,
        );
        checks++;
        const result = await ctx.evaluateCompiledExpressionAsync(
          compiled,
          {
            owner: 'permanent-enum',
            root,
            scope: root.data.scope,
            capabilities: [],
          },
          caller,
        );
        assert.strictEqual(
          result,
          expected,
          `async ${source}: status=${String(status)} other=${String(other)}`,
        );
        checks++;
      }
      assert.equal(ctx.revision, previousRevision, 'expression evaluation must not write CTX');
      assert.deepStrictEqual(
        root,
        previousRoot,
        'expression evaluation must not mutate backing Enum/data objects',
      );
      checks++;
    }
  t.diagnostic(`${checks} independently expected Enum evaluations / nonmutation checks`);
});
