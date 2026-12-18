/** Artificial record data, REAL Entry native owners: combined cycle, async, and status regressions.
 * Tests do not exercise or assert unfinished Entry persistence or contact collections.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const create = () =>
  new Ctx2UiRoot({ clientKind: 'synthetic-cascades', clientVersion: '1', runtimeMode: 'test' });
const tick = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
};
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const port = (row) => ({
  async request(req) {
    if (req.kind === 'sysbo.entry') return row;
    if (req.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
    throw Error('Unexpected synthetic request ' + req.kind);
  },
});
async function mount(kind, row, resourcePort = port(row)) {
  const root = create(),
    page = new Ctx2UiEntryPageRuntime(root, kind, undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort,
    });
  for (
    let i = 0;
    i < 80 &&
    (page.content.level.state.entry.loading || page.content.level.state.entry.calcsPending);
    i++
  )
    await tick();
  assert.equal(
    page.content.level.state.entry.loading,
    false,
    String(page.content.level.state.entry.error),
  );
  return {
    root,
    page,
    close: () => {
      page.dispose();
      root.dispose();
    },
  };
}
function settled(page) {
  const s = page.content.level.state.entry;
  assert.equal(s.calcsPending, false, 'no stale calculation pending');
  assert.equal(s.error, null, 'successful or self-referencing calculation cannot poison Entry');
  assert.equal(s.blocked, false, 'valid calculated Entry remains unblocked');
}
const principal = () => ({
  id: ID,
  name: 'Initial Person',
  firstName: 'Initial',
  lastName: 'Person',
  principalType: 'Person',
  parentId: null,
  rootId: null,
  __surfaceCapabilities: { update: true },
});

test('synthetic Entry 01: repeated Person/Company mode changes resolve self-reads without false errors', async () => {
  const x = await mount('sys-principals', principal());
  const { page } = x;
  try {
    const name = page.records.field('current', 'name'),
      observed = [];
    const off = name.subscribe('change', () => observed.push(name.getValue()));
    await page.content.setField('firstName', 'First');
    await tick();
    settled(page);
    await page.content.setField('principalType', 'Company');
    await tick();
    settled(page);
    await page.content.setField('lastName', 'Unchanged');
    await tick();
    settled(page);
    assert.equal(name.getValue(), 'First Person');
    await page.content.setField('principalType', 'Person');
    await tick();
    settled(page);
    assert.equal(name.getValue(), 'First Unchanged');
    await page.content.setField('firstName', 'Final');
    await tick();
    settled(page);
    assert.equal(name.getValue(), 'Final Unchanged');
    assert.deepEqual(observed, ['First Person', 'First Unchanged', 'Final Unchanged']);
    off();
  } finally {
    x.close();
  }
});

test('synthetic Entry 02: two different calculated outputs settle after rapid independent field edits', async () => {
  const row = {
    id: ID,
    name: 'U',
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: 'a@example.com',
    emailVerified: true,
    hasPassword: true,
    __surfaceCapabilities: { update: true },
  };
  const x = await mount('sys-users', row),
    { page } = x;
  try {
    const full = page.records.field('current', 'fullName'),
      status = page.records.field('current', 'emailVerificationStatus');
    const seen = [],
      off = x.root.context.subscribe((e) => {
        if (e.action === 'set' && (e.path === full.getPath() || e.path === status.getPath()))
          seen.push(e);
      });
    page.records.writeCurrent('firstName', 'Grace');
    page.records.writeCurrent('lastName', 'Hopper');
    page.records.writeCurrent('emailVerified', false);
    await tick();
    settled(page);
    assert.equal(full.getValue(), 'Grace Hopper');
    assert.equal(status.getValue(), 'Not verified');
    assert.ok(seen.some((e) => e.path === full.getPath()));
    assert.ok(seen.some((e) => e.path === status.getPath()));
    assert.ok(seen.every((e) => e.causalChain?.length >= 2));
    off();
  } finally {
    x.close();
  }
});

test('synthetic Entry 03: stale remote rejection after a newer success cannot poison pending/error state', async () => {
  const row = { ...principal(), parentId: 'p1', rootId: 'root-p1' };
  const waiting = new Map();
  const resourcePort = {
    async request(q) {
      if (q.kind === 'sysbo.entry') return row;
      if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
      if (q.kind === 'sysbo.expression-function') {
        const parent = q.args[0];
        if (parent === 'p1') return { value: 'root-p1' };
        const d = deferred();
        waiting.set(parent, d);
        return { value: await d.promise };
      }
      throw Error('Unexpected synthetic request ' + q.kind);
    },
  };
  const x = await mount('sys-principals', row, resourcePort),
    { page } = x;
  try {
    page.records.writeCurrent('parentId', 'bad');
    await tick();
    assert.equal(page.content.level.state.entry.calcsPending, true);
    page.records.writeCurrent('firstName', 'Independent');
    await tick();
    assert.equal(page.records.field('current', 'name').getValue(), 'Independent Person');
    assert.equal(
      page.content.level.state.entry.calcsPending,
      true,
      'successful unrelated calculation cannot clear another pending calculation',
    );
    page.records.writeCurrent('parentId', 'good');
    await tick();
    assert.ok(waiting.has('bad') && waiting.has('good'));
    waiting.get('good').resolve('root-good');
    await tick();
    waiting.get('bad').reject(Error('obsolete remote request failed'));
    await tick();
    assert.equal(page.records.field('current', 'rootId').getValue(), 'root-good');
    settled(page);
    page.records.writeCurrent('parentId', 'failing');
    await tick();
    waiting.get('failing').reject(Error('latest remote request failed'));
    await tick();
    assert.equal(page.content.level.state.entry.blocked, true);
    assert.match(String(page.content.level.state.entry.error), /latest remote request failed/);
    page.records.writeCurrent('firstName', 'Still');
    await tick();
    assert.equal(page.records.field('current', 'name').getValue(), 'Still Person');
    assert.equal(
      page.content.level.state.entry.blocked,
      true,
      'unrelated successful Field calculation cannot erase unresolved remote error',
    );
    page.records.writeCurrent('parentId', 'last');
    await tick();
    waiting.get('last').resolve('root-last');
    await tick();
    assert.equal(page.records.field('current', 'rootId').getValue(), 'root-last');
    settled(page);
  } finally {
    for (const d of waiting.values()) d.resolve(null);
    x.close();
  }
});

test('synthetic Entry 04: genuine formula failure blocks, next independent valid edit recovers', async () => {
  const row = {
    id: ID,
    name: 'Phone',
    countryCode: '+30',
    number: '6944386714',
    __surfaceCapabilities: { update: true },
  };
  const x = await mount('sys-telephone-numbers', row),
    { page } = x;
  try {
    const full = page.records.field('current', 'fullNumber');
    assert.equal(typeof full.getValue(), 'string');
    const initial = full.getValue();
    page.records.writeCurrent('number', 'INVALID');
    await tick();
    assert.equal(full.getValue(), initial);
    assert.equal(page.content.level.state.entry.blocked, true);
    assert.match(String(page.content.level.state.entry.error), /number|phone|telephone|invalid/i);
    page.records.writeCurrent('number', '6999999999');
    await tick();
    assert.equal(full.getValue(), '+306999999999');
    settled(page);
    page.records.writeCurrent('number', '6988888888');
    await tick();
    assert.equal(full.getValue(), '+306988888888');
    settled(page);
  } finally {
    x.close();
  }
});

test('synthetic Entry 05: reciprocal License calculations preserve edit direction and settle repeatedly', async () => {
  const row = {
    id: ID,
    name: 'License',
    validFrom: '2026-01-01',
    validUntil: '2027-01-01',
    validityDuration: { years: 1, months: 0, days: 0 },
    status: 'Active',
    quantity: 1,
    __surfaceCapabilities: { update: true },
  };
  const x = await mount('sys-licenses', row),
    { page } = x;
  try {
    const from = page.records.field('current', 'validFrom'),
      until = page.records.field('current', 'validUntil');
    const duration = page.records.field('current', 'validityDuration');
    until.setValue('2026-07-01');
    await tick();
    settled(page);
    assert.deepEqual(duration.snapshotValue(), { years: 0, months: 6, days: 0 });
    from.setValue('2026-02-01');
    await tick();
    settled(page);
    assert.equal(until.getValue(), '2026-07-01');
    assert.deepEqual(duration.snapshotValue(), { years: 0, months: 5, days: 0 });
    duration.reconcile({ years: 0, months: 2, days: 0 });
    await tick();
    settled(page);
    assert.equal(until.getValue(), '2026-04-01');
  } finally {
    x.close();
  }
});
