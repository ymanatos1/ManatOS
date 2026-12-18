import { describe, expect, it } from 'vitest';

import { SysBOUserRole } from '@manatos/shared';

import { ApiContextRuntime, createApiRootContext } from '../../src/context/api-context-runtime.js';

describe('API CTX runtime', () => {
  it('uses one shared root with lazy platform runtimes and isolated request users', async () => {
    const runtime = new ApiContextRuntime(createApiRootContext());
    const seen: string[] = [];

    await Promise.all([
      runtime.runRequest('call-a', { method: 'GET', path: '/a' }, async () => {
        runtime.setUser({ userId: 'a', userName: 'Alice', role: SysBOUserRole.Admin });
        runtime.setPlatform('panoptes');
        seen.push(String(runtime.currentLevel()?.getNode('user.fields.name.value')?.getValue()));
        await new Promise((resolve) => setTimeout(resolve, 5));
        seen.push(String(runtime.currentLevel()?.getNode('user.fields.name.value')?.getValue()));
        runtime.endRequest('call-a');
      }),
      runtime.runRequest('call-b', { method: 'GET', path: '/b' }, async () => {
        runtime.setUser({ userId: 'b', userName: 'Bob', role: SysBOUserRole.User });
        runtime.setPlatform('protocrm');
        seen.push(String(runtime.currentLevel()?.getNode('user.fields.name.value')?.getValue()));
        await new Promise((resolve) => setTimeout(resolve, 1));
        seen.push(String(runtime.currentLevel()?.getNode('user.fields.name.value')?.getValue()));
        runtime.endRequest('call-b');
      }),
    ]);

    expect(seen.filter((value) => value === 'Alice')).toHaveLength(2);
    expect(seen.filter((value) => value === 'Bob')).toHaveLength(2);
    expect(runtime.tree().getChild('api')?.getChildren()).toEqual([]);
    expect(runtime.tree().getChild('company')).toBeDefined();
    expect(runtime.tree().getChild('system')).toBeDefined();
    expect(runtime.tree().getNode('ctx.runtime')).toBeNull();
    expect(
      runtime.tree().getNode('ctx.runtime_panoptes.entities')?.getChildren().length,
    ).toBeGreaterThan(0);
    expect(
      runtime.tree().getNode('ctx.runtime_protocrm.entities')?.getChildren().length,
    ).toBeGreaterThan(0);
  });

  it('lets nested subsystem levels resolve request-owned user context through the shared evaluator', async () => {
    const runtime = new ApiContextRuntime(createApiRootContext());

    await runtime.runRequest(
      'call-expression',
      { method: 'PATCH', path: '/principal/1' },
      async () => {
        runtime.setUser({
          userId: 'admin-id',
          userName: 'Admin',
          role: SysBOUserRole.Admin,
        });

        const result = await runtime.runLevel(
          { name: 'STORAGE persist', data: { marker: 'storage' } },
          async () =>
            runtime.runLevel({ name: 'CALCULATION fullName' }, async (calculationLevel) =>
              runtime.evaluateExpression(
                "$user.permissions.userRole === 'Admin' && data.marker === 'storage' && #api.control.kind === 'request'",
                calculationLevel,
                { source: 'test', purpose: 'verify API CTX lexical ancestry' },
              ),
            ),
        );

        expect(result).toBe(true);
        // Nested levels are lifecycle-owned and disappear immediately after completion.
        expect(
          runtime
            .currentLevel()
            ?.getChildren()
            .some((node) => String(node.getName()).startsWith('level-')),
        ).toBe(false);
        runtime.endRequest('call-expression');
      },
    );
  });

  it('keeps parallel nested levels independent within one API call', async () => {
    const runtime = new ApiContextRuntime(createApiRootContext());

    await runtime.runRequest('parallel', { method: 'POST', path: '/work' }, async () => {
      const paths = await Promise.all([
        runtime.runLevel({ name: 'one' }, async () => {
          await new Promise((resolve) => setTimeout(resolve, 3));
          return runtime.currentPath();
        }),
        runtime.runLevel({ name: 'two' }, async () => runtime.currentPath()),
      ]);

      expect(paths[0]).not.toBe(paths[1]);
      expect(paths.every((path) => path?.startsWith('ctx.api['))).toBe(true);
      runtime.endRequest('parallel');
    });
  });
});
