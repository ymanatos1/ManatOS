import { describe, expect, it } from 'vitest';
import {
  recordEvalEnvironment,
  type EvaluatedSemanticOperand,
  type IEvalEnvironment,
  type OperandExecutionPolicy,
  type OperandPreparationRequest,
  type OperandPreparationResult,
} from '../src/index.js';

/**
 * Permanent public-contract regression tests for operation-aware preparation.
 * Artificial environments isolate this interface from CTX and from operator
 * execution. These B1 interface tests remain valid after the 04C equality /
 * IN integration; future n-ary operators are still contract shape only.
 *
 * The core owns evaluation order and execution. An environment sees only
 * already evaluated values and optional explicit provenance. A core-selected
 * intent authorizes specific transformations: currently only equality.
 * Future-arity examples below exercise the interface SHAPE with no-op
 * responses; they do not claim those operations may normalize operands.
 */
const root = { rows: [1, 2] };
const scope = { local: true };
const request = (
  operation: string,
  operands: readonly EvaluatedSemanticOperand[],
): OperandPreparationRequest => ({
  operation,
  intent: { kind: 'equality' },
  operands,
  root,
  scope,
});

function delegate(
  prepareOperands: NonNullable<IEvalEnvironment['prepareOperands']>,
): IEvalEnvironment {
  return { ...recordEvalEnvironment, prepareOperands };
}

describe('permanent environment operand-preparation contract', () => {
  it('preserves compatibility when an environment does not implement preparation', () => {
    expect(recordEvalEnvironment.prepareOperands).toBeUndefined();
    const olderCustom: IEvalEnvironment = {
      resolveVariable: recordEvalEnvironment.resolveVariable,
      resolveVariableAsync: recordEvalEnvironment.resolveVariableAsync,
    };
    expect(olderCustom.prepareOperands).toBeUndefined();
  });

  it('allows no-op preparation with original array and operand identities unchanged', () => {
    const candidateArray = [1, '2', undefined];
    const left = { value: 1 } as const;
    const right = { value: candidateArray } as const;
    const operands = [left, right] as const;
    const seen: OperandPreparationRequest[] = [];
    const env = delegate(function (input) {
      seen.push(input);
      return null;
    });
    const result = env.prepareOperands?.(request('IN', operands));
    expect(result).toBeNull();
    expect(seen[0]?.operands).toBe(operands);
    expect(seen[0]?.operands[0]).toBe(left);
    expect(seen[0]?.operands[1]?.value).toBe(candidateArray);
    expect(candidateArray).toEqual([1, '2', undefined]);
  });

  it('distinguishes one atomic array-valued operand from an array of semantic operands', () => {
    const value = ['Active', 1];
    const provenanceOwner = { values: value };
    const atomic: EvaluatedSemanticOperand = {
      value,
      provenance: { kind: 'member', owner: provenanceOwner, member: 'values' },
    };
    const env = delegate((input) => {
      expect(input.operation).toBe('future.array-value');
      expect(input.operands).toHaveLength(1);
      expect(input.operands[0]).toBe(atomic);
      expect(input.operands[0]?.value).toBe(value);
      // Metadata of the array-valued member does NOT imply that every item
      // has the same provenance, or is a separate semantic operand.
      expect(input.operands[0]?.provenance?.member).toBe('values');
      return null;
    });
    expect(env.prepareOperands?.(request('future.array-value', [atomic]))).toBeNull();
    expect(provenanceOwner.values).toBe(value);
  });

  it('supports independent operands whose values are themselves arrays without flattening', () => {
    const firstArray = ['red'];
    const secondArray = [1, 2];
    const owner = { firstArray, secondArray };
    const first: EvaluatedSemanticOperand = {
      value: firstArray,
      provenance: { kind: 'member', owner, member: 'firstArray' },
    };
    const second: EvaluatedSemanticOperand = {
      value: secondArray,
      provenance: { kind: 'member', owner, member: 'secondArray' },
    };
    const operands = [first, second] as const;
    const env = delegate((input) => {
      expect(input.operands).toBe(operands);
      expect(input.operands).toHaveLength(2);
      expect(input.operands.map((operand) => operand.value)).toEqual([firstArray, secondArray]);
      expect(input.operands[0]?.provenance?.member).toBe('firstArray');
      expect(input.operands[1]?.provenance?.member).toBe('secondArray');
      return null;
    });
    expect(env.prepareOperands?.(request('future.combine-arrays', operands))).toBeNull();
    expect(firstArray).toEqual(['red']);
    expect(secondArray).toEqual([1, 2]);
  });

  it('can prepare IN candidates as reached independent operands without copying the RHS array', () => {
    const rhs = Array(4) as number[];
    rhs[1] = 4;
    Object.defineProperty(rhs, '2', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('unreached candidate getter');
      },
    });
    const owner = { candidate: 4 };
    const left: EvaluatedSemanticOperand = { value: 4 };
    const visited: number[] = [];
    const env = delegate((input) => {
      expect(input.operation).toBe('===');
      expect(input.operands).toHaveLength(2);
      expect(input.operands[0]).toBe(left);
      const candidate = input.operands[1];
      expect(candidate?.value).toBe(4);
      expect(candidate?.provenance?.owner).toBe(owner);
      expect(candidate?.provenance?.member).toBe('candidate');
      return null;
    });
    // B1 hook-level simulation; independent integrated evaluator tests confirm
    // the core owns array materialization, hole skipping and execution in 04C.
    const found = rhs.some((value, index) => {
      visited.push(index);
      const candidate: EvaluatedSemanticOperand = {
        value,
        provenance: { kind: 'member', owner, member: 'candidate' },
      };
      expect(env.prepareOperands?.(request('===', [left, candidate]))).toBeNull();
      return left.value === value;
    });
    expect(found).toBe(true);
    expect(visited).toEqual([1]);
    expect(rhs.length).toBe(4);
    expect(Object.hasOwn(rhs, 0)).toBe(false);
    expect(rhs[1]).toBe(4);
  });

  it('retains explicit provenance for a member whose present value is undefined', () => {
    const owner = { status: undefined as unknown };
    const operand: EvaluatedSemanticOperand = {
      value: undefined,
      provenance: { kind: 'member', owner, member: 'status' },
    };
    const env = delegate(function (input) {
      const candidate = input.operands[0];
      expect(candidate?.value).toBeUndefined();
      expect(candidate?.provenance?.kind).toBe('member');
      expect(candidate?.provenance?.owner).toBe(owner);
      expect(candidate?.provenance?.member).toBe('status');
      return null;
    });
    expect(env.prepareOperands?.(request('===', [operand]))).toBeNull();
  });

  it('never invents member provenance from an equal primitive or a string identifier', () => {
    const source = { named: 'Active', code: 1 };
    const operands: readonly EvaluatedSemanticOperand[] = [
      { value: source.named, provenance: { kind: 'member', owner: source, member: 'named' } },
      { value: source.named },
      { value: 'named' },
      { value: source.code },
    ];
    const env = delegate((input) => {
      expect(input.operands[0]?.provenance?.member).toBe('named');
      expect(input.operands[1]?.provenance).toBeUndefined();
      expect(input.operands[2]?.provenance).toBeUndefined();
      expect(input.operands[3]?.provenance).toBeUndefined();
      return null;
    });
    expect(env.prepareOperands?.(request('future.iterator', operands))).toBeNull();
  });

  it('supports zero, unary, binary, ternary and arbitrary operand counts', () => {
    const lengths: number[] = [];
    const env = delegate((input) => {
      lengths.push(input.operands.length);
      return null;
    });
    for (const count of [0, 1, 2, 3, 7]) {
      const operands = Array.from({ length: count }, (_, i): EvaluatedSemanticOperand => ({
        value: i,
      }));
      expect(env.prepareOperands?.(request(`future.operation.${count}`, operands))).toBeNull();
    }
    expect(lengths).toEqual([0, 1, 2, 3, 7]);
  });

  it('allows generic policy selection without allocating replacement values', () => {
    const operands = [{ value: 1 }, { value: '1' }] as const;
    const strict = { kind: 'equality', mode: 'strict' } as const satisfies OperandExecutionPolicy;
    const env = delegate((input): OperandPreparationResult => {
      expect(input.operands).toBe(operands);
      return { kind: 'policy', policy: strict };
    });
    const result = env.prepareOperands?.(request('==', operands));
    expect(result).toEqual({ kind: 'policy', policy: strict });
    expect(operands[0].value).toBe(1);
    expect(operands[1].value).toBe('1');
  });

  it('supports replacement values without changing source operands or array instances', () => {
    const rawArray = ['Active', 1];
    const operands = [{ value: 'ACTIVE' }, { value: rawArray }] as const;
    const env = delegate((): OperandPreparationResult => ({
      kind: 'values',
      values: ['active', rawArray],
      policy: { kind: 'equality', mode: 'strict' },
    }));
    const result = env.prepareOperands?.(request('==', operands));
    expect(result?.kind).toBe('values');
    if (result?.kind !== 'values') throw new Error('expected replacement values');
    expect(result.values).toEqual(['active', rawArray]);
    expect(result.values[1]).toBe(rawArray);
    expect(operands[0].value).toBe('ACTIVE');
    expect(operands[1].value).toBe(rawArray);
    expect(rawArray).toEqual(['Active', 1]);
  });

  it('preserves undefined as a legitimate prepared value, never as the no-op marker', () => {
    const env = delegate((): OperandPreparationResult => ({
      kind: 'values',
      values: [undefined, null],
    }));
    const result = env.prepareOperands?.(request('===', [{ value: 1 }, { value: 'old' }]));
    expect(result?.kind).toBe('values');
    if (result?.kind !== 'values') throw new Error('expected replacement values');
    expect(result.values).toEqual([undefined, null]);
  });

  it('invokes the environment method with its own this binding', () => {
    const env = delegate(function (this: IEvalEnvironment, input) {
      expect(this).toBe(env);
      expect(input.root).toBe(root);
      expect(input.scope).toBe(scope);
      return null;
    });
    expect(env.prepareOperands?.(request('===', [{ value: 1 }, { value: 1 }]))).toBeNull();
  });

  it('can reuse identical preparation for reached IN candidates without an IN-specific API', () => {
    const needle: EvaluatedSemanticOperand = { value: 1 };
    const array = [1, 2, 3];
    const candidates = array.map((value): EvaluatedSemanticOperand => ({ value }));
    const seen: string[] = [];
    const env = delegate((input) => {
      seen.push(input.operation);
      expect(input.operands[0]).toBe(needle);
      return null;
    });
    // This simulates *only the semantic hook calls*, not evaluator IN execution.
    // The core controls which candidates are reached and when it stops.
    for (const candidate of candidates.slice(0, 1)) {
      expect(env.prepareOperands?.(request('===', [needle, candidate]))).toBeNull();
    }
    expect(seen).toEqual(['===']);
    expect(array).toEqual([1, 2, 3]);
  });

  it('can prepare one reached iterator step without evaluating unreachable future steps', () => {
    const reached: EvaluatedSemanticOperand[] = [{ value: 4 }];
    const env = delegate((input) => {
      expect(input.operation).toBe('future.iterator.step');
      expect(input.operands[0]?.value).toBe(4);
      return null;
    });
    expect(env.prepareOperands?.(request('future.iterator.step', reached))).toBeNull();
    expect(reached).toHaveLength(1);
  });
});
