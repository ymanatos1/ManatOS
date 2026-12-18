import { describe, expect, it } from 'vitest';

import {
  ContextTreeRuntime,
  CtxEvalEnvironment,
  contextPointer,
  evaluateExpression,
  evaluateExpressionAsync,
  recordEvalEnvironment,
  type EvalValueDescription,
  type IEvalEnvironment,
} from '../src/index.js';

const caller = {
  source: 'test' as const,
  purpose: '03D Round2 environment-owned Field descriptions',
};

function recordDescription(value: unknown, owner: unknown): EvalValueDescription {
  const describeValue = recordEvalEnvironment.describeValue;
  if (!describeValue) throw new Error('Built-in record environment must describe values.');
  return describeValue(value, owner);
}

function ctxDescription(value: unknown, owner: unknown): EvalValueDescription {
  const tree = new ContextTreeRuntime({ fields: {} });
  return new CtxEvalEnvironment(tree).describeValue(value, owner);
}

describe('Phase 03D Round2 — environment-owned value-description contract', () => {
  it('describes ordinary objects, nulls, arrays, and scalars without changing identity', () => {
    const samples = [undefined, null, false, 17, 'EUR', { x: 1 }, [3, 5]];
    for (const sample of samples) {
      for (const describeValue of [recordDescription, ctxDescription]) {
        const description = describeValue(sample, { unrelated: true });
        expect(description.kind).toBe('ordinary');
        if (description.kind === 'ordinary') expect(description.value).toBe(sample);
      }
    }
  });

  it('built-in stored Fields defer getter reads and return live materialized values', () => {
    let reads = 0;
    let materialized = 4;
    const field = {
      get value() {
        reads += 1;
        return materialized;
      },
    };
    for (const describeValue of [recordDescription, ctxDescription]) {
      const before = reads;
      const description = describeValue(field, { sibling: true });
      expect(description.kind).toBe('stored');
      expect(reads).toBe(before);
      if (description.kind !== 'stored') throw new Error('Expected stored description');
      expect(description.readValue()).toBe(4);
      materialized = 21;
      expect(description.readValue()).toBe(21);
      materialized = 4;
    }
    expect(reads).toBe(4);
  });

  it('describes an immutable CTX pointer with the same stored contract', () => {
    const pointer = contextPointer({ id: 'A', nested: { ready: true } });
    const description = recordDescription(pointer, null);
    expect(description.kind).toBe('stored');
    if (description.kind !== 'stored') throw new Error('Expected stored pointer');
    expect(description.readValue()).toBe(pointer.value);
    expect(Object.isFrozen(pointer)).toBe(true);
  });

  it('calculated descriptions preserve original Field identity, owner, expression and a lazy LIVE fallback', () => {
    const owner = { id: 'owner', seed: 7 };
    let materialized = 10;
    let reads = 0;
    const field = {
      expression: 'seed + 1',
      get value() {
        reads++;
        return materialized;
      },
    };
    for (const describeValue of [recordDescription, ctxDescription]) {
      const before = reads;
      const description = describeValue(field, owner);
      expect(description.kind).toBe('calculated');
      expect(reads).toBe(before);
      if (description.kind !== 'calculated') throw new Error('Expected calculated description');
      expect(description.identity).toBe(field);
      expect(description.scope).toBe(owner);
      expect(description.expression).toBe('seed + 1');
      expect(description.hasMaterializedValue).toBe(true);
      expect(description.fallback()).toBe(materialized);
      materialized = 20;
      expect(description.fallback()).toBe(20);
      materialized = 10;
    }
    expect(reads).toBe(4);
  });

  it('distinguishes an absent materialized anchor from an own undefined anchor', () => {
    const absent = { expression: 'missing' };
    const present = { expression: 'missing', value: undefined };
    for (const describeValue of [recordDescription, ctxDescription]) {
      const a = describeValue(absent, {});
      const b = describeValue(present, {});
      expect(a.kind).toBe('calculated');
      expect(b.kind).toBe('calculated');
      if (a.kind !== 'calculated' || b.kind !== 'calculated')
        throw new Error('Expected calculated values');
      expect(a.hasMaterializedValue).toBe(false);
      expect(a.fallback()).toBe(null);
      expect(b.hasMaterializedValue).toBe(true);
      expect(b.fallback()).toBe(undefined);
    }
  });

  it('keeps materialization existence live if a calculated Field adds/removes its own value', () => {
    const field: { expression: string; value?: number } = { expression: 'dependent + 1', value: 6 };
    const description = recordDescription(field, {});
    expect(description.kind).toBe('calculated');
    if (description.kind !== 'calculated') throw new Error('Expected calculated value');
    expect(description.hasMaterializedValue).toBe(true);
    expect(description.fallback()).toBe(6);
    delete field.value;
    expect(description.hasMaterializedValue).toBe(false);
    expect(description.fallback()).toBe(null);
    field.value = 14;
    expect(description.hasMaterializedValue).toBe(true);
    expect(description.fallback()).toBe(14);
  });

  it('prefers a string expression to stored semantics, but ignores non-string expressions', () => {
    for (const describeValue of [recordDescription, ctxDescription]) {
      const calculated = describeValue({ value: 6, expression: '2 + 2' }, null);
      const stored = describeValue({ value: 6, expression: 24 }, null);
      expect(calculated.kind).toBe('calculated');
      expect(stored.kind).toBe('stored');
      if (stored.kind !== 'stored') throw new Error('Expected stored value');
      expect(stored.readValue()).toBe(6);
    }
  });

  it('an inherited value alone is not treated as a stored Field', () => {
    const prototype = { value: 5 };
    const value = Object.create(prototype) as object;
    expect(recordDescription(value, null).kind).toBe('ordinary');
    expect(ctxDescription(value, null).kind).toBe('ordinary');
  });

  it('the description hook is optional for third-party environments', () => {
    const foreign: IEvalEnvironment = {
      resolveVariable: recordEvalEnvironment.resolveVariable,
      resolveVariableAsync: recordEvalEnvironment.resolveVariableAsync,
    };
    expect(foreign.describeValue).toBe(undefined);
    const payload = { value: { hidden: 'DATA' }, expression: '8' };
    expect(payload.value.hidden).toBe('DATA');
    // R3 already established ordinary custom-environment pass-through;
    // R4 additionally prevents present-undefined members from triggering
    // a delegated record environment's transparent Field navigation.
  });

  it('a custom environment can deliberately opt into the shared built-in description', () => {
    const foreign: IEvalEnvironment = {
      resolveVariable: recordEvalEnvironment.resolveVariable,
      resolveVariableAsync: recordEvalEnvironment.resolveVariableAsync,
      describeValue: (value, owner) => recordDescription(value, owner),
    };
    const owner = { tag: 'foreign-owner' };
    const value = { value: null, expression: 'tag' };
    const description = foreign.describeValue?.(value, owner);
    expect(description?.kind).toBe('calculated');
    if (description?.kind !== 'calculated') throw new Error('Expected custom calculated value');
    expect(description.identity).toBe(value);
    expect(description.scope).toBe(owner);
  });

  it('the new hook does not prematurely alter sync or async calculation execution', async () => {
    const root = {
      fields: {
        a: { value: 5, expression: 'b + 1' },
        b: { value: null, expression: 'a + 1' },
      },
    };
    const options = { environment: recordEvalEnvironment };
    expect(evaluateExpression('a', root, root.fields, caller, options)).toBe(7);
    expect(
      await evaluateExpressionAsync(
        'a',
        {
          owner: 'r2-characterization',
          root,
          scope: root.fields,
          capabilities: [],
        },
        caller,
        options,
      ),
    ).toBe(7);
    root.fields.a.value = 17;
    expect(evaluateExpression('a', root, root.fields, caller, options)).toBe(19);
    const tree = new ContextTreeRuntime(root);
    expect(tree.evaluateExpression('a', root.fields, caller)).toBe(19);
    expect(
      await tree.evaluateExpressionAsync(
        'a',
        {
          owner: 'r2-characterization',
          root: tree.root(),
          scope: root.fields,
          capabilities: [],
        },
        caller,
      ),
    ).toBe(19);
  });
});
