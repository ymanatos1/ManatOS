import { describe, expect, it } from 'vitest';
import { ExpressionEvaluationError } from '../src/index.js';
import { validateOperandPreparationResult } from '../src/expressions/operand-preparation-runtime.js';
import type {
  EvaluatedSemanticOperand,
  OperandPreparationRequest,
  OperandPreparationIntent,
  OperandPreparationResult,
} from '../src/expressions/operand-preparation.js';

/**
 * Permanent, artificial-data tests for the CORE's preparation-result validator.
 * This is not an alternative comparison engine: no test here invokes or mocks
 * the evaluator's arithmetic or equality operation. AST integration and
 * candidate provenance are verified in the separate post-04C test suites.
 */
const root = { context: true };
const scope = { current: true };
const equalityIntent: OperandPreparationIntent = { kind: 'equality' };
function request(
  operation: string,
  ...operands: EvaluatedSemanticOperand[]
): OperandPreparationRequest {
  return { operation, intent: equalityIntent, operands, root, scope };
}
const strict = { kind: 'equality', mode: 'strict' } as const;
const validate = validateOperandPreparationResult;

function fails(
  input: OperandPreparationRequest,
  result: OperandPreparationResult,
  message: RegExp,
): void {
  let thrown: unknown;
  try {
    validate(input, result);
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(ExpressionEvaluationError);
  expect((thrown as Error).message).toMatch(message);
}

describe('permanent core semantic-preparation result validation', () => {
  it('keeps the null fast path unchanged, including atomic arrays and undefined provenance', () => {
    const array = [undefined, [1, 2]];
    const member = { value: undefined };
    const operands = [
      { value: array },
      { value: undefined, provenance: { kind: 'member', owner: member, member: 'value' } },
    ] as const satisfies readonly EvaluatedSemanticOperand[];
    const input: OperandPreparationRequest = {
      operation: 'future.operation',
      intent: equalityIntent,
      operands,
      root,
      scope,
    };
    expect(validate(input, null)).toBeNull();
    expect(input.operands).toBe(operands);
    expect(input.operands[0]?.value).toBe(array);
    expect(input.operands[1]?.provenance?.owner).toBe(member);
    expect(array[1]).toEqual([1, 2]);
  });

  it('returns the exact policy-only object, without replacing operands', () => {
    const input = request('==', { value: 1 }, { value: '1' });
    const result = { kind: 'policy', policy: strict } as const;
    expect(validate(input, result)).toBe(result);
    expect(input.operands[0]?.value).toBe(1);
    expect(input.operands[1]?.value).toBe('1');
  });

  it('accepts the same strict policy for all four equality operators', () => {
    const result = { kind: 'policy', policy: strict } as const;
    for (const operation of ['==', '!=', '===', '!==']) {
      expect(validate(request(operation, { value: 1 }, { value: '1' }), result)).toBe(result);
    }
  });

  it('rejects policy for unrelated operations, IN-level arrays, and nonbinary equality', () => {
    const result = { kind: 'policy', policy: strict } as const;
    for (const operation of ['+', '-', '*', '<', 'IN', 'future.iterator', '&&', '?:']) {
      fails(
        request(operation, { value: 1 }, { value: 2 }),
        result,
        /authorized two-operand equality/,
      );
    }
    for (const count of [0, 1, 3]) {
      fails(
        request('===', ...Array.from({ length: count }, (_, index) => ({ value: index }))),
        result,
        /authorized two-operand equality/,
      );
    }
  });

  it('uses the same validated equality policy for a visited IN candidate pair', () => {
    const rhs = [1, 2, 3];
    const needle = { value: 2 };
    const candidate = { value: rhs[1] };
    const input = request('===', needle, candidate);
    const result = { kind: 'policy', policy: strict } as const;
    expect(validate(input, result)).toBe(result);
    expect(rhs).toEqual([1, 2, 3]);
    expect(input.operands[1]).toBe(candidate);
  });

  it('accepts an atomic array value as ONE replacement operand, not two', () => {
    const original = [1, 2];
    const replacement = [3, 4];
    const input = request('===', { value: original }, { value: 10 });
    const result = { kind: 'values', values: [replacement, 10] } as const;
    expect(validate(input, result)).toBe(result);
    expect(result.values[0]).toBe(replacement);
    expect(input.operands[0]?.value).toBe(original);
    fails(input, { kind: 'values', values: [3, 4, 10] }, /count/);
  });

  it('allows independent operands to each hold their own arrays', () => {
    const first = [1];
    const second = [2, 3];
    const input = request('===', { value: first }, { value: second });
    const result = { kind: 'values', values: [first, second] } as const;
    expect(validate(input, result)).toBe(result);
    expect(result.values[0]).toBe(first);
    expect(result.values[1]).toBe(second);
  });

  it('keeps the request shape arity-neutral but authorizes only existing equality execution', () => {
    for (const count of [0, 1, 2, 3, 9]) {
      const input = request(
        '===',
        ...Array.from({ length: count }, (_, index) => ({ value: index })),
      );
      // A null result never authorizes or performs a conversion.
      expect(validate(input, null)).toBeNull();
      const result = {
        kind: 'values',
        values: Array.from({ length: count }, (_, index) => index + 1),
      } as const;
      if (count === 2) expect(validate(input, result)).toBe(result);
      else fails(input, result, /authorized two-operand equality/);
    }
  });

  it('retains falsey and explicitly present undefined replacement values', () => {
    const input = request('===', { value: 1 }, { value: 2 });
    const result = { kind: 'values', values: [undefined, null] } as const;
    expect(validate(input, result)).toBe(result);
    expect(Object.hasOwn(result.values, 0)).toBe(true);
    expect(result.values).toEqual([undefined, null]);
  });

  it('rejects wrong operand count without changing the request or replacements', () => {
    const untouched = [1, 2];
    const input = request('===', { value: untouched }, { value: 4 });
    const result = { kind: 'values', values: [untouched] } as const;
    fails(input, result, /count/);
    expect(input.operands[0]?.value).toBe(untouched);
    expect(result.values[0]).toBe(untouched);
  });

  it('rejects sparse replacement LIST slots, without reading any values or getters', () => {
    const values = Array(2) as unknown[];
    values[1] = 2;
    const input = request('===', { value: 1 }, { value: 2 });
    fails(input, { kind: 'values', values }, /present entry/);
    let reads = 0;
    const withGetter = [0, 2];
    Object.defineProperty(withGetter, '0', {
      get() {
        reads++;
        return 1;
      },
      enumerable: true,
    });
    expect(validate(input, { kind: 'values', values: withGetter })).toEqual({
      kind: 'values',
      values: withGetter,
    });
    expect(reads).toBe(0);
  });

  it('rejects unsupported, missing and malformed policies', () => {
    const input = request('==', { value: 1 }, { value: 2 });
    fails(
      input,
      {
        kind: 'policy',
        policy: { kind: 'comparison', mode: 'strict' },
      } as unknown as OperandPreparationResult,
      /Unknown operand execution policy/,
    );
    fails(
      input,
      { kind: 'policy' } as OperandPreparationResult,
      /Unknown operand execution policy|Missing operand execution policy/,
    );
    fails(
      input,
      {
        kind: 'values',
        values: [1, 2],
        policy: { kind: 'equality', mode: 'loose' },
      } as unknown as OperandPreparationResult,
      /Unknown operand execution policy/,
    );
  });

  it('rejects invalid result discriminants and malformed replacement lists', () => {
    const input = request('===', { value: 1 }, { value: 2 });
    fails(
      input,
      { kind: 'unexpected' } as unknown as OperandPreparationResult,
      /Unknown operand preparation result kind/,
    );
    fails(input, { kind: 'values', values: 'one' } as unknown as OperandPreparationResult, /count/);
    fails(
      input,
      undefined as unknown as OperandPreparationResult,
      /Invalid operand preparation result/,
    );
  });

  it('rejects unauthorized replacement values for every operation without a current preparation intent', () => {
    const operations = [
      'typeOf',
      '+',
      '-',
      '*',
      '<',
      'IN',
      '&&',
      '??',
      'future.iterator',
      'future.combine',
    ];
    for (const operation of operations) {
      const input = request(operation, { value: 1 }, { value: 2 });
      const replacement = { kind: 'values', values: [3, 4] } as const;
      fails(input, replacement, /authorized two-operand equality/);
      // An inert result is safe, but the future evaluator must not invoke the
      // environment at all for type-observing or otherwise forbidden operations.
      expect(validate(input, null)).toBeNull();
    }
  });

  it('rejects unsupported intent even if the operation and result look like equality', () => {
    const input = {
      ...request('===', { value: 1 }, { value: '1' }),
      intent: { kind: 'arithmetic' },
    } as unknown as OperandPreparationRequest;
    fails(input, { kind: 'values', values: [1, 1] }, /authorized two-operand equality/);
    fails(input, { kind: 'policy', policy: strict }, /authorized two-operand equality/);
    fails(
      {
        ...request('===', { value: 1 }, { value: '1' }),
        intent: undefined,
      } as unknown as OperandPreparationRequest,
      { kind: 'values', values: [1, 1] },
      /authorized two-operand equality/,
    );
  });

  it('rejects unauthorized conversions before accessing replacement value getters', () => {
    let reads = 0;
    const values = [1, 2];
    Object.defineProperty(values, '0', {
      get() {
        reads += 1;
        throw new Error('forbidden getter');
      },
    });
    const input = request('typeOf', { value: 1 }, { value: 2 });
    fails(input, { kind: 'values', values }, /authorized two-operand equality/);
    expect(reads).toBe(0);
  });

  it('authorizes replacement-only and policy-only results for each valid equality operator', () => {
    for (const operation of ['==', '!=', '===', '!==']) {
      const input = request(operation, { value: 'Active' }, { value: 1 });
      const values = { kind: 'values', values: [1, 1] } as const;
      const policy = { kind: 'policy', policy: strict } as const;
      expect(validate(input, values)).toBe(values);
      expect(validate(input, policy)).toBe(policy);
    }
  });

  it('does not read provenance, root or scope to validate a result', () => {
    const source: EvaluatedSemanticOperand = { value: 3 };
    const poison = {
      get root(): never {
        throw new Error('root must not be read');
      },
      get scope(): never {
        throw new Error('scope must not be read');
      },
      operation: '==',
      intent: equalityIntent,
      operands: [source, { value: 4 }],
    } as OperandPreparationRequest;
    const result = { kind: 'policy', policy: strict } as const;
    expect(validate(poison, result)).toBe(result);
  });
});
