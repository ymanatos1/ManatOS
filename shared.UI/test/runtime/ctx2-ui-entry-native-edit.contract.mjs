/** Step 15E3D1: bounded actual business edit admission through native calculated Fields. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';
const ID = '123e4567-e89b-42d3-a456-426614174000';
const create = () =>
  new Ctx2UiRoot({ clientKind: 'entry-native-edit', clientVersion: '1', runtimeMode: 'test' });
const tick = async () => {
  for (let n = 0; n < 8; n++) await Promise.resolve();
  await new Promise((r) => setImmediate(r));
};
async function loaded(page) {
  for (let n = 0; n < 70 && page.content.level.state.entry.loading; n++) await tick();
  assert.equal(
    page.content.level.state.entry.loading,
    false,
    page.content.level.state.entry.error ?? '',
  );
}
const phone = () => ({
  id: ID,
  name: 'Phone',
  countryCode: '+30',
  number: '6944386714',
  fullNumber: '+306944386714',
  __surfaceCapabilities: { update: true },
});

// New tests are required RED on the immutable Step 15E3C4 baseline.
test('15E3D1 admitted native calculated Entry business edit writes only input and Step10 output', async () => {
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
    const number = page.records.field('current', 'number');
    const derived = page.records.field('current', 'fullNumber');
    assert.equal(page.content.level.state.fields.number.editable, true);
    let inputs = 0,
      outputs = 0;
    const off1 = number.subscribe('change', () => inputs++, { includeDescendants: false });
    const off2 = derived.subscribe('change', () => outputs++, { includeDescendants: false });
    await page.content.setField('number', '6999999999');
    await tick();
    assert.equal(number.getValue(), '6999999999');
    assert.equal(derived.getValue(), '+306999999999');
    assert.equal(inputs, 1);
    assert.equal(outputs, 1);
    assert.strictEqual(page.records.field('current', 'number'), number);
    assert.strictEqual(page.records.field('current', 'fullNumber'), derived);
    assert.equal(page.records.field('original', 'number').getValue(), '6944386714');
    assert.equal(page.content.level.state.entry.dirty, true);
    assert.equal(page.content.level.state.entry.calcsPending, false);
    assert.equal(page.content.level.state.entry.saveReady, false, 'Create/commit stays forbidden');
    off1();
    off2();
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3D1 calculated edit failure blocks readiness; recovery uses same typed owner', async () => {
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
    const derived = page.records.field('current', 'fullNumber');
    await page.content.setField('number', 'invalid');
    await tick();
    assert.match(String(page.content.level.state.entry.error), /phone|telephone|number|invalid/i);
    assert.equal(page.content.level.state.entry.blocked, true);
    await page.content.setField('number', '6999999999');
    await tick();
    assert.strictEqual(page.records.field('current', 'fullNumber'), derived);
    assert.equal(derived.getValue(), '+306999999999');
    assert.equal(page.content.level.state.entry.error, null);
    assert.equal(page.content.level.state.entry.calcsPending, false);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3D1 normalized Entry retains original input editing when all native calculations are mounted', async () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: {
        async request() {
          return {
            id: ID,
            name: 'U',
            firstName: 'A',
            lastName: 'B',
            email: 'a@example.com',
            emailVerified: true,
            hasPassword: true,
            __surfaceCapabilities: { update: true },
          };
        },
      },
    });
    await loaded(page);
    assert.equal(page.content.level.state.fields.firstName.editable, true);
    await page.content.setField('firstName', 'Corrected');
    await tick();
    assert.equal(page.records.field('current', 'firstName').getValue(), 'Corrected');
    assert.equal(page.records.field('current', 'fullName').getValue(), 'Corrected B');
    assert.equal(
      page.content.level.state.entry.saveReady,
      false,
      'no change to persisted Save admission',
    );
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3D1 calculated Entry without server update permission remains immutable', async () => {
  const root = create();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-telephone-numbers', undefined, {
      invocation: { purpose: 'edit', recordId: ID, presentation: { view: 'compact' } },
      permissions: { update: true },
      resourcePort: {
        async request() {
          return { ...phone(), __surfaceCapabilities: { update: false } };
        },
      },
    });
    await loaded(page);
    assert.equal(page.content.level.state.fields.number.editable, false);
    await page.content.setField('number', '6999999999');
    await tick();
    assert.equal(page.records.field('current', 'number').getValue(), '6944386714');
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3D1 reciprocal License edits use business admission and original input priority', async () => {
  const root = create();
  let page;
  try {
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
    page = new Ctx2UiEntryPageRuntime(root, 'sys-licenses', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          return row;
        },
      },
    });
    await loaded(page);
    assert.equal(page.content.level.state.fields.validUntil.editable, true);
    const until = page.records.field('current', 'validUntil');
    const duration = page.records.field('current', 'validityDuration');
    await page.content.setField('validUntil', '2026-07-01');
    await tick();
    assert.equal(until.getValue(), '2026-07-01');
    assert.deepEqual(duration.snapshotValue(), { years: 0, months: 6, days: 0 });
    assert.equal(page.content.level.state.entry.calcsPending, false);
    assert.equal(page.content.level.state.entry.saveReady, false);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3D1 lost calculated output identity revokes editing instead of writing into partial graph', async () => {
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
    page.records.field('current', 'fullNumber').delete();
    assert.equal(page.content.level.state.entry.saveReady, false);
    const before = page.records.field('current', 'number').getValue();
    await page.content.setField('number', '6999999999');
    await tick();
    assert.equal(page.records.field('current', 'number').getValue(), before);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('15E3D1 disposal and fresh owner do not retain prior edit permission or callbacks', async () => {
  const root = create();
  let page, next;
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
    page.dispose();
    next = new Ctx2UiEntryPageRuntime(root, 'sys-telephone-numbers', undefined, {
      invocation: { purpose: 'edit', recordId: ID, presentation: { view: 'compact' } },
      resourcePort: {
        async request() {
          return { ...phone(), __surfaceCapabilities: { update: false } };
        },
      },
    });
    await loaded(next);
    assert.equal(next.content.level.state.fields.number.editable, false);
    await next.content.setField('number', '6999999999');
    assert.equal(next.records.field('current', 'number').getValue(), '6944386714');
  } finally {
    page?.dispose();
    next?.dispose();
    root.dispose();
  }
});
