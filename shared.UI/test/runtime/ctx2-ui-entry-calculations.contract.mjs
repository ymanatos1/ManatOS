/** Step 15E3C — actual native Step10 calculated Entry integration, RED/GREEN. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const create = () =>
  new Ctx2UiRoot({ clientKind: '15E3C', clientVersion: '1', runtimeMode: 'test' });
const tick = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
  await new Promise((r) => setImmediate(r));
};
async function loaded(page) {
  for (let i = 0; i < 70 && page.content?.level.state.entry.loading; i++) await tick();
  assert.equal(
    page.content.level.state.entry.loading,
    false,
    page.content.level.state.entry.error ?? '',
  );
}
const user = (name = 'A', lastName = 'B') => ({
  id: ID,
  name: 'Source',
  firstName: name,
  lastName,
  emailVerified: true,
  hasPassword: true,
  email: 'a@example.com',
  __surfaceCapabilities: { update: true },
});
const phone = (code = '+30', number = '6944386714') => ({
  id: ID,
  name: 'Phone',
  countryCode: code,
  number,
  __surfaceCapabilities: { update: true },
});

test('15E3C real Entry GET mounts single Step10 expression binding for two qualified Fields; no raw mirror', async () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: {
        async request() {
          return user('Ada', 'Lovelace');
        },
      },
    });
    await loaded(page);
    const full = page.records.field('current', 'fullName');
    const initial = full.getValue();
    assert.equal(initial, 'Ada Lovelace');
    let outputChanges = 0;
    const off = full.subscribe('change', () => outputChanges++);
    page.records.writeCurrent('firstName', 'Grace');
    await tick();
    assert.equal(full.getValue(), 'Grace Lovelace');
    assert.equal(page.content.level.data.current.fullName, 'Grace Lovelace');
    assert.equal(outputChanges, 1, 'exactly one Step10 calculated result write');
    page.records.writeCurrent('emailVerified', false);
    await tick();
    assert.equal(
      page.records.field('current', 'emailVerificationStatus').getValue(),
      'Not verified',
    );
    assert.equal(page.records.branch('current').getValue(), undefined);
    assert.strictEqual(page.records.field('current', 'fullName'), full);
    assert.equal(page.content.level.state.entry.calcsPending, false);
    off();
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3C2 lexical mode resolves natively; normalized input edit works but Create remains blocked', async () => {
  const root = create();
  let page;
  let creates = 0;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      host: 'popup',
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.entry-save') {
            creates++;
            throw Error('unsafe');
          }
          return user('A', 'B');
        },
      },
    });
    await loaded(page);
    assert.equal(page.records.field('current', 'localPasswordStatus').getValue(), 'Configured');
    page.records.writeCurrent('hasPassword', false);
    await tick();
    assert.equal(page.records.field('current', 'localPasswordStatus').getValue(), 'Not configured');
    await page.content.setField('firstName', 'Allowed');
    await tick();
    assert.equal(page.records.field('current', 'firstName').getValue(), 'Allowed');
    assert.equal(page.records.field('current', 'fullName').getValue(), 'Allowed B');
    assert.equal(page.content.level.state.fields.firstName.editable, true);
    assert.equal(await page.content.create(), null);
    assert.equal(creates, 0);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3C native pure-function calculated error is shown, blocks readiness and successful retry clears it', async () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-telephone-numbers', undefined, {
      invocation: { purpose: 'edit', recordId: ID, presentation: { view: 'compact' } },
      resourcePort: {
        async request() {
          return phone();
        },
      },
    });
    await loaded(page);
    const computed = page.records.field('current', 'fullNumber');
    const before = computed.getValue();
    assert.equal(typeof before, 'string');
    page.records.writeCurrent('number', 'not-a-phone');
    await tick();
    assert.strictEqual(
      computed.getValue(),
      before,
      'failed mandatory formula cannot publish garbage',
    );
    assert.match(String(page.content.level.state.entry.error), /phone|telephone|number|invalid/i);
    assert.equal(page.content.level.state.entry.blocked, true);
    assert.equal(page.content.level.state.entry.saveReady, false);
    page.records.writeCurrent('number', '6999999999');
    await tick();
    assert.equal(computed.getValue(), '+306999999999');
    assert.equal(page.content.level.state.entry.calcsPending, false);
    assert.equal(page.content.level.state.entry.error, null);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3C reload disposes obsolete calculated owner BEFORE physical replacement, no doubled observers', async () => {
  const root = create();
  let page;
  let loads = 0;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: {
        async request() {
          return ++loads === 1 ? user('Old', 'Owner') : user('New', 'Owner');
        },
      },
    });
    await loaded(page);
    const output = page.records.field('current', 'fullName');
    page.records.writeCurrent('firstName', 'Stale');
    await page.content.load();
    await tick();
    assert.notStrictEqual(page.records.field('current', 'fullName'), output);
    assert.equal(
      page.records.field('current', 'fullName').getValue(),
      'New Owner',
      'previous generation cannot overwrite reloaded record',
    );
    let events = 0;
    const live = page.records.field('current', 'fullName');
    const off = live.subscribe('change', () => events++);
    page.records.writeCurrent('firstName', 'Final');
    await tick();
    assert.equal(live.getValue(), 'Final Owner');
    assert.equal(events, 1);
    off();
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3C retirement before async settlement leaves no resurrected output or stale cross-owner callbacks', async () => {
  const root = create();
  let page, successor;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      invocation: { recordId: ID },
      resourcePort: {
        async request() {
          return user('First', 'Owner');
        },
      },
    });
    await loaded(page);
    page.records.writeCurrent('firstName', 'ShouldNotPublish');
    page.dispose();
    successor = new Ctx2UiEntryPageRuntime(root, 'sys-users', {
      original: { name: 'New' },
      current: { name: 'New' },
    });
    await tick();
    assert.equal(successor.records.snapshot('current').name, 'New');
    assert.equal(successor.records.field('current', 'fullName'), null);
    assert.equal(page.isActive, false);
  } finally {
    page?.dispose();
    successor?.dispose();
    root.dispose();
  }
});

test('15E3C two rapid writes invalidate obsolete async result; only newest output reaches physical Field', async () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      invocation: { recordId: ID },
      resourcePort: {
        async request() {
          return user('Original', 'Test');
        },
      },
    });
    await loaded(page);
    const first = page.records.field('current', 'firstName');
    const full = page.records.field('current', 'fullName');
    const trace = [];
    const off = root.context.subscribe((change) => trace.push(change));
    first.setValue('Obsolete');
    first.setValue('Latest');
    await tick();
    assert.equal(full.getValue(), 'Latest Test');
    assert.strictEqual(page.records.field('current', 'firstName'), first);
    const calculated = trace.filter((e) => e.paths?.some((path) => path === full.getPath()));
    assert.equal(
      calculated.length,
      1,
      'discard superseded async result rather than emitting twice',
    );
    assert.equal(calculated[0].originPath, first.getPath(), 'full causal origin never replaced');
    off();
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3C native Step10 outcome equals the existing Entry projector for qualified local results', async () => {
  const { uiEntryProjectRecord } = await import('../../dist/components/entry/EntryMetadata.js');
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      invocation: { purpose: 'view', recordId: ID },
      resourcePort: {
        async request() {
          return user('Alan', 'Turing');
        },
      },
    });
    await loaded(page);
    page.records.writeCurrent('firstName', 'Katherine');
    page.records.writeCurrent('emailVerified', false);
    await tick();
    const native = page.content.level.data.current;
    const expected = await uiEntryProjectRecord('sys-users', native, undefined, {
      mode: 'edit',
      strict: true,
      selectedTargets: ['fullName', 'emailVerificationStatus'],
    });
    assert.equal(native.fullName, expected.fullName);
    assert.equal(native.emailVerificationStatus, expected.emailVerificationStatus);
    // An explicit View request remains read-only even with the record Update grant.
    await page.content.setField('firstName', 'Not admitted');
    assert.equal(page.records.field('current', 'firstName').getValue(), 'Katherine');
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3C existing Entry business policy reconstructs a missing presentation-only status leaf', async () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      invocation: { recordId: ID },
      resourcePort: {
        async request() {
          return user('Some', 'Owner');
        },
      },
    });
    await loaded(page);
    page.surface.nodes.state.getChild('entry').getChild('calcsPending').delete();
    page.records.writeCurrent('firstName', 'Change');
    await tick();
    assert.equal(page.isActive, true);
    assert.equal(
      page.surface.nodes.state.getChild('entry').getChild('calcsPending').getValue(),
      false,
    );
    assert.equal(page.content.level.data.current.fullName, 'Change Owner');
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3C2 actual Entry lexical mode resolves from existing physical #state.entry.mode, never a record shadow', async () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: {
        async request() {
          return { ...user('Mode', 'Owner'), hasPassword: true };
        },
      },
    });
    await loaded(page);
    const computed = page.records.field('current', 'localPasswordStatus');
    const stateMode = page.surface.nodes.state.getChild('entry').getChild('mode');
    assert.equal(stateMode.getValue(), 'edit');
    assert.equal(
      page.records.branch('current').getChild('mode'),
      null,
      'Entry lexical mode must NEVER become a CTX Field',
    );
    assert.equal(computed.getValue(), 'Configured');
    const unchanged = page.records.field('original', 'localPasswordStatus').getValue();
    const values = [];
    const stop = computed.subscribe('change', () => values.push(computed.getValue()));
    const events = [];
    const stopEvents = root.context.subscribe((event) => events.push(event));
    const password = page.records.field('current', 'hasPassword');
    page.records.writeCurrent('hasPassword', false);
    await tick();
    assert.equal(computed.getValue(), 'Not configured');
    page.records.writeCurrent('hasPassword', true);
    await tick();
    assert.equal(computed.getValue(), 'Configured');
    // Probe the physical Step9 source independently of the (still gated) UI mode-transition protocol.
    stateMode.setValue('create');
    await tick();
    assert.equal(
      computed.getValue(),
      'Not configured',
      'native Step9 watches actual status Mode node, not a captured string',
    );
    stateMode.setValue('edit');
    await tick();
    assert.equal(computed.getValue(), 'Configured');
    assert.deepEqual(values, ['Not configured', 'Configured', 'Not configured', 'Configured']);
    const calculationEvents = events.filter((event) => event.paths?.includes(computed.getPath()));
    assert.equal(calculationEvents.length, 4, 'one actual output write per changed result');
    assert.deepEqual(
      calculationEvents.map((event) => event.originPath),
      [password.getPath(), password.getPath(), stateMode.getPath(), stateMode.getPath()],
      'each Step10 result retains its real original causal source',
    );
    assert.equal(page.records.field('original', 'localPasswordStatus').getValue(), unchanged);
    assert.equal(page.records.field('current', 'mode'), null);
    assert.equal(page.content.level.state.entry.calcsPending, false);
    stop();
    stopEvents();
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3C2 real Create draft reads physical Entry mode and agrees with existing metadata projector without enabling Create', async () => {
  const { uiEntryProjectRecord } = await import('../../dist/components/entry/EntryMetadata.js');
  const root = create();
  let page;
  let createRequests = 0;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      invocation: { purpose: 'create', recordId: 'new' },
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.entry-save') {
            createRequests++;
            throw Error('forbidden');
          }
          return {
            ...user('Draft', 'Mode'),
            hasPassword: true,
            __surfaceCapabilities: { create: true },
          };
        },
      },
    });
    await loaded(page);
    assert.equal(page.surface.nodes.state.getChild('entry').getChild('mode').getValue(), 'create');
    assert.equal(page.records.field('current', 'mode'), null);
    assert.equal(page.records.field('current', 'localPasswordStatus').getValue(), 'Not configured');
    const expected = await uiEntryProjectRecord(
      'sys-users',
      page.content.level.data.current,
      undefined,
      { mode: 'create', strict: true, selectedTargets: ['localPasswordStatus'] },
    );
    assert.equal(
      page.records.field('current', 'localPasswordStatus').getValue(),
      expected.localPasswordStatus,
    );
    assert.equal(await page.content.create(), null);
    assert.equal(createRequests, 0);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

// Step 15E3C3 — remote expression capability is delegated through the SAME
// existing Entry resource port. It is not a second resolver or state store.
const principal = (parentId = 'p1') => ({
  id: ID,
  name: 'Root Person',
  firstName: 'Root',
  lastName: 'Person',
  principalType: 'Person',
  parentId,
  rootId: 'root-p1',
  __surfaceCapabilities: { update: true },
});
const principalPort = (calls, onTraverse = (parent) => Promise.resolve('root-' + parent)) => ({
  async request(q) {
    if (q.kind === 'sysbo.entry') return principal();
    if (q.kind === 'sysbo.expression-function') {
      calls.push(q);
      assert.equal(q.functionName, 'TraverseEntity');
      assert.deepEqual(q.args.slice(1), ['sys-principals', 'parentId', 'id']);
      return { value: await onTraverse(q.args[0]) };
    }
    if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
    throw new Error('Unapproved native Entry resource request: ' + q.kind);
  },
});

test('15E3C3 principal rootId recalculates via existing authorized resource port on parentId change', async () => {
  const root = create();
  let page;
  const calls = [];
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-principals', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: principalPort(calls),
    });
    await loaded(page);
    await tick();
    const output = page.records.field('current', 'rootId');
    assert.equal(output.getValue(), 'root-p1');
    const original = page.records.field('original', 'rootId').getValue();
    const parent = page.records.field('current', 'parentId');
    const events = [];
    const stop = output.subscribe('change', () => events.push(output.getValue()));
    parent.setValue('p2');
    await tick();
    assert.equal(output.getValue(), 'root-p2');
    assert.ok(calls.some((q) => q.args[0] === 'p2'));
    assert.deepEqual(events, ['root-p2']);
    assert.equal(page.records.field('original', 'rootId').getValue(), original);
    assert.equal(page.records.branch('current').getValue(), undefined);
    assert.equal(await page.content.create(), null);
    stop();
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3C3 stale delayed remote resolution cannot replace newer rootId', async () => {
  const root = create();
  let page;
  const calls = [];
  const pending = new Map();
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-principals', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: principalPort(calls, (parent) =>
        parent === 'p1'
          ? Promise.resolve('root-p1')
          : new Promise((resolve, reject) => pending.set(parent, { resolve, reject })),
      ),
    });
    await loaded(page);
    await tick();
    const output = page.records.field('current', 'rootId');
    const events = [];
    const stop = output.subscribe('change', () => events.push(output.getValue()));
    page.records.writeCurrent('parentId', 'p2');
    await tick();
    assert.equal(page.content.level.state.entry.calcsPending, true);
    page.records.writeCurrent('parentId', 'p3');
    await tick();
    assert.ok(pending.has('p2') && pending.has('p3'));
    pending.get('p3').resolve('root-p3');
    await tick();
    pending.get('p2').resolve('OLD-root-p2');
    await tick();
    assert.equal(output.getValue(), 'root-p3');
    assert.deepEqual(events, ['root-p3']);
    assert.equal(page.content.level.state.entry.calcsPending, false);
    stop();
  } finally {
    for (const v of pending.values()) v.resolve(null);
    page?.dispose();
    root.dispose();
  }
});

test('15E3C3 remote failure blocks Entry and subsequent authorized retry clears failure', async () => {
  const root = create();
  let page;
  const calls = [];
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-principals', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: principalPort(calls, (parent) =>
        parent === 'bad'
          ? Promise.reject(new Error('Remote hierarchy unavailable'))
          : Promise.resolve('root-' + parent),
      ),
    });
    await loaded(page);
    await tick();
    page.records.writeCurrent('parentId', 'bad');
    await tick();
    assert.match(String(page.content.level.state.entry.error), /Remote hierarchy unavailable/);
    assert.equal(page.content.level.state.entry.saveReady, false);
    assert.equal(page.content.level.state.entry.blocked, true);
    page.records.writeCurrent('parentId', 'good');
    await tick();
    assert.equal(page.records.field('current', 'rootId').getValue(), 'root-good');
    assert.equal(page.content.level.state.entry.error, null);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3C3 null parent short-circuits remote capability, and physical cause is preserved', async () => {
  const root = create();
  let page;
  const calls = [];
  const changes = [];
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-principals', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: principalPort(calls),
    });
    await loaded(page);
    await tick();
    const parent = page.records.field('current', 'parentId');
    const output = page.records.field('current', 'rootId');
    const stop = root.context.subscribe((e) => {
      if (e.paths?.includes(output.getPath())) changes.push(e);
    });
    const prior = calls.length;
    parent.setValue(null);
    await tick();
    assert.equal(output.getValue(), null);
    assert.equal(calls.length, prior, 'lazy null branch must not invoke remote function');
    assert.equal(changes.at(-1).originPath, parent.getPath());
    parent.setValue('p5');
    await tick();
    assert.equal(output.getValue(), 'root-p5');
    assert.equal(calls.length, prior + 1);
    assert.equal(changes.at(-1).originPath, parent.getPath());
    assert.equal(page.content.level.state.entry.calcsPending, false);
    stop();
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3C3 reloading Entry retires delayed remote owner before publishing new record', async () => {
  const root = create();
  let page;
  const pending = new Map();
  let loads = 0;
  const port = {
    async request(q) {
      if (q.kind === 'sysbo.entry') return principal(++loads === 1 ? 'p1' : 'p4');
      if (q.kind === 'sysbo.expression-function') {
        assert.equal(q.functionName, 'TraverseEntity');
        const id = q.args[0];
        return {
          value:
            id === 'p2' ? await new Promise((resolve) => pending.set('p2', resolve)) : 'root-' + id,
        };
      }
      if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
      throw Error('Unexpected request');
    },
  };
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-principals', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: port,
    });
    await loaded(page);
    await tick();
    const old = page.records.field('current', 'rootId');
    page.records.writeCurrent('parentId', 'p2');
    await tick();
    assert.ok(pending.has('p2'));
    await page.content.load();
    await tick();
    const fresh = page.records.field('current', 'rootId');
    assert.notStrictEqual(fresh, old);
    assert.equal(fresh.getValue(), 'root-p4');
    pending.get('p2')('STALE-root-p2');
    await tick();
    assert.equal(fresh.getValue(), 'root-p4');
    assert.equal(page.content.level.state.entry.error, null);
  } finally {
    for (const done of pending.values()) done(null);
    page?.dispose();
    root.dispose();
  }
});

test('15E3C3 retired owner never applies delayed remote result to the next Entry', async () => {
  const root = create();
  let page, successor;
  let release;
  try {
    const port = principalPort([], (parent) =>
      parent === 'p2'
        ? new Promise((resolve) => {
            release = resolve;
          })
        : Promise.resolve('root-' + parent),
    );
    page = new Ctx2UiEntryPageRuntime(root, 'sys-principals', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: port,
    });
    await loaded(page);
    page.records.writeCurrent('parentId', 'p2');
    await tick();
    assert.equal(typeof release, 'function');
    page.dispose();
    successor = new Ctx2UiEntryPageRuntime(root, 'sys-principals', {
      original: { name: 'New' },
      current: { name: 'New' },
    });
    release('STALE');
    await tick();
    assert.equal(successor.records.snapshot('current').name, 'New');
    assert.equal(successor.records.field('current', 'rootId'), null);
  } finally {
    release?.(null);
    page?.dispose();
    successor?.dispose();
    root.dispose();
  }
});

test('15E3C4 license reciprocal outputs mount exactly once with the proven input priority, but Create stays disabled', async () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-licenses', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.entry')
            return {
              id: ID,
              name: 'Licensed',
              validFrom: '2026-01-01',
              validUntil: '2027-01-01',
              validityDuration: { years: 1, months: 0, days: 0 },
              status: 'Active',
              quantity: 1,
              __surfaceCapabilities: { update: true },
            };
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          throw Error('Unexpected request ' + q.kind);
        },
      },
    });
    await loaded(page);
    await tick();
    for (const target of ['validityDuration', 'validUntil']) {
      const output = page.records.field('current', target);
      if (output) {
        const subscriptions = root.context.subscriptionInfo(output.getPath());
        assert.equal(
          subscriptions.filter((x) => x.label === `ctx2-entry-step12b:${output.getPath()}`).length,
          5,
          'one Step10 dependency observer and four output-supersession watches',
        );
      }
    }
    assert.equal(await page.content.create(), null);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3C3 remote same-value resolution still settles visible pending status', async () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-principals', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: principalPort([], () => Promise.resolve('root-p1')),
    });
    await loaded(page);
    await tick();
    assert.equal(page.records.field('current', 'rootId').getValue(), 'root-p1');
    page.records.writeCurrent('parentId', 'p2');
    await tick();
    assert.equal(page.records.field('current', 'rootId').getValue(), 'root-p1');
    assert.equal(page.content.level.state.entry.calcsPending, false);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

// Step15E3C4 — actual source-differential License reciprocal calculations.
const licenseRow = () => ({
  id: ID,
  name: 'Licensed',
  validFrom: '2026-01-01',
  validUntil: '2027-01-01',
  validityDuration: { years: 1, months: 0, days: 0 },
  status: 'Active',
  quantity: 1,
  __surfaceCapabilities: { update: true },
});
const licensePort = () => ({
  async request(q) {
    if (q.kind === 'sysbo.entry') return licenseRow();
    if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
    throw Error('Unexpected license request ' + q.kind);
  },
});
const expectedLicense = async (record, field) => {
  const { uiEntryProjectRecord } = await import('../../dist/components/entry/EntryMetadata.js');
  return uiEntryProjectRecord('sys-licenses', record, undefined, {
    mode: 'edit',
    strict: true,
    editedField: field,
    changedFields: [field],
    inputFields: [field],
  });
};
const licensePage = async (root) => {
  const page = new Ctx2UiEntryPageRuntime(root, 'sys-licenses', undefined, {
    invocation: { purpose: 'edit', recordId: ID },
    resourcePort: licensePort(),
  });
  await loaded(page);
  await tick();
  return page;
};

test('15E3C4 license editing validUntil preserves source Field and recalculates only duration by existing legacy rule', async () => {
  const root = create();
  let page;
  try {
    page = await licensePage(root);
    const until = page.records.field('current', 'validUntil');
    const duration = page.records.field('current', 'validityDuration');
    const original = page.records.field('original', 'validityDuration').snapshotValue();
    const trace = [];
    const off = root.context.subscribe((event) => {
      if (
        event.paths?.some(
          (path) => path === duration.getPath() || path.startsWith(duration.getPath() + '.'),
        )
      )
        trace.push(event);
    });
    const input = '2026-07-01';
    const before = page.content.level.data.current;
    const expected = await expectedLicense({ ...before, validUntil: input }, 'validUntil');
    until.setValue(input);
    await tick();
    assert.deepEqual(duration.snapshotValue(), expected.validityDuration);
    assert.equal(until.getValue(), input);
    assert.deepEqual(page.records.field('original', 'validityDuration').snapshotValue(), original);
    assert.equal(trace.length, 1);
    assert.equal(trace[0].originPath, until.getPath());
    assert.equal(page.content.level.state.entry.calcsPending, false);
    assert.equal(page.content.level.state.entry.error, null);
    off();
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3C4 license editing duration preserves input and recalculates only validUntil', async () => {
  const root = create();
  let page;
  try {
    page = await licensePage(root);
    const duration = page.records.field('current', 'validityDuration');
    const until = page.records.field('current', 'validUntil');
    const input = { years: 0, months: 2, days: 0 };
    const expected = await expectedLicense(
      { ...page.content.level.data.current, validityDuration: input },
      'validityDuration',
    );
    const trace = [];
    const off = root.context.subscribe((event) => {
      if (event.paths?.includes(until.getPath())) trace.push(event);
    });
    duration.reconcile(input);
    await tick();
    assert.equal(until.getValue(), expected.validUntil);
    assert.deepEqual(duration.snapshotValue(), input);
    assert.equal(trace.length, 1);
    assert.ok(trace[0].originPath.startsWith(duration.getPath() + '.'));
    assert.equal(page.content.level.state.entry.calcsPending, false);
    off();
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3C4 changing validFrom matches actual legacy projection priority without reciprocal cycle error', async () => {
  const root = create();
  let page;
  try {
    page = await licensePage(root);
    const original = page.content.level.data.current;
    const input = '2026-02-01';
    const expected = await expectedLicense({ ...original, validFrom: input }, 'validFrom');
    const from = page.records.field('current', 'validFrom');
    const trace = [];
    const off = root.context.subscribe((event) => {
      if (
        event.paths?.some(
          (path) =>
            path === page.records.field('current', 'validityDuration').getPath() ||
            path.startsWith(page.records.field('current', 'validityDuration').getPath() + '.') ||
            path === page.records.field('current', 'validUntil').getPath(),
        )
      )
        trace.push(event);
    });
    from.setValue(input);
    await tick();
    assert.equal(page.records.field('current', 'validUntil').getValue(), expected.validUntil);
    assert.deepEqual(
      page.records.field('current', 'validityDuration').snapshotValue(),
      expected.validityDuration,
    );
    assert.ok(trace.length >= 1);
    assert.ok(
      trace.every((event) => event.originPath === from.getPath()),
      'one immutable original cause',
    );
    assert.equal(page.content.level.state.entry.error, null);
    assert.equal(page.content.level.state.entry.calcsPending, false);
    off();
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3C4 calendar boundary and null inputs exactly match the legacy license projector', async () => {
  const root = create();
  let page;
  try {
    page = await licensePage(root);
    const cases = [
      ['validUntil', '2026-02-28'],
      ['validFrom', '2026-01-31'],
      ['validUntil', null],
      ['validityDuration', { years: 0, months: 1, days: 0 }],
      ['validFrom', null],
    ];
    for (const [field, input] of cases) {
      const expected = await expectedLicense(
        { ...page.content.level.data.current, [field]: input },
        field,
      );
      page.records.field('current', field).setValue(input);
      await tick();
      const current = page.content.level.data.current;
      assert.deepEqual(current.validityDuration, expected.validityDuration, field + ' duration');
      assert.equal(current.validUntil, expected.validUntil, field + ' until');
      assert.equal(page.content.level.state.entry.calcsPending, false);
      assert.equal(page.content.level.state.entry.error, null);
    }
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3C4 rapid independent edits settle latest native License values without nonroot cycle errors', async () => {
  const root = create();
  let page;
  try {
    page = await licensePage(root);
    const until = page.records.field('current', 'validUntil');
    const duration = page.records.field('current', 'validityDuration');
    const from = page.records.field('current', 'validFrom');
    until.setValue('2026-06-01');
    until.setValue('2026-08-01');
    await tick();
    assert.deepEqual(duration.snapshotValue(), { years: 0, months: 7, days: 0 });
    const afterDuration = page.content.level.data.current;
    const expected = await expectedLicense(
      { ...afterDuration, validFrom: '2026-03-01' },
      'validFrom',
    );
    from.setValue('2026-03-01');
    await tick();
    assert.deepEqual(duration.snapshotValue(), expected.validityDuration);
    assert.equal(until.getValue(), expected.validUntil);
    assert.equal(page.content.level.state.entry.calcsPending, false);
    assert.equal(page.content.level.state.entry.error, null);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3C4 license observers retire on Entry reload and cannot overwrite successor Field', async () => {
  const root = create();
  let page, successor;
  let loads = 0;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-licenses', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.entry')
            return { ...licenseRow(), name: ++loads === 1 ? 'First' : 'Second' };
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          throw Error('Unexpected request ' + q.kind);
        },
      },
    });
    await loaded(page);
    await tick();
    const old = page.records.field('current', 'validityDuration');
    page.records.writeCurrent('validUntil', '2026-07-01');
    await page.content.load();
    await tick();
    const fresh = page.records.field('current', 'validityDuration');
    assert.notStrictEqual(fresh, old);
    assert.deepEqual(fresh.snapshotValue(), { years: 1, months: 0, days: 0 });
    page.dispose();
    successor = new Ctx2UiEntryPageRuntime(root, 'sys-licenses', {
      original: { name: 'Successor' },
      current: { name: 'Successor' },
    });
    await tick();
    assert.equal(successor.records.snapshot('current').name, 'Successor');
    assert.equal(successor.records.field('current', 'validityDuration'), null);
  } finally {
    page?.dispose();
    successor?.dispose();
    root.dispose();
  }
});

test('15E3C4 equal calendar-duration object does not emit a redundant derived Field event', async () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-licenses', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.entry')
            return {
              ...licenseRow(),
              validFrom: '2026-01-31',
              validUntil: '2026-02-28',
              validityDuration: { years: 0, months: 1, days: 0 },
            };
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          throw Error('Unexpected request ' + q.kind);
        },
      },
    });
    await loaded(page);
    await tick();
    const source = page.records.field('current', 'validFrom');
    const duration = page.records.field('current', 'validityDuration');
    const initial = duration.snapshotValue();
    assert.deepEqual(initial, { years: 0, months: 1, days: 0 });
    const changes = [];
    const stop = duration.subscribe('change', () => changes.push(duration.snapshotValue()));
    const draft = { ...page.content.level.data.current, validFrom: '2026-01-30' };
    const expected = await expectedLicense(draft, 'validFrom');
    source.setValue('2026-01-30');
    await tick();
    assert.deepEqual(duration.snapshotValue(), expected.validityDuration);
    assert.deepEqual(duration.snapshotValue(), initial);
    assert.equal(
      changes.length,
      0,
      'structurally equal computed duration must not republish the Field',
    );
    assert.equal(page.content.level.state.entry.calcsPending, false);
    stop();
  } finally {
    page?.dispose();
    root.dispose();
  }
});
