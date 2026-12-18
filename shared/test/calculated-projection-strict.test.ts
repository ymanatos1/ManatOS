import { describe, expect, it } from 'vitest';
import { projectCalculatedRecord } from '../src/expressions/record-projection.js';

const fields = [{ key: 'value', calculation: { expression: 'value + 1' } }];

describe('calculated projection strictness', () => {
  it('calculates dependencies before dependents without a fixed-point retry', async () => {
    const seen: string[] = [];
    const projected = await projectCalculatedRecord(
      { first: 'Y', last: 'M', displayName: '', caption: '' },
      [
        { key: 'caption', calculation: { expression: 'displayName' } },
        { key: 'displayName', calculation: { expression: 'first + last' } },
      ],
      (_, { field, record }) => {
        seen.push(field.key);
        return field.key === 'displayName' ? `${record.first}${record.last}` : record.displayName;
      },
      { strict: true },
    );
    expect(seen).toEqual(['displayName', 'caption']);
    expect(projected.caption).toBe('YM');
  });
  it('reports mandatory failures and evaluates a declared calculated value once', async () => {
    let strictFailure: unknown;
    try {
      await projectCalculatedRecord(
        { value: 1 },
        fields,
        () => {
          throw new Error('broken');
        },
        { strict: true },
      );
    } catch (error) {
      strictFailure = error;
    }
    expect(strictFailure instanceof Error ? strictFailure.message : '').toBe('broken');
    let calls = 0;
    const projected = await projectCalculatedRecord(
      { value: 1 },
      fields,
      (_, step) => {
        calls++;
        return Number(step.record.value) + 1;
      },
      { strict: true },
    );
    // This is initial record materialization, not a repeated convergence loop.
    // The user-approved CTX origin-path rule controls reactive A->B->C->A.
    expect(projected.value).toBe(2);
    expect(calls).toBe(1);
  });

  it('retains previous values for optional presentation projections', async () => {
    const projected = await projectCalculatedRecord({ value: 1 }, fields, () => {
      throw new Error('optional');
    });
    expect(projected.value).toBe(1);
  });

  it('preserves values of equivalent objects regardless of member order', async () => {
    const projected = await projectCalculatedRecord(
      { duration: { years: 0, months: 1, days: 14 } },
      [{ key: 'duration', calculation: { expression: 'duration' } }],
      () => ({ days: 14, years: 0, months: 1 }),
      { strict: true },
    );
    expect(projected.duration).toEqual({ years: 0, months: 1, days: 14 });
  });

  it('does not conflate undefined properties with absent ones', async () => {
    const projected = await projectCalculatedRecord(
      { details: {} as Record<string, unknown> },
      [{ key: 'details', calculation: { expression: 'details' } }],
      () => ({ extra: undefined }),
      { strict: true },
    );
    expect(Object.hasOwn(projected.details, 'extra')).toBe(true);
  });

  it('detects changes between null and non-finite numerical values', async () => {
    const projected = await projectCalculatedRecord(
      { scalar: null as number | null },
      [{ key: 'scalar', calculation: { expression: 'scalar' } }],
      () => Number.NaN,
      { strict: true },
    );
    expect(Number.isNaN(projected.scalar)).toBe(true);
  });

  it('preserves values when a typed calculation returns an equivalent new object', async () => {
    const projected = await projectCalculatedRecord(
      { duration: { years: 0, months: 1, days: 14 } },
      [{ key: 'duration', calculation: { expression: 'duration' } }],
      () => ({ years: 0, months: 1, days: 14 }),
      { strict: true },
    );
    expect(projected.duration).toEqual({ years: 0, months: 1, days: 14 });
  });
});
