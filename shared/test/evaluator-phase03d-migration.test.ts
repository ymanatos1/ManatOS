import { describe, expect, it } from 'vitest';
import {
  compileExpression,
  evaluateCompiledExpression,
  evaluateCompiledExpressionAsync,
  evaluateExpression,
  evaluateExpressionAsync,
  recordEvalEnvironment,
  type IEvalEnvironment,
  type EvalValueDescription,
} from '../src/index.js';

const caller = { source: 'test' as const, purpose: '03D R3 environment description migration' };
const execution = (root: unknown, scope: unknown) => ({
  owner: '03d-r3',
  root,
  scope,
  capabilities: [] as const,
});

async function both(
  expression: string,
  root: unknown,
  scope: unknown,
  environment: IEvalEnvironment,
  expected: unknown,
) {
  const options = { environment };
  expect(evaluateExpression(expression, root, scope, caller, options)).toEqual(expected);
  expect(
    await evaluateExpressionAsync(expression, execution(root, scope), caller, options),
  ).toEqual(expected);
}

function delegatedEnvironment(describeValue?: IEvalEnvironment['describeValue']): IEvalEnvironment {
  return {
    resolveVariable: (variable, root, scope, options) =>
      recordEvalEnvironment.resolveVariable(variable, root, scope, options),
    resolveVariableAsync: (variable, root, scope, options) =>
      recordEvalEnvironment.resolveVariableAsync(variable, root, scope, options),
    ...(describeValue ? { describeValue } : {}),
  };
}

describe('Phase 03D Round 3 — environment-driven value and path interpretation', () => {
  it('never reads a transparent Field value when a direct member exists', async () => {
    let getterReads = 0;
    const field = {
      direct: { ready: 17 },
      get value() {
        getterReads++;
        throw new Error('transparent getter unexpectedly read');
      },
    };
    const root = { field };
    await both('field.direct.ready', root, root, recordEvalEnvironment, 17);
    expect(getterReads).toBe(0);
  });

  it('reads a live transparent stored materialization only after direct-member miss', async () => {
    let materialized = { nested: 3 };
    let reads = 0;
    const field = {
      get value() {
        reads++;
        return materialized;
      },
    };
    const root = { field };
    await both('field.nested', root, root, recordEvalEnvironment, 3);
    expect(reads).toBe(2);
    materialized = { nested: 11 };
    await both('field.nested', root, root, recordEvalEnvironment, 11);
    expect(reads).toBe(4);
  });

  it('does not navigate through a calculated Field without an own materialized value', async () => {
    const root = { payload: { expression: '7' } };
    const options = { environment: recordEvalEnvironment };
    expect(() => evaluateExpression('payload.hidden', root, root, caller, options)).toThrow();
    await expect(
      evaluateExpressionAsync('payload.hidden', execution(root, root), caller, options),
    ).rejects.toThrow();
    await both('payload', root, root, recordEvalEnvironment, 7);
  });

  it('preserves calculated Field owner scope, not the Field object as scope', async () => {
    const root = { group: { seed: 9, calculated: { value: 3, expression: 'seed + 1' } } };
    await both('group.calculated', root, root, recordEvalEnvironment, 10);
    root.group.seed = 15;
    await both('group.calculated', root, root, recordEvalEnvironment, 16);
  });

  it('does not inherit Field interpretation when a custom environment delegates record resolution', async () => {
    const payload = { expression: '50', value: { nested: 'ORDINARY' } };
    const root = { payload };
    const env = delegatedEnvironment();
    await both('payload', root, root, env, payload);
    await both('payload.value.nested', root, root, env, 'ORDINARY');
    const options = { environment: env };
    expect(() => evaluateExpression('payload.nested', root, root, caller, options)).toThrow();
    await expect(
      evaluateExpressionAsync('payload.nested', execution(root, root), caller, options),
    ).rejects.toThrow();
  });

  it('allows explicit opt-in custom environments to share built-in interpretation', async () => {
    const payload = { expression: '6 * 7', value: { nested: 'VISIBLE' } };
    const root = { payload };
    const description = recordEvalEnvironment.describeValue;
    if (!description) throw new Error('Built-in description absent');
    const env = delegatedEnvironment(description);
    await both('payload', root, root, env, 42);
    await both('payload.nested', root, root, env, 'VISIBLE');
    await both('payload.expression', root, root, env, '6 * 7');
  });

  it('preserves this-bound custom environment description methods in final values and navigation', async () => {
    const field = Object.freeze({ payloadId: 19 });
    const root = { field };
    const environment: IEvalEnvironment & { token: object } = {
      token: field,
      resolveVariable: (variable, value, scope, options) =>
        recordEvalEnvironment.resolveVariable(variable, value, scope, options),
      resolveVariableAsync: (variable, value, scope, options) =>
        recordEvalEnvironment.resolveVariableAsync(variable, value, scope, options),
      describeValue(value) {
        if (value === this.token) return { kind: 'stored', readValue: () => 33 };
        return { kind: 'ordinary', value };
      },
    };
    await both('field', root, root, environment, 33);
    await both('field.payloadId', root, root, environment, 19);
  });

  it('passes the actual containing owner when transparent traversal needs environmental scope', async () => {
    const token = Object.freeze({ marker: 'token' });
    const group = { token };
    const root = { group };
    const environment = delegatedEnvironment((value, owner) => {
      if (value === token && owner === group) {
        return { kind: 'stored', readValue: () => ({ child: 'owned' }) };
      }
      return { kind: 'ordinary', value };
    });
    await both('group.token.child', root, root, environment, 'owned');
  });

  it('supports a custom semantic calculation even when the object has no Field shape', async () => {
    const token = Object.freeze({ tokenId: 99 });
    const root = { seed: 4, token };
    const env = delegatedEnvironment((value: unknown, owner: unknown): EvalValueDescription =>
      value === token
        ? {
            kind: 'calculated',
            identity: token,
            expression: 'seed + 3',
            scope: owner,
            hasMaterializedValue: false,
            fallback: () => null,
          }
        : { kind: 'ordinary', value },
    );
    await both('token', root, root, env, 7);
    await both('token.tokenId', root, root, env, 99);
  });

  it('keeps same-Field live fallback on cycles with reusable compiled ASTs', async () => {
    let anchor = 5;
    const a = {
      expression: 'b + 1',
      get value() {
        return anchor;
      },
    };
    const root = { fields: { a, b: { expression: 'a + 1', value: null } } };
    const compiled = compileExpression('a');
    const astBefore = JSON.stringify(compiled.ast);
    const options = { environment: recordEvalEnvironment };
    expect(evaluateCompiledExpression(compiled, root, root.fields, caller, options)).toBe(7);
    expect(
      await evaluateCompiledExpressionAsync(
        compiled,
        execution(root, root.fields),
        caller,
        options,
      ),
    ).toBe(7);
    anchor = 14;
    expect(evaluateCompiledExpression(compiled, root, root.fields, caller, options)).toBe(16);
    expect(
      await evaluateCompiledExpressionAsync(
        compiled,
        execution(root, root.fields),
        caller,
        options,
      ),
    ).toBe(16);
    expect(JSON.stringify(compiled.ast)).toBe(astBefore);
  });
});
