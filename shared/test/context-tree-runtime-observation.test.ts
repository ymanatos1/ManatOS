import { describe, expect, it, vi } from 'vitest';

import { ContextTreeRuntime } from '../src/index.js';

describe('ContextTreeRuntime observation', () => {
  it('publishes one revision for an atomic root commit and exposes subscriber metadata', async () => {
    const runtime = new ContextTreeRuntime({
      runtime: { subsystems: {}, entities: {}, enums: {}, user: null as unknown },
      values: { one: 1 },
    });
    const all: number[] = [];
    const user: number[] = [];

    const unsubscribeAll = runtime.subscribe((mutation) => all.push(mutation.revision), {
      label: 'all-viewer',
    });
    const unsubscribeUser = runtime.subscribe((mutation) => user.push(mutation.revision), {
      label: 'user-viewer',
      path: 'ctx.user',
    });

    const nextUser = { id: 'u1' };
    runtime.setRootMembers({
      runtime: { subsystems: {}, entities: {}, enums: {}, user: nextUser },
    });

    await Promise.resolve();
    expect(runtime.revision).toBe(1);
    expect(all).toEqual([1]);
    expect(user).toEqual([1]);
    expect(runtime.subscriptionInfo('ctx.user').map((entry) => entry.label)).toEqual([
      'all-viewer',
      'user-viewer',
    ]);

    unsubscribeUser();
    runtime.set('ctx.values.one', 2);
    await Promise.resolve();
    expect(runtime.revision).toBe(2);
    expect(all).toEqual([1, 2]);
    expect(user).toEqual([1]);

    unsubscribeAll();
  });

  it('delivers synchronously by default and asynchronously only when requested', async () => {
    const runtime = new ContextTreeRuntime({ values: { one: 0 } });
    const immediate: number[] = [];
    const explicitImmediate: number[] = [];
    const deferred: number[] = [];
    const canceled: number[] = [];
    runtime.subscribe((mutation) => immediate.push(mutation.revision));
    runtime.subscribe((mutation) => explicitImmediate.push(mutation.revision), { async: false });
    runtime.subscribe((mutation) => deferred.push(mutation.revision), { async: true });
    const unsubscribe = runtime.subscribe((mutation) => canceled.push(mutation.revision), {
      async: true,
    });

    runtime.set('ctx.values.one', 1);
    runtime.set('ctx.values.one', 2);
    expect(immediate).toEqual([1, 2]);
    expect(explicitImmediate).toEqual([1, 2]);
    expect(deferred).toEqual([]);
    unsubscribe();
    await Promise.resolve();
    expect(deferred).toEqual([1, 2]);
    expect(canceled).toEqual([]);
  });

  it('isolates listener failures and reports logical tree statistics', async () => {
    const runtime = new ContextTreeRuntime({ values: { one: 1, two: 'two' } });
    let observed = 0;
    runtime.subscribe(() => {
      throw new Error('viewer failure');
    });
    runtime.subscribe(() => {
      observed += 1;
    });

    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      runtime.set('ctx.values.one', 3);
      await Promise.resolve();
      expect(consoleError).toHaveBeenCalledOnce();
    } finally {
      consoleError.mockRestore();
    }

    expect(observed).toBe(1);
    const stats = runtime.statistics();
    expect(stats.nodes).toBeGreaterThanOrEqual(4);
    expect(stats.bytes).toBeGreaterThan(0);
  });
  it('describes declared Type separately from current JavaScript type without changing data or revision', () => {
    const runtime = new ContextTreeRuntime({
      ui: {
        level: {
          data: {
            original: { id: 'old-guid', status: 'Active' as string | number },
            current: { id: 'new-guid', status: 'Active' as string | number },
          },
        },
      },
    });
    const prefix = 'ctx.ui.level.data';
    const before = runtime.revision;
    for (const record of ['original', 'current']) {
      runtime.registerDeclaredType(`${prefix}.${record}.id`, 'guid');
      runtime.registerDeclaredType(`${prefix}.${record}.status`, 'enum.Status');
    }
    expect(runtime.revision).toBe(before);
    expect(runtime.describe(`${prefix}.current.id`)).toMatchObject({
      kind: 'value',
      type: 'guid',
      javascriptType: 'string',
    });
    expect(runtime.describe(`${prefix}.original.status`)).toMatchObject({
      type: 'enum.Status',
      javascriptType: 'string',
    });
    runtime.set(`${prefix}.current.status`, 1);
    expect(runtime.get(`${prefix}.current.status`)).toBe(1);
    expect(runtime.describe(`${prefix}.current.status`)).toMatchObject({
      type: 'enum.Status',
      javascriptType: 'number',
    });
    runtime.set(`${prefix}.current`, { id: 'replaced', status: null });
    expect(runtime.describe(`${prefix}.current.status`)).toMatchObject({
      type: 'enum.Status',
      javascriptType: 'null',
    });
    runtime.set(`${prefix}.current`, { id: 'replaced', status: 'Inactive' });
    expect(runtime.describe(`${prefix}.current.status`)).toMatchObject({
      type: 'enum.Status',
      javascriptType: 'string',
    });
    expect(runtime.describe(`${prefix}.current.id`)).toMatchObject({
      type: 'guid',
      javascriptType: 'string',
    });
    // Atomic parent publications also retain the declared per-Field type.
    runtime.setMembers('ctx.ui.level', {
      data: {
        original: { id: 'old', status: 'Active' },
        current: { id: 'new', status: 2 },
      },
    });
    expect(runtime.describe(`${prefix}.current.status`)).toMatchObject({
      type: 'enum.Status',
      javascriptType: 'number',
    });
    expect(runtime.describe(`${prefix}.original.id`)?.type).toBe('guid');
    // Other CTX nodes still show their live JavaScript type as Type.
    expect(runtime.describe(prefix)).toMatchObject({ type: 'object', javascriptType: 'object' });
    runtime.unregisterDeclaredType(`${prefix}.original.status`);
    expect(runtime.describe(`${prefix}.original.status`)?.type).toBe('string');
    runtime.delete('ctx.ui.level');
    runtime.add('ctx.ui', 'level', { data: { current: { id: 'a', status: 3 } } });
    expect(runtime.describe(`${prefix}.current.status`)).toMatchObject({
      type: 'number',
      javascriptType: 'number',
    });
  });

  it('keeps nested owner Type declarations independent during child disposal', () => {
    const runtime = new ContextTreeRuntime({
      ui: {
        level: {
          data: { current: { id: 'outer' } },
          level: { data: { current: { id: 'inner' } } },
        },
      },
    });
    const parent = 'ctx.ui.level.data.current.id';
    const child = 'ctx.ui.level.level.data.current.id';
    runtime.registerDeclaredType(parent, 'guid');
    runtime.registerDeclaredType(child, 'guid');
    runtime.delete('ctx.ui.level.level');
    expect(runtime.describe(parent)?.type).toBe('guid');
    runtime.add('ctx.ui.level', 'level', { data: { current: { id: 'new-inner' } } });
    expect(runtime.describe(child)).toMatchObject({ type: 'string', javascriptType: 'string' });
  });
});
