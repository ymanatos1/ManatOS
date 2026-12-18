/** Step12A: canonical BO metadata determines immutable Field nodes at their first creation. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2, Ctx2Host, createCtx2EntryFields } from '../dist/context2/index.js';
import { sysBOUsersMetadata } from '../dist/metadata/bo/manatos/auth/bo-users.js';
import { allManatOSObjectMetadata } from '../dist/metadata/bo/registry.js';

const options = { clientKind: 'test', clientVersion: '1' };
const fixture = () => {
  const context = new Ctx2();
  const host = new Ctx2Host(context);
  host.initializeUiRoot(options);
  const level = host.createUiLevel({ host: 'page', kind: 'entry', instanceId: '123' });
  return { context, host, level, data: level.getChild('data') };
};
const records = (original = {}, current = {}) => ({ original, current });
const attach = (fixture, input = records(), metadata = sysBOUsersMetadata) =>
  createCtx2EntryFields(fixture.context, fixture.level, metadata, input);

const checkField = (node, value, type) => {
  assert.ok(node, 'existing input has a Field node');
  assert.strictEqual(node.getValue(), value);
  assert.equal(node.getType(), type);
  assert.equal(node.getKind(), 'field');
};

test('constructs only present original/current Fields from actual sys-users metadata', () => {
  const scope = fixture();
  const input = records(
    { firstName: 'John', role: 1, fullName: 'John Smith' },
    { firstName: 'Jane', role: 2, lastName: undefined },
  );
  const nodes = attach(scope, input);
  assert.strictEqual(nodes.original, scope.data.getChild('original'));
  assert.strictEqual(nodes.current, scope.data.getChild('current'));
  assert.notStrictEqual(nodes.original, nodes.current);
  checkField(nodes.original.getChild('firstName'), 'John', 'string');
  checkField(nodes.original.getChild('role'), 1, 'enum.SysBOUserRole');
  checkField(nodes.original.getChild('fullName'), 'John Smith', 'string');
  checkField(nodes.current.getChild('role'), 2, 'enum.SysBOUserRole');
  checkField(nodes.current.getChild('firstName'), 'Jane', 'string');
  checkField(nodes.current.getChild('lastName'), undefined, 'string');
  assert.equal(
    nodes.original.getChild('lastName'),
    null,
    'missing is NOT an undefined-value Field',
  );
  assert.equal(
    nodes.current.getChild('fullName'),
    null,
    'do not fabricate declared but absent Fields',
  );
  assert.equal(scope.data.getValue(), undefined);
  assert.equal(nodes.original.getValue(), undefined);
  assert.equal(nodes.current.getValue(), undefined);
  assert.equal(input.original.firstName, 'John', 'caller records remain untouched');
});

test('first observer-visible event sees complete typed records; no per-Field initial publication', () => {
  const scope = fixture(),
    notifications = [];
  const off = scope.context.subscribe((event) => {
    notifications.push(event);
    assert.equal(scope.data.getChild('original').getChild('role').getType(), 'enum.SysBOUserRole');
    assert.equal(scope.data.getChild('current').getChild('firstName').getKind(), 'field');
    assert.equal(scope.data.getChild('current').getChild('firstName').getValue(), 'Jane');
  });
  attach(scope, records({ role: 'Admin' }, { firstName: 'Jane' }));
  off();
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].action, 'batch');
});

test('ordinary Field edits emit exactly one event and preserve live node identity', () => {
  const scope = fixture(),
    current = attach(scope, records({ firstName: 'John' }, { firstName: 'John' })).current;
  const field = current.getChild('firstName'),
    original = scope.data.getChild('original').getChild('firstName');
  const events = [],
    off = scope.context.subscribe((event) => events.push(event));
  const revision = scope.context.getRevision();
  field.setValue('Jane');
  assert.equal(scope.context.getRevision(), revision + 1);
  assert.equal(events.length, 1);
  assert.equal(events[0].path, field.getPath());
  assert.strictEqual(current.getChild('firstName'), field);
  assert.equal(field.getValue(), 'Jane');
  assert.equal(field.getType(), 'string');
  assert.equal(field.getKind(), 'field');
  assert.equal(original.getValue(), 'John');
  assert.equal(
    current.getValue(),
    undefined,
    'no raw record value maintained alongside Field nodes',
  );
  field.setValue('Jane');
  assert.equal(events.length, 1, 'no-op value write does not emit');
  off();
});

test('Structured Field values are recursively populated without an opaque value mirror', () => {
  const scope = fixture(),
    photo = { asset: 'photo-1' },
    pictures = ['A', 'B'];
  const customMetadata = {
    fieldDefinition: {
      photo: sysBOUsersMetadata.fieldDefinition.photo,
      pictures: { key: 'pictures', type: 'pictures' },
    },
  };
  const created = attach(scope, records({}, { photo, pictures }), customMetadata);
  const pictureNode = created.current.getChild('pictures');
  const photoNode = created.current.getChild('photo');
  assert.equal(photoNode.getValue(), undefined);
  assert.equal(photoNode.getChild('asset').getValue(), 'photo-1');
  assert.deepEqual(photoNode.snapshotValue(), photo);
  assert.equal(pictureNode.getValue(), undefined);
  assert.equal(pictureNode.getChild(0).getValue(), 'A');
  assert.deepEqual(pictureNode.snapshotValue(), pictures);
  assert.equal(created.current.getValue(), undefined);
});

test('metadata mismatch, unknown fields, getters and invalid record shapes fail before mutation', () => {
  const scope = fixture(),
    initialRevision = scope.context.getRevision(),
    events = [];
  const off = scope.context.subscribe((event) => events.push(event));
  const mismatchedMetadata = { fieldDefinition: { firstname: { key: 'other', type: 'string' } } };
  assert.throws(
    () => attach(scope, records({}, { firstname: 'X' }), mismatchedMetadata),
    /metadata|key/i,
  );
  assert.throws(() => attach(scope, records({}, { unexpected: 1 })), /unknown/i);
  assert.throws(() => attach(scope, records([], {})), /plain|record/i);
  assert.throws(
    () =>
      attach(
        scope,
        records(
          {
            get firstName() {
              throw Error('should never invoke');
            },
          },
          {},
        ),
      ),
    /accessor/i,
  );
  assert.throws(
    () => attach(scope, records(Object.create({ firstName: 'inherited' }), {})),
    /plain|record/i,
  );
  assert.throws(
    () =>
      attach(scope, records({}, {}), {
        fieldDefinition: { firstName: { key: 'firstName', type: '' } },
      }),
    /type/i,
  );
  assert.deepEqual(scope.data.getChildren(), []);
  assert.equal(scope.context.getRevision(), initialRevision);
  assert.equal(events.length, 0);
  off();
});

test('invalid owner, foreign tree and occupied record branches are rejected without collateral mutation', () => {
  const scope = fixture(),
    foreign = fixture(),
    original = scope.data.addChild('original', undefined);
  assert.throws(() => attach(scope), /already|occupied|exists/i);
  assert.strictEqual(scope.data.getChild('original'), original);
  assert.equal(scope.data.getChild('current'), null);
  assert.throws(
    () => createCtx2EntryFields(scope.context, foreign.level, sysBOUsersMetadata, records()),
    /foreign|owner|different|tree/i,
  );
  const wrong = scope.context.getRoot().addChild('not-level');
  assert.throws(
    () => createCtx2EntryFields(scope.context, wrong, sysBOUsersMetadata, records()),
    /UI level|owner/i,
  );
  assert.equal(wrong.getChild('data'), null);
  const spoofed = scope.context.getRoot().addChild('fake', undefined, null, 'ui-level');
  spoofed.addChild('data', undefined, null, 'ui-data');
  assert.throws(
    () => createCtx2EntryFields(scope.context, spoofed, sysBOUsersMetadata, records()),
    /owner|UI chain/i,
    'a same-Kind node outside the host UI chain is not an Entry owner',
  );
  assert.equal(spoofed.getChild('data').getChild('original'), null);
});

test('injected construction failure removes owned branches; a later retry creates clean typed Fields', () => {
  const scope = fixture();
  const proto = Object.getPrototypeOf(scope.data),
    originalAdd = proto.addChild;
  proto.addChild = function (key, ...args) {
    if (this.getName() === 'current' && key === 'role') throw Error('injected creation failure');
    return originalAdd.call(this, key, ...args);
  };
  try {
    assert.throws(
      () => attach(scope, records({ firstName: 'John' }, { firstName: 'Jane', role: 1 })),
      /injected creation failure/,
    );
  } finally {
    proto.addChild = originalAdd;
  }
  assert.equal(scope.data.getChild('original'), null);
  assert.equal(scope.data.getChild('current'), null);
  const fresh = attach(scope, records({}, { role: 1 }));
  checkField(fresh.current.getChild('role'), 1, 'enum.SysBOUserRole');
});

test('nested Entry owner deletion retires both record branches and all Field references', () => {
  const scope = fixture();
  const popup = scope.host.createUiLevel({ host: 'popup', kind: 'entry' }, scope.level);
  const data = popup.getChild('data');
  const output = createCtx2EntryFields(
    scope.context,
    popup,
    sysBOUsersMetadata,
    records({ firstName: 'Original' }, { firstName: 'Current' }),
  );
  const currentField = output.current.getChild('firstName');
  assert.equal(scope.host.closeUiLevel(popup), true);
  assert.equal(output.current.getParent(), null);
  assert.equal(output.original.getParent(), null);
  assert.equal(currentField.getParent(), null);
  assert.throws(() => currentField.setValue('late'), /deleted/i);
  assert.equal(scope.level.getChild('level'), null);
  assert.strictEqual(scope.level.getChild('data'), scope.data);
  assert.equal(data.getParent(), null);
});

test('empty records do not fabricate BO Fields; null, zero and undefined remain distinct', () => {
  const scope = fixture();
  const empty = attach(scope);
  assert.deepEqual(empty.original.getChildren(), []);
  assert.deepEqual(empty.current.getChildren(), []);
  assert.equal(empty.original.getValue(), undefined);
  assert.equal(empty.current.getValue(), undefined);
  assert.equal(scope.context.getNode(`${scope.level.getPath()}.data.current.firstName`), null);
  assert.ok(scope.host.closeUiLevel(scope.level));

  const other = fixture();
  const created = attach(other, records({ role: null }, { role: 0, firstName: undefined }));
  checkField(created.original.getChild('role'), null, 'enum.SysBOUserRole');
  checkField(created.current.getChild('role'), 0, 'enum.SysBOUserRole');
  checkField(created.current.getChild('firstName'), undefined, 'string');
  assert.equal(created.original.getChild('role').getJSType(), 'null');
  assert.equal(created.current.getChild('role').getJSType(), 'number');
  assert.equal(created.current.getChild('firstName').getJSType(), 'undefined');
});

test('Field creation uses BO definition order rather than source object insertion order', () => {
  const scope = fixture();
  const definitions = sysBOUsersMetadata.fieldDefinition;
  const expected = Object.keys(definitions).filter((key) =>
    ['role', 'firstName', 'lastName'].includes(key),
  );
  const created = attach(scope, records({}, { lastName: 'Smith', firstName: 'John', role: 1 }));
  assert.deepEqual(
    created.current.getChildren().map((node) => node.getName()),
    expected,
  );
});

test('conflicting outer individual transaction fails without partial Field nodes', () => {
  const scope = fixture(),
    before = scope.context.getRevision();
  scope.context.mutate('individual', () => {
    assert.throws(
      () => attach(scope, records({}, { firstName: 'A' })),
      /conflicting CTX2 notification mode/i,
    );
  });
  assert.equal(scope.context.getRevision(), before);
  assert.equal(scope.data.getChild('original'), null);
  assert.equal(scope.data.getChild('current'), null);
  const created = attach(scope, records({}, { firstName: 'B' }));
  assert.strictEqual(created.current.getChild('firstName').getValue(), 'B');
});

test('metadata field definition accessor is rejected before any Field node is created', () => {
  const scope = fixture();
  let calls = 0;
  const metadata = {
    fieldDefinition: {
      firstName: {
        get key() {
          calls++;
          throw Error('metadata key getter executed');
        },
        type: 'string',
      },
    },
  };
  const before = scope.context.getRevision();
  assert.throws(() => attach(scope, records({}, { firstName: 'John' }), metadata), /metadata/i);
  assert.equal(calls, 0, 'metadata accessors must not be invoked');
  assert.equal(scope.context.getRevision(), before);
  assert.deepEqual(scope.data.getChildren(), []);
});

test('record-container accessors are rejected without executing their getters', () => {
  const scope = fixture();
  let calls = 0;
  const source = {
    get original() {
      calls++;
      throw Error('source accessor executed');
    },
    current: {},
  };
  const revision = scope.context.getRevision();
  assert.throws(() => attach(scope, source), /require original and current data properties/i);
  assert.equal(calls, 0);
  assert.equal(scope.context.getRevision(), revision);
  assert.deepEqual(scope.data.getChildren(), []);
});

test('all 17 registered BO/value-object catalogues can construct typed native Fields', () => {
  for (const metadata of Object.values(allManatOSObjectMetadata)) {
    const scope = fixture();
    const first = Object.keys(metadata.fieldDefinition)[0];
    assert.ok(first, `metadata ${metadata.key} declares Fields`);
    const output = attach(scope, records({}, { [first]: undefined }), metadata);
    const definition = metadata.fieldDefinition[first];
    const field = output.current.getChild(first);
    assert.equal(field.getKind(), 'field', metadata.key);
    assert.equal(
      field.getType(),
      definition.type === 'enum' && definition.enum ? `enum.${definition.enum}` : definition.type,
      metadata.key,
    );
    assert.equal(field.getJSType(), 'undefined');
    assert.strictEqual(output.original.getChild(first), null);
  }
});

test('inline legacy Enum field without canonical enum name retains its declared type', () => {
  const scope = fixture();
  const inline = { fieldDefinition: { status: { key: 'status', type: 'enum' } } };
  const output = attach(scope, records({}, { status: 'Pending' }), inline);
  checkField(output.current.getChild('status'), 'Pending', 'enum');
});
