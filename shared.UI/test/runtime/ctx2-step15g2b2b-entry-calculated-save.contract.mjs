/** Step15G2B2B — bounded persisted Save for fully observed read-only computed Fields.
 * Real existing Entry business and CTX2 typed physical Field owners. No browser cutover.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';
const ID = '123e4567-e89b-42d3-a456-426614174000';
const wait = () => new Promise((resolve) => setImmediate(resolve));
const root = () => new Ctx2UiRoot({ clientKind: 'g2b2b', clientVersion: '1', runtimeMode: 'test' });
const phone = (number = '6944386714', granted = true) => ({
  id: ID,
  __recordRevision: 'loaded-revision',
  name: 'Canonical telephone',
  enabled: true,
  countryCode: '+30',
  number,
  fullNumber: '+30' + number,
  __surfaceCapabilities: { update: granted },
});
const phonePort = ({ granted = true, update } = {}) => {
  const calls = [];
  return {
    calls,
    async request(q) {
      calls.push(q);
      if (q.kind === 'sysbo.entry') return phone('6944386714', granted);
      if (q.kind === 'sysbo.entry-save') return update ? update(q) : phone(q.payload.record.number);
      if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
      throw Error('Unexpected ' + q.kind);
    },
  };
};
async function loaded(page) {
  for (let i = 0; i < 100 && page.content.level.state.entry.loading; i++) await wait();
  assert.equal(
    page.content.level.state.entry.loading,
    false,
    String(page.content.level.state.entry.error),
  );
  for (let i = 0; i < 50 && page.content.level.state.entry.calcsPending; i++) await wait();
}
function open(r, api, overrides = {}) {
  return new Ctx2UiEntryPageRuntime(r, 'sys-telephone-numbers', undefined, {
    host: 'popup',

    enableUpdate: true,
    resourcePort: api,
    ...overrides,
    invocation: {
      recordId: ID,
      purpose: 'edit',
      presentation: { view: 'compact' },
      ...overrides.invocation,
    },
  });
}
const updates = (api) => api.calls.filter((q) => q.kind === 'sysbo.entry-save');

test('G2B2B opt-in calculated readOnly output allows PATCH of ONLY writable input; canonical server baseline wins', async () => {
  const r = root();
  const api = phonePort();
  let page;
  try {
    page = open(r, api);
    await loaded(page);
    const source = page.records.field('current', 'number');
    const derived = page.records.field('current', 'fullNumber');
    await page.content.setField('number', '6999999999');
    await wait();
    assert.equal(derived.getValue(), '+306999999999');
    assert.equal(page.content.level.state.entry.calcsPending, false);
    assert.equal(page.content.level.state.entry.saveReady, true);
    const saved = await page.content.save();
    assert.equal(saved.number, '6999999999');
    assert.equal(updates(api).length, 1);
    assert.deepEqual(Object.entries(updates(api)[0].payload.record), [['number', '6999999999']]);
    assert.equal(Object.hasOwn(updates(api)[0].payload.record, 'fullNumber'), false);
    assert.strictEqual(page.records.field('current', 'number'), source);
    assert.strictEqual(page.records.field('current', 'fullNumber'), derived);
    assert.equal(page.records.field('original', 'fullNumber').getValue(), '+306999999999');
    assert.equal(page.records.field('current', 'fullNumber').getValue(), '+306999999999');
    assert.equal(page.content.level.state.entry.mode, 'edit');
    assert.equal(page.content.level.state.entry.saveReady, false);
    assert.equal(await page.content.save(), null);
    assert.equal(updates(api).length, 1);
  } finally {
    page?.dispose();
    r.dispose();
  }
});

test('G2B2B calculated update remains explicitly opt-in and requires server Update grant', async () => {
  for (const [enabled, granted] of [
    [false, true],
    [true, false],
  ]) {
    const r = root();
    const api = phonePort({ granted });
    let page;
    try {
      page = open(r, api, { enableUpdate: enabled });
      await loaded(page);
      await page.content.setField('number', '6999999999');
      await wait();
      assert.equal(page.content.level.state.entry.saveReady, false);
      assert.equal(await page.content.save(), null);
      assert.equal(updates(api).length, 0);
    } finally {
      page?.dispose();
      r.dispose();
    }
  }
});

test('G2B2B view mode, and invalid input never gain calculated persistence', async () => {
  for (const change of [{ invocation: { purpose: 'view' } }]) {
    const r = root();
    const api = phonePort();
    let page;
    try {
      page = open(r, api, change);
      await loaded(page);
      await page.content.setField('number', '6999999999');
      await wait();
      assert.equal(page.content.level.state.entry.saveReady, false);
      assert.equal(await page.content.save(), null);
      assert.equal(updates(api).length, 0);
    } finally {
      page?.dispose();
      r.dispose();
    }
  }
  const r = root();
  const api = phonePort();
  let page;
  try {
    page = open(r, api);
    await loaded(page);
    await page.content.setField('number', 'invalid');
    await wait();
    assert.equal(page.content.level.state.entry.saveReady, false);
    assert.equal(await page.content.save(), null);
    assert.equal(updates(api).length, 0);
  } finally {
    page?.dispose();
    r.dispose();
  }
});

test('G2B2B deleted/changed physical calculated output revokes Save before request', async () => {
  const r = root();
  const api = phonePort();
  let page;
  try {
    page = open(r, api);
    await loaded(page);
    await page.content.setField('number', '6999999999');
    await wait();
    assert.equal(page.content.level.state.entry.saveReady, true);
    page.records.field('current', 'fullNumber').delete();
    assert.equal(await page.content.save(), null);
    assert.equal(updates(api).length, 0);
  } finally {
    page?.dispose();
    r.dispose();
  }
});

test('G2B2B normalized user and directly editable License formula remain Save-blocked', async () => {
  const r = root();
  let page;
  const api = {
    calls: [],
    async request(q) {
      this.calls.push(q);
      if (q.kind === 'sysbo.entry')
        return {
          id: ID,
          name: 'User',
          firstName: 'A',
          lastName: 'B',
          email: 'a@example.com',
          emailVerified: true,
          hasPassword: false,
          __surfaceCapabilities: { update: true },
        };
      if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
      throw Error('Unexpected ' + q.kind);
    },
  };
  try {
    page = new Ctx2UiEntryPageRuntime(r, 'sys-users', undefined, {
      host: 'popup',
      invocation: { purpose: 'edit', recordId: ID },
      enableUpdate: true,
      resourcePort: api,
    });
    await loaded(page);
    await page.content.setField('firstName', 'Changed');
    assert.equal(page.content.level.state.entry.saveReady, false);
    assert.equal(await page.content.save(), null);
    assert.equal(updates(api).length, 0);
  } finally {
    page?.dispose();
    r.dispose();
  }
  const licenseRoot = root();
  let license;
  const licenseRow = {
    id: ID,
    name: 'License',
    validFrom: '2026-01-01',
    validUntil: '2027-01-01',
    validityDuration: { years: 1, months: 0, days: 0 },
    status: 'Active',
    quantity: 1,
    __surfaceCapabilities: { update: true },
  };
  const licPort = {
    calls: [],
    async request(q) {
      this.calls.push(q);
      if (q.kind === 'sysbo.entry') return licenseRow;
      if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
      throw Error('Unexpected ' + q.kind);
    },
  };
  try {
    license = new Ctx2UiEntryPageRuntime(licenseRoot, 'sys-licenses', undefined, {
      host: 'popup',
      invocation: { purpose: 'edit', recordId: ID },
      enableUpdate: true,
      resourcePort: licPort,
    });
    await loaded(license);
    await license.content.setField('validUntil', '2026-07-01');
    await wait();
    assert.equal(license.content.level.state.entry.saveReady, false);
    assert.equal(await license.content.save(), null);
    assert.equal(updates(licPort).length, 0);
  } finally {
    license?.dispose();
    licenseRoot.dispose();
  }
});

test('G2B2B uncertain server outcome cannot retry or drop unsaved calculated draft', async () => {
  const r = root();
  const api = phonePort({
    update: () => {
      throw Error('PATCH uncertain');
    },
  });
  let page;
  try {
    page = open(r, api);
    await loaded(page);
    await page.content.setField('number', '6999999999');
    await wait();
    assert.equal(await page.content.save(), null);
    assert.equal(updates(api).length, 1);
    assert.equal(page.content.level.state.entry.blocked, true);
    assert.equal(page.records.field('current', 'number').getValue(), '6999999999');
    assert.equal(await page.content.save(), null);
    assert.equal(updates(api).length, 1);
  } finally {
    page?.dispose();
    r.dispose();
  }
});

test('G2B2B incomplete canonical response blocks retry and keeps unsaved physical input', async () => {
  const r = root();
  let page;
  const api = phonePort({
    update: (q) => ({
      id: ID,
      enabled: true,
      name: 'Incomplete',
      countryCode: '+30',
      number: q.payload.record.number,
    }),
  });
  try {
    page = open(r, api);
    await loaded(page);
    await page.content.setField('number', '6999999999');
    await wait();
    assert.equal(page.content.level.state.entry.saveReady, true);
    assert.equal(await page.content.save(), null);
    assert.equal(updates(api).length, 1);
    assert.equal(page.content.level.state.entry.blocked, true);
    assert.match(String(page.content.level.state.entry.error), /invalid|reload/i);
    assert.equal(page.records.field('original', 'number').getValue(), '6944386714');
    assert.equal(page.records.field('current', 'number').getValue(), '6999999999');
    assert.equal(await page.content.save(), null);
    assert.equal(updates(api).length, 1);
  } finally {
    page?.dispose();
    r.dispose();
  }
});

test('G2B2B retired calculated owner cannot publish late PATCH response into successor', async () => {
  const r = root();
  let old, newPage;
  let resolve;
  const deferred = new Promise((r) => {
    resolve = r;
  });
  const api = phonePort({ update: () => deferred });
  try {
    old = open(r, api);
    await loaded(old);
    await old.content.setField('number', '6999999999');
    await wait();
    assert.equal(old.content.level.state.entry.saveReady, true);
    const saving = old.content.save();
    assert.equal(updates(api).length, 1);
    old.dispose();
    newPage = open(r, phonePort({ granted: false }));
    await loaded(newPage);
    const successorField = newPage.records.field('current', 'number');
    resolve(phone('6999999999'));
    assert.equal(await saving, null);
    assert.strictEqual(newPage.records.field('current', 'number'), successorField);
    assert.equal(successorField.getValue(), '6944386714');
    assert.equal(newPage.content.level.state.entry.saveReady, false);
  } finally {
    old?.dispose();
    newPage?.dispose();
    r.dispose();
  }
});

test('G2B2B changing the physical output identity fails closed even if same path is restored', async () => {
  const r = root();
  const api = phonePort();
  let page;
  try {
    page = open(r, api);
    await loaded(page);
    await page.content.setField('number', '6999999999');
    await wait();
    assert.equal(page.content.level.state.entry.saveReady, true);
    const old = page.records.field('current', 'fullNumber');
    const owner = old.getParent();
    old.delete();
    owner.addChild('fullNumber', '+306999999999', old.getType(), old.getKind());
    assert.notStrictEqual(owner.getChild('fullNumber'), old);
    assert.equal(await page.content.save(), null);
    assert.equal(updates(api).length, 0);
  } finally {
    page?.dispose();
    r.dispose();
  }
});
