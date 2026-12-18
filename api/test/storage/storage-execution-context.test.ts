import { describe, expect, it } from 'vitest';

import { SysBOUserRole } from '@manatos/shared';

import { apiContextRuntime } from '../../src/context/api-context-runtime.js';
import { runStorageOperation } from '../../src/storage/execution-context.js';

describe('storage API CTX execution', () => {
  it('creates a nested STORAGE level with effective adapter capabilities and behavior strategy', async () => {
    await apiContextRuntime.runRequest(
      'storage-context-test',
      { method: 'POST', path: '/storage-test' },
      async () => {
        apiContextRuntime.setUser({
          userId: 'admin',
          userName: 'Admin',
          role: SysBOUserRole.Admin,
        });

        const observed = await runStorageOperation('in-memory-json', 'transaction', () => {
          const level = apiContextRuntime.currentLevel();
          return {
            name: level?.getNode('control.name')?.getValue(),
            userName: level ? undefined : null,
            adapterId: level?.getNode('resources.storage.adapterId')?.getValue(),
            familyId: level?.getNode('resources.storage.familyId')?.getValue(),
            behaviors: level
              ?.getNode('resources.storage.behaviors')
              ?.getChildren()
              .map((entry) => ({
                behavior: entry.getNode('.behavior')?.getValue(),
                mechanism: entry.getNode('.mechanism')?.getValue(),
              })),
            path: apiContextRuntime.currentPath(),
          };
        });

        expect(observed.name).toBe('STORAGE · transaction');
        expect(observed.path).toContain('ctx.api[');
        expect(observed.adapterId).toBe('in-memory-json');
        expect(observed.familyId).toBe('document-file');
        expect(observed.behaviors).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              behavior: 'calculations.persisted',
              mechanism: 'adapter-evaluation',
            }),
          ]),
        );

        apiContextRuntime.endRequest('storage-context-test');
      },
    );
  });
});
