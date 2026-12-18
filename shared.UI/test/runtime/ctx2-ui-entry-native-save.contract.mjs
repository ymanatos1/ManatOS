/** Step 15E3D4: real native owner + original Entry business Save, not a parallel engine. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';
import { entryDirtyClosePresentation } from '../../dist/components/entry/EntryDirtyClosePresentation.js';
import {
  entrySaveRecoveryCaption,
  entryRestoredCreate,
} from '../../dist/components/entry/EntryMetadata.js';
import { UiDirtyCloseCoordinator } from '../../dist/runtime/surface/dirty-close-coordinator.js';
import {
  dirtyEntryInUiChain,
  captureEntryDiscardApproval,
  entryPageDirtyClosePresentation,
} from '../../dist/runtime/surface/entry-dirty-level.js';
import { Ctx2UiPopupRuntime } from '../../dist/popups/ctx2-popup-runtime.js';
import { UNSAVED_CHANGES_POPUP } from '../../dist/popups/unsaved-changes-definition.js';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const OTHER = '223e4567-e89b-42d3-a456-426614174000';
const tick = () => new Promise((resolve) => setImmediate(resolve));
const root = () =>
  new Ctx2UiRoot({ clientKind: '15E3D4', clientVersion: '1', runtimeMode: 'test' });
const app = (name = 'Original') => ({
  id: ID,
  __recordRevision: 'loaded-revision',
  name,
  fullName: 'Original Application',
  version: '0.0.1',
  enabled: true,
  __surfaceCapabilities: { update: true },
});
function port({
  initial = app(),
  update = (q) => ({ ...app(), ...q.payload.record }),
  grants,
} = {}) {
  const calls = [];
  return {
    calls,
    async request(q) {
      calls.push(q);
      if (q.kind === 'sysbo.entry')
        return grants ? { ...initial, __surfaceCapabilities: grants } : initial;
      if (q.kind === 'sysbo.entry-save') return update(q);
      if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
      throw new Error(`Unexpected ${q.kind}`);
    },
  };
}
async function loaded(page) {
  for (let i = 0; i < 90 && page.content?.level.state.entry.loading; i++) await tick();
  assert.equal(
    page.content?.level.state.entry.loading,
    false,
    String(page.content?.level.state.entry.error),
  );
}
function pageFor(r, api, options = {}) {
  return new Ctx2UiEntryPageRuntime(r, 'sys-applications', undefined, {
    host: 'popup',
    enableUpdate: true,
    resourcePort: api,
    ...options,
    invocation: { recordId: ID, purpose: 'edit', ...options.invocation },
  });
}
function updates(api) {
  return api.calls.filter((q) => q.kind === 'sysbo.entry-save');
}

// RED on untouched E3D3: enableUpdate and content.save() are not implemented.
test('15E3D4 opted-in popup Save sends only changed canonical Fields and adopts authoritative baseline', async () => {
  const r = root();
  let p;
  try {
    const api = port({ update: () => ({ ...app('Server canonical'), fullName: 'Server title' }) });
    p = pageFor(r, api);
    await loaded(p);
    const originalName = p.records.field('original', 'name');
    const currentName = p.records.field('current', 'name');
    await p.content.setField('name', 'Local edit');
    assert.equal(p.content.level.state.entry.dirty, true);
    assert.equal(p.content.level.state.entry.saveReady, true);
    const saved = await p.content.save();
    assert.equal(saved.name, 'Server canonical');
    assert.equal(updates(api).length, 1);
    assert.deepEqual(Object.entries(updates(api)[0].payload.record), [['name', 'Local edit']]);
    assert.equal(updates(api)[0].payload.recordId, ID);
    assert.equal(p.content.level.state.entry.dirty, false);
    assert.equal(p.content.level.state.entry.saving, false);
    assert.equal(p.content.level.state.entry.saveReady, false);
    assert.strictEqual(p.records.field('original', 'name'), originalName);
    assert.strictEqual(p.records.field('current', 'name'), currentName);
    assert.equal(originalName.getValue(), 'Server canonical');
    assert.equal(currentName.getValue(), 'Server canonical');
    assert.equal(p.content.level.data.current.fullName, 'Server title');
    assert.equal(await p.content.save(), null, 'no-dirty postcommit cannot resubmit');
  } finally {
    p?.dispose();
    r.dispose();
  }
});

test('15E3D4 native Update stays disabled by default and API update grants are mandatory', async () => {
  for (const [settings, grants] of [
    [{ enableUpdate: false }, { update: true }],
    [{ enableUpdate: true }, { update: false }],
  ]) {
    const r = root();
    let p;
    try {
      const api = port({ grants });
      p = pageFor(r, api, settings);
      await loaded(p);
      await p.content.setField('name', 'Attempt');
      assert.equal(p.content.level.state.entry.saveReady, false);
      assert.equal(await p.content.save(), null);
      assert.equal(updates(api).length, 0);
    } finally {
      p?.dispose();
      r.dispose();
    }
  }
});

test('15E3D4 Readonly mode never enables a persisted write, even with opt-in', async () => {
  for (const options of [{ invocation: { purpose: 'view' } }]) {
    const r = root();
    let p;
    try {
      const api = port();
      p = pageFor(r, api, options);
      await loaded(p);
      await p.content.setField('name', 'Attempt');
      assert.equal(p.content.level.state.entry.saveReady, false);
      assert.equal(await p.content.save(), null);
      assert.equal(updates(api).length, 0);
    } finally {
      p?.dispose();
      r.dispose();
    }
  }
});

test('15E3D4 no-dirty and invalid required fields cannot create a Save request', async () => {
  const r = root();
  let p;
  try {
    const api = port();
    p = pageFor(r, api);
    await loaded(p);
    assert.equal(await p.content.save(), null);
    await p.content.setField('name', '');
    assert.equal(p.content.level.state.entry.valid, false);
    assert.equal(await p.content.save(), null);
    assert.equal(updates(api).length, 0);
  } finally {
    p?.dispose();
    r.dispose();
  }
});

test('15E3D4 Save snapshot is frozen, concurrent submission latched, and Field edits denied during saving', async () => {
  const r = root();
  let p;
  let finish;
  try {
    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    const api = port({ update: () => pending });
    p = pageFor(r, api);
    await loaded(p);
    await p.content.setField('name', 'Intended');
    const first = p.content.save();
    assert.equal(p.content.level.state.entry.saving, true);
    assert.equal(await p.content.save(), null);
    await p.content.setField('name', 'Late mutation');
    assert.equal(p.records.field('current', 'name').getValue(), 'Intended');
    assert.equal(updates(api).length, 1);
    assert.equal(updates(api)[0].payload.record.name, 'Intended');
    finish({ ...app('Confirmed') });
    assert.equal((await first).name, 'Confirmed');
  } finally {
    p?.dispose();
    r.dispose();
  }
});

test('15E3D4 request rejection holds dirty draft and never implicitly retries uncertain commit', async () => {
  const r = root();
  let p;
  try {
    const api = port({
      update: () => {
        throw Error('Network uncertain');
      },
    });
    p = pageFor(r, api);
    await loaded(p);
    await p.content.setField('name', 'Uncertain');
    assert.equal(await p.content.save(), null);
    assert.equal(p.records.field('current', 'name').getValue(), 'Uncertain');
    assert.equal(p.records.field('original', 'name').getValue(), 'Original');
    assert.equal(p.content.level.state.entry.saving, false);
    assert.equal(p.content.level.state.entry.blocked, true);
    assert.equal(p.content.level.state.entry.saveReady, false);
    assert.match(String(p.content.level.state.entry.error), /Network uncertain/);
    assert.equal(await p.content.save(), null);
    assert.equal(updates(api).length, 1);
  } finally {
    p?.dispose();
    r.dispose();
  }
});

test('15E3D4 invalid or mismatched persisted identity cannot be published as success', async () => {
  for (const response of [{ id: 'bad' }, { ...app(), id: OTHER }, null, ['bad']]) {
    const r = root();
    let p;
    try {
      const api = port({ update: () => response });
      p = pageFor(r, api);
      await loaded(p);
      await p.content.setField('name', 'Attempt');
      assert.equal(await p.content.save(), null);
      assert.equal(p.records.field('original', 'name').getValue(), 'Original');
      assert.equal(p.content.level.state.entry.blocked, true);
      assert.equal(p.content.level.state.entry.saveReady, false);
      assert.equal(updates(api).length, 1);
    } finally {
      p?.dispose();
      r.dispose();
    }
  }
});

test('15E3D4 owner retirement prevents late response overwriting successor native owner', async () => {
  const r = root();
  let p;
  let successor;
  let finish;
  try {
    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    const api = port({ update: () => pending });
    p = pageFor(r, api);
    await loaded(p);
    await p.content.setField('name', 'First');
    const save = p.content.save();
    p.dispose();
    successor = new Ctx2UiEntryPageRuntime(r, 'sys-applications', {
      original: { name: 'Successor' },
      current: { name: 'Successor' },
    });
    finish({ ...app('Late') });
    assert.equal(await save, null);
    assert.equal(successor.records.field('current', 'name').getValue(), 'Successor');
  } finally {
    p?.dispose();
    successor?.dispose();
    r.dispose();
  }
});

test('15E3D4 opt-in never enables Save for normalized or calculated entities', async () => {
  const r = root();
  let p;
  try {
    const api = {
      calls: [],
      async request(q) {
        this.calls.push(q);
        if (q.kind === 'sysbo.entry')
          return {
            id: ID,
            name: 'Sample',
            firstName: 'Sample',
            lastName: 'User',
            email: 'sample@example.org',
            hasPassword: false,
            __surfaceCapabilities: { update: true },
          };
        throw Error(q.kind);
      },
    };
    p = new Ctx2UiEntryPageRuntime(r, 'sys-users', undefined, {
      host: 'popup',
      invocation: { purpose: 'edit', recordId: ID },
      enableUpdate: true,
      resourcePort: api,
    });
    await loaded(p);
    assert.equal(p.content.level.state.entry.saveReady, false);
    assert.equal(await p.content.save(), null);
    assert.equal(api.calls.filter((q) => q.kind === 'sysbo.entry-save').length, 0);
  } finally {
    p?.dispose();
    r.dispose();
  }
});

/** The single same-origin Save transport requires CSRF and never exposes a bearer token. */
const savePayload = (record = { name: 'Browser' }) => ({
  recordId: ID,
  revision: 'loaded-revision',
  submissionId: OTHER,
  record,
});

test('canonical browser Save uses authenticated same-origin POST and CSRF', async () => {
  const { createUiBrowserSurfaceResourcePort } =
    await import('../../dist/browser/surface-resource-port.js');
  const seen = [];
  const fetcher = async (url, init) => {
    seen.push({ url, init });
    if (url === '/_manatos/auth/csrf')
      return new Response(JSON.stringify({ data: { csrfToken: 'trusted-csrf' } }), { status: 200 });
    return new Response(JSON.stringify({ success: true, data: app('Server') }), { status: 200 });
  };
  const port = createUiBrowserSurfaceResourcePort(fetcher);
  const payload = savePayload();
  const result = await port.request({
    kind: 'sysbo.entry-save',
    entityKey: 'sys-applications',
    payload,
  });
  assert.equal(result.name, 'Server');
  assert.equal(seen.length, 2);
  assert.equal(seen[1].url, '/_manatos/auth/resources/entry-save/sys-applications');
  assert.equal(seen[1].init.method, 'POST');
  assert.equal(seen[1].init.credentials, 'same-origin');
  assert.equal(seen[1].init.headers['x-manatos-csrf'], 'trusted-csrf');
  assert.equal(Object.hasOwn(seen[1].init.headers, 'authorization'), false);
  assert.deepEqual(JSON.parse(seen[1].init.body), payload);
});

test('absent CSRF rejects browser Save without a write request', async () => {
  const { createUiBrowserSurfaceResourcePort } =
    await import('../../dist/browser/surface-resource-port.js');
  const seen = [];
  const port = createUiBrowserSurfaceResourcePort(async (url, init) => {
    seen.push({ url, init });
    return new Response(JSON.stringify({ success: false, error: { message: 'csrf denied' } }), {
      status: 403,
    });
  });
  await assert.rejects(
    port.request({
      kind: 'sysbo.entry-save',
      entityKey: 'sys-applications',
      payload: savePayload(),
    }),
  );
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, '/_manatos/auth/csrf');
});

test('canonical Node Save forwards intent and refreshes the authorized Entry projection', async () => {
  const { requestAuthenticatedSysBOEntrySave } =
    await import('../../dist/node/resources/sysbo-list.js');
  const previous = globalThis.fetch;
  const seen = [];
  const upstream = [];
  try {
    globalThis.fetch = async (url, init) => {
      seen.push({ url, init });
      return new Response(
        JSON.stringify({
          success: true,
          data:
            init.method === 'POST'
              ? app('Committed')
              : url.endsWith('/$capabilities')
                ? { capabilities: { update: true } }
                : app('Canonical'),
        }),
        { status: 200 },
      );
    };
    const payload = savePayload({ name: 'User edit', enabled: false });
    const response = await requestAuthenticatedSysBOEntrySave(
      'https://api.example',
      'PRIVATE_TOKEN',
      'sys-applications',
      payload,
      (event) => upstream.push(event),
      'protocrm',
    );
    assert.equal(response.id, ID);
    assert.deepEqual(response.__surfaceCapabilities, { update: true });
    assert.equal(seen.length, 3);
    assert.equal(response.name, 'Canonical');
    assert.equal(seen[0].url, 'https://api.example/api/v1/SysApplications/$save');
    assert.equal(seen[0].init.method, 'POST');
    assert.equal(
      seen[1].url,
      `https://api.example/api/v1/SysApplications/${ID}?includeReferences=true&variant=thumbnail`,
    );
    assert.equal(seen[2].url, `https://api.example/api/v1/SysApplications/${ID}/$capabilities`);
    const sentHeaders = new Headers(seen[0].init.headers);
    assert.equal(sentHeaders.get('authorization'), 'Bearer PRIVATE_TOKEN');
    assert.equal(sentHeaders.get('content-type'), 'application/json');
    assert.equal(sentHeaders.get('x-manatos-platform-id'), 'protocrm');
    assert.deepEqual(JSON.parse(seen[0].init.body), payload);
    assert.equal(upstream.length, 3);
    assert.equal(upstream[0].method, 'POST');
    assert.equal(upstream[0].requestHeaders.authorization, '[REDACTED]');
  } finally {
    globalThis.fetch = previous;
  }
});

test('canonical Node Save rejects malformed envelopes and propagates API rejection', async () => {
  const { requestAuthenticatedSysBOEntrySave } =
    await import('../../dist/node/resources/sysbo-list.js');
  const previous = globalThis.fetch;
  let requests = 0;
  try {
    globalThis.fetch = async () => {
      requests++;
      return new Response(
        JSON.stringify({ success: false, error: { message: 'Non-writable Field' } }),
        { status: 400 },
      );
    };
    for (const payload of [
      { ...savePayload(), recordId: 'invalid-id' },
      { ...savePayload(), revision: null },
      { ...savePayload(), submissionId: 'invalid-id' },
      { ...savePayload(), record: [] },
      savePayload({ constructor: 'bad' }),
      { ...savePayload(), unknown: true },
    ]) {
      await assert.rejects(
        requestAuthenticatedSysBOEntrySave(
          'https://api.example',
          'TOKEN',
          'sys-applications',
          payload,
        ),
      );
    }
    assert.equal(requests, 0);
    // The API owns Field admission; the host does not apply a second scalar-only filter.
    await assert.rejects(
      requestAuthenticatedSysBOEntrySave(
        'https://api.example',
        'TOKEN',
        'sys-applications',
        savePayload({ id: OTHER }),
      ),
      /Non-writable Field/,
    );
    assert.equal(requests, 1);
  } finally {
    globalThis.fetch = previous;
  }
});

test('canonical Node Save checks identity and preserves uncertain outcome', async () => {
  const { requestAuthenticatedSysBOEntrySave } =
    await import('../../dist/node/resources/sysbo-list.js');
  const previous = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ success: true, data: { ...app(), id: OTHER } }), {
        status: 200,
      });
    await assert.rejects(
      requestAuthenticatedSysBOEntrySave(
        'https://api.example',
        'TOKEN',
        'sys-applications',
        savePayload(),
      ),
      /invalid result/,
    );
    globalThis.fetch = async () => {
      throw Error('timeout');
    };
    await assert.rejects(
      requestAuthenticatedSysBOEntrySave(
        'https://api.example',
        'TOKEN',
        'sys-applications',
        savePayload(),
      ),
      /uncertain|verify|check/i,
    );
  } finally {
    globalThis.fetch = previous;
  }
});

test('15E3D4 live native Entry business uses the actual browser resource adapter, CSRF and one POST', async () => {
  const { createUiBrowserSurfaceResourcePort } =
    await import('../../dist/browser/surface-resource-port.js');
  const seen = [];
  const fetcher = async (url, init = {}) => {
    seen.push({ url, init });
    if (url === '/_manatos/auth/csrf')
      return new Response(JSON.stringify({ data: { csrfToken: 'native-csrf' } }), { status: 200 });
    if (init.method === 'POST')
      return new Response(
        JSON.stringify({ success: true, data: { ...app('Saved'), name: 'Saved' } }),
        { status: 200 },
      );
    if (url.startsWith('/_manatos/auth/resources/related/'))
      return new Response(
        JSON.stringify({ success: true, data: { rows: [], total: 0, complete: true } }),
        { status: 200 },
      );
    if (url.startsWith('/_manatos/auth/resources/entry/'))
      return new Response(JSON.stringify({ success: true, data: app() }), { status: 200 });
    throw Error(`Unexpected request ${url}`);
  };
  const r = root();
  let p;
  try {
    const api = createUiBrowserSurfaceResourcePort(fetcher);
    p = pageFor(r, api);
    await loaded(p);
    await p.content.setField('name', 'Changed');
    const saved = await p.content.save();
    assert.equal(saved.name, 'Saved');
    assert.equal(p.records.field('original', 'name').getValue(), 'Saved');
    assert.equal(p.records.field('current', 'name').getValue(), 'Saved');
    assert.equal(
      p.content.level.state.entry.mode,
      'edit',
      'refreshed API grants allow continued editing',
    );
    const patches = seen.filter((q) => q.init.method === 'POST');
    assert.equal(patches.length, 1);
    assert.deepEqual(JSON.parse(patches[0].init.body).record, { name: 'Changed' });
    assert.equal(JSON.parse(patches[0].init.body).revision, 'loaded-revision');
    assert.equal(patches[0].init.headers['x-manatos-csrf'], 'native-csrf');
    assert.equal(Object.hasOwn(patches[0].init.headers, 'authorization'), false);
    assert.equal(await p.content.save(), null);
  } finally {
    p?.dispose();
    r.dispose();
  }
});

test('15E3D4 incomplete server response cannot silently discard an existing Entry baseline', async () => {
  const r = root();
  let p;
  try {
    const api = port({ update: async () => ({ id: ID, name: 'Only changed field' }) });
    p = pageFor(r, api);
    await loaded(p);
    await p.content.setField('name', 'Changed');
    assert.equal(await p.content.save(), null);
    assert.equal(updates(api).length, 1);
    assert.equal(p.records.field('original', 'fullName').getValue(), 'Original Application');
    assert.equal(p.records.field('current', 'name').getValue(), 'Changed');
    assert.equal(p.content.level.state.entry.blocked, true);
    assert.equal(p.content.level.state.entry.saveReady, false);
    assert.equal(await p.content.save(), null);
    assert.equal(updates(api).length, 1);
  } finally {
    p?.dispose();
    r.dispose();
  }
});

test('A2 full-page Save keeps editing and uses the next authoritative revision', async () => {
  const r = root();
  let p;
  let stored = app();
  const api = port({
    update: (q) => {
      assert.equal(q.payload.revision, stored.__recordRevision);
      stored = {
        ...stored,
        ...q.payload.record,
        __recordRevision: `saved-${q.payload.submissionId}`,
      };
      return stored;
    },
  });
  try {
    p = pageFor(r, api, { host: 'page' });
    await loaded(p);
    await p.content.setField('name', 'First');
    assert.ok(await p.content.save());
    assert.equal(p.content.level.state.entry.mode, 'edit');
    await p.content.setField('name', 'Second');
    assert.ok(await p.content.save());
    assert.equal(p.records.field('original', 'name').getValue(), 'Second');
    assert.equal(updates(api).length, 2);
    assert.notEqual(updates(api)[0].payload.submissionId, updates(api)[1].payload.submissionId);
    assert.notEqual(updates(api)[0].payload.revision, updates(api)[1].payload.revision);
  } finally {
    p?.dispose();
    r.dispose();
  }
});

test('A4 pending pictures belong to the Entry, send bytes only on Save, and reconcile authoritative descriptors', async () => {
  const { pendingPictureDescriptor } =
    await import('../../dist/components/picture/PictureEditor.js');
  const r = root();
  let p;
  try {
    const persisted = { id: OTHER, revision: OTHER, contentType: 'image/png', size: 3 };
    const api = port({
      initial: { ...app(), pictures: [] },
      update: () => ({ ...app(), pictures: [persisted] }),
    });
    p = pageFor(r, api);
    await loaded(p);
    const data = { contentType: 'image/png', dataBase64: 'AQID', size: 3 };
    const pending = pendingPictureDescriptor(data, 'pending:example');
    p.content.pictureResources.add(pending, data);
    await p.content.setField('pictures', [pending]);
    assert.equal(p.content.level.state.entry.saveReady, true);
    assert.equal(JSON.stringify(p.content.level).includes(data.dataBase64), false);
    assert.deepEqual((await p.content.save()).pictures, [persisted]);
    assert.deepEqual(updates(api)[0].payload.record.pictures, [
      { contentType: 'image/png', dataBase64: 'AQID' },
    ]);
    assert.equal(p.content.pictureResources.ids().length, 0);
    assert.deepEqual(p.content.level.data.current.pictures, [persisted]);
    assert.deepEqual(p.content.level.data.original.pictures, [persisted]);
    assert.equal(p.content.level.state.entry.dirty, false);
    assert.equal(p.content.level.state.entry.saveReady, false);
    assert.equal(await p.content.save(), null);
    assert.equal(updates(api).length, 1);
  } finally {
    p?.dispose();
    r.dispose();
  }
});

test('A4 protected Entry intent is private and blocks Save until ready; submits without ordinary Field changes', async () => {
  const { PROVIDER_CREDENTIAL_SAVING_OPERATION } = await import('@manatos/shared/modern');
  const r = root();
  let p;
  try {
    const initial = {
      id: ID,
      __recordRevision: 'loaded-revision',
      name: 'google',
      provider: 'google',
      enabled: true,
      clientId: '',
      credentialsVerified: false,
      hasClientSecret: false,
      callbackPath: '/auth/oauth/google/callback',
      __surfaceCapabilities: { update: true },
    };
    const api = port({
      initial,
      update: () => ({
        ...initial,
        clientId: 'new-client',
        credentialsVerified: true,
        hasClientSecret: true,
        __recordRevision: 'new-revision',
      }),
    });
    p = new Ctx2UiEntryPageRuntime(r, 'sys-ext-auth-providers', undefined, {
      host: 'popup',
      invocation: { purpose: 'edit', recordId: ID },
      enableUpdate: true,
      resourcePort: api,
    });
    await loaded(p);
    const input = {
      action: 'replace',
      proofId: 'proof',
      provider: 'google',
      clientId: 'new-client',
      clientSecret: 'private-test-secret',
    };
    assert.equal(
      p.content.setRecordSavingOperation(PROVIDER_CREDENTIAL_SAVING_OPERATION, input, false),
      true,
    );
    assert.equal(p.content.level.state.entry.dirty, true);
    assert.equal(p.content.level.state.entry.pendingProtectedOperationCount, 1);
    const discardApproval = captureEntryDiscardApproval(r.context);
    assert.equal(discardApproval(), true);
    assert.equal(
      p.content.setRecordSavingOperation(PROVIDER_CREDENTIAL_SAVING_OPERATION, input, false),
      true,
    );
    assert.equal(discardApproval(), true, 'identical intent does not change approval');
    assert.equal(
      p.content.setRecordSavingOperation(
        PROVIDER_CREDENTIAL_SAVING_OPERATION,
        { ...input, clientSecret: 'different-private-test-secret' },
        false,
      ),
      true,
    );
    assert.equal(p.content.level.state.entry.pendingProtectedOperationCount, 1);
    assert.equal(discardApproval(), false, 'same-count intent replacement invalidates approval');
    assert.equal(
      p.content.setRecordSavingOperation(PROVIDER_CREDENTIAL_SAVING_OPERATION, input, false),
      true,
    );
    assert.equal(p.content.level.state.entry.saveReady, false);
    const report = entryDirtyClosePresentation(p.level, 'EN', r).reviewChanges();
    assert.equal(report.count, 1);
    assert.equal(report.nodes[0].children[0].id, 'protected-operations');
    assert.equal(report.nodes[0].children[0].count, 1);
    assert.deepEqual(entryPageDirtyClosePresentation(r, 'EN', null).reviewChanges(), report);
    assert.equal(JSON.stringify(report).includes(input.clientSecret), false);
    assert.equal(JSON.stringify(report).includes(input.clientId), false);
    assert.equal(JSON.stringify(report).includes(input.proofId), false);
    assert.equal(await p.content.save(), null);
    assert.equal(
      p.content.setRecordSavingOperation(PROVIDER_CREDENTIAL_SAVING_OPERATION, null),
      true,
    );
    assert.equal(p.level.state.entry.pendingProtectedOperationCount, 0);
    assert.equal(p.level.state.entry.dirty, false);
    assert.equal(entryDirtyClosePresentation(p.level, 'EN', r).reviewChanges(), null);
    assert.equal(
      p.content.setRecordSavingOperation(PROVIDER_CREDENTIAL_SAVING_OPERATION, input, true),
      true,
    );
    assert.equal(p.content.level.state.entry.saveReady, true);
    assert.equal(JSON.stringify(p.content.level).includes(input.clientSecret), false);
    const saved = await p.content.save();
    assert.equal(saved.credentialsVerified, true);
    assert.deepEqual(updates(api)[0].payload.record, {});
    assert.deepEqual(updates(api)[0].payload.operations, {
      [PROVIDER_CREDENTIAL_SAVING_OPERATION]: input,
    });
    assert.equal(p.content.level.state.entry.dirty, false);
    assert.equal(p.content.level.state.entry.pendingProtectedOperationCount, 0);
  } finally {
    p?.dispose();
    r.dispose();
  }
});

/** A5a exercises the real native Entry and the shared browser transport together. */
async function sessionSavingFixture({
  creating = false,
  host = 'popup',
  onPost,
  recover,
  onCsrf,
  mutationGeneration = () => 0,
}) {
  const { createUiBrowserSurfaceResourcePort, registerUiBrowserSessionRecovery } =
    await import('../../dist/browser/surface-resource-port.js');
  const { runtimeUserWithoutPlatform } =
    await import('../../dist/authorization/ui-authorization.js');
  const r = root();
  const identity = { id: OTHER, name: 'Owner', role: 'Admin' };
  const projectOwner = () =>
    r.setUser(runtimeUserWithoutPlatform(identity, r.currentPlatformId), 'password');
  projectOwner();
  const posts = [];
  let csrf = 0;
  let recoveryCount = 0;
  const unregister = registerUiBrowserSessionRecovery(async () => {
    recoveryCount++;
    return recover({ r, projectOwner });
  }, mutationGeneration);
  const api = createUiBrowserSurfaceResourcePort(
    async (url, init) => {
      if (url.endsWith('/csrf')) {
        csrf++;
        return onCsrf ? onCsrf(csrf) : Response.json({ data: { csrfToken: `csrf-${csrf}` } });
      }
      if (url.includes('/entry-save/')) {
        posts.push({ body: init.body, headers: new Headers(init.headers) });
        return onPost(posts.length);
      }
      if (url.includes('/entry-draft/'))
        return Response.json({
          success: true,
          data: {
            name: 'Draft',
            fullName: 'Draft Application',
            version: '0.0.1',
            enabled: true,
            __surfaceCapabilities: { create: true },
          },
        });
      if (url.includes('/entry/')) return Response.json({ success: true, data: app() });
      if (url.includes('/related/'))
        return Response.json({ success: true, data: { rows: [], total: 0, complete: true } });
      throw Error(`Unexpected ${url}`);
    },
    () => r.currentPlatformId,
  );
  let p;
  try {
    p = pageFor(r, api, {
      host,
      ...(creating
        ? { invocation: { recordId: 'new', purpose: 'create' }, enableCreate: true }
        : {}),
    });
    await loaded(p);
    await p.content.setField('name', 'Pending');
    assert.equal(p.content.level.state.entry.saveReady, true);
    return {
      r,
      p,
      posts,
      get recoveryCount() {
        return recoveryCount;
      },
      close() {
        unregister();
        p.dispose();
        r.dispose();
      },
    };
  } catch (error) {
    unregister();
    p?.dispose();
    r.dispose();
    throw error;
  }
}

const sessionExpired = (code = 'SESSION_EXPIRED', execution = 'rejected-before-dispatch') =>
  Response.json(
    { success: false, error: { code, message: 'Expired', execution } },
    { status: 401 },
  );
const confirmedSave = () => Response.json({ success: true, data: app('Pending') });

/** Use the actual native semantic decision and the same page callback as both hosts. */
function pageExitDecision(f, onRestoredCreate) {
  const coordinator = new UiDirtyCloseCoordinator();
  let decision;
  let exits = 0;
  let discardApproved;
  let reports = 0;
  coordinator.requestExit(
    () => dirtyEntryInUiChain(f.r.context) !== null,
    (discarded) => {
      exits++;
      discardApproved = discarded;
    },
    {
      open(name, invocation) {
        if (name === 'semantic.changeReport') {
          assert.ok(invocation.params.report.count);
          reports++;
          return {};
        }
        assert.equal(name, 'semantic.unsavedChanges');
        decision = new Ctx2UiPopupRuntime(f.r, UNSAVED_CHANGES_POPUP, {
          parent: f.p.surface,
          invocation,
        });
        return {
          isOpen: () => decision.isActive,
          onEvent: (listener) => decision.onPresentationEvent(listener),
          setBusy: (busy) => decision.setBusy(busy),
          close: () => decision.dispose(),
        };
      },
    },
    entryPageDirtyClosePresentation(f.r, 'EN', f.p, onRestoredCreate),
  );
  return {
    decision,
    get exits() {
      return exits;
    },
    get discardApproved() {
      return discardApproved;
    },
    get reports() {
      return reports;
    },
  };
}

test('page dirty-close reviews and saves a Create through ReSignIn before the original exit', async () => {
  const f = await sessionSavingFixture({
    creating: true,
    host: 'page',
    onPost: (n) => (n === 1 ? sessionExpired() : confirmedSave()),
    recover: ({ projectOwner }) => {
      projectOwner();
      return true;
    },
  });
  let h;
  const handoffs = [];
  try {
    h = pageExitDecision(f, (record) => {
      assert.equal(h.decision.isActive, false, 'handoff follows decision disposal');
      assert.equal(h.exits, 0, 'handoff precedes the requested exit');
      handoffs.push(record);
    });
    assert.equal(h.decision.level.state.actions.save, true);
    h.decision.requestAction('review');
    assert.equal(h.reports, 1);
    h.decision.requestAction('save');
    assert.equal(h.decision.level.state.busy, true);
    h.decision.requestAction('save');
    h.decision.requestAction('discard');
    for (let i = 0; i < 80 && h.decision.isActive; i++) await tick();
    assert.equal(h.decision.isActive, false);
    assert.equal(handoffs.length, 1);
    assert.equal(handoffs[0].id, ID);
    assert.equal(h.exits, 1);
    assert.equal(h.discardApproved, false, 'Save does not authorize discarding future edits');
    assert.equal(f.recoveryCount, 1);
    assert.equal(f.posts.length, 2);
    assert.equal(f.posts[0].body, f.posts[1].body);
    assert.equal(f.p.level.state.entry.dirty, false);
    assert.equal(f.p.level.state.entry.mode, 'edit');
  } finally {
    h?.decision.dispose();
    f.close();
  }
});

test('only explicit Discard approves losing the current native draft', async () => {
  const f = await sessionSavingFixture({
    creating: true,
    host: 'page',
    onPost: () => confirmedSave(),
    recover: () => false,
  });
  let h;
  try {
    h = pageExitDecision(f);
    h.decision.requestAction('discard');
    assert.equal(h.decision.isActive, false);
    assert.equal(h.exits, 1);
    assert.equal(h.discardApproved, true);
    assert.equal(f.posts.length, 0);
    assert.equal(f.p.level.state.entry.dirty, true);
  } finally {
    h?.decision.dispose();
    f.close();
  }
});

test('page dirty-close returns to the intact Entry when Save outcome needs recovery', async () => {
  const f = await sessionSavingFixture({
    creating: true,
    host: 'page',
    onPost: (n) => {
      if (n === 1) throw Error('Lost response');
      return confirmedSave();
    },
    recover: () => false,
  });
  let h;
  const handoffs = [];
  try {
    h = pageExitDecision(f, (record) => handoffs.push(record));
    h.decision.requestAction('save');
    for (let i = 0; i < 80 && h.decision.isActive; i++) await tick();
    assert.equal(h.decision.isActive, false);
    assert.equal(handoffs.length, 0);
    assert.equal(h.exits, 0);
    assert.equal(f.p.level.state.entry.saveRecoveryAction, 'recover');
    assert.equal(f.p.level.data.current.name, 'Pending');
    assert.equal(entryPageDirtyClosePresentation(f.r, 'EN', f.p).canExit(), false);
    assert.equal((await f.p.resumeSave()).id, ID);
    assert.equal(f.posts.length, 2);
    assert.equal(h.exits, 0);
  } finally {
    h?.decision.dispose();
    f.close();
  }
});

for (const host of ['page', 'popup']) {
  test(`direct changed Create from Pending Changes only hands off a restored ${host} page`, async () => {
    const f = await sessionSavingFixture({
      creating: true,
      host,
      onPost: () =>
        Response.json({
          success: true,
          data: { ...app('Later edit'), __recordSavingReplayChanged: true },
        }),
      recover: () => false,
    });
    let h;
    const handoffs = [];
    try {
      h = pageExitDecision(f, (record, notice) => {
        assert.equal(h.decision.isActive, false, 'handoff follows decision disposal');
        handoffs.push({ record, notice });
      });
      h.decision.requestAction('save');
      for (let i = 0; i < 80 && h.decision.isActive; i++) await tick();
      assert.equal(h.decision.isActive, false);
      assert.equal(h.exits, 0, 'changed receipt never approves the original exit');
      assert.equal(handoffs.length, host === 'page' ? 1 : 0);
      if (host === 'page') {
        assert.equal(handoffs[0].record.id, ID);
        assert.equal(handoffs[0].record.name, 'Later edit');
        assert.match(handoffs[0].notice, /changed since/);
      }
      assert.match(f.p.level.state.entry.saveNotice, /changed since/);
      assert.equal(f.p.level.state.entry.dirty, false);
      assert.equal(f.p.level.state.entry.mode, 'edit');
      assert.equal(f.posts.length, 1);
    } finally {
      h?.decision.dispose();
      f.close();
    }
  });
}

test('page dirty-close callback never saves or reviews a replacement physical owner', async () => {
  const r = root();
  let first, replacement;
  try {
    const api = port();
    first = pageFor(r, api);
    await loaded(first);
    await first.setField('name', 'First draft');
    const decision = entryPageDirtyClosePresentation(r, 'EN', first);
    assert.equal(decision.canSave(), true);
    first.dispose();
    replacement = pageFor(r, api);
    await loaded(replacement);
    await replacement.setField('name', 'Replacement draft');
    assert.equal(decision.canExit(), false);
    assert.equal(decision.canSave(), false);
    assert.equal(decision.reviewChanges(), null);
    assert.equal(await decision.save(), false);
    assert.equal(updates(api).length, 0);
    assert.equal(replacement.level.data.current.name, 'Replacement draft');
  } finally {
    replacement?.dispose();
    first?.dispose();
    r.dispose();
  }
});

for (const creating of [false, true]) {
  test(`A5a ${creating ? 'Create' : 'Update'} resumes the exact immutable Save after ReSignIn`, async () => {
    let release;
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    const f = await sessionSavingFixture({
      creating,
      onPost: (n) => (n === 1 ? sessionExpired() : confirmedSave()),
      recover: async ({ projectOwner }) => {
        await pending;
        projectOwner(); // same native account refresh preserves the mounted Entry
        return true;
      },
    });
    try {
      const save = f.p.content.save();
      for (let i = 0; i < 30 && !f.recoveryCount; i++) await tick();
      assert.equal(f.recoveryCount, 1);
      assert.equal(f.p.content.level.state.entry.saving, true);
      assert.equal(await f.p.content.save(), null);
      await f.p.content.setField('name', 'Must not replace snapshot');
      assert.equal(f.p.content.level.data.current.name, 'Pending');
      release();
      assert.equal((await save).name, 'Pending');
      assert.equal(f.posts.length, 2);
      assert.equal(f.posts[0].body, f.posts[1].body);
      assert.equal(JSON.parse(f.posts[1].body).recordId, creating ? null : ID);
      assert.equal(f.posts[0].headers.get('x-manatos-csrf'), 'csrf-1');
      assert.equal(f.posts[1].headers.get('x-manatos-csrf'), 'csrf-2');
      assert.equal(f.posts[1].headers.get('x-manatos-expected-user-id'), OTHER);
      assert.equal(f.p.content.level.state.entry.dirty, false);
    } finally {
      release();
      f.close();
    }
  });
}

for (const scenario of ['cancel', 'second expiry', 'unknown expiry', 'wrong account']) {
  test(`A5a ${scenario} cannot silently resubmit a Save`, async () => {
    const f = await sessionSavingFixture({
      onPost: () =>
        sessionExpired(
          'SESSION_EXPIRED',
          scenario === 'unknown expiry' ? 'unknown' : 'rejected-before-dispatch',
        ),
      recover: ({ r }) => {
        if (scenario === 'wrong account') r.setUser(null);
        return scenario !== 'cancel';
      },
    });
    try {
      assert.equal(await f.p.content.save(), null);
      assert.equal(f.posts.length, scenario === 'second expiry' ? 2 : 1);
      assert.equal(f.recoveryCount, scenario === 'unknown expiry' ? 0 : 1);
      if (scenario === 'wrong account') {
        assert.equal(f.p.isActive, false);
      } else {
        const { state, data } = f.p.content.level;
        assert.equal(data.current.name, 'Pending');
        assert.equal(data.original.name, 'Original');
        assert.equal(state.entry.saving, false);
        assert.equal(state.entry.dirty, true);
        assert.equal(state.entry.saveReady, scenario !== 'unknown expiry');
      }
    } finally {
      f.close();
    }
  });
}

test('A5a platform and owner changes during CSRF prevent the write dispatch', async () => {
  const { createUiBrowserSurfaceResourcePort } =
    await import('../../dist/browser/surface-resource-port.js');
  for (const change of ['platform', 'owner']) {
    let platform = 'protocrm';
    let active = true;
    let posts = 0;
    const api = createUiBrowserSurfaceResourcePort(
      async (url) => {
        if (url.endsWith('/csrf')) {
          if (change === 'platform') platform = 'panoptes';
          else active = false;
          return Response.json({ data: { csrfToken: 'csrf' } });
        }
        posts++;
        return confirmedSave();
      },
      () => platform,
    );
    await assert.rejects(
      api.request(
        {
          kind: 'sysbo.entry-save',
          entityKey: 'sys-applications',
          payload: savePayload(),
        },
        { shouldContinue: () => active },
      ),
      { code: 'SAVE_CONTINUATION_CANCELLED', execution: 'rejected-before-dispatch' },
    );
    assert.equal(posts, 0);
  }
});

test('A5a Node Save retains structured API rejection codes and marks only authentic pre-dispatch expiry', async () => {
  const { requestAuthenticatedSysBOEntrySave } =
    await import('../../dist/node/resources/sysbo-list.js');
  const previous = globalThis.fetch;
  try {
    for (const [status, code, execution] of [
      [401, 'INVALID_ACCESS_TOKEN', 'rejected-before-dispatch'],
      [401, 'AUTHENTICATION_REQUIRED', 'rejected-before-dispatch'],
      [401, 'INVALID_CREDENTIALS', 'rejected'],
      [409, 'RECORD_SAVE_REVISION_CONFLICT', 'rejected'],
      [409, 'RECORD_SAVE_SUBMISSION_CONFLICT', 'rejected'],
      [403, 'FORBIDDEN', 'rejected'],
    ]) {
      globalThis.fetch = async () =>
        Response.json({ success: false, error: { code, message: 'Rejected' } }, { status });
      await assert.rejects(
        requestAuthenticatedSysBOEntrySave(
          'https://api.example',
          'TOKEN',
          'sys-applications',
          savePayload(),
        ),
        { status, code, execution },
      );
    }
  } finally {
    globalThis.fetch = previous;
  }
});

const saveRejected = (code) =>
  Response.json(
    { success: false, error: { code, message: code, execution: 'rejected' } },
    { status: 409 },
  );

test('A5b uncertain Create recovers only its identity, never resubmits the mutation', async () => {
  const f = await sessionSavingFixture({
    creating: true,
    onPost: (n) => {
      if (n === 1) throw Error('Lost response');
      return confirmedSave();
    },
    recover: () => false,
  });
  try {
    assert.equal(await f.p.content.save(), null);
    assert.equal(f.p.level.state.entry.saveRecoveryAction, 'recover');
    assert.equal(await f.p.content.save(), null);
    await f.p.content.setField('name', 'Must stay immutable');
    assert.equal(f.p.level.data.current.name, 'Pending');
    const saved = await f.p.content.resumeSave();
    assert.equal(saved.id, ID);
    assert.equal(f.posts.length, 2);
    assert.deepEqual(JSON.parse(f.posts[1].body), {
      submissionId: JSON.parse(f.posts[0].body).submissionId,
      recover: true,
    });
    assert.equal(f.p.level.state.entry.dirty, false);
    assert.equal(f.p.level.state.entry.saveRecoveryAction, null);
  } finally {
    f.close();
  }
});

test('A5b definitive noncommit releases the original draft for a fresh submission', async () => {
  const f = await sessionSavingFixture({
    onPost: (n) => {
      if (n === 1) throw Error('Lost response');
      return n === 2 ? saveRejected('RECORD_SAVE_NOT_COMMITTED') : confirmedSave();
    },
    recover: () => false,
  });
  try {
    await f.p.content.save();
    assert.equal(await f.p.content.resumeSave(), null);
    assert.equal(f.p.level.state.entry.saveReady, true);
    assert.equal(f.p.level.data.current.name, 'Pending');
    assert.equal(f.p.level.data.original.name, 'Original');
    assert.match(f.p.level.state.entry.saveNotice, /did not commit/);
    assert.equal(f.posts.length, 2);
    assert.equal((await f.p.content.save()).id, ID);
    assert.notEqual(
      JSON.parse(f.posts[2].body).submissionId,
      JSON.parse(f.posts[0].body).submissionId,
    );
  } finally {
    f.close();
  }
});

test('A5b revision conflict retains the draft until explicit discard and reload', async () => {
  const f = await sessionSavingFixture({
    onPost: () => saveRejected('RECORD_SAVE_REVISION_CONFLICT'),
    recover: () => false,
  });
  try {
    await f.p.content.save();
    assert.equal(f.p.level.state.entry.saveRecoveryAction, 'reload');
    assert.equal(f.p.level.data.current.name, 'Pending');
    assert.equal(await f.p.content.save(), null);
    await f.p.content.resumeSave();
    assert.equal(f.p.level.data.current.name, 'Original');
    assert.equal(f.p.level.state.entry.saveRecoveryAction, null);
    assert.equal(f.posts.length, 1);
  } finally {
    f.close();
  }
});

test('A5b replay of a changed record does not trigger automatic close', async () => {
  const f = await sessionSavingFixture({
    onPost: (n) => {
      if (n === 1) throw Error('Lost response');
      return Response.json({
        success: true,
        data: { ...app('Later edit'), __recordSavingReplayChanged: true },
      });
    },
    recover: () => false,
  });
  try {
    await f.p.content.save();
    assert.equal(await f.p.content.resumeSave(), null);
    assert.equal(f.p.level.data.current.name, 'Later edit');
    assert.match(f.p.level.state.entry.saveNotice, /changed since/);
    assert.equal(f.p.level.state.entry.dirty, false);
    assert.equal(f.p.level.state.entry.recoveryFailed, false);
    assert.equal(Object.hasOwn(f.p.level.data.current, '__recordSavingReplayChanged'), false);
  } finally {
    f.close();
  }
});

test('A5c post-Save baseline replaces references, catalogue status, variants and unchanged related projections', async () => {
  const r = root();
  let p;
  try {
    const stale = { id: OTHER, name: 'Stale' };
    const fresh = { id: OTHER, name: 'Fresh' };
    const collection = (rows) => ({ rows, total: rows.length, complete: true, references: {} });
    const api = port({
      initial: {
        ...app(),
        references: { 'sys-applications': [stale] },
        __referenceCatalogueStatus: { 'sys-applications': 'partial' },
        relatedCollections: { licenses: collection([stale]) },
        imageVariants: { old: 'thumbnail' },
      },
      update: () => ({
        ...app('Saved'),
        __recordRevision: 'committed',
        __surfaceCapabilities: { read: true, update: false },
        references: { 'sys-applications': [fresh] },
        imageVariants: { new: 'thumbnail' },
        __referenceCatalogueStatus: { 'sys-principals': 'unauthorized' },
      }),
    });
    const request = api.request.bind(api);
    let relatedContinuation;
    api.request = async (q, opts) => {
      if (q.kind === 'sysbo.related') {
        api.calls.push(q);
        assert.equal(q.collectionKey, 'licenses');
        // The real browser transport checks this after a session renewal.
        await tick();
        relatedContinuation = opts.shouldContinue();
        return collection([fresh]);
      }
      return request(q, opts);
    };
    p = pageFor(r, api);
    await loaded(p);
    assert.equal(p.level.data.relatedCollections.licenses.rows[0].name, 'Stale');
    await p.content.setField('name', 'Pending');
    assert.equal((await p.content.save()).id, ID);
    for (let i = 0; i < 30 && p.level.data.relatedCollections.licenses?.loading; i++) await tick();
    assert.equal(p.level.state.entry.mode, 'view');
    assert.equal(p.level.state.entry.dirty, false);
    assert.equal(p.level.data.references['sys-applications'][0].name, 'Fresh');
    assert.deepEqual(
      { ...p.level.data.referenceCatalogueStatus },
      { 'sys-principals': 'unauthorized' },
    );
    assert.deepEqual({ ...p.level.data.imageVariants }, { new: 'thumbnail' });
    assert.equal(p.level.data.relatedCollections.licenses.rows[0].name, 'Fresh');
    assert.equal(api.calls.filter((q) => q.kind === 'sysbo.related').length, 1);
    assert.equal(relatedContinuation, true, 'the committed record owns its related read');
    await p.content.setField('name', 'Not authorized');
    assert.equal(p.level.data.current.name, 'Saved');
    assert.equal(await p.content.save(), null);
    assert.equal(updates(api).length, 1);
  } finally {
    p?.dispose();
    r.dispose();
  }
});

test('A5c read permission lost after confirmed Save clears all previous Entry data', async () => {
  const r = root();
  let p;
  try {
    const api = port({
      initial: {
        ...app(),
        references: { 'sys-applications': [{ id: OTHER, name: 'Old reference' }] },
        __referenceCatalogueStatus: { 'sys-applications': 'partial' },
        imageVariants: { old: 'thumbnail' },
      },
      update: () => ({
        id: ID,
        __recordRevision: 'committed',
        __saveRefreshRequired: true,
        __surfaceCapabilities: { read: false },
      }),
    });
    p = pageFor(r, api);
    await loaded(p);
    await p.content.setField('name', 'Pending');
    assert.equal(await p.content.save(), null);
    assert.equal(p.level.data.original, null);
    assert.equal(p.level.data.current, null);
    for (const key of [
      'references',
      'referenceCatalogueStatus',
      'imageVariants',
      'relatedCollections',
      'history',
    ])
      assert.deepEqual(Object.keys(p.level.data[key]), [], key);
    assert.equal(p.level.state.entry.permissions.read, false);
    assert.doesNotMatch(p.level.state.entry.caption, /Pending|Old reference/);
    assert.equal(p.level.state.entry.dirty, false);
    assert.equal(p.level.state.entry.saveReady, false);
    assert.equal(p.level.state.entry.saveRecoveryAction, 'refresh');
    assert.match(p.level.state.entry.error, /committed.*no longer available/i);
    assert.equal(await p.content.save(), null);
    assert.equal(updates(api).length, 1);
  } finally {
    p?.dispose();
    r.dispose();
  }
});

test('A5c denied Update preserves draft until explicit reload and never keeps revoked read data', async () => {
  const { UiSurfaceResourceFailure } = await import('../../dist/runtime/surface/resource-port.js');
  for (const readLost of [true, false]) {
    const r = root();
    let p;
    let reads = 0;
    try {
      const api = port({
        update: () => {
          throw new UiSurfaceResourceFailure(403, 'Denied', 'FORBIDDEN', 'rejected');
        },
      });
      const request = api.request.bind(api);
      api.request = async (q, opts) => {
        if (q.kind === 'sysbo.entry' && ++reads > 1)
          return {
            ...app('Authoritative'),
            __surfaceCapabilities: { read: !readLost, update: false },
          };
        return request(q, opts);
      };
      p = pageFor(r, api);
      await loaded(p);
      await p.content.setField('name', 'Pending');
      assert.equal(await p.content.save(), null);
      assert.equal(p.level.state.entry.saveRecoveryAction, 'reload');
      assert.equal(p.level.data.current.name, 'Pending');
      assert.equal(p.level.state.entry.dirty, true);
      assert.equal(await p.content.save(), null);
      assert.equal(await p.content.resumeSave(), null);
      assert.equal(p.level.state.entry.mode, 'view');
      assert.equal(p.level.state.entry.dirty, false);
      assert.equal(p.level.state.entry.saveReady, false);
      assert.equal(p.level.data.current?.name ?? null, readLost ? null : 'Authoritative');
      assert.equal(updates(api).length, 1);
    } finally {
      p?.dispose();
      r.dispose();
    }
  }
});

test('A5c Node Save distinguishes committed refresh failures from write failures and reauthorizes the projection', async () => {
  const { requestAuthenticatedSysBOEntrySave } =
    await import('../../dist/node/resources/sysbo-list.js');
  const previous = globalThis.fetch;
  try {
    for (const scenario of ['denied-read', 'denied-capability', 'unavailable', 'changed']) {
      const calls = [];
      globalThis.fetch = async (url, init) => {
        calls.push({ url, init });
        if (init.method === 'POST')
          return Response.json({ success: true, data: app('Do not leak old projection') });
        if (url.endsWith('/$capabilities'))
          return scenario === 'denied-capability'
            ? Response.json({}, { status: 403 })
            : Response.json({ data: { capabilities: { read: true, update: false } } });
        if (scenario === 'denied-read') return Response.json({}, { status: 403 });
        if (scenario === 'unavailable') throw Error('Read failed');
        return Response.json({ data: { ...app('Later edit'), __recordRevision: 'later' } });
      };
      const result = await requestAuthenticatedSysBOEntrySave(
        'https://api.example',
        'user-token',
        'sys-applications',
        savePayload(),
      );
      assert.equal(calls.filter(({ init }) => init.method === 'POST').length, 1);
      assert.ok(
        calls
          .slice(1)
          .every(
            ({ init }) => new Headers(init.headers).get('authorization') === 'Bearer user-token',
          ),
      );
      assert.equal(result.id, ID);
      if (scenario === 'changed') {
        assert.equal(result.__recordSavingReplayChanged, true);
        assert.equal(result.name, 'Later edit');
        assert.equal(result.__surfaceCapabilities.update, false);
      } else {
        assert.equal(result.__saveRefreshRequired, true);
        assert.equal(result.__recordRevision, 'loaded-revision');
        assert.equal(result.name, undefined);
        assert.equal(
          result.__surfaceCapabilities?.read,
          scenario === 'unavailable' ? undefined : false,
        );
      }
    }
  } finally {
    globalThis.fetch = previous;
  }
});

test('A5c changed receipt remains a changed receipt after a failed committed refresh', async () => {
  const r = root();
  let p;
  try {
    const api = port({
      update: () => ({
        id: ID,
        __recordRevision: 'later',
        __saveRefreshRequired: true,
        __recordSavingReplayChanged: true,
        __recordSavingNotice: 'Invitation delivery failed.',
      }),
    });
    p = pageFor(r, api);
    await loaded(p);
    await p.content.setField('name', 'Pending');
    assert.equal(await p.content.save(), null);
    assert.equal(p.level.state.entry.saveRecoveryAction, 'refresh');
    const request = api.request.bind(api);
    api.request = async (q, opts) =>
      q.kind === 'sysbo.entry'
        ? { ...app('Later edit'), __recordRevision: 'later' }
        : request(q, opts);
    assert.equal(await p.content.resumeSave(), null, 'changed receipt must not auto-close');
    assert.equal(p.level.data.current.name, 'Later edit');
    assert.match(p.level.state.entry.saveNotice, /changed since/);
    assert.match(p.level.state.entry.saveNotice, /Invitation delivery failed/);
    assert.equal(p.level.state.entry.saveRecoveryAction, null);
    assert.equal(updates(api).length, 1);
  } finally {
    p?.dispose();
    r.dispose();
  }
});

// A5d uses real mounted CTX2 owners, not a second refresh engine.
async function until(predicate, message) {
  for (let i = 0; i < 150 && !predicate(); i++) await tick();
  assert.ok(predicate(), message);
}
test('A5d committed Entry refreshes List and rejects an older in-flight response, retaining query and selection', async () => {
  const { Ctx2UiListRuntime } = await import('../../dist/components/list/Ctx2ListRuntime.js');
  const r = root();
  const reads = [];
  let list, child;
  const response = (name) => ({
    items: [{ id: ID, name }],
    paging: { total: 1, page: 1, pageSize: 10, totalPages: 1 },
    references: {},
    imageVariants: {},
  });
  try {
    list = new Ctx2UiListRuntime(
      r,
      'sys-applications',
      {
        request(q) {
          return new Promise((resolve) => reads.push({ q, resolve }));
        },
      },
      { invocation: { behavior: { selection: 'multiple' } } },
    );
    reads[0].resolve(response('Initial'));
    await until(() => !list.level.state.list.loading, 'initial list');
    assert.equal(list.selectRow(ID), true);
    list.setSearch('match');
    assert.equal(reads.length, 2);
    child = pageFor(r, port({ update: () => app('Saved') }), { parent: list.surface });
    await loaded(child);
    await child.content.setField('name', 'Saved');
    assert.ok(await child.content.save());
    await until(() => reads.length === 3, 'committed List refresh');
    assert.deepEqual(reads[2].q.query, reads[1].q.query);
    reads[2].resolve(response('Saved'));
    await until(() => !list.level.state.list.loading, 'refreshed list');
    reads[1].resolve(response('Obsolete'));
    await tick();
    await tick();
    assert.equal(list.level.data.list[0].name, 'Saved');
    assert.deepEqual(list.level.data.listModel.selectedIds, [ID]);
    assert.equal(list.level.data.filters.search, 'match');
  } finally {
    child?.dispose();
    list?.dispose();
    r.dispose();
  }
});

for (const scenario of ['clean', 'dirty', 'conflict', 'permission']) {
  test(`A5d nested commit defers parent refresh until child closes: ${scenario}`, async () => {
    const r = root();
    let parent, child;
    let reads = 0,
      committed = false;
    try {
      const api = port();
      const request = api.request.bind(api);
      api.request = async (q) => {
        if (q.kind === 'sysbo.entry') {
          reads++;
          return {
            ...app(committed ? 'Refreshed' : 'Original'),
            __recordRevision:
              committed && ['clean', 'conflict'].includes(scenario)
                ? 'next-revision'
                : 'loaded-revision',
            __surfaceCapabilities: {
              read: true,
              update: !(committed && scenario === 'permission'),
            },
            references: {
              'sys-applications': [
                { id: OTHER, name: committed ? 'Fresh caption' : 'Old caption' },
              ],
            },
          };
        }
        return request(q);
      };
      parent = pageFor(r, api);
      await loaded(parent);
      if (scenario !== 'clean') await parent.content.setField('name', 'Draft');
      child = pageFor(
        r,
        port({
          initial: { ...app('Child'), id: OTHER },
          update: () => {
            committed = true;
            return { ...app('Child saved'), id: OTHER };
          },
        }),
        { parent: parent.surface, invocation: { recordId: OTHER } },
      );
      await loaded(child);
      await child.content.setField('name', 'Child saved');
      assert.ok(await child.content.save());
      await tick();
      assert.equal(reads, 1, 'must not interrupt child handoff');
      child.dispose();
      child = undefined;
      await until(
        () => reads === 2 && !parent.level.state.entry.loading,
        'parent refresh after child close',
      );
      if (scenario === 'clean') {
        assert.equal(parent.level.data.current.name, 'Refreshed');
        assert.equal(parent.level.state.entry.dirty, false);
      } else {
        assert.equal(parent.level.data.current.name, 'Draft');
        assert.equal(parent.level.data.original.name, 'Original');
        assert.equal(parent.level.state.entry.dirty, true);
        assert.equal(parent.level.state.entry.saveReady, scenario === 'dirty');
        assert.equal(
          parent.level.state.entry.saveRecoveryAction,
          scenario === 'dirty' ? null : 'reload',
        );
        if (scenario === 'permission') {
          assert.equal(parent.level.state.entry.mode, 'view');
          assert.equal(parent.level.state.fields.name.editable, false);
        }
      }
    } finally {
      child?.dispose();
      parent?.dispose();
      r.dispose();
    }
  });
}

test('A5d confirmed child Create preserves parent reference handoff and refreshes bounded selected caption without grants', async () => {
  const r = root();
  let parent, child;
  let reads = 0,
    committed = false,
    finishOldChoice;
  try {
    parent = new Ctx2UiEntryPageRuntime(r, 'sys-licenses', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      enableUpdate: true,
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.entry') {
            reads++;
            return {
              id: ID,
              name: 'License',
              principalId: null,
              applicationId: null,
              validFrom: '2026-01-01',
              validUntil: '2027-01-01',
              validityDuration: { years: 1, months: 0, days: 0 },
              status: 'Active',
              quantity: 1,
              __recordRevision: 'loaded-revision',
              __surfaceCapabilities: { update: true },
              references: { 'sys-applications': [] },
            };
          }
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          if (q.kind === 'sysbo.reference-choice') {
            if (!committed)
              return new Promise((resolve) => {
                finishOldChoice = resolve;
              });
            return {
              id: OTHER,
              name: 'Created',
              __referenceFieldAvailability: { applicationId: true },
            };
          }
          if (q.kind === 'sysbo.references')
            return {
              'sys-applications': {
                [OTHER]: {
                  id: OTHER,
                  name: 'Fresh caption',
                  __referenceFieldAvailability: { applicationId: true },
                },
              },
            };
          if (q.kind === 'sysbo.expression-function') return { value: null };
          throw Error(q.kind);
        },
      },
    });
    await loaded(parent);
    const oldChoice = parent.selectAuthorizedReference('applicationId', 'sys-applications', OTHER);
    await until(() => !!finishOldChoice, 'pending older reference choice');
    const draft = { ...app('Draft'), __surfaceCapabilities: { create: true } };
    delete draft.id;
    delete draft.__recordRevision;
    child = pageFor(
      r,
      {
        async request(q) {
          if (q.kind === 'sysbo.entry-draft') return draft;
          if (q.kind === 'sysbo.entry-save') {
            committed = true;
            return { ...app('Created'), id: OTHER };
          }
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          throw Error(q.kind);
        },
      },
      {
        parent: parent.surface,
        invocation: { recordId: 'new', purpose: 'create' },
        enableCreate: true,
      },
    );
    await loaded(child);
    await child.content.setField('name', 'Created');
    const saved = await child.content.create();
    assert.ok(saved);
    assert.ok(committed);
    finishOldChoice({
      id: OTHER,
      name: 'Stale choice',
      __referenceFieldAvailability: { applicationId: true },
    });
    assert.equal(await oldChoice, false, 'stale authorization response must not apply');
    assert.equal(
      await parent.acceptCreatedReference('applicationId', 'sys-applications', saved),
      true,
    );
    assert.equal(reads, 1);
    child.dispose();
    child = undefined;
    await until(() => reads === 2 && !parent.level.state.entry.loading, 'refresh after handoff');
    assert.equal(parent.level.data.current.applicationId, OTHER);
    assert.equal(parent.level.data.original.applicationId, null);
    const ref = parent.level.data.references['sys-applications'].find((row) => row.id === OTHER);
    assert.equal(ref.name, 'Fresh caption');
    assert.equal(ref.__referenceFieldAvailability, undefined);
  } finally {
    child?.dispose();
    parent?.dispose();
    r.dispose();
  }
});

test('A5d dirty related collections retain original draft evidence separately from fresh authorized rows', async () => {
  const r = root();
  let parent, child;
  let reads = 0,
    committed = false;
  const collection = (rows) => ({
    rows,
    total: rows.length,
    complete: true,
    writeAllowed: true,
    references: {},
    error: null,
  });
  try {
    parent = new Ctx2UiEntryPageRuntime(r, 'sys-principals', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      enableUpdate: true,
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.entry') {
            reads++;
            return {
              id: ID,
              name: 'Company',
              principalType: 'Company',
              parentId: null,
              rootId: null,
              enabled: true,
              __recordRevision: 'loaded-revision',
              __surfaceCapabilities: { read: true, update: true },
              relatedCollections: {
                emailAddresses: collection([
                  {
                    id: OTHER,
                    address: committed ? 'remote@example.test' : 'original@example.test',
                  },
                ]),
                telephones: collection(
                  committed ? [{ id: OTHER, name: 'New phone', number: '12345' }] : [],
                ),
              },
            };
          }
          if (q.kind === 'sysbo.related') return collection([]);
          if (q.kind === 'sysbo.expression-function') return { value: null };
          throw Error(q.kind);
        },
      },
    });
    await loaded(parent);
    await until(() => !parent.level.state.entry.calcsPending, 'calculation baseline');
    assert.equal(
      parent.setRelatedCollectionRows('emailAddresses', [{ address: 'draft@example.test' }]),
      true,
    );
    const before = structuredClone(parent.level.data.relatedCollections.emailAddresses);
    child = pageFor(
      r,
      port({
        initial: { ...app('Child'), id: OTHER },
        update: () => {
          committed = true;
          return { ...app('Child saved'), id: OTHER };
        },
      }),
      { parent: parent.surface, invocation: { recordId: OTHER } },
    );
    await loaded(child);
    await child.content.setField('name', 'Child saved');
    assert.ok(await child.content.save());
    child.dispose();
    child = undefined;
    await until(() => reads === 2 && !parent.level.state.entry.loading, 'related refresh');
    const after = parent.level.data.relatedCollections.emailAddresses;
    assert.deepEqual(after.draftBaselineRows, before.rows);
    assert.deepEqual(after.pendingRows, before.pendingRows);
    assert.equal(after.rows[0].address, 'remote@example.test');
    assert.equal(after.writeAllowed, false);
    assert.equal(parent.level.state.entry.recoveryFailed, true);
    assert.equal(parent.level.data.relatedCollections.telephones.rows[0].name, 'New phone');
    assert.equal(parent.level.state.entry.dirty, true);
  } finally {
    child?.dispose();
    parent?.dispose();
    r.dispose();
  }
});

test('A5d rejected and unknown writes do not invalidate; confirmed unavailable write does', async () => {
  const { UiSurfaceResourceFailure } = await import('../../dist/runtime/surface/resource-port.js');
  for (const kind of ['rejected', 'unknown', 'committed']) {
    const r = root();
    let p;
    let notifications = 0;
    try {
      r.registerRecordChangeListener({}, () => notifications++);
      p = pageFor(
        r,
        port({
          update: () => {
            if (kind === 'rejected')
              throw new UiSurfaceResourceFailure(422, 'Invalid', 'INVALID', 'rejected');
            if (kind === 'unknown') throw Error('Network failed');
            throw new UiSurfaceResourceFailure(
              403,
              'Unavailable',
              'RECORD_SAVE_COMMITTED_UNAVAILABLE',
              'rejected',
            );
          },
        }),
      );
      await loaded(p);
      await p.content.setField('name', 'Draft');
      assert.equal(await p.content.save(), null);
      await tick();
      assert.equal(notifications, kind === 'committed' ? 1 : 0);
    } finally {
      p?.dispose();
      r.dispose();
    }
  }
});

test('A5d record notification excludes its source, retired listeners and stale session generations', async () => {
  const r = root(),
    source = {},
    other = {},
    retired = {};
  const calls = [];
  try {
    r.registerRecordChangeListener(source, () => calls.push('source'));
    r.registerRecordChangeListener(other, () => calls.push('other'));
    const stop = r.registerRecordChangeListener(retired, () => calls.push('retired'));
    r.notifyRecordCommitted(source, r.sessionGeneration, r.userSessionGeneration, {
      entityKey: 'sys-users',
      recordId: 'updated-record',
      kind: 'update',
    });
    stop();
    await tick();
    assert.deepEqual(calls, ['other']);
    r.notifyRecordCommitted(source, r.sessionGeneration - 1, r.userSessionGeneration, {
      entityKey: 'sys-users',
      recordId: 'updated-record',
      kind: 'update',
    });
    await tick();
    assert.deepEqual(calls, ['other']);
  } finally {
    r.dispose();
  }
});

test('A6 native Entry and List resource refreshes carry the authenticated owner to the host', async () => {
  const { createUiBrowserSurfaceResourcePort } =
    await import('../../dist/browser/surface-resource-port.js');
  const { Ctx2UiListRuntime } = await import('../../dist/components/list/Ctx2ListRuntime.js');
  const { runtimeUserWithoutPlatform } =
    await import('../../dist/authorization/ui-authorization.js');
  const r = root();
  const requests = [];
  let list, page, draft;
  r.setUser(
    runtimeUserWithoutPlatform({ id: OTHER, name: 'Owner', role: 'Admin' }, r.currentPlatformId),
    'password',
  );
  const resource = createUiBrowserSurfaceResourcePort(
    async (url, init) => {
      requests.push({ url, user: new Headers(init.headers).get('x-manatos-expected-user-id') });
      const data = url.includes('/list/')
        ? {
            items: [{ id: ID, name: 'Original' }],
            paging: { total: 1, page: 1, pageSize: 10, totalPages: 1 },
            references: {},
            imageVariants: {},
          }
        : url.includes('/entry-draft/')
          ? {
              name: 'Draft',
              fullName: 'Draft',
              version: '0.0.1',
              enabled: true,
              __surfaceCapabilities: { create: true },
            }
          : url.includes('/related/')
            ? { rows: [], total: 0, complete: true }
            : app();
      return Response.json({ success: true, data });
    },
    () => r.currentPlatformId,
  );
  try {
    list = new Ctx2UiListRuntime(r, 'sys-applications', resource);
    await until(() => !list.level.state.list.loading, 'initial list');
    page = pageFor(r, resource, { parent: list.surface });
    await loaded(page);
    draft = pageFor(r, resource, {
      parent: page.surface,
      invocation: { recordId: 'new', purpose: 'create' },
      enableCreate: true,
    });
    await loaded(draft);
    r.notifyRecordCommitted({}, r.sessionGeneration, r.userSessionGeneration, {
      entityKey: 'sys-users',
      recordId: 'updated-record',
      kind: 'update',
    });
    await until(
      () =>
        requests.filter(({ url }) => url.includes('/list/')).length >= 2 &&
        requests.filter(({ url }) => url.includes('/entry-draft/')).length >= 2,
      'invalidated resources',
    );
    assert.ok(requests.some(({ url }) => url.includes('/entry/')));
    assert.ok(
      requests.every(({ user }) => user === OTHER),
      JSON.stringify(requests),
    );
  } finally {
    draft?.dispose();
    page?.dispose();
    list?.dispose();
    r.dispose();
  }
});

test('A6 browser transport preserves original owner on related and reference resource reads', async () => {
  const { createUiBrowserSurfaceResourcePort } =
    await import('../../dist/browser/surface-resource-port.js');
  const received = [];
  const port = createUiBrowserSurfaceResourcePort(async (url, init) => {
    if (url.endsWith('/csrf')) return Response.json({ data: { csrfToken: 'token' } });
    received.push(new Headers(init.headers).get('x-manatos-expected-user-id'));
    return Response.json({ success: true, data: {} });
  });
  for (const q of [
    {
      kind: 'sysbo.related',
      entityKey: 'sys-applications',
      recordId: ID,
      collectionKey: 'licenses',
    },
    { kind: 'sysbo.references', targets: [{ entityKey: 'sys-applications', ids: [ID] }] },
    {
      kind: 'sysbo.reference-choice',
      sourceEntity: 'sys-licenses',
      sourceId: ID,
      field: 'applicationId',
      candidateId: OTHER,
    },
  ])
    await port.request(q, { expectedUserId: OTHER, shouldContinue: () => true });
  assert.deepEqual(received, [OTHER, OTHER, OTHER]);
});

// Exercise the actual Save owner and the existing shared close transaction together.
test('unresolved Create prevents ordinary close until the original receipt is recovered', async () => {
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const f = await sessionSavingFixture({
    creating: true,
    onPost: async (n) => {
      if (n === 1) {
        await pending;
        throw Error('Lost response');
      }
      return confirmedSave();
    },
    recover: () => false,
  });
  try {
    let closed = 0;
    const coordinator = new UiDirtyCloseCoordinator();
    const current = () => dirtyEntryInUiChain(f.r.context);
    const close = () =>
      coordinator.requestExit(
        () => current() !== null,
        () => closed++,
        { open: () => assert.fail('A blocked or clean exit needs no popup') },
        entryDirtyClosePresentation(current(), 'EN', f.r, current),
      );
    const save = f.p.content.save();
    for (let i = 0; i < 50 && !f.posts.length; i++) await tick();
    assert.equal(f.p.level.state.entry.saving, true);
    close();
    assert.equal(closed, 0);
    release();
    assert.equal(await save, null);
    assert.equal(f.p.level.state.entry.saveRecoveryAction, 'recover');
    close();
    assert.equal(closed, 0);
    assert.equal(f.p.level.data.current.name, 'Pending');
    assert.equal(f.p.isActive, true);
    assert.equal((await f.p.content.resumeSave()).id, ID);
    assert.deepEqual(JSON.parse(f.posts[1].body), {
      submissionId: JSON.parse(f.posts[0].body).submissionId,
      recover: true,
    });
    close();
    assert.equal(closed, 1);
  } finally {
    release();
    f.close();
  }
});

test('a previous dirty-close decision cannot discard a subsequently uncertain Save', async () => {
  const f = await sessionSavingFixture({
    onPost: (n) => {
      if (n === 1) throw Error('Lost response');
      return saveRejected('RECORD_SAVE_NOT_COMMITTED');
    },
    recover: () => false,
  });
  try {
    let listener;
    let open = false;
    let closed = 0;
    const coordinator = new UiDirtyCloseCoordinator();
    const current = () => dirtyEntryInUiChain(f.r.context);
    coordinator.requestExit(
      () => current() !== null,
      () => closed++,
      {
        open() {
          open = true;
          return {
            isOpen: () => open,
            onEvent: (callback) => (listener = callback),
            close() {
              open = false;
              listener('disposing');
            },
          };
        },
      },
      entryDirtyClosePresentation(current(), 'EN', f.r, current),
    );
    assert.equal(open, true);
    await f.p.content.save();
    assert.equal(f.p.level.state.entry.saveRecoveryAction, 'recover');
    listener('dirty-close-discard');
    assert.equal(closed, 0);
    assert.equal(open, true);
    await f.p.content.resumeSave();
    assert.equal(f.p.level.state.entry.saveRecoveryAction, null);
    assert.equal(f.p.level.state.entry.saveReady, true);
    assert.equal(f.p.level.data.current.name, 'Pending');
    listener('dirty-close-discard');
    assert.equal(closed, 1);
    assert.equal(open, false);
  } finally {
    f.close();
  }
});

test('all Save recovery action captions use the canonical EN/EL catalogue', () => {
  for (const [action, en, el] of [
    ['confirm', 'Confirm and save', 'Επιβεβαίωση και αποθήκευση'],
    ['reload', 'Discard draft and reload', 'Απόρριψη αλλαγών και επαναφόρτωση'],
    ['refresh', 'Refresh saved record', 'Ανανέωση αποθηκευμένης εγγραφής'],
    ['retry', 'Retry record refresh', 'Επανάληψη ανανέωσης εγγραφής'],
    ['recover', 'Resolve Save outcome', 'Έλεγχος αποτελέσματος αποθήκευσης'],
    ['cancel', 'Cancel confirmation', 'Ακύρωση επιβεβαίωσης'],
  ]) {
    assert.equal(entrySaveRecoveryCaption(action, 'EN'), en);
    assert.equal(entrySaveRecoveryCaption(action, 'EL'), el);
  }
});

test('R4 Delete previews first, preserves a declined draft and clears a confirmed record', async () => {
  const { runtimeUserWithoutPlatform } =
    await import('../../dist/authorization/ui-authorization.js');
  const r = root();
  r.setUser(
    runtimeUserWithoutPlatform({ id: OTHER, name: 'Owner', role: 'Admin' }, r.currentPlatformId),
    'password',
  );
  const api = port({ grants: { read: true, update: true, delete: true } });
  const originalRequest = api.request.bind(api);
  const intents = [];
  api.request = async (q, options) => {
    if (q.kind !== 'sysbo.entry-action') return originalRequest(q);
    assert.equal(options.expectedUserId, OTHER);
    assert.equal(options.shouldContinue(), true);
    intents.push(q.intent.kind);
    return q.intent.kind === 'delete-impact'
      ? {
          targetId: ID,
          targetObjectKey: 'sys-applications',
          authorized: true,
          canExecute: true,
          requiresConfirmation: false,
          impacts: [],
        }
      : { id: ID };
  };
  let p;
  try {
    p = pageFor(r, api);
    await loaded(p);
    await p.content.setField('name', 'Unsaved name');
    assert.equal(
      await p.content.runFooterAction('delete', async (request) => {
        assert.equal(request.dirty, true);
        assert.equal(request.original.name, 'Original');
        assert.equal(await p.content.runFooterAction('delete', async () => true), null);
        return false;
      }),
      null,
    );
    assert.deepEqual(intents, ['delete-impact']);
    assert.equal(p.content.level.data.current.name, 'Unsaved name');
    assert.equal(p.content.level.state.entry.saveReady, true);
    assert.equal(await p.content.runFooterAction('delete', async () => true), 'deleted');
    assert.deepEqual(intents, ['delete-impact', 'delete-impact', 'delete']);
    assert.equal(p.content.level.data.current, null);
    assert.equal(p.content.level.state.entry.dirty, false);
  } finally {
    p?.dispose();
    r.dispose();
  }
});

test('R4 restricted preview and changed owner cannot dispatch a Delete', async () => {
  const { runtimeUserWithoutPlatform } =
    await import('../../dist/authorization/ui-authorization.js');
  for (const restricted of [true, false]) {
    const r = root();
    r.setUser(
      runtimeUserWithoutPlatform({ id: OTHER, name: 'Owner', role: 'Admin' }, r.currentPlatformId),
      'password',
    );
    const api = port({ grants: { read: true, update: true, delete: true } });
    const originalRequest = api.request.bind(api);
    const intents = [];
    api.request = async (q) => {
      if (q.kind !== 'sysbo.entry-action') return originalRequest(q);
      intents.push(q.intent.kind);
      return {
        targetId: ID,
        targetObjectKey: 'sys-applications',
        authorized: true,
        canExecute: !restricted,
        requiresConfirmation: true,
        impacts: [],
      };
    };
    let p;
    try {
      p = pageFor(r, api);
      await loaded(p);
      assert.equal(
        await p.content.runFooterAction('delete', async () => {
          if (!restricted) r.setUser(null);
          return true;
        }),
        null,
      );
      assert.deepEqual(intents, ['delete-impact']);
    } finally {
      p?.dispose();
      r.dispose();
    }
  }
});

test('R4 declared verify-email command preserves a declined draft and reloads a known commit', async () => {
  const { runtimeUserWithoutPlatform } =
    await import('../../dist/authorization/ui-authorization.js');
  const r = root();
  r.setUser(
    runtimeUserWithoutPlatform({ id: OTHER, name: 'Owner', role: 'Admin' }, r.currentPlatformId),
    'password',
    { allowAdminEmailVerification: true },
  );
  let verified = false;
  let writes = 0;
  const api = {
    async request(q) {
      if (q.kind === 'sysbo.entry')
        return {
          id: ID,
          __recordRevision: verified ? 'verified' : 'original',
          name: 'Sample',
          firstName: 'Sample',
          lastName: 'User',
          email: 'sample@example.org',
          emailVerified: verified,
          hasPassword: false,
          __surfaceCapabilities: { read: true, update: true, delete: true },
        };
      if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
      if (q.kind === 'sysbo.entry-action') {
        assert.deepEqual(q.intent, { kind: 'command', command: 'verify-email' });
        writes++;
        verified = true;
        return { id: ID };
      }
      throw Error(q.kind);
    },
  };
  let p;
  try {
    p = new Ctx2UiEntryPageRuntime(r, 'sys-users', undefined, {
      host: 'popup',
      invocation: { purpose: 'edit', recordId: ID },
      enableUpdate: true,
      resourcePort: api,
    });
    await loaded(p);
    await p.content.setField('firstName', 'Edited');
    assert.equal(p.content.level.state.entry.dirty, true);
    await until(() => !p.content.level.state.entry.calcsPending, 'settled calculations');
    let prompted = false;
    assert.equal(
      await p.content.runFooterAction('verifyEmail', async () => {
        prompted = true;
        return false;
      }),
      null,
    );
    assert.equal(prompted, true);
    assert.equal(p.content.level.data.current.firstName, 'Edited');
    assert.equal(writes, 0);
    await until(() => !p.content.level.state.entry.calcsPending, 'settled calculations');
    assert.equal(await p.content.runFooterAction('verifyEmail', async () => true), 'command');
    assert.equal(writes, 1);
    assert.equal(p.content.level.data.current.emailVerified, true);
    assert.equal(p.content.level.state.entry.dirty, false);
    assert.equal(await p.content.runFooterAction('verifyEmail', async () => true), null);
    assert.equal(writes, 1);
  } finally {
    p?.dispose();
    r.dispose();
  }
});

test('R4 known command commit recovery refreshes the record but never completes a Save', async () => {
  const { runtimeUserWithoutPlatform } =
    await import('../../dist/authorization/ui-authorization.js');
  const r = root();
  r.setUser(
    runtimeUserWithoutPlatform({ id: OTHER, name: 'Owner', role: 'Admin' }, r.currentPlatformId),
    'password',
    { allowAdminEmailVerification: true },
  );
  let verified = false;
  let refreshFails = true;
  let writes = 0;
  const api = {
    async request(q) {
      if (q.kind === 'sysbo.entry') {
        if (verified && refreshFails) throw Error('Read unavailable');
        return {
          id: ID,
          __recordRevision: verified ? 'verified' : 'original',
          name: 'Sample',
          firstName: 'Sample',
          lastName: 'User',
          email: 'sample@example.org',
          emailVerified: verified,
          hasPassword: false,
          __surfaceCapabilities: { read: true, update: true, delete: true },
        };
      }
      if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
      if (q.kind === 'sysbo.entry-action') {
        assert.deepEqual(q.intent, { kind: 'command', command: 'verify-email' });
        writes++;
        verified = true;
        return { id: ID };
      }
      throw Error(q.kind);
    },
  };
  let p;
  try {
    p = new Ctx2UiEntryPageRuntime(r, 'sys-users', undefined, {
      host: 'popup',
      invocation: { purpose: 'edit', recordId: ID },
      enableUpdate: true,
      resourcePort: api,
    });
    await loaded(p);
    assert.equal(await p.content.runFooterAction('verifyEmail', async () => true), 'command');
    assert.equal(p.level.state.entry.saveRecoveryAction, 'refresh');
    assert.equal(await p.content.resumeSave(), null);
    assert.equal(p.level.state.entry.saveRecoveryAction, 'refresh');
    refreshFails = false;
    assert.equal(await p.content.resumeSave(), null, 'a command is not a completed Save');
    assert.equal(p.level.state.entry.saveRecoveryAction, null);
    assert.equal(p.level.data.current.emailVerified, true);
    assert.equal(writes, 1);
  } finally {
    p?.dispose();
    r.dispose();
  }
});

test('R4 Node command gateway uses the dedicated authenticated Admin API and its feature switch', async () => {
  const { requestAuthenticatedSysBOEntryAction } =
    await import('../../dist/node/resources/sysbo-list.js');
  const previous = globalThis.fetch;
  let requests = 0;
  const authority = {
    userId: OTHER,
    role: 'Admin',
    allowAdminEmailVerification: true,
    isCurrent: () => true,
  };
  const invoke = (
    overrides = {},
    intent = { kind: 'command', command: 'verify-email' },
    entity = 'sys-users',
  ) =>
    requestAuthenticatedSysBOEntryAction(
      'https://api.example',
      'user-token',
      entity,
      ID,
      intent,
      { ...authority, ...overrides },
      undefined,
      'protocrm',
    );
  try {
    globalThis.fetch = async (url, init) => {
      assert.equal(url, `https://api.example/api/v1/SysUsers/${ID}/verify-email`);
      assert.equal(init.method, 'POST');
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer user-token');
      assert.equal(new Headers(init.headers).get('x-manatos-platform-id'), 'protocrm');
      assert.equal(init.body, undefined);
      requests++;
      return Response.json({ success: true, data: { id: ID, emailVerified: true } });
    };
    for (const override of [
      { role: 'Guest' },
      { allowAdminEmailVerification: false },
      { userId: ID },
      { isCurrent: () => false },
    ])
      await assert.rejects(invoke(override), (e) => e.execution === 'rejected-before-dispatch');
    await assert.rejects(invoke({}, { kind: 'command', command: '/internal/evil' }));
    await assert.rejects(
      invoke({}, { kind: 'command', command: 'verify-email' }, 'sys-applications'),
    );
    assert.equal(requests, 0);
    assert.deepEqual(await invoke(), { id: ID });
    assert.deepEqual(await invoke(), { id: ID });
    assert.equal(requests, 2);
    globalThis.fetch = async () =>
      Response.json(
        {
          success: false,
          error: { code: 'ADMIN_EMAIL_VERIFICATION_DISABLED', message: 'Disabled' },
        },
        { status: 403 },
      );
    await assert.rejects(
      invoke(),
      (e) => e.code === 'ADMIN_EMAIL_VERIFICATION_DISABLED' && e.execution === 'rejected',
    );
    globalThis.fetch = async () => Response.json({ success: false }, { status: 401 });
    await assert.rejects(invoke(), (e) => e.execution === 'rejected-before-dispatch');
    globalThis.fetch = async () => Response.json({ success: true, data: {} });
    await assert.rejects(invoke(), (e) => e.execution === 'unknown');
    globalThis.fetch = async () => {
      throw Error('Connection lost');
    };
    await assert.rejects(invoke(), (e) => e.execution === 'unknown');
  } finally {
    globalThis.fetch = previous;
  }
});

test('R4 Node Delete delegates the preview and write to the existing API, without accepting client authority', async () => {
  const { requestAuthenticatedSysBOEntryAction } =
    await import('../../dist/node/resources/sysbo-list.js');
  const previous = globalThis.fetch;
  const seen = [];
  const impact = {
    targetId: ID,
    targetObjectKey: 'sys-applications',
    authorized: true,
    canExecute: true,
    requiresConfirmation: true,
    impacts: [
      {
        objectKey: 'sys-licenses',
        objectName: 'Licenses',
        relationship: 'application',
        count: 2,
        action: 'cascade',
      },
    ],
  };
  const authority = {
    userId: OTHER,
    role: 'Admin',
    allowAdminEmailVerification: false,
    isCurrent: () => true,
  };
  const invoke = (intent) =>
    requestAuthenticatedSysBOEntryAction(
      'https://api.example',
      'user-token',
      'sys-applications',
      ID,
      intent,
      authority,
      undefined,
      'protocrm',
    );
  try {
    globalThis.fetch = async (url, init) => {
      seen.push([url, init.method]);
      assert.equal(new Headers(init.headers).get('x-manatos-platform-id'), 'protocrm');
      return Response.json({ success: true, data: init.method === 'GET' ? impact : { id: ID } });
    };
    await assert.rejects(invoke({ kind: 'delete', authorized: true }));
    assert.deepEqual(await invoke({ kind: 'delete-impact' }), impact);
    assert.deepEqual(await invoke({ kind: 'delete' }), { id: ID });
    assert.deepEqual(seen, [
      [`https://api.example/api/v1/SysApplications/${ID}/$delete-impact`, 'GET'],
      [`https://api.example/api/v1/SysApplications/${ID}`, 'DELETE'],
    ]);
    globalThis.fetch = async () =>
      Response.json({ success: true, data: { ...impact, impacts: [{ count: -1 }] } });
    await assert.rejects(
      invoke({ kind: 'delete-impact' }),
      (e) => e.status === 502 && e.execution === 'rejected-before-dispatch',
    );
    globalThis.fetch = async () => {
      throw new Error('connection lost');
    };
    await assert.rejects(invoke({ kind: 'delete' }), (e) => e.execution === 'unknown');
    await assert.rejects(
      invoke({ kind: 'delete-impact' }),
      (e) => e.execution === 'rejected-before-dispatch',
    );
  } finally {
    globalThis.fetch = previous;
  }
});

test('R4 shared confirmation exposes relationship consequences and resolves only explicit confirmation', async () => {
  const { confirmEntryFooterAction } =
    await import('../../dist/components/entry/EntryActionConfirmation.js');
  for (const allowed of [true, false]) {
    let listener;
    let invocation;
    const popup = {
      onEvent(fn) {
        listener = fn;
        return () => {};
      },
      isOpen: () => true,
      close() {
        listener('disposing');
      },
    };
    const pending = confirmEntryFooterAction(
      {
        open(name, options) {
          assert.equal(name, 'message.alert');
          invocation = options;
          return popup;
        },
      },
      {
        action: { kind: 'delete', label: 'Delete', key: 'delete' },
        entityKey: 'sys-applications',
        original: { id: ID, name: 'Original' },
        dirty: true,
        impact: {
          targetId: ID,
          targetObjectKey: 'sys-applications',
          authorized: true,
          canExecute: allowed,
          requiresConfirmation: true,
          impacts: [
            {
              objectKey: 'sys-licenses',
              objectName: 'Licenses',
              relationship: 'application',
              count: 2,
              action: 'cascade',
            },
          ],
        },
      },
    );
    const { resolvePopupTextParts, resolvePopupMessageContent } =
      await import('../../dist/popups/popup-definition.js');
    const { renderUiPageTemplate } = await import('../../dist/runtime/content/template.js');
    const template = await readFile(
      new URL('../../src/pages/messages/Alert.html', import.meta.url),
      'utf8',
    );
    for (const language of ['EN', 'EL']) {
      const parts = resolvePopupTextParts(invocation.params.text, language);
      assert.deepEqual(
        parts.filter((part) => part.bold).map((part) => part.text),
        ['Original'],
      );
      const message = parts.map((part) => part.text).join('');
      assert.match(message, /Original/);
      assert.match(message, /2 Licenses/);
      if (language === 'EN') assert.match(message, /Unsaved changes/);
      const rendered = renderUiPageTemplate(template, {
        $message: resolvePopupMessageContent(invocation.params, language),
      });
      assert.ok(rendered.includes('<strong>Original</strong>'));
      assert.match(rendered, /2 Licenses/);
      assert.ok(!rendered.includes('[object Object]'));
    }
    assert.equal(
      invocation.params.buttons.some((button) => button.id === 'confirm'),
      allowed,
    );
    listener('entry-action-confirmed');
    if (!allowed) listener('disposing');
    assert.equal(await pending, allowed);
  }
});

test('R4 uncertain Delete outcome requires a read before another mutation', async () => {
  const { runtimeUserWithoutPlatform } =
    await import('../../dist/authorization/ui-authorization.js');
  const { UiSurfaceResourceFailure } = await import('../../dist/runtime/surface/resource-port.js');
  const r = root();
  r.setUser(
    runtimeUserWithoutPlatform({ id: OTHER, name: 'Owner', role: 'Admin' }, r.currentPlatformId),
    'password',
  );
  const api = port({ grants: { read: true, update: true, delete: true } });
  const initialRequest = api.request.bind(api);
  let writes = 0;
  api.request = async (q) => {
    if (q.kind !== 'sysbo.entry-action') return initialRequest(q);
    if (q.intent.kind === 'delete-impact')
      return {
        targetId: ID,
        targetObjectKey: 'sys-applications',
        authorized: true,
        canExecute: true,
        requiresConfirmation: false,
        impacts: [],
      };
    writes++;
    throw new UiSurfaceResourceFailure(503, 'Connection lost', 'ENTRY_ACTION_FAILED', 'unknown');
  };
  let p;
  try {
    p = pageFor(r, api);
    await loaded(p);
    assert.equal(await p.content.runFooterAction('delete', async () => true), null);
    assert.equal(p.content.level.state.entry.saveRecoveryAction, 'reload');
    assert.equal(await p.content.runFooterAction('delete', async () => true), null);
    assert.equal(writes, 1);
    await p.content.resumeSave();
    assert.equal(p.content.level.state.entry.recoveryFailed, false);
    assert.equal(writes, 1);
  } finally {
    p?.dispose();
    r.dispose();
  }
});

test('R5 both Save POSTs capture the actual redacted intent and authorized response without changing transport', async () => {
  const { apiTrafficHistory, UI_SURFACE_UPSTREAM_TRACE } =
    await import('../../dist/debugger/api-traffic-history.js');
  const { createUiBrowserSurfaceResourcePort } =
    await import('../../dist/browser/surface-resource-port.js');
  const {
    createUiSurfaceResponseTrace,
    uiSurfaceResponseEnvelope,
    requestAuthenticatedSysBOEntrySave,
  } = await import('../../dist/node/resources/sysbo-list.js');
  const originalFetch = globalThis.fetch;
  const rawPhoto = Buffer.alloc(100_000, 42).toString('base64');
  const payload = {
    ...savePayload({
      firstName: 'Test',
      photo: { contentType: 'image/png', dataBase64: rawPhoto },
    }),
    recordId: null,
    revision: null,
  };
  const saved = {
    id: ID,
    __recordRevision: 'committed',
    firstName: 'Test',
    photo: { id: OTHER, size: 100_000, contentType: 'image/png', revision: 'photo-1' },
  };
  const apiCalls = [];
  let responseEnvelope;
  apiTrafficHistory.clear();
  try {
    globalThis.fetch = async (url, init) => {
      apiCalls.push({ url, init });
      if (url.endsWith('/$capabilities'))
        return Response.json({
          success: true,
          data: { capabilities: { read: true, update: true } },
        });
      return Response.json({ success: true, data: saved });
    };
    const port = createUiBrowserSurfaceResourcePort(
      async (url, init) => {
        if (url.endsWith('/csrf')) return Response.json({ data: { csrfToken: 'PRIVATE_CSRF' } });
        assert.deepEqual(JSON.parse(init.body), payload);
        assert.equal(new Headers(init.headers).get('x-manatos-csrf'), 'PRIVATE_CSRF');
        const locals = {};
        const data = await requestAuthenticatedSysBOEntrySave(
          'https://api.example',
          'PRIVATE_BEARER',
          'sys-users',
          JSON.parse(init.body),
          createUiSurfaceResponseTrace(locals),
          'protocrm',
        );
        responseEnvelope = uiSurfaceResponseEnvelope(locals, { success: true, data });
        return Response.json(responseEnvelope);
      },
      () => 'protocrm',
    );
    const result = await port.request({
      kind: 'sysbo.entry-save',
      entityKey: 'sys-users',
      payload,
    });
    assert.equal(result.firstName, 'Test');
    assert.equal(Object.hasOwn(result, UI_SURFACE_UPSTREAM_TRACE), false);
    const upstreamPosts = apiCalls.filter(({ init }) => init.method === 'POST');
    assert.equal(upstreamPosts.length, 1);
    assert.deepEqual(JSON.parse(upstreamPosts[0].init.body), payload);
    const entries = apiTrafficHistory.entries();
    const posts = entries.filter((entry) => entry.method === 'POST');
    assert.equal(posts.length, 2);
    assert.equal(posts[0].requestId, posts[1].requestId);
    assert.equal(posts[0].source, undefined);
    assert.equal(posts[1].source, 'surface-upstream');
    assert.equal(posts[0].requestHeaders['x-manatos-csrf'], '[REDACTED]');
    assert.equal(posts[1].requestHeaders.authorization, '[REDACTED]');
    for (const post of posts) {
      assert.equal(post.requestBody.submissionId, OTHER);
      assert.equal(post.requestBody.record.firstName, 'Test');
      assert.deepEqual(post.requestBody.record.photo, {
        contentType: 'image/png',
        dataBase64: '[Binary: 100000 bytes]',
      });
    }
    assert.deepEqual(posts[1].responseBody, { success: true, data: saved });
    assert.deepEqual(posts[0].responseBody, { success: true, data: result });
    assert.ok(responseEnvelope[UI_SURFACE_UPSTREAM_TRACE].length >= 3);
    const captured = JSON.stringify({ responseEnvelope, entries });
    assert.ok(!captured.includes(rawPhoto));
    assert.ok(!captured.includes('PRIVATE_BEARER'));
    assert.ok(!captured.includes('PRIVATE_CSRF'));
  } finally {
    globalThis.fetch = originalFetch;
    apiTrafficHistory.clear();
  }
});

test('R5 upstream traces cannot bypass permission loss, changed revision or narrowed resource projection', async () => {
  const { UI_SURFACE_UPSTREAM_TRACE, sanitizeApiTrafficBody } =
    await import('../../dist/debugger/api-traffic-history.js');
  const {
    createUiSurfaceResponseTrace,
    uiSurfaceResponseEnvelope,
    requestAuthenticatedSysBOEntrySave,
  } = await import('../../dist/node/resources/sysbo-list.js');
  const originalFetch = globalThis.fetch;
  try {
    for (const scenario of ['denied', 'later']) {
      globalThis.fetch = async (url, init) => {
        if (init.method === 'POST')
          return Response.json({ success: true, data: app('FORBIDDEN_OLD_RECORD') });
        if (url.endsWith('/$capabilities'))
          return Response.json({
            success: true,
            data: { capabilities: { read: scenario !== 'denied', update: false } },
          });
        return Response.json({
          success: true,
          data: { ...app('NEW_RECORD'), __recordRevision: 'later' },
        });
      };
      const locals = {};
      const result = await requestAuthenticatedSysBOEntrySave(
        'https://api.example',
        'bearer',
        'sys-applications',
        savePayload(),
        createUiSurfaceResponseTrace(locals),
        'protocrm',
      );
      const envelope = uiSurfaceResponseEnvelope(locals, { success: true, data: result });
      const trace = envelope[UI_SURFACE_UPSTREAM_TRACE];
      assert.equal(trace.find((row) => row.method === 'POST').responseBody, undefined);
      assert.ok(!JSON.stringify(envelope).includes('FORBIDDEN_OLD_RECORD'));
      if (scenario === 'denied') assert.ok(!JSON.stringify(envelope).includes('NEW_RECORD'));
    }
    const locals = {};
    const observe = createUiSurfaceResponseTrace(locals);
    observe({
      method: 'GET',
      path: '/api/v1/SysUsers',
      status: 200,
      durationMs: 1,
      responseBody: sanitizeApiTrafficBody({
        success: true,
        data: { items: [{ id: ID, name: 'Public', privateExtra: 'UNEXPOSED' }] },
      }),
    });
    const projected = uiSurfaceResponseEnvelope(locals, {
      success: true,
      data: { items: [{ id: ID, name: 'Public' }] },
    });
    assert.equal(projected[UI_SURFACE_UPSTREAM_TRACE][0].responseBody, undefined);
    assert.ok(!JSON.stringify(projected).includes('UNEXPOSED'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('R5 shared sanitization protects nested operations, confirmation proofs, CSRF, metadata-sensitive Fields and binary data', async () => {
  const { ApiTrafficHistory, sanitizeApiTrafficBody } =
    await import('../../dist/debugger/api-traffic-history.js');
  const payload = {
    submissionId: OTHER,
    revision: 'visible-revision',
    deletionConfirmation: 'PRIVATE_CONFIRMATION',
    record: {
      name: 'visible',
      valueEncrypted: 'PRIVATE_ENCRYPTED',
      photo: { contentType: 'image/png', dataBase64: 'AQIDBA==' },
    },
    operations: { unknown: { value: 'PRIVATE_OPERATION' } },
    relatedCollections: {
      items: {
        rows: [
          {
            id: ID,
            __recordSavingOperations: { unknown: { value: 'PRIVATE_CHILD_OPERATION' } },
            name: 'visible child',
          },
        ],
      },
    },
  };
  const before = JSON.stringify(payload);
  const body = sanitizeApiTrafficBody(payload);
  assert.equal(JSON.stringify(payload), before);
  assert.deepEqual(body, sanitizeApiTrafficBody(body));
  assert.equal(body.operations, '[REDACTED]');
  assert.equal(body.deletionConfirmation, '[REDACTED]');
  assert.equal(body.record.valueEncrypted, '[REDACTED]');
  assert.equal(body.record.photo.dataBase64, '[Binary: 4 bytes]');
  assert.equal(body.relatedCollections.items.rows[0].__recordSavingOperations, '[REDACTED]');
  assert.equal(body.relatedCollections.items.rows[0].name, 'visible child');
  assert.ok(Object.isFrozen(body.record));
  assert.ok(!JSON.stringify(body).includes('PRIVATE_'));
  assert.deepEqual(sanitizeApiTrafficBody({ sensitive: true, value: 'PRIVATE_CONFIGURATION' }), {
    sensitive: true,
    value: '[REDACTED]',
  });
  assert.match(sanitizeApiTrafficBody({ text: 'x'.repeat(100_000) }), /capture limit exceeded/);
  const cyclic = [];
  cyclic.push(cyclic);
  assert.deepEqual(sanitizeApiTrafficBody(cyclic), ['[Circular]']);
  const history = new ApiTrafficHistory();
  const id = history.begin({
    requestId: 'test',
    method: 'POST',
    path: '/api/v1/SysConfigurations?filter.valueEncrypted=PRIVATE_FILTER&csrf=PRIVATE_QUERY',
    requestHeaders: { 'X-Manatos-Csrf': 'PRIVATE_CSRF' },
    requestBody: payload,
  });
  history.complete(id, {
    status: 409,
    ok: false,
    responseBody: {
      success: false,
      error: {
        code: 'CONFLICT',
        deletionConfirmation: { token: 'PRIVATE_TOKEN', impacts: [{ count: 1 }] },
      },
    },
  });
  assert.equal(history.get(id).requestHeaders['X-Manatos-Csrf'], '[REDACTED]');
  assert.equal(history.get(id).responseBody.error.deletionConfirmation.token, '[REDACTED]');
  assert.equal(history.get(id).responseBody.error.deletionConfirmation.impacts[0].count, 1);
  assert.ok(!JSON.stringify(history.entries()).includes('PRIVATE_'));
});

test('R5 actual rejected Save preserves the API error, confirmation and redacted trace', async () => {
  const { UI_SURFACE_UPSTREAM_TRACE, apiTrafficHistory } =
    await import('../../dist/debugger/api-traffic-history.js');
  const { createUiBrowserSurfaceResourcePort } =
    await import('../../dist/browser/surface-resource-port.js');
  const {
    createUiSurfaceResponseTrace,
    uiSurfaceResponseEnvelope,
    requestAuthenticatedSysBOEntrySave,
  } = await import('../../dist/node/resources/sysbo-list.js');
  const originalFetch = globalThis.fetch;
  const token = 'a'.repeat(64);
  const error = {
    code: 'RECORD_SAVE_DELETE_CONFIRMATION_REQUIRED',
    message: 'Confirm deletion.',
    deletionConfirmation: {
      token,
      impacts: [{ objectKey: 'sys-users', relationship: 'users', action: 'cascade', count: 1 }],
    },
  };
  apiTrafficHistory.clear();
  try {
    globalThis.fetch = async () => Response.json({ success: false, error }, { status: 409 });
    const port = createUiBrowserSurfaceResourcePort(async (url, init) => {
      if (url.endsWith('/csrf')) return Response.json({ data: { csrfToken: 'PRIVATE_CSRF' } });
      const locals = {};
      try {
        await requestAuthenticatedSysBOEntrySave(
          'https://api.example',
          'PRIVATE_BEARER',
          'sys-applications',
          JSON.parse(init.body),
          createUiSurfaceResponseTrace(locals),
          'protocrm',
        );
        assert.fail('Expected rejection');
      } catch (failure) {
        const envelope = uiSurfaceResponseEnvelope(locals, {
          success: false,
          error: {
            code: failure.code,
            message: failure.message,
            execution: failure.execution,
            deletionConfirmation: failure.deletionConfirmation,
          },
        });
        assert.equal(
          envelope[UI_SURFACE_UPSTREAM_TRACE][0].responseBody.error.deletionConfirmation.token,
          '[REDACTED]',
        );
        return Response.json(envelope, { status: failure.status });
      }
    });
    await assert.rejects(
      port.request({
        kind: 'sysbo.entry-save',
        entityKey: 'sys-applications',
        payload: savePayload(),
      }),
      (failure) => {
        assert.equal(failure.code, error.code);
        assert.equal(failure.deletionConfirmation.token, token);
        return true;
      },
    );
    const entries = apiTrafficHistory.entries();
    assert.equal(entries.length, 2);
    assert.ok(entries.every((entry) => entry.status === 409));
    assert.ok(entries.every((entry) => entry.responseBody.error.code === error.code));
    assert.ok(!JSON.stringify(entries).includes(token));
  } finally {
    globalThis.fetch = originalFetch;
    apiTrafficHistory.clear();
  }
});

test('R5 diagnostic budget preserves exchange summaries and contextual sensitivity cannot be bypassed', async () => {
  const { UI_SURFACE_UPSTREAM_TRACE, sanitizeApiTrafficBody } =
    await import('../../dist/debugger/api-traffic-history.js');
  const { createUiSurfaceResponseTrace, uiSurfaceResponseEnvelope } =
    await import('../../dist/node/resources/sysbo-list.js');
  const locals = {};
  const observe = createUiSurfaceResponseTrace(locals);
  for (let i = 0; i < 10; i++)
    observe({
      method: 'POST',
      path: '/api/v1/SysUsers/$save',
      status: 200,
      durationMs: i,
      requestBody: sanitizeApiTrafficBody({ note: 'x'.repeat(60_000) }),
    });
  observe({
    method: 'GET',
    path: '/api/v1/SysConfigurations',
    status: 200,
    durationMs: 1,
    responseBody: sanitizeApiTrafficBody({ success: true, data: { value: 'PRIVATE_CLASSIFIED' } }),
  });
  const envelope = uiSurfaceResponseEnvelope(locals, {
    success: true,
    data: { sensitive: true, value: 'PRIVATE_CLASSIFIED' },
  });
  const trace = envelope[UI_SURFACE_UPSTREAM_TRACE];
  assert.equal(trace.length, 11);
  assert.ok(
    trace.some(
      (item) =>
        typeof item.requestBody === 'string' && item.requestBody.includes('trace limit exceeded'),
    ),
  );
  assert.equal(trace.at(-1).responseBody, undefined);
  assert.ok(!JSON.stringify(trace).includes('PRIVATE_CLASSIFIED'));
});

test('R6 traffic history protects nested filter syntax and transport exception details', async () => {
  const { ApiTrafficHistory } = await import('../../dist/debugger/api-traffic-history.js');
  const history = new ApiTrafficHistory();
  const path =
    '/api/v1/SysConfigurations?filter%5BvalueEncrypted%5D=PRIVATE_FILTER&filter.name=visible';
  const id = history.begin({ requestId: 'r6', method: 'GET', path });
  const error = new Error(`Failed to fetch ${path}`);
  history.fail(id, error);
  const entry = history.get(id);
  const query = new URL(entry.path, 'https://example.invalid').searchParams;
  assert.equal(query.get('filter[valueEncrypted]'), '[REDACTED]');
  assert.equal(query.get('filter.name'), 'visible');
  assert.equal(entry.state, 'failed');
  assert.equal(entry.error, 'Request failed.');
  assert.ok(!JSON.stringify(entry).includes('PRIVATE_FILTER'));
  assert.ok(error.message.includes('PRIVATE_FILTER'));
  const aborted = history.begin({ requestId: 'r6-abort', method: 'GET', path });
  history.fail(aborted, new DOMException('PRIVATE_FAILURE', 'AbortError'));
  assert.equal(history.get(aborted).error, 'Request aborted.');
  assert.ok(!JSON.stringify(history.entries()).includes('PRIVATE_FAILURE'));
});

test('upstream diagnostics are admin-opt-in, unwrapped once, bounded and transaction-correlated', async () => {
  const { ApiTrafficHistory, UI_SURFACE_UPSTREAM_TRACE } =
    await import('../../dist/debugger/api-traffic-history.js');
  const { projectApiTrafficTransactionLogs } =
    await import('../../dist/debugger/api-traffic/api-traffic-view.js');
  const {
    createUiSurfaceResponseTrace,
    uiSurfaceResponseEnvelope,
    requestAuthenticatedProviderDefinitions,
  } = await import('../../dist/node/resources/sysbo-list.js');
  const originalFetch = globalThis.fetch;
  const log = {
    timestamp: '2026-12-07T10:00:00Z',
    level: 'info',
    requestId: 'request',
    message: 'committed',
    transactionId: 'tx',
    transactionEvent: 'committed',
    changes: [{ field: 'password', before: 'PRIVATE_OLD', after: 'PRIVATE_NEW' }],
  };
  const diagnostics = {
    requestId: 'request',
    capturedAt: log.timestamp,
    apiContext: { path: 'api', ctx: { huge: 'x'.repeat(100000) } },
    storageContexts: [{ path: 'storage', ctx: { value: 1 } }],
    logs: [log],
  };
  try {
    for (const allowed of [false, true]) {
      globalThis.fetch = async (_url, init) => {
        assert.equal(
          new Headers(init.headers).get('x-manatos-diagnostics'),
          allowed ? 'true' : null,
        );
        return Response.json(
          {
            response: { success: true, data: { providers: [] } },
            $manatosDiagnostics: diagnostics,
          },
          { headers: { 'x-manatos-diagnostics-envelope': '1' } },
        );
      };
      const locals = {};
      const observe = createUiSurfaceResponseTrace(locals);
      observe.diagnosticsAllowed = allowed;
      const result = await requestAuthenticatedProviderDefinitions(
        'https://api.example',
        'PRIVATE_BEARER',
        observe,
        'protocrm',
      );
      assert.deepEqual(result, { providers: [] });
      const [exchange] = uiSurfaceResponseEnvelope(locals, { success: true, data: result })[
        UI_SURFACE_UPSTREAM_TRACE
      ];
      assert.equal(Boolean(exchange.diagnostics), allowed);
      if (!allowed) continue;
      assert.ok(!JSON.stringify(exchange).includes('PRIVATE_'));
      assert.equal(exchange.diagnostics.storageContexts[0].ctx.value, 1);
      assert.equal(typeof exchange.diagnostics.apiContext.ctx, 'string');
      const history = new ApiTrafficHistory();
      const id = history.begin({ requestId: 'surface', method: 'GET', path: '/api/v1/SysUsers' });
      history.complete(id, { status: 200, ok: true, diagnostics: exchange.diagnostics });
      assert.equal(history.get(id).transactionId, 'tx');
      assert.equal(projectApiTrafficTransactionLogs(history.entries(), 'tx').length, 1);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('diagnostic limits preserve later business bodies and individual diagnostic tabs', async () => {
  const { ApiTrafficHistory, UI_SURFACE_UPSTREAM_TRACE } =
    await import('../../dist/debugger/api-traffic-history.js');
  const { projectApiTrafficDiagnosticTabs } =
    await import('../../dist/debugger/api-traffic/api-traffic-view.js');
  const { createUiSurfaceResponseTrace, uiSurfaceResponseEnvelope } =
    await import('../../dist/node/resources/sysbo-list.js');
  const locals = {};
  const observe = createUiSurfaceResponseTrace(locals);
  const timestamp = '2026-12-07T10:00:00Z';
  const log = {
    timestamp,
    level: 'info',
    requestId: 'request',
    message: 'written',
    diagnosticFiles: ['api.log', 'error.log', 'api.log'],
    payload: 'x'.repeat(55_000),
  };
  const diagnostics = {
    requestId: 'request',
    capturedAt: timestamp,
    apiContext: null,
    storageContexts: [
      { path: 'storage.1', ctx: {} },
      { path: 'storage.2', ctx: {} },
    ],
    logs: [log],
  };
  for (let i = 0; i < 10; i++) {
    observe({ method: 'GET', path: '/api/v1/SysUsers', status: 200, durationMs: i, diagnostics });
  }
  const response = { success: true, data: { name: 'Visible' } };
  observe({
    method: 'POST',
    path: '/api/v1/SysUsers',
    status: 200,
    durationMs: 1,
    requestBody: { name: 'Visible' },
    responseBody: response,
  });
  const trace = uiSurfaceResponseEnvelope(locals, response)[UI_SURFACE_UPSTREAM_TRACE];
  assert.equal(trace.length, 11);
  assert.deepEqual(trace.at(-1).requestBody, { name: 'Visible' });
  assert.deepEqual(trace.at(-1).responseBody, response);
  assert.ok(
    trace.reduce(
      (size, item) => size + (item.diagnostics ? JSON.stringify(item.diagnostics).length : 0),
      0,
    ) <=
      256 * 1024,
  );
  const history = new ApiTrafficHistory();
  const id = history.begin({ requestId: 'request', method: 'GET', path: '/api/v1/SysUsers' });
  history.complete(id, { status: 200, ok: true, diagnostics: trace[0].diagnostics });
  const tabs = projectApiTrafficDiagnosticTabs(history.get(id), 'Storage CTX');
  assert.deepEqual(
    tabs.map((tab) => tab.label),
    ['Storage CTX 1', 'Storage CTX 2', 'api.log', 'error.log'],
  );
  assert.equal(tabs[2].logs.length, 1);
});

test('Common BFF Save forwards explicit selection and never dispatches platform-owned records', async () => {
  const { requestAuthenticatedSysBOEntrySave } =
    await import('../../dist/node/resources/sysbo-list.js');
  const { createUiBrowserSurfaceResourcePort } =
    await import('../../dist/browser/surface-resource-port.js');
  const originalFetch = globalThis.fetch;
  const upstream = [];
  const browser = [];
  const committed = {
    id: ID,
    name: 'Common Principal',
    platformId: null,
    __recordRevision: 'common-revision',
  };
  const payload = { ...savePayload({ name: 'Common Principal' }), recordId: null, revision: null };
  try {
    globalThis.fetch = async (url, init) => {
      upstream.push({ url, selection: new Headers(init.headers).get('x-manatos-platform-id') });
      return Response.json({
        success: true,
        data: String(url).endsWith('/$capabilities') ? { capabilities: { read: true } } : committed,
      });
    };
    await assert.rejects(
      requestAuthenticatedSysBOEntrySave(
        'https://api.example',
        'TOKEN',
        'sys-applications',
        payload,
        undefined,
        'common',
      ),
      /Unknown entity/,
    );
    assert.equal(upstream.length, 0);
    const port = createUiBrowserSurfaceResourcePort(
      async (url, init) => {
        const selection = new Headers(init.headers).get('x-manatos-platform-id');
        browser.push(selection);
        if (String(url).endsWith('/csrf'))
          return Response.json({ success: true, data: { csrfToken: 'trusted' } });
        const saved = await requestAuthenticatedSysBOEntrySave(
          'https://api.example',
          'TOKEN',
          'sys-principals',
          JSON.parse(init.body),
          undefined,
          selection,
        );
        return Response.json({ success: true, data: saved });
      },
      () => null,
    );
    const saved = await port.request({
      kind: 'sysbo.entry-save',
      entityKey: 'sys-principals',
      payload,
    });
    assert.equal(saved.platformId, null);
    assert.deepEqual(browser, ['common', 'common']);
    assert.equal(upstream[0].url, 'https://api.example/api/v1/SysPrincipals/$save');
    assert.ok(upstream.some((request) => request.url.includes(`/SysPrincipals/${ID}?`)));
    assert.ok(
      upstream.some((request) => request.url.endsWith(`/SysPrincipals/${ID}/$capabilities`)),
    );
    assert.ok(upstream.every((request) => request.selection === 'common'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('provider definitions share one authenticated transport and retain the help field allowlist', async () => {
  const { fetchAuthenticatedProviderDefinitions, requestAuthenticatedProviderDefinitions } =
    await import('../../dist/node/resources/sysbo-list.js');
  const originalFetch = globalThis.fetch;
  const calls = [];
  const definition = {
    provider: 'microsoft',
    scope: ['openid', 'profile'],
    tenant: 'common',
    generalHelp: { title: 'Help' },
    secretsHelp: { title: 'Credentials' },
    unrecognized: 'must not be forwarded',
  };
  try {
    globalThis.fetch = async (url, init) => {
      calls.push({ url, headers: new Headers(init.headers) });
      return Response.json({ success: true, data: { providers: [definition] } });
    };
    const base = 'https://api.example';
    const bearer = 'trusted-token';
    for (const platform of ['common', 'protocrm', 'panoptes']) {
      const credential = await fetchAuthenticatedProviderDefinitions(
        base,
        bearer,
        undefined,
        platform,
      );
      assert.deepEqual(credential.providers, [
        {
          provider: definition.provider,
          scope: definition.scope,
          tenant: definition.tenant,
          generalHelp: definition.generalHelp,
          secretsHelp: definition.secretsHelp,
        },
      ]);
      const help = await requestAuthenticatedProviderDefinitions(base, bearer, undefined, platform);
      assert.deepEqual(help.providers, [
        {
          provider: definition.provider,
          generalHelp: definition.generalHelp,
          secretsHelp: definition.secretsHelp,
        },
      ]);
      for (const call of calls.slice(-2)) {
        assert.equal(call.url, base + '/api/v1/SysExtAuthProviders/definitions');
        assert.equal(call.headers.get('authorization'), 'Bearer ' + bearer);
        assert.equal(call.headers.get('x-manatos-platform-id'), platform);
        assert.equal(call.headers.get('x-manatos-diagnostics'), null);
      }
    }
    assert.equal(calls.length, 6);
    globalThis.fetch = async () =>
      Response.json({
        success: true,
        data: { providers: [{ ...definition, scope: 'invalid' }] },
      });
    await assert.rejects(fetchAuthenticatedProviderDefinitions(base, bearer, undefined, 'common'), {
      status: 502,
    });
    globalThis.fetch = async () =>
      Response.json({ success: false, error: { code: 'FORBIDDEN' } }, { status: 403 });
    await assert.rejects(fetchAuthenticatedProviderDefinitions(base, bearer, undefined, 'common'), {
      status: 403,
      code: 'FORBIDDEN',
    });
    // Stored material stays on the trusted host and follows the same selection.
    const { UiHostAuthApi } = await import('../../dist/node/auth/host-auth-api.js');
    const api = new UiHostAuthApi(base, '', 'internal-key', 'credential-test');
    globalThis.fetch = async (url, init) => {
      assert.equal(
        url,
        base +
          '/api/v1/internal/external-auth-providers/12345678-1234-1234-1234-123456789012/credentials-for-test',
      );
      const headers = new Headers(init.headers);
      assert.equal(headers.get('authorization'), 'Bearer ' + bearer);
      assert.equal(headers.get('x-manatos-platform-id'), 'common');
      assert.equal(headers.get('x-internal-api-key'), 'internal-key');
      return Response.json({
        success: true,
        data: {
          provider: 'microsoft',
          clientId: 'client',
          clientSecret: 'secret',
          secretUpdatedAt: '2026-12-07T10:00:00Z',
        },
      });
    };
    const material = await api.storedCredentialMaterial(
      bearer,
      '12345678-1234-1234-1234-123456789012',
      'common',
    );
    assert.equal(material.provider, 'microsoft');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Changed Create handoff is page-only and retains its notice through the replacement owner', async () => {
  const r = root();
  let page;
  try {
    const notice =
      'The Save committed, but the record has changed since that submission. The current record is shown.';
    page = pageFor(r, port(), { host: 'page', initialSaveNotice: notice });
    await loaded(page);
    assert.equal(page.level.state.entry.saveNotice, notice);
    assert.equal(entryRestoredCreate(page.level), null, 'existing route must not hand off again');
    const created = {
      ...page.level,
      control: {
        ...page.level.control,
        invocation: { ...page.level.control.invocation, recordId: 'new', purpose: 'create' },
      },
    };
    assert.equal(entryRestoredCreate(created)?.record.id, ID);
    assert.equal(entryRestoredCreate(created)?.notice, notice);
    assert.equal(
      entryRestoredCreate({ ...created, control: { ...created.control, host: 'popup' } }),
      null,
    );
    const successful = {
      ...created,
      state: { ...created.state, entry: { ...created.state.entry, saveNotice: null } },
    };
    assert.equal(entryRestoredCreate(successful), null);
    assert.deepEqual(entryRestoredCreate(successful, true), { record: created.data.original });
    for (const state of [
      { dirty: true },
      { loading: true },
      { saving: true },
      { mode: 'create' },
      { recoveryFailed: true },
      { saveRecoveryAction: 'refresh' },
      { saveNotice: null },
    ]) {
      assert.equal(
        entryRestoredCreate({
          ...created,
          state: { ...created.state, entry: { ...created.state.entry, ...state } },
        }),
        null,
      );
    }
    await page.content.load();
    assert.equal(page.level.state.entry.saveNotice, null, 'notice is consumed once');
  } finally {
    page?.dispose();
    r.dispose();
  }
});

test('new Entry Save forwards the trusted current UIS origin and retains a post-commit notice', async () => {
  const { requestAuthenticatedSysBOEntrySave } =
    await import('../../dist/node/resources/sysbo-list.js');
  const { RECORD_SAVING_NOTICE } = await import('@manatos/shared/modern');
  const { resolveUiEmailOrigin } = await import('../../dist/node/auth/email-origin.js');
  const origin = 'http://100.109.95.76:3002';
  const request = new Headers({ origin, host: new URL(origin).host });
  const resolvedOrigin = resolveUiEmailOrigin(request, 3002, undefined, ['100.109.95.76']);
  assert.equal(resolvedOrigin, origin);
  const previous = globalThis.fetch;
  const seen = [];
  try {
    globalThis.fetch = async (url, init) => {
      seen.push({ url, init });
      return new Response(
        JSON.stringify({
          success: true,
          data:
            init.method === 'POST'
              ? { ...app('Committed'), [RECORD_SAVING_NOTICE]: 'Invitation could not be sent.' }
              : url.endsWith('/$capabilities')
                ? { capabilities: { update: true } }
                : app('Canonical'),
        }),
        { status: 200 },
      );
    };
    const payload = {
      recordId: null,
      revision: null,
      submissionId: OTHER,
      record: { name: 'Test' },
    };
    const authority = { internalApiKey: 'trusted-host-key', authorize: () => assert.fail() };
    const result = await requestAuthenticatedSysBOEntrySave(
      'https://api.example',
      'user-token',
      'sys-applications',
      payload,
      undefined,
      'protocrm',
      authority,
      resolvedOrigin,
    );
    assert.equal(result[RECORD_SAVING_NOTICE], 'Invitation could not be sent.');
    const headers = new Headers(seen[0].init.headers);
    assert.equal(headers.get('x-manatos-ui-origin'), resolvedOrigin);
    assert.equal(headers.get('x-internal-api-key'), 'trusted-host-key');
    assert.deepEqual(JSON.parse(seen[0].init.body), payload);
    assert.ok(
      seen.slice(1).every(({ init }) => !new Headers(init.headers).has('x-manatos-ui-origin')),
    );
    seen.length = 0;
    await requestAuthenticatedSysBOEntrySave(
      'https://api.example',
      'user-token',
      'sys-applications',
      { submissionId: OTHER, recover: true },
      undefined,
      'protocrm',
      authority,
      resolvedOrigin,
    );
    assert.equal(new Headers(seen[0].init.headers).has('x-manatos-ui-origin'), false);
    assert.equal(new Headers(seen[0].init.headers).has('x-internal-api-key'), false);
  } finally {
    globalThis.fetch = previous;
  }
});

for (const host of ['page', 'popup']) {
  test(`F5 suspended ${host} Save retains the original editable draft without dispatch or replay`, async () => {
    let generation = 1;
    let release;
    const f = await sessionSavingFixture({
      host,
      creating: host === 'page',
      mutationGeneration: () => generation,
      onCsrf: (n) =>
        n === 1
          ? new Promise((resolve) => {
              release = resolve;
            })
          : Response.json({ data: { csrfToken: 'fresh' } }),
      onPost: () => confirmedSave(),
      recover: () => false,
    });
    try {
      const save = f.p.content.save();
      for (let i = 0; i < 50 && !release; i++) await tick();
      assert.equal(typeof release, 'function');
      generation = null;
      release(Response.json({ data: { csrfToken: 'retired' } }));
      assert.equal(await save, null);
      assert.equal(f.posts.length, 0);
      assert.equal(f.recoveryCount, 0);
      assert.equal(f.p.level.data.current.name, 'Pending');
      assert.equal(f.p.level.state.entry.dirty, true);
      assert.equal(f.p.level.state.entry.saving, false);
      assert.equal(f.p.level.state.entry.saveReady, true);
      assert.equal(f.p.isActive, true);
      generation = 2;
      assert.equal((await f.p.content.save()).id, ID);
      assert.equal(f.posts.length, 1);
    } finally {
      f.close();
    }
  });
}

test('F5 suspension during receipt recovery preserves uncertain Save identity, never replaying the write', async () => {
  let generation = 1;
  let release;
  const f = await sessionSavingFixture({
    creating: true,
    mutationGeneration: () => generation,
    onCsrf: (n) =>
      n === 2
        ? new Promise((resolve) => {
            release = resolve;
          })
        : Response.json({ data: { csrfToken: `csrf-${n}` } }),
    onPost: (n) => {
      if (n === 1) throw Error('Lost response');
      return confirmedSave();
    },
    recover: () => false,
  });
  try {
    assert.equal(await f.p.content.save(), null);
    assert.equal(f.p.level.state.entry.saveRecoveryAction, 'recover');
    const receipt = f.p.content.resumeSave();
    for (let i = 0; i < 50 && !release; i++) await tick();
    assert.equal(typeof release, 'function');
    generation = null;
    release(Response.json({ data: { csrfToken: 'retired' } }));
    assert.equal(await receipt, null);
    assert.equal(f.posts.length, 1);
    assert.equal(f.p.level.state.entry.saveRecoveryAction, 'recover');
    assert.equal(f.p.level.data.current.name, 'Pending');
    generation = 2;
    assert.equal((await f.p.content.resumeSave()).id, ID);
    assert.deepEqual(JSON.parse(f.posts[1].body), {
      submissionId: JSON.parse(f.posts[0].body).submissionId,
      recover: true,
    });
    assert.equal(f.posts.length, 2);
  } finally {
    f.close();
  }
});

for (const host of ['page', 'popup']) {
  test(`F7 stale CSRF expiry preserves the ${host} draft without opening ReSignIn or resuming Save`, async () => {
    let generation = 1;
    let release;
    const f = await sessionSavingFixture({
      host,
      creating: host === 'page',
      mutationGeneration: () => generation,
      onCsrf: (n) =>
        n === 1
          ? new Promise((resolve) => {
              release = resolve;
            })
          : Response.json({ data: { csrfToken: 'fresh' } }),
      onPost: () => confirmedSave(),
      recover: () => true,
    });
    try {
      const save = f.p.content.save();
      for (let i = 0; i < 50 && !release; i++) await tick();
      assert.equal(typeof release, 'function');
      generation = 3;
      release(sessionExpired());
      assert.equal(await save, null);
      assert.equal(f.posts.length, 0);
      assert.equal(f.recoveryCount, 0);
      assert.equal(f.p.level.data.current.name, 'Pending');
      assert.equal(f.p.level.state.entry.dirty, true);
      assert.equal(f.p.level.state.entry.saving, false);
      assert.equal(f.p.level.state.entry.saveReady, true);
      assert.equal(f.p.isActive, true);
      assert.equal((await f.p.content.save()).id, ID);
      assert.equal(f.posts.length, 1);
    } finally {
      f.close();
    }
  });
}

test('F7 a stale expiry during receipt recovery retains the uncertain Save and never repeats its write', async () => {
  let generation = 1;
  let release;
  const f = await sessionSavingFixture({
    creating: true,
    mutationGeneration: () => generation,
    onCsrf: (n) =>
      n === 2
        ? new Promise((resolve) => {
            release = resolve;
          })
        : Response.json({ data: { csrfToken: `csrf-${n}` } }),
    onPost: (n) => {
      if (n === 1) throw Error('Lost response');
      return confirmedSave();
    },
    recover: () => true,
  });
  try {
    assert.equal(await f.p.content.save(), null);
    assert.equal(f.p.level.state.entry.saveRecoveryAction, 'recover');
    const receipt = f.p.content.resumeSave();
    for (let i = 0; i < 50 && !release; i++) await tick();
    assert.equal(typeof release, 'function');
    generation = 3;
    release(sessionExpired());
    assert.equal(await receipt, null);
    assert.equal(f.recoveryCount, 0);
    assert.equal(f.posts.length, 1);
    assert.equal(f.p.level.state.entry.saveRecoveryAction, 'recover');
    assert.equal(f.p.level.data.current.name, 'Pending');
    assert.equal((await f.p.content.resumeSave()).id, ID);
    assert.deepEqual(JSON.parse(f.posts[1].body), {
      submissionId: JSON.parse(f.posts[0].body).submissionId,
      recover: true,
    });
    assert.equal(f.posts.length, 2);
  } finally {
    f.close();
  }
});
