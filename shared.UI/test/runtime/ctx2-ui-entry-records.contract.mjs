import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiEntryRecordsRuntime } from '../../dist/components/entry/Ctx2EntryRecordsRuntime.js';

const opts = { clientKind: 'native-entry-contract', clientVersion: '1', runtimeMode: 'test' };
const create = () => new Ctx2UiRoot(opts);

test('15E1 native Entry records mount on actual typed surface, not a raw current-value mirror', () => {
  const root = create();
  const entry = new Ctx2UiEntryRecordsRuntime(root, 'sys-users', { original: {}, current: {} });
  assert.equal(entry.surface.nodes.data.getChild('current').getValue(), undefined);
  assert.equal(entry.snapshot('current')?.id, undefined);
  entry.dispose();
  root.dispose();
});

const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const withEntry = (records, fn) => {
  const root = create();
  let entry;
  try {
    entry = new Ctx2UiEntryRecordsRuntime(root, 'sys-users', records);
    return fn(root, entry);
  } finally {
    try {
      entry?.dispose();
    } finally {
      root.dispose();
    }
  }
};

test('15E1 present-undefined differs from missing; typed BO metadata is constructor-fixed', () =>
  withEntry(
    { original: { id: undefined }, current: { id: undefined, name: 'A' } },
    (root, entry) => {
      assert.equal(own(entry.snapshot('original'), 'id'), true);
      assert.equal(own(entry.snapshot('original'), 'name'), false);
      assert.equal(entry.field('current', 'id').getValue(), undefined);
      assert.equal(entry.field('original', 'name'), null);
      assert.equal(entry.field('current', 'id').getKind(), 'field');
      assert.equal(entry.field('current', 'id').getType(), 'guid');
      assert.equal(entry.branch('current').getValue(), undefined);
      assert.equal(entry.branch('original').getValue(), undefined);
      assert.strictEqual(
        root.context.getNode(`${entry.surface.levelPath}.data.current.name`),
        entry.field('current', 'name'),
      );
    },
  ));

test('15E1 independent edit emits native causal value event; original stays independent', () =>
  withEntry({ original: { name: 'A' }, current: { name: 'A' } }, (root, entry) => {
    const original = entry.field('original', 'name');
    const current = entry.field('current', 'name');
    const events = [];
    const stop = current.subscribe('change', (e) => events.push(e));
    entry.writeCurrent('name', 'B');
    assert.strictEqual(entry.field('current', 'name'), current);
    assert.equal(current.getValue(), 'B');
    assert.equal(original.getValue(), 'A');
    assert.equal(events.length, 1);
    assert.equal(events[0].path, current.getPath());
    assert.equal(events[0].causalChain[0].path, current.getPath());
    stop();
  }));

test('15E1 missing typed Field is explicitly created and can be deleted on record replacement', () =>
  withEntry({ original: {}, current: {} }, (root, entry) => {
    assert.equal(entry.field('current', 'name'), null);
    entry.writeCurrent('name', 'B');
    assert.equal(entry.field('current', 'name').getKind(), 'field');
    assert.equal(entry.field('current', 'name').getType(), 'string');
    const stale = entry.field('current', 'name');
    entry.replace({ original: {}, current: { id: 'abc' } });
    assert.equal(entry.field('current', 'name'), null);
    assert.throws(() => stale.setValue('stale'), /delet|retir/i);
    assert.equal(entry.snapshot('current').id, 'abc');
  }));

test('15E1 replace preserves Field identity on same key, changes only its own value', () =>
  withEntry({ original: { name: 'A' }, current: { name: 'B' } }, (root, entry) => {
    const o = entry.field('original', 'name');
    const c = entry.field('current', 'name');
    entry.replace({ original: { name: 'A' }, current: { name: 'C' } });
    assert.strictEqual(entry.field('original', 'name'), o);
    assert.strictEqual(entry.field('current', 'name'), c);
    assert.equal(entry.snapshot('original').name, 'A');
    assert.equal(entry.snapshot('current').name, 'C');
  }));

test('15E1 preflight unknown Field never changes current/original identity or value', () =>
  withEntry({ original: { name: 'A' }, current: { name: 'B' } }, (root, entry) => {
    const c = entry.field('current', 'name');
    const before = root.context.getRevision();
    assert.throws(
      () => entry.replace({ original: { name: 'X' }, current: { notAField: 2 } }),
      /Unknown|unsafe/i,
    );
    assert.equal(entry.field('original', 'name').getValue(), 'A');
    assert.strictEqual(entry.field('current', 'name'), c);
    assert.equal(c.getValue(), 'B');
    assert.equal(root.context.getRevision(), before);
  }));

test('15E1 preflight accessor rejects without running user getter', () => {
  let calls = 0;
  const hostile = {};
  Object.defineProperty(hostile, 'name', {
    enumerable: true,
    get() {
      calls++;
      throw Error('getter executed');
    },
  });
  const root = create();
  assert.throws(
    () =>
      new Ctx2UiEntryRecordsRuntime(root, 'sys-users', {
        original: { name: 'A' },
        current: hostile,
      }),
    /accessor/i,
  );
  assert.equal(calls, 0);
  assert.equal(root.context.getNode('ctx.ui.level'), null);
  root.dispose();
});

test('15E1 input and read-only snapshots do not alias mutable Field values', () =>
  withEntry({ original: {}, current: { name: 'A' } }, (root, entry) => {
    const record = { name: 'B' };
    entry.replace({ original: {}, current: record });
    record.name = 'MUTATED';
    const snapshot = entry.snapshot('current');
    snapshot.name = 'ATTACK';
    assert.equal(entry.field('current', 'name').getValue(), 'B');
  }));

test('15E1 duplicate top-level Page refuses a second owner, leaves first writable', () => {
  const root = create();
  const a = new Ctx2UiEntryRecordsRuntime(root, 'sys-users', { original: {}, current: {} });
  try {
    assert.throws(
      () => new Ctx2UiEntryRecordsRuntime(root, 'sys-users'),
      /already active|occupied/i,
    );
    assert.equal(a.isActive, true);
    a.writeCurrent('name', 'first');
    assert.equal(a.snapshot('current').name, 'first');
  } finally {
    a.dispose();
    root.dispose();
  }
});

test('15E1 nested Entry popup is child of actual parent and tears down independently', () => {
  const root = create();
  const parent = new Ctx2UiEntryRecordsRuntime(root, 'sys-users');
  const child = new Ctx2UiEntryRecordsRuntime(
    root,
    'sys-users',
    { original: {}, current: { name: 'child' } },
    { parent: parent.surface, host: 'popup' },
  );
  const old = child.field('current', 'name');
  try {
    assert.equal(child.surface.levelPath, `${parent.surface.levelPath}.level`);
    child.dispose();
    assert.equal(parent.isActive, true);
    assert.throws(() => old.setValue('late'), /delet|retir/i);
  } finally {
    child.dispose();
    parent.dispose();
    root.dispose();
  }
});

test('15E1 external physical Entry deletion retires captured Field handles', () => {
  const root = create();
  const entry = new Ctx2UiEntryRecordsRuntime(root, 'sys-users', {
    original: {},
    current: { name: 'live' },
  });
  const stale = entry.field('current', 'name');
  try {
    entry.surface.nodes.level.delete();
    assert.equal(entry.isActive, false);
    assert.throws(() => entry.writeCurrent('name', 'late'), /retir/i);
    assert.throws(() => stale.setValue('late'), /delet|retir/i);
  } finally {
    entry.dispose();
    root.dispose();
  }
});

test('15E1 missing original/current branch retires the native host, not a raw mirror', () => {
  const root = create();
  const entry = new Ctx2UiEntryRecordsRuntime(root, 'sys-users');
  try {
    entry.branch('current').delete();
    assert.equal(entry.isActive, false);
    assert.throws(() => entry.snapshot('current'), /retir/i);
  } finally {
    entry.dispose();
    root.dispose();
  }
});

test('15E1 explicit reentrant delete during edit leaves no stale writable detached node', () => {
  const root = create();
  const entry = new Ctx2UiEntryRecordsRuntime(root, 'sys-users', {
    original: { name: 'A' },
    current: { name: 'A' },
  });
  const old = entry.field('current', 'name');
  const stop = old.subscribe('change', () => {
    if (entry.isActive) entry.dispose();
  });
  try {
    entry.writeCurrent('name', 'B');
    assert.equal(entry.isActive, false);
    assert.throws(() => old.setValue('again'), /delet|retir/i);
  } finally {
    stop();
    entry.dispose();
    root.dispose();
  }
});

test('15E1 no stale node mutation after dispose and a replacement can reoccupy root', () => {
  const root = create();
  const a = new Ctx2UiEntryRecordsRuntime(root, 'sys-users', {
    original: {},
    current: { name: 'A' },
  });
  const stale = a.field('current', 'name');
  a.dispose();
  assert.throws(() => stale.setValue('late'), /delet|retir/i);
  const b = new Ctx2UiEntryRecordsRuntime(root, 'sys-users', {
    original: {},
    current: { name: 'B' },
  });
  assert.equal(b.snapshot('current').name, 'B');
  b.dispose();
  root.dispose();
});

test('15E1 true nested value edit leaves original Field untouched and exports no raw parent object', () =>
  withEntry({ original: { name: 'A' }, current: { name: 'A' } }, (root, entry) => {
    entry.writeCurrent('name', 'C');
    assert.equal(entry.snapshot('original').name, 'A');
    assert.equal(entry.snapshot('current').name, 'C');
    assert.equal(entry.branch('current').getValue(), undefined);
    assert.equal(entry.surface.nodes.data.getValue(), undefined);
  }));

test('15E1 enum Type remains declared metadata type, not the live JS scalar type', () =>
  withEntry({ original: { role: 'user' }, current: { role: 'user' } }, (root, entry) => {
    const field = entry.field('current', 'role');
    assert.equal(field.getType(), 'enum.SysBOUserRole');
    assert.equal(field.getJSType(), 'string');
    entry.writeCurrent('role', 2);
    assert.strictEqual(entry.field('current', 'role'), field);
    assert.equal(field.getType(), 'enum.SysBOUserRole');
    assert.equal(field.getJSType(), 'number');
  }));

test('15E1 initial coherent publication already contains typed Field children', () => {
  const root = create(),
    events = [];
  const unsub = root.context.subscribe((e) => {
    if (e.action === 'batch' && e.paths.some((p) => p.startsWith('ctx.ui.level'))) {
      const field = root.context.getNode('ctx.ui.level.data.current.name');
      events.push(field && { kind: field.getKind(), value: field.getValue() });
    }
  });
  try {
    const entry = new Ctx2UiEntryRecordsRuntime(root, 'sys-users', {
      original: {},
      current: { name: 'ready' },
    });
    assert.ok(events.some((e) => e?.kind === 'field' && e.value === 'ready'));
    entry.dispose();
  } finally {
    unsub();
    root.dispose();
  }
});

test('15E1 corrupted physical Field metadata rejects whole reload before modifying other Fields', () =>
  withEntry({ original: { name: 'A' }, current: { name: 'B' } }, (root, entry) => {
    const branch = entry.branch('current');
    branch.addChild('firstName', 'injected', null, 'wrong-kind');
    const original = entry.field('original', 'name');
    const current = entry.field('current', 'name');
    assert.throws(
      () => entry.replace({ original: { name: 'X' }, current: { name: 'Y', firstName: 'Z' } }),
      /metadata/i,
    );
    assert.strictEqual(entry.field('original', 'name'), original);
    assert.strictEqual(entry.field('current', 'name'), current);
    assert.equal(original.getValue(), 'A');
    assert.equal(current.getValue(), 'B');
  }));

test('native Entry owns Field definitions present only in selected physical runtime', () => {
  const root = create();
  const definitions = root.context.getNode(
    'ctx.runtime.entities.sysPrincipals.metadata.fieldDefinition',
  );
  const field = {
    key: 'runtimeCompanyRole',
    type: 'string',
    label: 'Runtime Company role',
  };
  definitions.addChild('runtimeCompanyRole', field).populate(field);
  let entry;
  try {
    entry = new Ctx2UiEntryRecordsRuntime(root, 'sys-principals', {
      original: { runtimeCompanyRole: null },
      current: { runtimeCompanyRole: null },
    });
    assert.equal(entry.field('current', 'runtimeCompanyRole').getType(), 'string');
    entry.writeCurrent('runtimeCompanyRole', 'Contractor');
    assert.equal(entry.snapshot('current').runtimeCompanyRole, 'Contractor');
    assert.equal(entry.snapshot('original').runtimeCompanyRole, null);
  } finally {
    entry?.dispose();
    root.dispose();
  }
});

test('structural Picture collection snapshots preserve nested shapes and named identities', () => {
  const root = create();
  let entry;
  try {
    const picture = { id: 'P', variants: [], details: {} };
    entry = new Ctx2UiEntryRecordsRuntime(root, 'sys-applications', {
      original: { pictures: [picture] },
      current: { pictures: [picture] },
    });
    const pictures = entry.field('current', 'pictures');
    const node = pictures.getChild('P');
    assert.equal(pictures.getValue(), undefined);
    assert.equal(node.getValue(), undefined);
    assert.equal(node.getChild('details').getValue(), undefined);
    assert.deepEqual(entry.snapshot('current').pictures, [picture]);
    entry.writeCurrent('pictures', [{ ...picture, variants: [{ width: 10 }] }]);
    assert.equal(pictures.getChild('P'), node);
    assert.equal(node.getChild('variants').getChild(0).getChild('width').getValue(), 10);
    assert.deepEqual(entry.snapshot('original').pictures, [picture]);
    entry.writeCurrent('pictures', null);
    assert.deepEqual(entry.snapshot('current').pictures, []);
  } finally {
    entry?.dispose();
    root.dispose();
  }
});
