/** Step15E3D2 opt-in native Create: existing Entry business method, no new API engine. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';
const ID = '123e4567-e89b-42d3-a456-426614174000';
const create = () =>
  new Ctx2UiRoot({ clientKind: '15E3D2', clientVersion: '1', runtimeMode: 'test' });
const tick = () => new Promise((r) => setImmediate(r));
const draft = () => ({
  name: 'Draft',
  fullName: 'Draft Application',
  version: '0.0.1',
  enabled: true,
  __surfaceCapabilities: { create: true },
});
const created = () => ({
  id: ID,
  __recordRevision: 'created-revision',
  name: 'Created',
  fullName: 'Created Application',
  version: '0.0.1',
  enabled: true,
});
async function loaded(page) {
  for (let i = 0; i < 70 && page.content?.level.state.entry.loading; i++) await tick();
  assert.equal(
    page.content?.level.state.entry.loading,
    false,
    String(page.content?.level.state.entry.error),
  );
}
const port = ({ onCreate, grants } = {}) => ({
  calls: [],
  async request(q) {
    this.calls.push(q);
    if (q.kind === 'sysbo.entry-draft')
      return { ...draft(), ...(grants ? { __surfaceCapabilities: grants } : {}) };
    if (q.kind === 'sysbo.entry-save') return onCreate ? onCreate(q) : created();
    if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
    throw Error('Unexpected resource ' + q.kind);
  },
});

// RED against E3D1: the new option and its explicit commit gate do not exist.
test('15E3D2 only explicit native popup Create opt-in commits valid formula-free draft once', async () => {
  const root = create();
  let page;
  try {
    const api = port();
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      host: 'popup',
      invocation: { recordId: 'new' },
      enableCreate: true,
      resourcePort: api,
    });
    await loaded(page);
    const field = page.records.field('current', 'name');
    await page.content.setField('name', 'Created');
    assert.equal(page.content.level.state.entry.saveReady, true);
    const sent = await page.content.create();
    assert.deepEqual(sent, created());
    const requests = api.calls.filter((q) => q.kind === 'sysbo.entry-save');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].payload.record.name, 'Created');
    assert.equal(Object.hasOwn(requests[0].payload.record, '__surfaceCapabilities'), false);
    assert.equal(page.content.level.state.entry.mode, 'view');
    assert.equal(page.content.level.state.entry.saving, false);
    assert.equal(page.content.level.state.entry.saveReady, false);
    assert.equal(page.content.level.state.entry.dirty, false);
    assert.strictEqual(
      page.records.field('current', 'name'),
      field,
      'typed Field node identity survives postcommit',
    );
    assert.equal(page.records.field('current', 'id').getValue(), ID);
    assert.equal(page.records.field('original', 'id').getValue(), ID);
    assert.equal(page.records.field('current', 'name').getValue(), 'Created');
    assert.equal(page.records.field('original', 'name').getValue(), 'Created');
    assert.equal(await page.content.create(), null, 'successful Create cannot repeat');
    assert.equal(api.calls.filter((q) => q.kind === 'sysbo.entry-save').length, 1);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3D2 default native Create remains disabled with no opt-in, even if draft is valid', async () => {
  const root = create();
  let page;
  try {
    const api = port();
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      host: 'popup',
      invocation: { recordId: 'new' },
      resourcePort: api,
    });
    await loaded(page);
    await page.content.setField('name', 'Created');
    assert.equal(page.content.level.state.entry.saveReady, false);
    assert.equal(await page.content.create(), null);
    assert.equal(api.calls.filter((q) => q.kind === 'sysbo.entry-save').length, 0);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3D2 opt-in cannot bypass API-granted create permission and supports full-page Create', async () => {
  const root = create();
  let page;
  try {
    const api = port({ grants: { create: false } });
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      host: 'popup',
      invocation: { recordId: 'new' },
      enableCreate: true,
      resourcePort: api,
    });
    await tick();
    await tick();
    assert.equal(page.content.level.state.entry.saveReady, false);
    assert.equal(await page.content.create(), null);
    assert.equal(api.calls.filter((q) => q.kind === 'sysbo.entry-save').length, 0);
  } finally {
    page?.dispose();
    root.dispose();
  }
  const root2 = create();
  let page2;
  try {
    const api = port();
    page2 = new Ctx2UiEntryPageRuntime(root2, 'sys-applications', undefined, {
      host: 'page',
      invocation: { recordId: 'new' },
      enableCreate: true,
      resourcePort: api,
    });
    await loaded(page2);
    await page2.content.setField('name', 'Created');
    assert.equal(page2.content.level.state.entry.saveReady, true);
    assert.ok(await page2.content.create());
    assert.equal(api.calls.filter((q) => q.kind === 'sysbo.entry-save').length, 1);
  } finally {
    page2?.dispose();
    root2.dispose();
  }
});

test('15E3D2 normalized or calculated Entity remains Create-disabled despite opt-in', async () => {
  const root = create();
  let page;
  let creates = 0;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      host: 'popup',
      invocation: { recordId: 'new' },
      enableCreate: true,
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.entry-save') {
            creates++;
            return created();
          }
          if (q.kind === 'sysbo.entry-draft')
            return {
              name: 'User',
              firstName: 'User',
              lastName: 'One',
              email: 'test@example.com',
              hasPassword: false,
              __surfaceCapabilities: { create: true },
            };
          throw Error('other');
        },
      },
    });
    await loaded(page);
    assert.equal(page.content.level.state.entry.saveReady, false);
    assert.equal(await page.content.create(), null);
    assert.equal(creates, 0);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3D2 rejected Create preserves draft, reports failure, does not silently resubmit', async () => {
  const root = create();
  let page;
  try {
    const api = port({
      onCreate: async () => {
        throw new Error('Network unavailable');
      },
    });
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      host: 'popup',
      invocation: { recordId: 'new' },
      enableCreate: true,
      resourcePort: api,
    });
    await loaded(page);
    await page.content.setField('name', 'Created');
    assert.equal(page.content.level.state.entry.saveReady, true);
    assert.equal(await page.content.create(), null);
    assert.equal(page.content.level.state.entry.mode, 'create');
    assert.equal(page.content.level.state.entry.saving, false);
    assert.equal(page.content.level.data.current.name, 'Created');
    assert.equal(page.content.level.state.entry.saveReady, false);
    assert.match(String(page.content.level.state.entry.error), /Network unavailable/);
    assert.equal(api.calls.filter((q) => q.kind === 'sysbo.entry-save').length, 1);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3D2 malformed response ID does not produce a fake successful native record', async () => {
  const root = create();
  let page;
  try {
    const api = port({ onCreate: async () => ({ ...created(), id: 'not-valid-id' }) });
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      host: 'popup',
      invocation: { recordId: 'new' },
      enableCreate: true,
      resourcePort: api,
    });
    await loaded(page);
    await page.content.setField('name', 'Created');
    assert.equal(await page.content.create(), null);
    assert.equal(page.content.level.state.entry.mode, 'create');
    assert.match(String(page.content.level.state.entry.error), /invalid record/i);
    assert.equal(page.records.field('current', 'id'), null);
    assert.equal(api.calls.filter((q) => q.kind === 'sysbo.entry-save').length, 1);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3D2 concurrent submissions have one API request and a saving latch', async () => {
  const root = create();
  let page, resolve;
  try {
    const pending = new Promise((r) => {
      resolve = r;
    });
    const api = port({ onCreate: () => pending });
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      host: 'popup',
      invocation: { recordId: 'new' },
      enableCreate: true,
      resourcePort: api,
    });
    await loaded(page);
    await page.content.setField('name', 'Created');
    const first = page.content.create();
    assert.equal(page.content.level.state.entry.saving, true);
    assert.equal(await page.content.create(), null);
    assert.equal(api.calls.filter((q) => q.kind === 'sysbo.entry-save').length, 1);
    resolve(created());
    assert.deepEqual(await first, created());
    assert.equal(page.content.level.state.entry.mode, 'view');
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3D2 late Create completion after owner disposal never overwrites replacement UI owner', async () => {
  const root = create();
  let page, successor, resolve;
  try {
    const pending = new Promise((r) => {
      resolve = r;
    });
    const api = port({ onCreate: () => pending });
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      host: 'popup',
      invocation: { recordId: 'new' },
      enableCreate: true,
      resourcePort: api,
    });
    await loaded(page);
    await page.content.setField('name', 'Created');
    const first = page.content.create();
    page.dispose();
    successor = new Ctx2UiEntryPageRuntime(root, 'sys-applications', {
      original: { name: 'Successor' },
      current: { name: 'Successor' },
    });
    resolve(created());
    assert.equal(await first, null);
    await tick();
    assert.equal(successor.records.field('current', 'name').getValue(), 'Successor');
    assert.equal(page.isActive, false);
  } finally {
    page?.dispose();
    successor?.dispose();
    root.dispose();
  }
});

test('15E3D2 incomplete draft never gains Save/Create admission even with explicit opt-in', async () => {
  const root = create();
  let page;
  try {
    const api = port();
    const original = api.request.bind(api);
    api.request = async function (q) {
      if (q.kind === 'sysbo.entry-draft')
        return { name: 'Draft', enabled: true, __surfaceCapabilities: { create: true } };
      return original(q);
    };
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      host: 'popup',
      invocation: { recordId: 'new' },
      enableCreate: true,
      resourcePort: api,
    });
    await loaded(page);
    await page.content.setField('name', 'Created');
    assert.equal(page.content.level.state.entry.valid, false);
    assert.equal(page.content.level.state.entry.saveReady, false);
    assert.equal(await page.content.create(), null);
    assert.equal(api.calls.filter((q) => q.kind === 'sysbo.entry-save').length, 0);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3D2 saves an immutable snapshot; edits while Create is pending cannot alter submitted payload', async () => {
  const root = create();
  let page, resolve;
  try {
    const pending = new Promise((r) => {
      resolve = r;
    });
    const api = port({ onCreate: () => pending });
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      host: 'popup',
      invocation: { recordId: 'new' },
      enableCreate: true,
      resourcePort: api,
    });
    await loaded(page);
    await page.content.setField('name', 'Created');
    const promise = page.content.create();
    await page.content.setField('name', 'Unsafe During Submit');
    assert.equal(page.records.field('current', 'name').getValue(), 'Created');
    assert.equal(
      api.calls.filter((q) => q.kind === 'sysbo.entry-save')[0].payload.record.name,
      'Created',
    );
    resolve(created());
    await promise;
    assert.equal(page.content.level.state.entry.mode, 'view');
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3D2 committed server record incompatible with native Field shape becomes blocked view, never repeatable Create', async () => {
  const root = create();
  let page;
  try {
    const api = port({
      onCreate: async () => ({ ...created(), serverUnexpectedField: 'unsupported' }),
    });
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      host: 'popup',
      invocation: { recordId: 'new' },
      enableCreate: true,
      resourcePort: api,
    });
    await loaded(page);
    await page.content.setField('name', 'Created');
    const serverResult = await page.content.create();
    assert.equal(serverResult, null);
    assert.equal(page.content.level.state.entry.saveRecoveryAction, 'refresh');
    assert.equal(page.content.level.state.entry.dirty, false);
    assert.equal(page.content.level.data.current, null);
    assert.equal(api.calls.filter((q) => q.kind === 'sysbo.entry-save').length, 1);
    assert.equal(page.content.level.state.entry.mode, 'view');
    assert.equal(page.content.level.state.entry.blocked, true);
    assert.equal(page.content.level.state.entry.saveReady, false);
    assert.match(String(page.content.level.state.entry.error), /saved|reopen/i);
    assert.equal(await page.content.create(), null);
    assert.equal(api.calls.filter((q) => q.kind === 'sysbo.entry-save').length, 1);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('A4a authorized Create retains edit mode and the next Save uses the permanent identity', async () => {
  const root = create();
  let page;
  try {
    const grants = { read: true, update: true };
    const api = port({
      onCreate: (request) => ({
        ...created(),
        ...request.payload.record,
        __recordRevision: request.payload.recordId ? 'second-revision' : 'created-revision',
        __surfaceCapabilities: grants,
      }),
    });
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      host: 'popup',
      invocation: { recordId: 'new' },
      enableCreate: true,
      enableUpdate: true,
      resourcePort: api,
    });
    await loaded(page);
    await page.content.setField('name', 'Created');
    assert.ok(await page.content.create());
    assert.equal(page.content.level.state.entry.mode, 'edit');
    await page.content.setField('name', 'Edited again');
    assert.ok(await page.content.save());
    const requests = api.calls.filter((q) => q.kind === 'sysbo.entry-save');
    assert.equal(requests.length, 2);
    assert.equal(requests[1].payload.recordId, ID);
    assert.equal(requests[1].payload.revision, 'created-revision');
    assert.equal(requests[1].payload.record.name, 'Edited again');
    assert.equal(page.content.level.state.entry.dirty, false);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('A5c a confirmed Create with a failed presentation refresh recovers by reading its permanent identity, never resubmitting', async () => {
  const root = create();
  let page;
  try {
    const api = port({
      onCreate: () => ({
        id: ID,
        __recordRevision: 'created-revision',
        __saveRefreshRequired: true,
      }),
    });
    const request = api.request.bind(api);
    let release;
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    api.request = async (q, opts) => {
      if (q.kind === 'sysbo.entry') {
        api.calls.push(q);
        assert.equal(q.recordId, ID);
        return pending;
      }
      return request(q, opts);
    };
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      host: 'popup',
      invocation: { recordId: 'new' },
      enableCreate: true,
      enableUpdate: true,
      resourcePort: api,
    });
    await loaded(page);
    await page.content.setField('name', 'Created');
    assert.equal(await page.content.create(), null);
    assert.equal(page.level.state.entry.saveRecoveryAction, 'refresh');
    assert.equal(page.level.data.current, null);
    assert.equal(page.level.state.entry.dirty, false);
    const retry = page.content.resumeSave();
    assert.equal(await page.content.resumeSave(), null);
    assert.equal(await page.content.save(), null);
    release({ ...created(), __surfaceCapabilities: { read: true, update: true } });
    assert.equal((await retry).id, ID);
    assert.equal(page.level.state.entry.mode, 'edit');
    assert.equal(page.level.state.entry.saveRecoveryAction, null);
    assert.equal(page.level.data.current.name, 'Created');
    assert.equal(page.level.state.entry.dirty, false);
    assert.equal(api.calls.filter((q) => q.kind === 'sysbo.entry-save').length, 1);
    assert.equal(api.calls.filter((q) => q.kind === 'sysbo.entry').length, 1);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('A5c denied Create reloads the authorized draft rather than trying to read new as a record', async () => {
  const { UiSurfaceResourceFailure } = await import('../../dist/runtime/surface/resource-port.js');
  const root = create();
  let page;
  try {
    const api = port({
      onCreate: () => {
        throw new UiSurfaceResourceFailure(403, 'Denied', 'FORBIDDEN', 'rejected');
      },
    });
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      host: 'popup',
      invocation: { recordId: 'new' },
      enableCreate: true,
      resourcePort: api,
    });
    await loaded(page);
    await page.content.setField('name', 'Pending');
    assert.equal(await page.content.create(), null);
    assert.equal(page.level.data.current.name, 'Pending');
    assert.equal(page.level.state.entry.saveRecoveryAction, 'reload');
    assert.equal(await page.content.resumeSave(), null);
    assert.equal(page.level.data.current.name, 'Draft');
    assert.equal(page.level.state.entry.saveRecoveryAction, null);
    assert.equal(page.level.state.entry.dirty, false);
    assert.equal(api.calls.filter((q) => q.kind === 'sysbo.entry-draft').length, 2);
    assert.equal(api.calls.filter((q) => q.kind === 'sysbo.entry-save').length, 1);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('User draft validates telephone before Save and normalizes through the native Field owner', async () => {
  const r = create();
  let page;
  const submissions = [];
  try {
    const original = {
      name: '',
      email: '',
      firstName: null,
      lastName: null,
      telephoneNumber: null,
      enabled: true,
      emailVerified: false,
      hasPassword: false,
      role: 'User',
      __surfaceCapabilities: { create: true },
    };
    page = new Ctx2UiEntryPageRuntime(r, 'sys-users', undefined, {
      host: 'page',
      invocation: { recordId: 'new' },
      enableCreate: true,
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.entry-draft') return original;
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          if (q.kind === 'sysbo.entry-save') {
            assert.equal(page.level.data.current.fullName, 'Spiros');
            submissions.push(q.payload);
            return { ...original, ...q.payload.record, id: ID, __recordRevision: 'saved' };
          }
          if (q.kind === 'sysbo.entry')
            return { ...original, ...submissions[0].record, id: ID, __recordRevision: 'saved' };
          throw Error('Unexpected resource ' + q.kind);
        },
      },
    });
    await loaded(page);
    for (let i = 0; i < 80 && page.level.state.entry.calcsPending; i++) await tick();
    assert.equal(page.level.data.original.fullName, '');
    await page.content.setField('name', 'NewAccount');
    await page.content.setField('email', 'new@example.test');
    await page.content.setField('firstName', 'New');
    for (let i = 0; i < 80 && page.level.state.entry.calcsPending; i++) await tick();
    assert.equal(page.level.data.current.fullName, 'New');
    page.dispatchFieldInteraction('telephoneNumber', {
      type: 'control-input',
      control: 'text',
      value: '694abc',
    });
    assert.equal(page.level.data.current.telephoneNumber, '694abc');
    assert.equal(page.level.state.fields.telephoneNumber.valid, false);
    assert.equal(page.level.state.entry.saveReady, false);
    assert.equal(await page.content.create(), null);
    assert.equal(submissions.length, 0);
    page.dispatchFieldInteraction('telephoneNumber', { type: 'focusout' });
    assert.equal(page.level.data.current.telephoneNumber, '694abc');
    page.dispatchFieldInteraction('telephoneNumber', {
      type: 'control-input',
      control: 'text',
      value: '6948006566',
    });
    assert.equal(page.level.data.current.telephoneNumber, '6948006566');
    page.dispatchFieldInteraction('telephoneNumber', { type: 'focusout' });
    assert.equal(page.level.data.current.telephoneNumber, '+306948006566');
    assert.equal(page.level.state.fields.telephoneNumber.valid, true);
    assert.equal(page.level.state.entry.saveReady, true);
    // Direct Save without a preceding native completion still uses canonical
    // values and must not send a stale calculated Full name.
    await page.content.setField('email', 'NEW@EXAMPLE.TEST');
    await page.content.setField('firstName', 'spiros');
    for (let i = 0; i < 80 && page.level.state.entry.calcsPending; i++) await tick();
    assert.equal(page.level.data.current.fullName, 'spiros');
    assert.equal(page.level.state.entry.saveReady, true);
    await page.content.create();
    if (!submissions.length) {
      assert.equal(page.level.data.current.firstName, 'Spiros');
      for (let i = 0; i < 80 && page.level.state.entry.calcsPending; i++) await tick();
      assert.equal(page.level.data.current.fullName, 'Spiros');
      assert.equal(page.level.state.entry.saveReady, true);
      await page.content.create();
    }
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0].record.telephoneNumber, '+306948006566');
    assert.equal(submissions[0].record.email, 'new@example.test');
    assert.equal(submissions[0].record.firstName, 'Spiros');
    assert.equal(Object.hasOwn(submissions[0].record, 'fullName'), false);
  } finally {
    page?.dispose();
    r.dispose();
  }
});

test('localized change report follows Entry mode rather than naming a draft as Edit', async () => {
  const { entryChangeReportLocalized } =
    await import('../../dist/components/common/change-report/change-report.js');
  const input = {
    entityKey: 'sys-users',
    language: 'EN',
    original: { name: null, fullName: null },
    current: { name: 'NewAccount', fullName: 'New Account' },
    mode: 'create',
  };
  const report = entryChangeReportLocalized(input);
  assert.equal(report.nodes[0].label, 'New User');
  assert.match(report.localized.EL.nodes[0].label, /^Νέα εγγραφή/);
  assert.equal(
    entryChangeReportLocalized({ ...input, original: input.current, mode: 'edit' }).nodes[0].label,
    'Edit User - New Account',
  );
  assert.equal(
    entryChangeReportLocalized({ ...input, original: input.current, mode: 'view' }).nodes[0].label,
    'View User - New Account',
  );
});

test('R2 User photo is a physical Field subtree through editing, history, Create and reopened presentation', async () => {
  const { pendingPictureDescriptor } =
    await import('../../dist/components/picture/PictureEditor.js');
  const { uiEntryFieldPresentation } = await import('../../dist/components/entry/EntryMetadata.js');
  const { dirtyEntryInUiChain } = await import('../../dist/runtime/surface/entry-dirty-level.js');
  const r = create();
  let page;
  const submissions = [];
  const binary = { contentType: 'image/png', dataBase64: 'AQIDBA==', size: 4 };
  const pending = pendingPictureDescriptor(binary, 'pending:photo-r2');
  // The committed descriptor need not use the pending descriptor's member order.
  const persisted = { size: 4, contentType: 'image/png', revision: 'photo-revision', id: ID };
  const draft = {
    name: '',
    email: '',
    firstName: null,
    lastName: null,
    telephoneNumber: null,
    enabled: true,
    emailVerified: false,
    hasPassword: false,
    role: 'User',
    photo: null,
    __surfaceCapabilities: { create: true },
  };
  const record = () => ({
    ...draft,
    ...submissions[0].record,
    photo: persisted,
    id: ID,
    __recordRevision: 'saved',
    __surfaceCapabilities: { read: true, update: true },
    imageVariants: { photo: { thumbnail: { width: 96, height: 96 } } },
  });
  const api = {
    async request(q) {
      if (q.kind === 'sysbo.entry-draft') return draft;
      if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
      if (q.kind === 'sysbo.entry-save') {
        submissions.push(q.payload);
        return record();
      }
      if (q.kind === 'sysbo.entry') return record();
      throw Error('Unexpected resource ' + q.kind);
    },
  };
  const assertStructural = (node) => {
    const value = node.getValue();
    assert.ok(value === null || typeof value !== 'object', node.getPath());
    for (const child of node.getChildren()) assertStructural(child);
  };
  try {
    page = new Ctx2UiEntryPageRuntime(r, 'sys-users', undefined, {
      invocation: { recordId: 'new' },
      enableCreate: true,
      enableUpdate: true,
      resourcePort: api,
    });
    await loaded(page);
    await page.content.setField('name', 'NewAccount');
    await page.content.setField('email', 'new@example.test');
    await page.content.setField('firstName', 'New');
    for (let i = 0; i < 80 && page.level.state.entry.calcsPending; i++) await tick();
    const field = page.records.field('current', 'photo');
    assert.equal(field.getValue(), null);
    assert.equal(page.records.field('original', 'photo').getValue(), null);
    page.content.pictureResources.add(pending, binary);
    await page.content.setField('photo', pending);
    assert.equal(field.getValue(), undefined);
    assert.equal(field.getChild('id').getValue(), pending.id);
    assert.equal(field.getChild('pending').getValue(), true);
    assert.deepEqual(field.snapshotValue(), pending);
    const history = page.surface.nodes.data.getChild('history').getChild('photo');
    assert.equal(
      history.getChild('changes').getChild(0).getChild('after').getChild('id').getValue(),
      pending.id,
    );
    assert.deepEqual(dirtyEntryInUiChain(r.context).data.current.photo, pending);
    for (const name of ['data', 'state']) assertStructural(page.surface.nodes[name]);
    assert.equal(JSON.stringify(page.level.data).includes(binary.dataBase64), false);
    await page.content.undoField('photo');
    assert.equal(field.getValue(), null);
    assert.equal(field.getChildren().length, 0);
    await page.content.redoField('photo');
    assert.deepEqual(field.snapshotValue(), pending);
    assert.equal(page.level.state.entry.saveReady, true);
    assert.ok(await page.content.create());
    assert.deepEqual(submissions[0].record.photo, {
      contentType: binary.contentType,
      dataBase64: binary.dataBase64,
    });
    assert.deepEqual(page.records.field('current', 'photo').snapshotValue(), persisted);
    assert.deepEqual(page.records.field('original', 'photo').snapshotValue(), persisted);
    assert.equal(page.level.state.fields.photo.dirty, false);
    assert.equal(page.level.state.entry.dirty, false);
    assert.equal(page.level.state.entry.saveReady, false);
    assert.equal(dirtyEntryInUiChain(r.context), null);
    assert.equal(await page.content.save(), null);
    assert.equal(submissions.length, 1);
    assert.equal(page.content.pictureResources.ids().length, 0);
    assert.deepEqual(page.level.data.history, {});
    page.dispose();
    page = new Ctx2UiEntryPageRuntime(r, 'sys-users', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      enableUpdate: true,
      resourcePort: api,
    });
    await loaded(page);
    const current = page.level.data.current;
    assert.deepEqual(current.photo, persisted);
    assert.equal(
      page.records.field('current', 'photo').getChild('revision').getValue(),
      persisted.revision,
    );
    const variant = page.surface.nodes.data
      .getChild('imageVariants')
      .getChild('photo')
      .getChild('thumbnail');
    assert.equal(variant.getChild('width').getValue(), 96);
    const presentation = uiEntryFieldPresentation(
      'sys-users',
      'photo',
      current.photo,
      'EN',
      undefined,
      ID,
      page.level.data.references,
      page.level.state.fields.photo,
      undefined,
      page.level.data.referenceCatalogueStatus,
      undefined,
      r,
    );
    assert.ok(
      presentation.imageUrl.includes(
        `/picture/sys-users/${ID}/photo?variant=thumbnail&revision=photo-revision`,
      ),
    );
    for (const name of ['data', 'state']) assertStructural(page.surface.nodes[name]);
  } finally {
    page?.dispose();
    r.dispose();
  }
});

test('R4 caller invocation maps literal and source defaults and fixed values without mutating declarations', async () => {
  const { composeUiEntryCallerRules } = await import('../../dist/runtime/surface/invocation.js');
  const declaration = {
    defaults: {
      name: { sourceField: 'name' },
      enabled: { value: false },
      omitted: { sourceField: 'missing' },
    },
    fixedValues: { name: { value: 'Fixed' }, description: { sourceField: 'description' } },
    uiOverrides: { name: { label: 'Context name', editable: false }, version: { visible: false } },
  };
  const source = { name: 'Source', description: null };
  const rules = composeUiEntryCallerRules(declaration, source);
  assert.deepEqual(rules, {
    values: { name: { fixed: 'Fixed' }, enabled: { default: false }, description: { fixed: null } },
    fields: { name: { label: 'Context name', readOnly: true }, version: { visible: false } },
  });
  assert.equal(declaration.uiOverrides.name.editable, false);
  assert.throws(
    () => composeUiEntryCallerRules({ fixedValues: { name: { sourceField: 'missing' } } }, {}),
    /Missing fixed/,
  );
});

test('R4 native Create seeds caller defaults, fixed values and presentation restrictions in the canonical baseline and Save', async () => {
  const { uiEntryFieldPresentation } = await import('../../dist/components/entry/EntryMetadata.js');
  const root = create();
  let page;
  try {
    const api = port({ onCreate: (q) => ({ ...created(), ...q.payload.record }) });
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      host: 'popup',
      enableCreate: true,
      resourcePort: api,
      invocation: {
        recordId: 'new',
        rules: {
          values: {
            name: { default: 'Caller default' },
            fullName: { fixed: 'Fixed title' },
            description: { default: null },
            enabled: { fixed: false },
          },
          fields: {
            name: { label: 'Context label' },
            version: { visible: false, readOnly: true },
            description: { enabled: false },
          },
        },
      },
    });
    await loaded(page);
    assert.equal(page.level.state.entry.error, null);
    const { data, state } = page.level;
    assert.equal(data.current.name, 'Caller default');
    assert.equal(data.original.fullName, 'Fixed title');
    assert.equal(data.current.enabled, false);
    assert.equal(data.current.description, null);
    assert.equal(state.fields.fullName.editable, false);
    assert.equal(state.fields.enabled.editable, false);
    assert.equal(state.fields.version.visible, false);
    assert.equal(state.fields.description.editable, false);
    assert.equal(state.entry.dirty, false);
    const field = uiEntryFieldPresentation(
      'sys-applications',
      'name',
      data.current.name,
      'EN',
      undefined,
      undefined,
      undefined,
      state.fields.name,
    );
    assert.equal(field.label, 'Context label');
    await page.content.setField('fullName', 'Forbidden');
    assert.equal(page.level.data.current.fullName, 'Fixed title');
    await page.content.setField('name', 'Updated');
    assert.equal(page.level.state.entry.saveReady, true);
    await page.content.create();
    const payload = api.calls.find((q) => q.kind === 'sysbo.entry-save').payload.record;
    assert.equal(payload.fullName, 'Fixed title');
    assert.equal(payload.description, null);
    assert.equal(payload.enabled, false);
    assert.equal(payload.name, 'Updated');
    assert.equal(page.level.data.original.name, 'Updated');
    assert.equal(page.level.state.entry.dirty, false);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('R4 caller restrictions never admit protected Field seeds or weaken requiredness and update grants', async () => {
  const { deriveEntryFieldState } = await import('../../dist/components/entry/EntryEditState.js');
  const root = create();
  try {
    assert.throws(
      () =>
        new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
          invocation: { recordId: 'new', rules: { values: { id: { fixed: ID } } } },
          enableCreate: true,
          resourcePort: port(),
        }),
      /Invalid Entry invocation value Field/,
    );
    assert.throws(
      () =>
        new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
          invocation: { recordId: 'new', rules: { values: { photo: { default: {} } } } },
          enableCreate: true,
          resourcePort: port(),
        }),
      /Invalid Entry invocation value Field/,
    );
    assert.equal(root.context.getNode('ctx.ui.level'), null);
    const record = { name: 'A', fullName: null, version: '0.0.1', enabled: true };
    const rules = {
      query: {},
      values: {},
      fields: { fullName: { readOnly: true, required: false }, name: { readOnly: false } },
    };
    const derived = deriveEntryFieldState(
      'sys-applications',
      record,
      record,
      'create',
      { create: true },
      undefined,
      undefined,
      undefined,
      root,
      undefined,
      rules,
    );
    assert.equal(derived.fields.fullName.required, true);
    assert.equal(derived.fields.fullName.valid, false);
    assert.equal(
      deriveEntryFieldState(
        'sys-applications',
        record,
        record,
        'edit',
        { update: false },
        undefined,
        undefined,
        undefined,
        root,
        undefined,
        rules,
      ).fields.name.editable,
      false,
    );
  } finally {
    root.dispose();
  }
});
