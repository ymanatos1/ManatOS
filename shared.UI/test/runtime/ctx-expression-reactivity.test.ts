import { describe, expect, it } from 'vitest';
import {
  compileExpression,
  ContextTreeRuntime,
  evaluateExpression,
  recordEvalEnvironment,
  type ManatOSRuntimeRootContext,
} from '@manatos/shared';
import { UiReactivityRuntime } from '../../src/runtime/legacy-reactivity.js';

const caller = {
  source: 'renderer' as const,
  sourcePath: 'ctx.ui.level',
  purpose: 'synthetic CTX expression verification',
};

function modernContext(): ContextTreeRuntime<ManatOSRuntimeRootContext> {
  const root = {
    runtime: {
      user: { fields: { id: { value: 'u1' } }, permissions: { userRole: 'Admin' } },
      entities: { sysUsers: { key: 'sys-users' } },
      enums: { status: { values: { active: { label: 'Active' } } } },
      marketingRules: { discount: 0.1 },
    },
    ui: {
      level: {
        control: { host: 'page', kind: 'entry' },
        currency: 'EUR',
        data: { price: 100, quantity: 2 },
        state: {
          allowed: false,
          entity: false,
          enumeration: false,
          discounted: false,
          quantity: false,
        },
      },
    },
  };
  return new ContextTreeRuntime(root as unknown as ManatOSRuntimeRootContext);
}

function react(
  context: ContextTreeRuntime<ManatOSRuntimeRootContext>,
  cases: ReadonlyArray<readonly [string, string]>,
): UiReactivityRuntime {
  return new UiReactivityRuntime(
    context,
    'ctx.ui.level',
    cases.map(([key, expression]) => ({
      key,
      expression,
      outputPath: `ctx.ui.level.state.${key}`,
    })),
  );
}

describe('synthetic CTX expressions and canonical reactive dependencies', () => {
  it('uses the original changed variable pathname, not the current expression, to terminate a cascade', () => {
    const context = modernContext();
    context.setMembers('ctx.ui.level.state', { allowed: false, entity: false, enumeration: false });
    const observed: Array<{ path: string; origin: string | null }> = [];
    const unsubscribe = context.subscribe((mutation) => {
      observed.push({ path: mutation.path, origin: mutation.originPath });
    });
    const registry = react(context, [
      // SETTLED USER DECISION: the event changing A begins A -> B -> C -> A;
      // B and C carry A's FULL CTX origin path and A is NEVER recalculated.
      ['allowed', '#state.enumeration'],
      ['entity', '#state.allowed'],
      ['enumeration', '#state.entity'],
    ]);
    try {
      observed.length = 0;
      const previous = context.evaluateCompiledExpression.bind(context);
      const evaluated: string[] = [];
      context.evaluateCompiledExpression = ((...args: Parameters<typeof previous>) => {
        evaluated.push((args[2] as { sourcePath: string }).sourcePath);
        return previous(...args);
      }) as typeof context.evaluateCompiledExpression;

      const a = 'ctx.ui.level.state.allowed';
      context.set(a, true);
      expect(context.get('ctx.ui.level.state.allowed')).toBe(true);
      expect(context.get('ctx.ui.level.state.entity')).toBe(true);
      expect(context.get('ctx.ui.level.state.enumeration')).toBe(true);
      expect(evaluated).toEqual(['ctx.ui.level.state.entity', 'ctx.ui.level.state.enumeration']);
      expect(observed.map((event) => event.origin)).toEqual([a, a, a]);

      // A later *independent* user change carries its own original pathname.
      observed.length = 0;
      evaluated.length = 0;
      context.set('ctx.ui.level.state.entity', false);
      expect(context.get('ctx.ui.level.state.enumeration')).toBe(false);
      expect(context.get('ctx.ui.level.state.allowed')).toBe(false);
      expect(evaluated).toEqual(['ctx.ui.level.state.enumeration', 'ctx.ui.level.state.allowed']);
      expect(observed.every((event) => event.origin === 'ctx.ui.level.state.entity')).toBe(true);
    } finally {
      registry.dispose();
      unsubscribe();
    }
  });

  it('preserves the original full CTX pathname through asynchronous subscriber delivery', async () => {
    const context = modernContext();
    const seen: Array<{ path: string; origin: string | null }> = [];
    const unsubscribe = context.subscribe(
      (mutation) => {
        seen.push({ path: mutation.path, origin: mutation.originPath });
        if (mutation.path === 'ctx.ui.level.data.price')
          context.set('ctx.ui.level.data.quantity', 3);
      },
      { async: true },
    );
    try {
      context.set('ctx.ui.level.data.price', 101);
      await Promise.resolve();
      expect(seen).toEqual([
        { path: 'ctx.ui.level.data.price', origin: 'ctx.ui.level.data.price' },
        { path: 'ctx.ui.level.data.quantity', origin: 'ctx.ui.level.data.price' },
      ]);
    } finally {
      unsubscribe();
    }
  });
  it('evaluates relative calculations, lexical parents and absolute aliases against their proper roots', () => {
    const context = modernContext();
    const record = context.get('ctx.ui.level.data');
    const calculation = 'price * quantity * (1 - $runtime.marketingRules.discount)';

    expect(context.evaluateExpression(calculation, record, caller)).toBe(180);
    expect(context.evaluateCompiledExpression(compileExpression(calculation), record, caller)).toBe(
      180,
    );
    expect(context.evaluateExpression('currency', record, caller)).toBe('EUR');
    expect(context.evaluateExpression('$user.fields.id.value', record, caller)).toBe('u1');
    expect(context.evaluateExpression('$entities.sysUsers.key', record, caller)).toBe('sys-users');
    expect(context.evaluateExpression('$enums.status.values.active.label', record, caller)).toBe(
      'Active',
    );
    expect(context.get('ctx.user.fields.id.value')).toBe('u1');
    expect(context.canonicalPath('ctx.user.fields.id.value')).toBe(
      'ctx.runtime.user.fields.id.value',
    );
    expect(
      evaluateExpression('price * quantity', record, record, caller, {
        environment: recordEvalEnvironment,
      }),
    ).toBe(200);
    expect(() =>
      evaluateExpression('$user.fields.id.value', record, record, caller, {
        environment: recordEvalEnvironment,
      }),
    ).toThrow();
  });

  it('reacts to every canonical root alias and to atomic runtime replacement', () => {
    const context = modernContext();
    const registry = react(context, [
      // Intentionally declared before its producer: derived writes must schedule it.
      ['compound', '#state.allowed && $runtime.marketingRules.discount > 0'],
      ['allowed', "$user.permissions.userRole === 'Admin'"],
      ['entity', "$entities.sysUsers.key === 'sys-users'"],
      ['enumeration', "$enums.status.values.active.label === 'Active'"],
    ]);
    try {
      for (const key of ['allowed', 'entity', 'enumeration', 'compound']) {
        expect(context.get(`ctx.ui.level.state.${key}`)).toBe(true);
      }

      context.set('ctx.runtime.user.permissions.userRole', 'Viewer');
      expect(context.get('ctx.ui.level.state.allowed')).toBe(false);
      expect(context.get('ctx.ui.level.state.compound')).toBe(false);
      context.set('ctx.user.permissions.userRole', 'Admin');
      expect(context.get('ctx.ui.level.state.allowed')).toBe(true);
      expect(context.get('ctx.ui.level.state.compound')).toBe(true);

      context.set('ctx.runtime.entities.sysUsers.key', 'other');
      expect(context.get('ctx.ui.level.state.entity')).toBe(false);
      context.set('ctx.entities.sysUsers.key', 'sys-users');
      expect(context.get('ctx.ui.level.state.entity')).toBe(true);

      context.set('ctx.enums.status.values.active.label', 'Inactive');
      expect(context.get('ctx.ui.level.state.enumeration')).toBe(false);
      context.set('ctx.runtime.enums.status.values.active.label', 'Active');
      expect(context.get('ctx.ui.level.state.enumeration')).toBe(true);

      const runtime = context.get('ctx.runtime') as Record<string, unknown>;
      context.setRootMembers({
        runtime: {
          ...runtime,
          user: { fields: {}, permissions: { userRole: 'Viewer' } },
        } as ManatOSRuntimeRootContext['runtime'],
      });
      expect(context.get('ctx.ui.level.state.allowed')).toBe(false);
      expect(context.get('ctx.ui.level.state.compound')).toBe(false);

      context.set('ctx.runtime.user', null);
      expect(context.get('ctx.ui.level.state.allowed')).toBe(false);
      context.set('ctx.runtime.user', { fields: {}, permissions: { userRole: 'Admin' } });
      expect(context.get('ctx.ui.level.state.allowed')).toBe(true);
      expect(context.get('ctx.ui.level.state.compound')).toBe(true);
    } finally {
      registry.dispose();
    }
  });

  it('reacts to both local data and external CTX dependencies without replacing the level', () => {
    const context = modernContext();
    const level = context.get('ctx.ui.level');
    const registry = react(context, [
      ['discounted', '#data.price * (1 - $runtime.marketingRules.discount) < 95'],
      ['quantity', '#data.price * #data.quantity > 150'],
    ]);
    try {
      expect(context.get('ctx.ui.level.state.discounted')).toBe(true);
      expect(context.get('ctx.ui.level.state.quantity')).toBe(true);
      context.set('ctx.runtime.marketingRules.discount', 0);
      expect(context.get('ctx.ui.level.state.discounted')).toBe(false);
      expect(context.get('ctx.ui.level.state.quantity')).toBe(true);
      context.set('ctx.ui.level.data.quantity', 0);
      expect(context.get('ctx.ui.level.state.quantity')).toBe(false);
      expect(context.get('ctx.ui.level')).toBe(level);
    } finally {
      registry.dispose();
    }
  });

  it('does not publish redundant results and unsubscribes on disposal', () => {
    const context = modernContext();
    const registry = react(context, [['allowed', "$user.permissions.userRole === 'Admin'"]]);
    const initialRevision = context.revision;

    context.set('ctx.ui.level.data.price', 99);
    expect(context.revision).toBe(initialRevision + 1);
    expect(context.get('ctx.ui.level.state.allowed')).toBe(true);
    expect(context.subscriptionInfo().some((info) => info.label.startsWith('ui-reactivity:'))).toBe(
      true,
    );

    registry.dispose();
    expect(context.subscriptionInfo().some((info) => info.label.startsWith('ui-reactivity:'))).toBe(
      false,
    );
    context.set('ctx.user.permissions.userRole', 'Viewer');
    expect(context.get('ctx.ui.level.state.allowed')).toBe(true);
  });

  it('preserves legacy root semantics without applying modern aliases', () => {
    const context = new ContextTreeRuntime({
      user: { permissions: { userRole: 'Admin' } },
      entities: { sysUsers: { key: 'legacy' } },
      ui: {
        level: {
          control: { host: 'popup', kind: 'settings' },
          data: {},
          state: { allowed: false },
        },
      },
    }) as unknown as ContextTreeRuntime<ManatOSRuntimeRootContext>;
    expect(context.canonicalPath('ctx.user.permissions.userRole')).toBe(
      'ctx.user.permissions.userRole',
    );
    const registry = react(context, [['allowed', "$user.permissions.userRole === 'Admin'"]]);
    try {
      expect(context.get('ctx.ui.level.state.allowed')).toBe(true);
      context.set('ctx.user.permissions.userRole', 'Viewer');
      expect(context.get('ctx.ui.level.state.allowed')).toBe(false);
    } finally {
      registry.dispose();
    }
  });
});
