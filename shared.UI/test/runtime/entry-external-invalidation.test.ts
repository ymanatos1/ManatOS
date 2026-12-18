import { describe, expect, it, vi } from 'vitest';

import {
  ContextTreeRuntime,
  type ManatOSRuntimeRootContext,
  type ContextTreeMutation,
} from '@manatos/shared';
import { allManatOSObjectMetadata } from '@manatos/shared/modern';
import { uiEntryPrepareCalculationGraph } from '../../src/components/entry/EntryMetadata.js';
import { UiEntryExternalInvalidations } from '../../src/components/entry/EntryExternalInvalidations.js';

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

/** Synthetic CTX only: no real screens, APIs or renderer required. */
function withLedger(
  test: (
    context: ContextTreeRuntime<ManatOSRuntimeRootContext>,
    ledger: UiEntryExternalInvalidations,
    notify: (
      path: string,
      value: unknown,
      draft?: Readonly<Record<string, unknown>> | null,
    ) => readonly string[],
  ) => void,
  includeCombined = false,
): void {
  const key = '__stage3b_invalidation__';
  const registry = allManatOSObjectMetadata as unknown as Record<string, unknown>;
  registry[key] = {
    fieldDefinition: {
      price: { type: 'number' },
      quantity: { type: 'number' },
      choice: { type: 'string' },
      discounted: { calculation: { expression: 'price * (1 - $runtime.discount)' } },
      double: { calculation: { expression: 'discounted * 2' } },
      independent: { calculation: { expression: 'quantity * 3' } },
      scoped: { calculation: { expression: "mode == 'create' ? 1 : 2" } },
      own: { calculation: { expression: '$ui.level.data.current.price' } },
      dynamic: { calculation: { expression: 'fields.(choice).value + $runtime.rules.(choice)' } },
      constant: { calculation: { expression: '42' } },
      ...(includeCombined ? { combined: { calculation: { expression: 'price + quantity' } } } : {}),
    },
  };
  const context = new ContextTreeRuntime({
    price: 7,
    runtime: {
      discount: 0.1,
      unrelated: 0,
      rules: { price: 2 },
      user: {},
      entities: {},
      enums: {},
    },
    ui: {
      level: {
        data: { current: { price: 100, quantity: 3, choice: 'price' } },
        state: { entry: { mode: 'edit', permissions: {} } },
      },
    },
  } as unknown as ManatOSRuntimeRootContext);
  const ledger = new UiEntryExternalInvalidations(
    uiEntryPrepareCalculationGraph(key, context, 'ctx.ui.level'),
    context,
    'ctx.ui.level',
  );
  const notify = (
    path: string,
    value: unknown,
    draft: Readonly<Record<string, unknown>> | null = { price: 100, quantity: 3, choice: 'price' },
  ): readonly string[] => {
    // The optional draft is deliberately ignored: invalidation derives from real CTX mutations.
    void draft;
    let result: readonly string[] = [];
    const off = context.subscribe((mutation) => {
      result = ledger.observe(mutation);
    });
    try {
      context.set(path, value);
    } finally {
      off();
    }
    return result;
  };
  try {
    test(context, ledger, notify);
  } finally {
    delete registry[key];
  }
}

describe('Stage 3B prepared invalidation ledger (execution still disabled)', () => {
  it('selects exact external dependencies and transitive targets, not unrelated Fields', () => {
    withLedger((_context, ledger, notify) => {
      expect(notify('ctx.runtime.discount', 0.2)).toEqual(['discounted', 'double', 'dynamic']);
      expect(ledger.snapshot().targets).toEqual(['discounted', 'double', 'dynamic']);
      ledger.reset();
      expect(notify('ctx.runtime.unrelated', 1)).toEqual([]);
      expect(notify('ctx.ui.level.data.references', { price: [{ id: 'r' }] })).toEqual([]);
      expect(ledger.snapshot().targets).toEqual([]);
    });
  });

  it('narrows a whole-record replacement to the Field members that actually changed', () => {
    withLedger((context, ledger, notify) => {
      expect(notify('ctx.ui.level.data.current.price', 101)).toEqual([
        'discounted',
        'double',
        'own',
        'dynamic',
      ]);
      expect(ledger.snapshot().targets).not.toContain('independent');
      ledger.reset();
      const current = context.get('ctx.ui.level.data.current') as Record<string, unknown>;
      const replacement = { ...current, quantity: 4 };
      // A parent replacement is no longer a fabricated edit to EVERY Field.
      // Only quantity changed, so only its real dependents are invalidated.
      expect(notify('ctx.ui.level.data.current', replacement)).toEqual(['independent', 'dynamic']);
    });
  });

  it('tracks scope changes and never treats ancestor names as local Field dependencies', () => {
    withLedger((_context, ledger, notify) => {
      expect(notify('ctx.ui.level.state.entry.mode', 'create')).toEqual(['scoped', 'dynamic']);
      ledger.reset();
      expect(notify('ctx.price', 8, { quantity: 3, choice: 'price' })).toEqual([]);
      ledger.reset();
      expect(notify('ctx.price', 9, { price: 100, quantity: 3, choice: 'price' })).toEqual([]);
    });
  });

  it('does not confuse Entry state bookkeeping with calculation scope changes', () => {
    withLedger((context, ledger, notify) => {
      const current = context.get('ctx.ui.level.state.entry') as Record<string, unknown>;
      expect(notify('ctx.ui.level.state.entry', { ...current, saveReady: true })).toEqual([]);
      expect(ledger.pending).toBe(false);
      expect(notify('ctx.ui.level.state.entry', { ...current, mode: 'create' })).toEqual([
        'scoped',
        'dynamic',
      ]);
    });
  });

  it('does not lose concurrent invalidations when an old generation is acknowledged', () => {
    withLedger((context, ledger, notify) => {
      notify('ctx.runtime.discount', 0.2);
      const old = ledger.snapshot();
      notify('ctx.runtime.discount', 0.3);
      ledger.acknowledge(old.revision, old.targets);
      expect(ledger.snapshot().targets).toContain('discounted');
      expect(ledger.snapshot().revision).toBe(context.revision);
      const now = ledger.snapshot();
      ledger.acknowledge(now.revision, now.targets);
      expect(ledger.pending).toBe(false);
    });
  });

  it('retains invalidations through loading/transition snapshots and fails closed on analysis errors', () => {
    withLedger((context, ledger, notify) => {
      expect(notify('ctx.runtime.discount', 0.2, null)).toContain('discounted');
      expect(ledger.pending).toBe(true);
      ledger.fail(new Error('dependency classification failed'), context.revision);
      const snapshot = ledger.snapshot();
      expect(snapshot.failure).toBe('dependency classification failed');
      ledger.acknowledge(snapshot.revision, snapshot.targets);
      expect(ledger.pending).toBe(true);
      ledger.reset();
      expect(ledger.pending).toBe(false);
    });
  });

  it('applies a single notification revision to every selected target', () => {
    withLedger((context, ledger) => {
      const mutation: ContextTreeMutation = {
        revision: 100,
        kind: 'set-root-members',
        path: 'ctx',
        originPath: null,
        paths: ['ctx.runtime.discount', 'ctx.ui.level.data.current.quantity'],
      };
      expect(ledger.observe(mutation)).toContain('independent');
      expect(ledger.snapshot().revision).toBe(100);
      ledger.acknowledge(99, ledger.snapshot().targets);
      expect(ledger.pending).toBe(true);
      ledger.acknowledge(100, ledger.snapshot().targets);
      expect(ledger.pending).toBe(false);
      expect(context.revision).toBe(0);
    });
  });
});

describe('Independent originating CTX paths for atomic Field changes', () => {
  it('does not overwrite one source origin with another for a shared calculated target', () => {
    withLedger((context, ledger) => {
      const record = 'ctx.ui.level.data.current';
      // This observer directly consumes the real atomic CTX event; no
      // reconstructed Field event or private Entry trigger is used.
      // Install the observer after construction, then cause the event.
      const captured: string[] = [];
      const off = context.subscribe((event) => {
        ledger.observe(event);
        captured.push(...event.paths);
      });
      try {
        context.setMembers(record, { price: 102, quantity: 5 });
      } finally {
        off();
      }
      expect(captured).toEqual([`${record}.price`, `${record}.quantity`]);
      const combined = ledger.snapshot().work.filter((item) => item.target === 'combined');
      expect(combined.map((item) => item.originPath)).toEqual([
        `${record}.price`,
        `${record}.quantity`,
      ]);
      ledger.acknowledge(ledger.snapshot().revision, ['combined'], `${record}.price`);
      expect(
        ledger
          .snapshot()
          .work.filter((item) => item.target === 'combined')
          .map((item) => item.originPath),
      ).toEqual([`${record}.quantity`]);
      ledger.acknowledge(ledger.snapshot().revision, ['combined'], `${record}.quantity`);
      expect(ledger.snapshot().work.some((item) => item.target === 'combined')).toBe(false);
    }, true);
  });
});

describe('Stage 3C.4 integrated fail-closed external errors', () => {
  it('records empty-message errors as failures with meaningful status', () => {
    withLedger((context, ledger) => {
      ledger.fail(new Error(''), context.revision);
      expect(ledger.snapshot().failure).toBe('Unable to invalidate external Entry calculations.');
      expect(ledger.pending).toBe(true);
      ledger.acknowledge(context.revision, ledger.snapshot().targets);
      expect(ledger.pending).toBe(true);
    });
  });
});
