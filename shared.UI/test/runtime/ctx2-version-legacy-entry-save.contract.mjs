/** EUI-0016: EJS0 Version editing retains the ordinary Entry Save contract. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';

const id = '123e4567-e89b-42d3-a456-426614174000';
const tick = () => new Promise((resolve) => setImmediate(resolve));
const initial = () => ({
  id,
  __recordRevision: 'loaded-revision',
  name: 'Dikigoriko',
  fullName: 'Legal software',
  version: '0.2',
  enabled: true,
  description: 'Original',
  __surfaceCapabilities: { update: true },
});

async function ready(page) {
  for (let i = 0; i < 90 && page.content?.level.state.entry.loading; i++) await tick();
  assert.equal(
    page.content?.level.state.entry.loading,
    false,
    page.content?.level.state.entry.error,
  );
}

test('old Version stays untouched on unrelated Save', async () => {
  const root = new Ctx2UiRoot({
    clientKind: 'version-contract',
    clientVersion: '1',
    runtimeMode: 'test',
  });
  let page;
  let stored = initial();
  const changes = [];
  const port = {
    async request(request) {
      if (request.kind === 'sysbo.entry') return stored;
      if (request.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
      if (request.kind === 'sysbo.entry-save') {
        changes.push(request.payload.record);
        stored = { ...stored, ...request.payload.record };
        return stored;
      }
      throw Error(`Unexpected ${request.kind}`);
    },
  };
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      host: 'popup',
      invocation: { purpose: 'edit', recordId: id },
      enableUpdate: true,
      resourcePort: port,
    });
    await ready(page);
    assert.deepEqual(page.content.level.state.fields.version.issues, []);
    await page.content.setField('description', 'Changed description');
    assert.equal(page.content.level.state.entry.saveReady, true);
    assert.ok(await page.content.save());
    assert.deepEqual(
      changes.map((change) => ({ ...change })),
      [{ description: 'Changed description' }],
    );
    assert.equal(stored.version, '0.2');
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('an edited Version travels through the existing single-field Save path', async () => {
  const root = new Ctx2UiRoot({
    clientKind: 'version-edit',
    clientVersion: '1',
    runtimeMode: 'test',
  });
  let page;
  const changes = [];
  const port = {
    async request(request) {
      if (request.kind === 'sysbo.entry') return initial();
      if (request.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
      if (request.kind === 'sysbo.entry-save') {
        changes.push(request.payload.record);
        return { ...initial(), ...request.payload.record };
      }
      throw Error(`Unexpected ${request.kind}`);
    },
  };
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      host: 'popup',
      invocation: { purpose: 'edit', recordId: id },
      enableUpdate: true,
      resourcePort: port,
    });
    await ready(page);
    assert.deepEqual(page.content.level.state.fields.version.issues, []);
    await page.content.setField('version', '1.2.3');
    assert.equal(page.content.level.state.fields.version.valid, true);
    assert.equal(page.content.level.state.entry.saveReady, true);
    assert.ok(await page.content.save());
    assert.deepEqual({ ...changes[0] }, { version: '1.2.3' });
  } finally {
    page?.dispose();
    root.dispose();
  }
});
