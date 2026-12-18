/** Step15E2 native Entry editing contract; exercises actual CTX2 nodes and the legacy policy helper. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiEntryRecordsRuntime } from '../../dist/components/entry/Ctx2EntryRecordsRuntime.js';
import {
  changeValuesEqual,
  entryChangeReport,
} from '../../dist/components/common/change-report/change-report.js';
const create = () =>
  new Ctx2UiRoot({ clientKind: 'native-entry-edit', clientVersion: '1', runtimeMode: 'test' });
const own = (obj, key) => Object.hasOwn(obj, key);
const withEntry = async (options, fn) => {
  const root = create();
  let entry;
  try {
    entry = new Ctx2UiEntryRecordsRuntime(
      root,
      options.entityKey ?? 'sys-users',
      options.records ?? {
        original: { name: 'Alice', email: 'alice@example.com', role: 'user' },
        current: { name: 'Alice', email: 'alice@example.com', role: 'user' },
      },
      {
        invocation: { purpose: 'edit' },
        permissions: { update: true, create: true },
        ...options.options,
      },
    );
    await fn(root, entry);
  } finally {
    entry?.dispose();
    root.dispose();
  }
};

test('15E2 native edit uses one physical Field write, preserves original and node identity', () =>
  withEntry({}, async (root, entry) => {
    const current = entry.field('current', 'name'),
      original = entry.field('original', 'name');
    const mutations = [];
    const stop = current.subscribe('change', (e) => mutations.push(e));
    await entry.editField('name', 'Bob');
    assert.equal(entry.snapshot('current').name, 'Bob');
    assert.equal(entry.snapshot('original').name, 'Alice');
    assert.strictEqual(entry.field('current', 'name'), current);
    assert.strictEqual(entry.field('original', 'name'), original);
    assert.equal(mutations.length, 1);
    assert.equal(mutations[0].path, current.getPath());
    assert.equal(mutations[0].causalChain[0].path, current.getPath());
    assert.equal(entry.fieldState().name.dirty, true);
    stop();
  }));

test('15E2 unauthorized, view, generated, immutable Fields cannot edit', () =>
  withEntry({}, async (root, entry) => {
    const before = root.context.getRevision();
    await entry.editField('id', 'not-allowed');
    assert.equal(entry.field('current', 'id'), null);
    await entry.setEditingPolicy({ mode: 'view', permissions: { update: true } });
    await entry.editField('name', 'Blocked');
    await entry.setEditingPolicy({ mode: 'edit', permissions: { update: false } });
    await entry.editField('name', 'Blocked');
    assert.equal(entry.snapshot('current').name, 'Alice');
    assert.ok(root.context.getRevision() >= before);
  }));

test('15E2 metadata required/dirty/valid policy tracks physical values and reversions', () =>
  withEntry({}, async (root, entry) => {
    assert.equal(entry.fieldState().name.editable, true);
    assert.equal(entry.fieldState().name.dirty, false);
    await entry.editField('name', '');
    assert.equal(entry.fieldState().name.dirty, true);
    assert.equal(entry.fieldState().name.valid, false);
    await entry.revertField('name');
    assert.equal(entry.snapshot('current').name, 'Alice');
    assert.equal(entry.fieldState().name.dirty, false);
    assert.equal(entry.fieldState().name.valid, true);
  }));

test('15E2 picture and reference histories preserve 20-change limit, undo/redo and truncate after branch', () =>
  withEntry({}, async (root, entry) => {
    for (let i = 0; i < 23; i++) await entry.editField('photo', `photo-${i}`);
    const saved = entry.editHistory('photo');
    assert.equal(saved.changes.length, 20);
    assert.equal(saved.cursor, 20);
    await entry.undoField('photo');
    assert.equal(entry.snapshot('current').photo, 'photo-21');
    assert.equal(entry.editHistory('photo').cursor, 19);
    await entry.redoField('photo');
    assert.equal(entry.snapshot('current').photo, 'photo-22');
    await entry.undoField('photo');
    await entry.editField('photo', 'branched');
    assert.equal(entry.snapshot('current').photo, 'branched');
    assert.equal(entry.editHistory('photo').cursor, 20);
    assert.equal(entry.editHistory('photo').changes.at(-1).after, 'branched');
  }));

test('15E2 reference edit history is physical bookkeeping, not a current record mirror', () =>
  withEntry(
    {
      entityKey: 'sys-licenses',
      records: { original: { name: 'License' }, current: { name: 'License' } },
    },
    async (root, entry) => {
      await entry.editField('principalId', '1');
      await entry.editField('principalId', '2');
      assert.equal(entry.editHistory('principalId').cursor, 2);
      assert.equal(entry.branch('current').getValue(), undefined);
      assert.equal(entry.field('current', 'principalId').getKind(), 'field');
      assert.equal(entry.field('current', 'principalId').getType(), 'reference');
      assert.equal(entry.snapshot('current').principalId, '2');
    },
  ));

test('15E2 User Principal inverse edit without Admin policy cannot create history', () =>
  withEntry({}, async (_root, entry) => {
    await entry.editField('principalId', '1');
    assert.equal(entry.editHistory('principalId'), null);
    assert.equal(entry.snapshot('current').principalId, undefined);
  }));

test('15E2 unauthorized edit never creates history, no double field event', () =>
  withEntry({}, async (root, entry) => {
    await entry.setEditingPolicy({ mode: 'view', permissions: { update: true } });
    const node = entry.field('current', 'name');
    let events = 0;
    const stop = node.subscribe('change', () => events++);
    await entry.editField('name', 'blocked');
    assert.equal(events, 0);
    assert.equal(entry.editHistory('name'), null);
    stop();
  }));

test('15E2 physical current changes from a different owner update computed policy on demand', () =>
  withEntry({}, async (root, entry) => {
    entry.field('current', 'name').setValue('External');
    assert.equal(entry.fieldState().name.dirty, true);
    assert.equal(entry.snapshot('original').name, 'Alice');
  }));

test('15E2 preserves absent vs explicit undefined on edit', () =>
  withEntry({}, async (root, entry) => {
    assert.equal(own(entry.snapshot('current'), 'description'), false);
    await entry.editField('description', undefined);
    assert.equal(own(entry.snapshot('current'), 'description'), true);
    assert.equal(entry.field('current', 'description').getValue(), undefined);
  }));

test('15E2 disposed Entry cannot accept stale edit or history callbacks', () =>
  withEntry({}, async (root, entry) => {
    entry.dispose();
    await assert.rejects(() => entry.editField('name', 'late'), /retir|dispos/i);
    assert.throws(() => entry.editHistory('photo'), /retir|dispos/i);
  }));

test('15E2 synchronous disposal from a history event cannot write the new Field', () =>
  withEntry({}, async (root, entry) => {
    const history = entry.surface.nodes.data.getChild('history');
    const field = entry.field('current', 'photo'); // may be absent initially
    const stop = history.subscribe('change', () => entry.dispose());
    await assert.rejects(() => entry.editField('photo', 'unsafe'), /retir|dispos/i);
    assert.equal(entry.isActive, false);
    stop();
    assert.equal(field, null);
  }));

test('15E2 physical presentation statuses update after independent current value writes', () =>
  withEntry({}, async (root, entry) => {
    const status = entry.surface.nodes.state.getChild('fields').getChild('name');
    assert.equal(status.getKind(), 'ui-field-state');
    assert.equal(status.getChild('dirty').getValue(), false);
    entry.field('current', 'name').setValue('External');
    assert.equal(status.getChild('dirty').getValue(), true);
    await entry.revertField('name');
    assert.equal(status.getChild('dirty').getValue(), false);
  }));

test('15E2 refused policy getter has zero side effects and unchanged permission state', () =>
  withEntry({}, async (root, entry) => {
    let touches = 0;
    const permissions = {};
    Object.defineProperty(permissions, 'update', {
      get() {
        touches++;
        throw Error('side effect');
      },
    });
    const before = entry.surface.nodes.state
      .getChild('entry')
      .getChild('permissions')
      .snapshotValue();
    assert.throws(
      () => entry.setEditingPolicy({ mode: 'view', permissions }),
      /Invalid.*permission/i,
    );
    assert.equal(touches, 0);
    assert.deepEqual(
      entry.surface.nodes.state.getChild('entry').getChild('permissions').snapshotValue(),
      before,
    );
  }));

test('15E2 independent Entry owners have separate history and owner deletion tears down observers', async () => {
  const root = create(),
    parent = new Ctx2UiEntryRecordsRuntime(
      root,
      'sys-users',
      {
        original: { name: 'Parent' },
        current: { name: 'Parent' },
      },
      { invocation: { purpose: 'edit' }, permissions: { update: true } },
    );
  const child = new Ctx2UiEntryRecordsRuntime(
    root,
    'sys-users',
    {
      original: { name: 'Child' },
      current: { name: 'Child' },
    },
    {
      invocation: { purpose: 'edit' },
      permissions: { update: true },
      host: 'popup',
      parent: parent.surface,
    },
  );
  try {
    await child.editField('name', 'Child-2');
    await parent.editField('name', 'Parent-2');
    assert.equal(parent.fieldState().name.dirty, true);
    assert.equal(child.fieldState().name.dirty, true);
    const current = child.branch('current');
    const saved = current.getPath();
    child.surface.nodes.level.delete();
    assert.equal(root.context.subscriptionInfo(saved).length, 0);
    await assert.rejects(() => child.editField('name', 'after'), /retir/i);
    assert.equal(parent.snapshot('current').name, 'Parent-2');
  } finally {
    child.dispose();
    parent.dispose();
    root.dispose();
  }
});

test('15E2 detached native Field status does not let a stale owner write a replacement surface', async () => {
  const root = create();
  const a = new Ctx2UiEntryRecordsRuntime(
    root,
    'sys-users',
    {
      original: { name: 'Old' },
      current: { name: 'Old' },
    },
    { invocation: { purpose: 'edit' }, permissions: { update: true } },
  );
  a.dispose();
  const b = new Ctx2UiEntryRecordsRuntime(
    root,
    'sys-users',
    {
      original: { name: 'New' },
      current: { name: 'New' },
    },
    { invocation: { purpose: 'edit' }, permissions: { update: true } },
  );
  try {
    await assert.rejects(() => a.editField('name', 'stale'), /retir/i);
    assert.equal(b.snapshot('current').name, 'New');
  } finally {
    b.dispose();
    root.dispose();
  }
});
const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
  await new Promise((r) => setImmediate(r));
};

test('15E2 approved CTX2 Step10 calculated outputs use the actual current Field node and cause', () =>
  withEntry(
    {
      records: {
        original: {
          firstName: 'Jane',
          lastName: 'Smith',
          fullName: undefined,
          emailVerified: false,
          emailVerificationStatus: undefined,
        },
        current: {
          firstName: 'Jane',
          lastName: 'Smith',
          fullName: undefined,
          emailVerified: false,
          emailVerificationStatus: undefined,
        },
      },
    },
    async (root, entry) => {
      const current = entry.branch('current'),
        output = entry.field('current', 'fullName');
      const source = entry.field('current', 'firstName');
      const causes = [];
      const stopSource = source.subscribe('change', (e) => causes.push(e));
      const stopOutput = output.subscribe('change', (e) => causes.push(e));
      const calc = entry.mountCalculatedFields(['fullName', 'emailVerificationStatus']);
      await entry.editField('firstName', 'June');
      await flush();
      assert.equal(entry.snapshot('current').fullName, 'June Smith');
      assert.strictEqual(entry.field('current', 'fullName'), output);
      assert.strictEqual(entry.branch('current'), current);
      assert.equal(current.getValue(), undefined);
      assert.equal(calc.isSaveBlocked(), false);
      assert.equal(causes.length, 2);
      assert.deepEqual(
        causes[1].causalChain.map((x) => x.path),
        [source.getPath(), output.getPath()],
      );
      assert.throws(() => entry.mountCalculatedFields(['fullName']), /already/i);
      stopSource();
      stopOutput();
    },
  ));

test('15E2 calculated observer follows actual deletion and cannot publish into later owner', async () => {
  const root = create();
  const a = new Ctx2UiEntryRecordsRuntime(
    root,
    'sys-users',
    {
      original: { firstName: 'A', lastName: 'B', fullName: undefined },
      current: { firstName: 'A', lastName: 'B', fullName: undefined },
    },
    { invocation: { purpose: 'edit' }, permissions: { update: true } },
  );
  const calc = a.mountCalculatedFields(['fullName']);
  await a.editField('firstName', 'NEW');
  a.dispose();
  await flush();
  assert.equal(calc.isDisposed(), true);
  const b = new Ctx2UiEntryRecordsRuntime(
    root,
    'sys-users',
    {
      original: { firstName: 'Replacement', lastName: 'Owner', fullName: 'fixed' },
      current: { firstName: 'Replacement', lastName: 'Owner', fullName: 'fixed' },
    },
    { invocation: { purpose: 'edit' }, permissions: { update: true } },
  );
  try {
    assert.equal(b.snapshot('current').fullName, 'fixed');
  } finally {
    b.dispose();
    root.dispose();
  }
});

test('15E2 corrupt physical Field presentation causes owner retirement, not silent stale UI state', () =>
  withEntry({}, async (root, entry) => {
    const state = entry.surface.nodes.state.getChild('fields');
    state.getChild('name').delete();
    state.addChild('name', { dirty: false }, null, 'invalid-kind');
    entry.field('current', 'name').setValue('Changed');
    assert.equal(entry.isActive, false);
  }));

test('15E2 policy reentry cannot publish permissions after the owner is closed', () =>
  withEntry({}, async (root, entry) => {
    const mode = entry.surface.nodes.state.getChild('entry').getChild('mode');
    const stop = mode.subscribe('change', () => entry.dispose());
    try {
      assert.throws(
        () => entry.setEditingPolicy({ mode: 'view', permissions: { update: true } }),
        /retir|dispos/i,
      );
      assert.equal(entry.isActive, false);
    } finally {
      stop();
    }
  }));

test('Entry picture descriptor member order does not create dirty state or history', async () => {
  const photo = { id: 'photo-1', revision: 'r1', contentType: 'image/png', size: 3 };
  const reordered = { size: 3, contentType: 'image/png', revision: 'r1', id: 'photo-1' };
  const original = { name: 'Alice', email: 'alice@example.com', role: 'User', photo };
  await withEntry(
    { records: { original, current: { ...original, photo: reordered } } },
    async (_root, entry) => {
      const report = () =>
        entryChangeReport({
          entityKey: 'sys-users',
          language: 'EN',
          original: entry.snapshot('original'),
          current: entry.snapshot('current'),
        });
      assert.notDeepEqual(
        Object.keys(entry.snapshot('original').photo),
        Object.keys(entry.snapshot('current').photo),
      );
      assert.equal(entry.fieldState().photo.dirty, false);
      assert.equal(report().count, 0);
      await entry.editField('photo', photo);
      assert.equal(entry.editHistory('photo'), null);
      await entry.editField('photo', { ...photo, revision: 'r2' });
      assert.equal(entry.fieldState().photo.dirty, true);
      assert.equal(entry.editHistory('photo').cursor, 1);
      assert.equal(report().count, 1);
      await entry.undoField('photo');
      assert.equal(entry.fieldState().photo.dirty, false);
      assert.equal(report().count, 0);
      await entry.redoField('photo');
      assert.equal(entry.fieldState().photo.dirty, true);
      assert.equal(report().count, 1);
    },
  );
});

test('Entry change equality distinguishes typed values and ordered collections', () => {
  assert.equal(changeValuesEqual(undefined, 'undefined'), false);
  assert.equal(changeValuesEqual(null, undefined), false);
  assert.equal(changeValuesEqual({ a: undefined }, {}), false);
  assert.equal(changeValuesEqual(new Date('2026-01-01'), new Date('2026-01-02')), false);
  assert.equal(changeValuesEqual(new Date('2026-01-01'), new Date('2026-01-01')), true);
  assert.equal(changeValuesEqual([{ id: 'a' }, { id: 'b' }], [{ id: 'b' }, { id: 'a' }]), false);
});
