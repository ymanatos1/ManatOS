import { describe, expect, it, vi } from 'vitest';

import {
  ContextTreeRuntime,
  type ExpressionCapabilityDelegate,
  type ManatOSRuntimeRootContext,
} from '@manatos/shared';
import { allManatOSObjectMetadata } from '@manatos/shared/modern';
import {
  uiEntryProjectRecord,
  uiEntryCalculatedTargets,
  uiEntryCalculationDependencies,
  uiEntryPrepareCalculationGraph,
  uiEntrySelectCalculatedTargets,
} from '../src/components/entry/EntryMetadata.js';

// Only these synthetic-fixture tests may extend metadata; production registries stay frozen.
vi.mock('@manatos/shared/modern', async (importOriginal) => {
  const shared = await importOriginal<typeof import('@manatos/shared/modern')>();
  return {
    ...shared,
    allManatOSObjectMetadata: { ...shared.allManatOSObjectMetadata },
    allSysBOMetadata: { ...shared.allSysBOMetadata },
    allSysBOUIMetadata: { ...shared.allSysBOUIMetadata },
  };
});

const parentId = '11111111-1111-4111-8111-111111111111';
const rootId = '22222222-2222-4222-8222-222222222222';

const principal = (parent: string | null) => ({
  principalType: 'Person',
  firstName: 'Guest',
  lastName: 'Yiannis',
  parentId: parent,
  rootId: null,
});

describe('Entry live calculated fields', () => {
  it('uses the same dependency graph for scheduling and current-result validation', () => {
    const dependencies = uiEntryCalculationDependencies('sys-principals');
    expect(dependencies.get('rootId')?.has('parentId')).toBe(true);
    expect(uiEntryCalculatedTargets('sys-principals', ['description'])).not.toContain('rootId');
    expect(uiEntryCalculatedTargets('sys-principals', ['parentId'])).toContain('rootId');
    expect(uiEntryCalculatedTargets('sys-principals', ['parentId'], ['rootId'])).not.toContain(
      'rootId',
    );
  });

  it('projects only explicitly selected targets, including the empty set', async () => {
    const evaluateFunction = vi.fn(async () => rootId);
    const delegate: ExpressionCapabilityDelegate = {
      capabilities: ['entityResolver'],
      evaluateFunction,
    };
    const record = { ...principal(parentId), name: 'Existing name', rootId: 'old-root' };
    const unchanged = await uiEntryProjectRecord('sys-principals', record, delegate, {
      selectedTargets: [],
      changedFields: ['parentId'],
      strict: true,
    });
    expect(unchanged).toBe(record);
    expect(evaluateFunction).not.toHaveBeenCalled();
    await expect(
      uiEntryProjectRecord('sys-principals', record, delegate, {
        selectedTargets: ['nonexistent'],
        strict: true,
      }),
    ).rejects.toThrow('Unknown calculated Entry target');

    const onlyName = await uiEntryProjectRecord('sys-principals', record, delegate, {
      selectedTargets: ['name'],
      changedFields: ['parentId'],
      strict: true,
    });
    expect(onlyName.rootId).toBe('old-root');
    expect(onlyName.name).not.toBe('Existing name');
    expect(evaluateFunction).not.toHaveBeenCalled();

    const onlyRoot = await uiEntryProjectRecord('sys-principals', record, delegate, {
      selectedTargets: ['rootId'],
      changedFields: ['description'],
      strict: true,
    });
    expect(onlyRoot.rootId).toBe(rootId);
    expect(onlyRoot.name).toBe('Existing name');
    expect(evaluateFunction).toHaveBeenCalled();
  });

  it('preserves edited License inputs with exact selected target projection', async () => {
    const record = {
      validFrom: '2026-09-01',
      validityDuration: { years: 0, months: 1, days: 14 },
      validUntil: '2026-11-15',
    };
    const projected = await uiEntryProjectRecord('sys-licenses', record, undefined, {
      strict: true,
      selectedTargets: ['validityDuration', 'validUntil'],
      inputFields: ['validUntil'],
    });
    expect(projected.validUntil).toBe(record.validUntil);
    expect(projected.validityDuration).toEqual({ years: 0, months: 2, days: 14 });

    const inverse = await uiEntryProjectRecord('sys-licenses', record, undefined, {
      strict: true,
      selectedTargets: ['validityDuration', 'validUntil'],
      inputFields: ['validityDuration'],
    });
    expect(inverse.validityDuration).toEqual(record.validityDuration);
    expect(inverse.validUntil).toBe('2026-10-15');
  });

  it('projects externally selected targets without recalculating unrelated strict Fields', async () => {
    const key = '__stage3c1_projection__';
    const registry = allManatOSObjectMetadata as unknown as Record<string, unknown>;
    registry[key] = {
      fieldDefinition: {
        price: { type: 'number' },
        quantity: { type: 'number' },
        discounted: {
          type: 'number',
          calculation: {
            expression: 'price * (1 - $runtime.discount)',
            persisted: true,
          },
        },
        independent: {
          type: 'number',
          calculation: { expression: 'quantity + 1', persisted: true },
        },
      },
    };
    const context = new ContextTreeRuntime({
      runtime: { discount: 0.2 },
      ui: { level: { data: { current: { price: 100, quantity: 3 } } } },
    } as unknown as ManatOSRuntimeRootContext);
    try {
      const graph = uiEntryPrepareCalculationGraph(key, context, 'ctx.ui.level');
      const targets = uiEntrySelectCalculatedTargets(graph, {
        externalPaths: ['ctx.runtime.discount'],
      });
      expect(targets).toEqual(['discounted']);
      const record = { price: 100, quantity: 3, discounted: 90, independent: 4 };
      const projected = await uiEntryProjectRecord(key, record, undefined, {
        strict: true,
        selectedTargets: targets,
        expressionContext: context,
      });
      expect(projected.discounted).toBe(80);
      expect(projected.independent).toBe(4);
      expect(
        await uiEntryProjectRecord(key, record, undefined, {
          selectedTargets: [],
          strict: true,
        }),
      ).toBe(record);
    } finally {
      delete registry[key];
    }
  });

  it('isolates nonselected failures and preserves mandatory versus optional semantics', async () => {
    const key = '__stage3c1_failures__';
    const registry = allManatOSObjectMetadata as unknown as Record<string, unknown>;
    registry[key] = {
      fieldDefinition: {
        price: { type: 'number' },
        good: { calculation: { expression: 'price * 2', persisted: true } },
        mandatoryBroken: { calculation: { expression: 'price +', persisted: true } },
        optionalBroken: { calculation: { expression: 'price +', persisted: false } },
      },
    };
    const record = { price: 4, good: 0, mandatoryBroken: 0, optionalBroken: 0 };
    try {
      const good = await uiEntryProjectRecord(key, record, undefined, {
        selectedTargets: ['good'],
        strict: true,
      });
      expect(good.good).toBe(8);
      expect(good.mandatoryBroken).toBe(0);
      expect(good.optionalBroken).toBe(0);
      await expect(
        uiEntryProjectRecord(key, record, undefined, {
          selectedTargets: ['mandatoryBroken'],
          strict: true,
        }),
      ).rejects.toThrow();
      const optional = await uiEntryProjectRecord(key, record, undefined, {
        selectedTargets: ['optionalBroken'],
        strict: true,
      });
      expect(optional.optionalBroken).toBe(0);
    } finally {
      delete registry[key];
    }
  });

  it('retains whichever License Field was edited and recalculates its dependents', async () => {
    const original = {
      validFrom: '2026-09-01',
      validityDuration: { years: 0, months: 1, days: 14 },
      validUntil: '2026-10-15',
    };
    const duration = { years: 0, months: 2, days: 14 };
    const withDuration = await uiEntryProjectRecord(
      'sys-licenses',
      { ...original, validityDuration: duration },
      undefined,
      { strict: true, editedField: 'validityDuration' },
    );
    expect(withDuration.validityDuration).toEqual(duration);
    expect(withDuration.validUntil).toBe('2026-11-15');

    const withEnd = await uiEntryProjectRecord(
      'sys-licenses',
      { ...original, validUntil: '2026-11-15' },
      undefined,
      { strict: true, editedField: 'validUntil' },
    );
    expect(withEnd.validUntil).toBe('2026-11-15');
    expect(withEnd.validityDuration).toEqual(duration);

    const withStart = await uiEntryProjectRecord(
      'sys-licenses',
      { ...original, validFrom: '2026-09-02' },
      undefined,
      { strict: true, editedField: 'validFrom' },
    );
    expect(withStart.validFrom).toBe('2026-09-02');
    expect(withStart.validUntil).toBe('2026-10-15');
    expect(withStart.validityDuration).toEqual({ years: 0, months: 1, days: 13 });
  });

  it('preserves multiple explicitly edited inputs when policy changes two Fields', async () => {
    const projected = await uiEntryProjectRecord(
      'sys-licenses',
      {
        validFrom: '2026-09-01',
        validityDuration: { years: 0, months: 1, days: 14 },
        validUntil: '2026-11-15',
      },
      undefined,
      {
        strict: true,
        editedField: 'validFrom',
        changedFields: ['validUntil'],
        inputFields: ['validFrom', 'validUntil'],
      },
    );
    expect(projected.validFrom).toBe('2026-09-01');
    expect(projected.validUntil).toBe('2026-11-15');
    expect(projected.validityDuration).toEqual({ years: 0, months: 2, days: 14 });
  });

  it('does not run unrelated persisted traversal or name calculations for a description edit', async () => {
    const evaluateFunction = vi.fn(async () => rootId);
    const delegate: ExpressionCapabilityDelegate = {
      capabilities: ['entityResolver'],
      evaluateFunction,
    };
    const record = {
      ...principal(parentId),
      name: 'Existing label',
      rootId: 'existing-root',
      description: 'Updated description',
    };
    const projected = await uiEntryProjectRecord('sys-principals', record, delegate, {
      editedField: 'description',
      strict: true,
    });
    expect(projected).toEqual(record);
    expect(evaluateFunction).not.toHaveBeenCalled();
  });

  it('recalculates the persisted hierarchy root only when its parent dependency changes', async () => {
    const evaluateFunction = vi.fn(async () => rootId);
    const delegate: ExpressionCapabilityDelegate = {
      capabilities: ['entityResolver'],
      evaluateFunction,
    };
    const record = {
      ...principal(parentId),
      name: 'Existing label',
      rootId: 'previous-root',
    };
    const projected = await uiEntryProjectRecord('sys-principals', record, delegate, {
      editedField: 'parentId',
      strict: true,
    });
    expect(projected.rootId).toBe(rootId);
    expect(projected.name).toBe('Existing label');
    expect(evaluateFunction).toHaveBeenCalled();
  });

  it('includes dependent calculations when policy resets a second Field', async () => {
    const evaluateFunction = vi.fn(async () => rootId);
    const delegate: ExpressionCapabilityDelegate = {
      capabilities: ['entityResolver'],
      evaluateFunction,
    };
    const projected = await uiEntryProjectRecord(
      'sys-principals',
      { ...principal(parentId), rootId: 'previous-root' },
      delegate,
      {
        editedField: 'principalType',
        changedFields: ['parentId'],
        strict: true,
      },
    );
    expect(projected.rootId).toBe(rootId);
    expect(evaluateFunction).toHaveBeenCalled();
  });

  it('does not materialize unrelated calculated values during an ordinary License description edit', async () => {
    const current = {
      validFrom: '2026-09-01',
      validityDuration: { years: 0, months: 1, days: 14 },
      validUntil: '2026-10-15',
      description: 'New description',
    };
    const projected = await uiEntryProjectRecord('sys-licenses', current, undefined, {
      editedField: 'description',
      strict: true,
    });
    expect(projected).toEqual(current);
  });

  it('delegates a reached persisted parent traversal while preserving local name calculations', async () => {
    const evaluateFunction = vi.fn(async () => rootId);
    const delegate: ExpressionCapabilityDelegate = {
      capabilities: ['entityResolver'],
      evaluateFunction,
    };
    const projected = await uiEntryProjectRecord('sys-principals', principal(parentId), delegate);
    expect(projected.rootId).toBe(rootId);
    expect(evaluateFunction).toHaveBeenCalledWith({
      functionName: 'TraverseEntity',
      capability: 'entityResolver',
      args: [parentId, 'sys-principals', 'parentId', 'id'],
    });

    const countBeforeClearing = evaluateFunction.mock.calls.length;
    const noParent = await uiEntryProjectRecord(
      'sys-principals',
      { ...principal(null), rootId },
      delegate,
    );
    expect(noParent.rootId).toBeNull();
    expect(evaluateFunction).toHaveBeenCalledTimes(countBeforeClearing);
  });

  it('keeps pure calculations local and never delegates an unreachable branch', async () => {
    const evaluateFunction = vi.fn(async () => rootId);
    const delegate: ExpressionCapabilityDelegate = {
      capabilities: ['entityResolver'],
      evaluateFunction,
    };
    const record = await uiEntryProjectRecord('sys-principals', principal(null), delegate);
    expect(typeof record.name).toBe('string');
    expect(evaluateFunction).not.toHaveBeenCalled();
  });
});
