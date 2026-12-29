/** Behavioral-preservation gate: Nov 4 Entry field editing must not be suppressed
 * by a metadata normalizer. This does NOT authorize Create or persisted Update. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';
import { deriveEntryFieldState } from '../../dist/components/entry/EntryEditState.js';
const ID = '123e4567-e89b-42d3-a456-426614174000';
const root = () =>
  new Ctx2UiRoot({ clientKind: 'behavior-parity', clientVersion: '1', runtimeMode: 'test' });
const wait = () => new Promise((resolve) => setImmediate(resolve));
const user = () => ({
  id: ID,
  name: 'alice',
  firstName: 'Alice',
  lastName: 'Brown',
  fullName: 'Alice Brown',
  email: 'alice@example.com',
  telephoneNumber: null,
  emailVerified: true,
  emailVerificationStatus: 'Verified',
  hasPassword: true,
  localPasswordStatus: 'Configured',
  __surfaceCapabilities: { update: true },
});
async function ready(page) {
  for (let i = 0; i < 80 && page.content.level.state.entry.loading; i++) await wait();
  assert.equal(
    page.content.level.state.entry.loading,
    false,
    String(page.content.level.state.entry.error),
  );
  for (let i = 0; i < 80 && page.content.level.state.entry.calcsPending; i++) await wait();
  assert.equal(page.content.level.state.entry.calcsPending, false);
}
const port = (record) => ({
  calls: [],
  async request(q) {
    this.calls.push(q);
    if (q.kind === 'sysbo.entry') return record;
    if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
    throw Error('Unexpected persistence request ' + q.kind);
  },
});

test('ordinary sys-users Fields retain original editability and derived live fullName', async () => {
  const record = user();
  const oldPolicy = deriveEntryFieldState('sys-users', record, record, 'edit', {
    read: true,
    update: true,
  });
  for (const field of ['firstName', 'lastName', 'email'])
    assert.equal(oldPolicy.fields[field].editable, true, `original ${field} policy`);
  const r = root();
  const api = port(record);
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(r, 'sys-users', undefined, {
      host: 'popup',
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: api,
      enableUpdate: true,
    });
    await ready(page);
    for (const field of ['firstName', 'lastName', 'email'])
      assert.equal(
        page.content.level.state.fields[field].editable,
        true,
        `native ${field} editing`,
      );
    assert.equal(
      page.content.level.state.fields.fullName.editable,
      false,
      'readOnly derived Field',
    );
    const first = page.records.field('current', 'firstName');
    const full = page.records.field('current', 'fullName');
    let writes = 0;
    const off = first.subscribe('change', () => writes++, { includeDescendants: false });
    await page.content.setField('firstName', 'Evelyn');
    await wait();
    assert.equal(first.getValue(), 'Evelyn');
    assert.equal(full.getValue(), 'Evelyn Brown');
    assert.equal(page.records.field('original', 'firstName').getValue(), 'Alice');
    assert.equal(writes, 1, 'one initial physical Field write');
    await page.content.setField('email', 'EVELYN@EXAMPLE.COM');
    await wait();
    assert.equal(
      page.records.field('current', 'email').getValue(),
      'EVELYN@EXAMPLE.COM',
      'the original input edit is stored; metadata normalization must not create a hidden writer',
    );
    assert.equal(page.content.level.state.entry.dirty, true);
    assert.equal(
      page.content.level.state.entry.saveReady,
      false,
      'persisted Update remains out of scope',
    );
    assert.equal(
      api.calls.some((q) => q.kind === 'sysbo.entry-save'),
      false,
    );
    off();
  } finally {
    page?.dispose();
    r.dispose();
  }
});

test('normalizer-only sys-email-addresses edit does not require calculated observers', async () => {
  const r = root();
  const api = port({
    id: ID,
    name: 'canonical',
    address: 'alpha@example.com',
    __surfaceCapabilities: { update: true },
  });
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(r, 'sys-email-addresses', undefined, {
      host: 'popup',
      invocation: { purpose: 'edit', recordId: ID, presentation: { view: 'compact' } },
      resourcePort: api,
    });
    await ready(page);
    assert.equal(page.content.level.state.fields.address.editable, true);
    await page.content.setField('address', 'beta@example.com');
    assert.equal(page.records.field('current', 'address').getValue(), 'beta@example.com');
    assert.equal(page.content.level.state.entry.saveReady, false);
  } finally {
    page?.dispose();
    r.dispose();
  }
});

test('denied Update grant still refuses normalized Field edit', async () => {
  const r = root();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(r, 'sys-users', undefined, {
      host: 'popup',
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: port({ ...user(), __surfaceCapabilities: { update: false } }),
    });
    await ready(page);
    assert.equal(page.content.level.state.fields.firstName.editable, false);
    await page.content.setField('firstName', 'Denied');
    assert.equal(page.records.field('current', 'firstName').getValue(), 'Alice');
  } finally {
    page?.dispose();
    r.dispose();
  }
});

test('missing native calculated output revokes editing despite normalizers', async () => {
  const r = root();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(r, 'sys-users', undefined, {
      host: 'popup',
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: port(user()),
    });
    await ready(page);
    page.records.field('current', 'fullName').delete();
    await page.content.setField('firstName', 'Unsafe');
    assert.equal(page.records.field('current', 'firstName').getValue(), 'Alice');
  } finally {
    page?.dispose();
    r.dispose();
  }
});

test('sys-users Page uses record Update grant, preserving editable normalized inputs', async () => {
  for (const update of [true, false]) {
    const r = root();
    let page;
    try {
      page = new Ctx2UiEntryPageRuntime(r, 'sys-users', undefined, {
        host: 'page',
        invocation: { purpose: 'edit', recordId: ID },
        permissions: { read: true, update: false }, // collection scope must not dictate mode
        resourcePort: port({
          ...user(),
          __surfaceCapabilities: { read: true, update },
        }),
      });
      await ready(page);
      assert.equal(page.content.level.state.entry.mode, update ? 'edit' : 'view');
      for (const field of ['firstName', 'lastName', 'email'])
        assert.equal(page.content.level.state.fields[field].editable, update, field);
      const before = page.records.field('current', 'firstName').getValue();
      await page.content.setField('firstName', 'Updated');
      await wait();
      assert.equal(
        page.records.field('current', 'firstName').getValue(),
        update ? 'Updated' : before,
      );
      assert.equal(page.content.level.state.entry.saveReady, false);
      assert.equal(await page.save(), null, 'Page Save is a separate existing restriction');
    } finally {
      page?.dispose();
      r.dispose();
    }
  }
});

test('R1 normalized email completion preserves invalid candidates and honors readonly', async () => {
  const r = root();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(r, 'sys-email-addresses', undefined, {
      host: 'popup',
      invocation: { purpose: 'edit', recordId: ID, presentation: { view: 'compact' } },
      resourcePort: port({
        id: ID,
        name: 'canonical',
        address: 'alpha@example.com',
        __surfaceCapabilities: { update: true },
      }),
    });
    await ready(page);
    const input = (value) =>
      page.dispatchFieldInteraction('address', { type: 'control-input', control: 'text', value });
    const finish = () => page.dispatchFieldInteraction('address', { type: 'control-complete' });
    input('bad@');
    finish();
    assert.equal(page.level.data.current.address, 'bad@');
    assert.equal(page.level.state.fields.address.valid, false);
    assert.match(page.level.state.fields.address.issues.join(' '), /normalization/i);
    input(' BETA@EXAMPLE.COM ');
    assert.equal(page.level.data.current.address, ' BETA@EXAMPLE.COM ');
    finish();
    assert.equal(page.level.data.current.address, 'beta@example.com');
    assert.equal(page.level.state.fields.address.valid, true);
    assert.equal(page.level.data.original.address, 'alpha@example.com');
    page.dispose();
    page = new Ctx2UiEntryPageRuntime(r, 'sys-email-addresses', undefined, {
      host: 'popup',
      invocation: { purpose: 'edit', recordId: ID, presentation: { view: 'compact' } },
      resourcePort: port({
        id: ID,
        name: 'canonical',
        address: 'ALPHA@EXAMPLE.COM',
        __surfaceCapabilities: { update: false },
      }),
    });
    await ready(page);
    input('bad@');
    finish();
    assert.equal(page.level.data.current.address, 'ALPHA@EXAMPLE.COM');
    assert.equal(page.level.state.entry.dirty, false);
  } finally {
    page?.dispose();
    r.dispose();
  }
});

test('R1 native input/change deduplication retains completion without a second raw write', async () => {
  const { uiNativeFieldInteraction } =
    await import('../../dist/browser/native-component-events.js');
  const original = Object.fromEntries(
    ['HTMLInputElement', 'HTMLSelectElement', 'HTMLTextAreaElement'].map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  // Exercise the real transport with only the DOM control facts it consumes.
  class Input {
    type = 'text';
    value = 'spiros';
    hasAttribute(name) {
      return name === 'data-entry-control';
    }
    getAttribute(name) {
      return name === 'data-entry-control' ? 'text' : null;
    }
  }
  try {
    globalThis.HTMLInputElement = Input;
    globalThis.HTMLSelectElement = class {};
    globalThis.HTMLTextAreaElement = class {};
    const target = new Input();
    const event = (type) => uiNativeFieldInteraction({ type, target });
    assert.deepEqual(event('input'), { type: 'control-input', control: 'text', value: 'spiros' });
    assert.deepEqual(event('change'), { type: 'control-complete' });
    target.value = 'manatos';
    assert.deepEqual(event('change'), {
      type: 'control-input',
      completed: true,
      control: 'text',
      value: 'manatos',
    });
    target.type = 'password';
    assert.equal(event('input'), null);
    assert.equal(event('change'), null);
  } finally {
    for (const [key, descriptor] of Object.entries(original)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});

test('R1 Update normalizes a completed submission and does not change an untouched baseline', async () => {
  const r = root();
  let page;
  const initial = {
    id: ID,
    __recordRevision: 'loaded',
    name: 'canonical',
    enabled: true,
    address: 'alpha@example.com',
    __surfaceCapabilities: { update: true },
  };
  const submissions = [];
  try {
    page = new Ctx2UiEntryPageRuntime(r, 'sys-email-addresses', undefined, {
      host: 'popup',
      invocation: { purpose: 'edit', recordId: ID, presentation: { view: 'compact' } },
      enableUpdate: true,
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.entry') return initial;
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          if (q.kind === 'sysbo.entry-save') {
            submissions.push(q.payload);
            return { ...initial, ...q.payload.record, __recordRevision: 'saved' };
          }
          throw Error('Unexpected persistence request ' + q.kind);
        },
      },
    });
    await ready(page);
    await page.content.setField('address', 'bad@');
    assert.equal(await page.content.save(), null);
    assert.equal(submissions.length, 0);
    await page.content.setField('address', ' BETA@EXAMPLE.COM ');
    assert.equal(page.level.data.current.address, ' BETA@EXAMPLE.COM ');
    assert.equal(page.level.data.original.address, 'alpha@example.com');
    assert.equal(page.level.state.entry.saveReady, true);
    const saved = await page.content.save();
    assert.ok(saved, String(page.level.state.entry.error));
    assert.equal(saved.address, 'beta@example.com');
    assert.equal(submissions.length, 1);
    assert.deepEqual(Object.entries(submissions[0].record), [['address', 'beta@example.com']]);
    assert.equal(page.level.data.original.address, 'beta@example.com');
    assert.equal(page.level.state.entry.dirty, false);
    assert.equal(await page.content.save(), null);
  } finally {
    page?.dispose();
    r.dispose();
  }
});
