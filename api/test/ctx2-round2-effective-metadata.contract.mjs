import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiContextRuntime } from '../dist/context/api-context-runtime.js';

test('API BO/UI metadata reads use request-selected platform, including concurrent requests', async () => {
  const owner = new ApiContextRuntime();
  await assert.rejects(
    async () => owner.entityUIMetadata('sys-principals'),
    /Selected API runtime catalogue is missing/,
  );

  const inspect = (platform) =>
    owner.runRequest(platform, { method: 'GET', path: '/test' }, async () => {
      try {
        owner.setPlatform(platform);
        await Promise.resolve();
        const principal = owner.entityMetadata('sys-principals');
        const ui = owner.entityUIMetadata('sys-principals');
        assert.equal(principal.key, 'sys-principals');
        assert.equal(ui.key, 'sys-principals');
        assert.ok(ui.record);
        assert.ok(ui.list);
        assert.equal(owner.entityUIMetadata('unknown-key'), null);
        return {
          companyRole: !!principal.fieldDefinition.companyRole,
          app: !!owner.entityUIMetadata('sys-applications'),
          guards: !!owner.entityUIMetadata('sys-guards'),
        };
      } finally {
        owner.endRequest();
      }
    });

  const [proto, panoptes] = await Promise.all([inspect('protocrm'), inspect('panoptes')]);
  assert.deepEqual(proto, { companyRole: false, app: true, guards: false });
  assert.deepEqual(panoptes, { companyRole: true, app: false, guards: true });
});
