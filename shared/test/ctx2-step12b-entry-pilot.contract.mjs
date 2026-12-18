/** Step12B: real BO calculations, async owner safety. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Ctx2,
  Ctx2Host,
  createCtx2EntryFields,
  mountCtx2EntryCalculatedFields,
} from '../dist/context2/index.js';
import { sysBOUsersMetadata } from '../dist/metadata/bo/manatos/auth/bo-users.js';
import { compileExpression } from '../dist/expressions/parser.js';

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await new Promise((r) => setImmediate(r));
};
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
};
function fixture(metadata = sysBOUsersMetadata, current = {}) {
  const context = new Ctx2(),
    host = new Ctx2Host(context);
  host.initializeUiRoot({ clientKind: 'test', clientVersion: '1' });
  const level = host.createUiLevel({ host: 'page', kind: 'entry' });
  const fields = createCtx2EntryFields(context, level, metadata, { original: {}, current });
  return { context, host, level, ...fields };
}
const users = () =>
  fixture(sysBOUsersMetadata, {
    firstName: 'Jane',
    lastName: 'Smith',
    fullName: undefined,
    emailVerified: false,
    emailVerificationStatus: undefined,
    hasPassword: true,
    localPasswordStatus: undefined,
  });

test('real sys-users fullName and emailVerificationStatus: native single-cause async publication and no record mirror', async () => {
  const t = users(),
    original = t.original,
    current = t.current,
    events = [];
  const full = current.getChild('fullName'),
    verification = current.getChild('emailVerificationStatus');
  const off = t.context.subscribe((e) => events.push(e));
  const mounted = mountCtx2EntryCalculatedFields(t.context, t.level, sysBOUsersMetadata, [
    'fullName',
    'emailVerificationStatus',
  ]);
  const first = current.getChild('firstName');
  first.setValue('June');
  assert.equal(events.length, 1, 'only one source event before asynchronous output');
  assert.equal(events[0].path, first.getPath());
  assert.equal(mounted.isSaveBlocked(), true, 'pending calculation blocks pilot Save analog');
  await flush();
  assert.equal(full.getValue(), 'June Smith');
  assert.equal(mounted.isSaveBlocked(), false);
  assert.strictEqual(current.getChild('fullName'), full);
  assert.equal(original.getChild('firstName'), null);
  assert.equal(current.getValue(), undefined, 'no parent record copy');
  assert.equal(events.length, 2, 'exactly one calculated output event');
  assert.deepEqual(
    events[1].causalChain.map((s) => s.path),
    [first.getPath(), full.getPath()],
  );
  const email = current.getChild('emailVerified');
  email.setValue(true);
  await flush();
  assert.equal(verification.getValue(), 'Verified');
  assert.equal(events.length, 4);
  assert.deepEqual(
    events[3].causalChain.map((s) => s.path),
    [email.getPath(), verification.getPath()],
  );
  assert.equal(mounted.getErrors().size, 0);
  mounted.dispose();
  off();
});

test('native calculated references are not rejected by name; invalid targets still reject', () => {
  const t = users(),
    baseline = t.context.getRevision();
  const mounted = mountCtx2EntryCalculatedFields(t.context, t.level, sysBOUsersMetadata, [
    'fullName',
    'localPasswordStatus',
  ]);
  assert.ok(mounted);
  mounted.dispose();
  assert.throws(
    () =>
      mountCtx2EntryCalculatedFields(t.context, t.level, sysBOUsersMetadata, [
        'fullName',
        'notReal',
      ]),
    /unknown|metadata|calculation/i,
  );
  assert.throws(
    () =>
      mountCtx2EntryCalculatedFields(t.context, t.level, sysBOUsersMetadata, [
        'fullName',
        'fullName',
      ]),
    /duplicate/i,
  );
  assert.throws(
    () => mountCtx2EntryCalculatedFields(t.context, t.level, sysBOUsersMetadata, ['role']),
    /calculation/i,
  );
  t.current.getChild('fullName').delete();
  assert.throws(
    () => mountCtx2EntryCalculatedFields(t.context, t.level, sysBOUsersMetadata, ['fullName']),
    /missing|present/i,
  );
  assert.equal(t.current.getChild('fullName'), null);
  assert.ok(t.context.getRevision() > baseline);
});

test('trusted compiled Entry binding must retain its declared metadata expression and leave no subscribers on rejection', () => {
  const t = users(),
    original = t.context.subscriptionInfo().length;
  assert.throws(
    () =>
      mountCtx2EntryCalculatedFields(t.context, t.level, sysBOUsersMetadata, ['fullName'], {
        preparedExpressions: new Map([['fullName', compileExpression('lastName')]]),
      }),
    /does not match metadata/,
  );
  assert.equal(t.context.subscriptionInfo().length, original);
  const ordinary = mountCtx2EntryCalculatedFields(t.context, t.level, sysBOUsersMetadata, [
    'fullName',
  ]);
  ordinary.dispose();
});

test('real owner deletion retires mounted observations and cannot publish pending callbacks into a replacement', async () => {
  const t = users(),
    bound = mountCtx2EntryCalculatedFields(t.context, t.level, sysBOUsersMetadata, ['fullName']);
  t.current.getChild('firstName').setValue('Changed');
  t.level.delete();
  await flush();
  assert.equal(bound.isDisposed(), true);
  assert.equal(bound.isSaveBlocked(), false);
});

test('async remote calculation: newest wins, obsolete rejection ignored, fresh failure blocks and fresh recovery clears', async () => {
  const metadata = {
    fieldDefinition: {
      ...sysBOUsersMetadata.fieldDefinition,
      fullName: {
        ...sysBOUsersMetadata.fieldDefinition.fullName,
        calculation: { expression: "TraverseEntity(firstName, 'sys-users', 'parentId', 'label')" },
      },
    },
  };
  const t = fixture(metadata, { firstName: 'init', fullName: undefined }),
    calls = [];
  const resolver = {
    getById(_key, id) {
      const d = deferred();
      calls.push({ id, ...d });
      return d.promise;
    },
  };
  const bound = mountCtx2EntryCalculatedFields(t.context, t.level, metadata, ['fullName'], {
    entityResolver: resolver,
  });
  const first = t.current.getChild('firstName'),
    output = t.current.getChild('fullName');
  first.setValue('old');
  await flush();
  first.setValue('new');
  await flush();
  assert.deepEqual(
    calls.map((x) => x.id),
    ['old', 'new'],
  );
  calls[0].reject(Error('obsolete'));
  calls[1].resolve({ parentId: null, label: 'NEW' });
  await flush();
  assert.equal(output.getValue(), 'NEW');
  assert.equal(bound.isSaveBlocked(), false);
  first.setValue('bad');
  await flush();
  calls[2].reject(Error('current failure'));
  await flush();
  assert.equal(bound.isSaveBlocked(), true);
  assert.match(String(bound.getErrors().get('fullName')), /current failure/);
  first.setValue('good');
  await flush();
  calls[3].resolve({ parentId: null, label: 'RECOVER' });
  await flush();
  assert.equal(output.getValue(), 'RECOVER');
  assert.equal(bound.isSaveBlocked(), false);
  assert.equal(bound.getErrors().size, 0);
  bound.dispose();
});

test('foreign CTX2 owner is rejected before calculation mount', () => {
  const t = users(),
    other = users();
  assert.throws(
    () => mountCtx2EntryCalculatedFields(t.context, other.level, sysBOUsersMetadata, ['fullName']),
    /owner|tree/i,
  );
});

test('duplicate mounts do not install duplicate observers or change source events', async () => {
  const t = users(),
    mounted = mountCtx2EntryCalculatedFields(t.context, t.level, sysBOUsersMetadata, ['fullName']);
  assert.throws(
    () => mountCtx2EntryCalculatedFields(t.context, t.level, sysBOUsersMetadata, ['fullName']),
    /already mounted/i,
  );
  const events = [];
  const off = t.context.subscribe((e) => events.push(e));
  t.current.getChild('firstName').setValue('New');
  await flush();
  assert.equal(t.current.getChild('fullName').getValue(), 'New Smith');
  assert.equal(events.length, 2);
  off();
  mounted.dispose();
  const later = mountCtx2EntryCalculatedFields(t.context, t.level, sysBOUsersMetadata, [
    'fullName',
  ]);
  later.dispose();
});

test('retired calculated output blocks Save analog while owner remains alive; cannot redirect into replacement', async () => {
  const t = users(),
    bound = mountCtx2EntryCalculatedFields(t.context, t.level, sysBOUsersMetadata, ['fullName']);
  t.current.getChild('firstName').setValue('Later');
  const old = t.current.getChild('fullName');
  old.delete();
  const replacement = t.current.addChild('fullName', 'manually replaced', 'string', 'field');
  await flush();
  assert.equal(replacement.getValue(), 'manually replaced');
  assert.equal(bound.isDisposed(), false, 'Entry owner remains live');
  assert.equal(
    bound.isSaveBlocked(),
    true,
    'retired computed target is not silently treated as ready',
  );
  assert.match(String(bound.getErrors().get('fullName')), /retired/i);
  bound.dispose();
});

test('A -> B -> C -> A CTX2 dependent calculations retain immutable origin and never recalculate edited A', async () => {
  const field = (key, expression) => ({
    key,
    label: key,
    type: 'string',
    order: 100,
    ...(expression ? { calculation: { expression } } : {}),
  });
  const metadata = {
    fieldDefinition: {
      A: field('A', 'C + "-A"'),
      B: field('B', 'A + "-B"'),
      C: field('C', 'B + "-C"'),
    },
  };
  const t = fixture(metadata, { A: 'start', B: undefined, C: undefined });
  const events = [];
  const off = t.context.subscribe((e) => events.push(e));
  const bound = mountCtx2EntryCalculatedFields(t.context, t.level, metadata, ['A', 'B', 'C']);
  const A = t.current.getChild('A'),
    B = t.current.getChild('B'),
    C = t.current.getChild('C');
  A.setValue('X');
  await flush();
  await flush();
  assert.equal(A.getValue(), 'X');
  assert.equal(B.getValue(), 'X-B');
  assert.equal(C.getValue(), 'X-B-C');
  assert.equal(events.length, 3, 'source and two calculated events only');
  assert.deepEqual(
    events[2].causalChain.map((x) => x.path),
    [A.getPath(), B.getPath(), C.getPath()],
  );
  bound.dispose();
  off();
});

test('failed observer registration cleans all previously installed pilot bindings', () => {
  const t = users(),
    proto = Object.getPrototypeOf(t.current),
    original = proto.subscribe;
  const start = t.context.subscriptionInfo().length;
  proto.subscribe = function (event, fn, options) {
    if (this.getName() === 'emailVerificationStatus' && event === 'change')
      throw Error('injected mount failure');
    return original.call(this, event, fn, options);
  };
  try {
    assert.throws(
      () =>
        mountCtx2EntryCalculatedFields(t.context, t.level, sysBOUsersMetadata, [
          'fullName',
          'emailVerificationStatus',
        ]),
      /injected mount failure/,
    );
  } finally {
    proto.subscribe = original;
  }
  assert.equal(
    t.context.subscriptionInfo().length,
    start,
    'no retained output or dependency subscribers',
  );
  const healthy = mountCtx2EntryCalculatedFields(t.context, t.level, sysBOUsersMetadata, [
    'fullName',
  ]);
  healthy.dispose();
});

test('delegated function is invoked only through explicit async capability grant and freshness rules', async () => {
  const metadata = {
    fieldDefinition: {
      ...sysBOUsersMetadata.fieldDefinition,
      fullName: {
        ...sysBOUsersMetadata.fieldDefinition.fullName,
        calculation: { expression: "TraverseEntity(firstName, 'sys-users', 'parentId', 'label')" },
      },
    },
  };
  const t = fixture(metadata, { firstName: 'John', fullName: undefined });
  const visited = [];
  const capabilityDelegate = {
    capabilities: ['entityResolver'],
    async evaluateFunction(call) {
      visited.push(call.functionName);
      return `${call.args[0]}-delegated`;
    },
  };
  const bound = mountCtx2EntryCalculatedFields(t.context, t.level, metadata, ['fullName'], {
    capabilityDelegate,
  });
  t.current.getChild('firstName').setValue('Jane');
  await flush();
  assert.equal(t.current.getChild('fullName').getValue(), 'Jane-delegated');
  assert.deepEqual(visited, ['TraverseEntity']);
  assert.equal(bound.isSaveBlocked(), false);
  bound.dispose();
});

test('opt-in native Entry status notification reports pending, settlement, and failure without extra calculated writes', async () => {
  const metadata = {
    fieldDefinition: {
      ...sysBOUsersMetadata.fieldDefinition,
      fullName: {
        ...sysBOUsersMetadata.fieldDefinition.fullName,
        calculation: { expression: "TraverseEntity(firstName, 'sys-users', 'parentId', 'label')" },
      },
    },
  };
  const t = fixture(metadata, { firstName: 'Start', fullName: undefined });
  const calls = [],
    statuses = [];
  const resolver = {
    getById(_kind, id) {
      let resolve, reject;
      const promise = new Promise((a, b) => {
        resolve = a;
        reject = b;
      });
      calls.push({ id, resolve, reject });
      return promise;
    },
  };
  const bound = mountCtx2EntryCalculatedFields(t.context, t.level, metadata, ['fullName'], {
    entityResolver: resolver,
    onStatusChange: () =>
      statuses.push({ pending: bound.isPending(), blocked: bound.isSaveBlocked() }),
  });
  t.current.getChild('firstName').setValue('First');
  await flush();
  assert.equal(bound.isPending(), true);
  assert.ok(statuses.some((s) => s.pending === true));
  calls[0].reject(Error('remote failed'));
  await flush();
  assert.equal(bound.isSaveBlocked(), true);
  assert.ok(statuses.some((s) => s.pending === false && s.blocked === true));
  t.current.getChild('firstName').setValue('Fixed');
  await flush();
  calls[1].resolve({ parentId: null, label: 'Recovered' });
  await flush();
  assert.equal(t.current.getChild('fullName').getValue(), 'Recovered');
  assert.equal(bound.isSaveBlocked(), false);
  bound.dispose();
  const count = statuses.length;
  t.current.getChild('firstName').setValue('AfterDispose');
  await flush();
  assert.equal(
    statuses.length,
    count,
    'no queued or active presentation callbacks after retirement',
  );
});

test('R2 native lexical absence is null, observes creation/deletion, and never creates a missing input node', async () => {
  const t = fixture(sysBOUsersMetadata, { lastName: 'Smith', fullName: null });
  const mounted = mountCtx2EntryCalculatedFields(t.context, t.level, sysBOUsersMetadata, [
    'fullName',
  ]);
  try {
    t.current.getChild('lastName').setValue('Brown');
    await flush();
    assert.equal(t.current.getChild('fullName').getValue(), 'Brown');
    assert.equal(t.current.getChild('firstName'), null);
    assert.equal(mounted.getErrors().size, 0);
    const first = t.current.addChild('firstName', 'Jane', 'string', 'field');
    await flush();
    assert.equal(t.current.getChild('fullName').getValue(), 'Jane Brown');
    first.delete();
    await flush();
    assert.equal(t.current.getChild('fullName').getValue(), 'Brown');
    assert.equal(t.current.getChild('firstName'), null);
    assert.equal(mounted.getErrors().size, 0);
  } finally {
    mounted.dispose();
  }
});

test('R2 native schema never turns unknown or sensitive Field inputs into null defaults', async () => {
  for (const [input, expected] of [
    ['misspelledField', /variable not found/i],
    ['passwordHash', /Sensitive Entry Field/i],
  ]) {
    const metadata = {
      fieldDefinition: {
        ...sysBOUsersMetadata.fieldDefinition,
        fullName: {
          ...sysBOUsersMetadata.fieldDefinition.fullName,
          calculation: { expression: `lastName != null ? ${input} : null` },
        },
      },
    };
    const t = fixture(metadata, {
      lastName: 'Smith',
      fullName: 'Unchanged',
      passwordHash: 'secret',
    });
    const mounted = mountCtx2EntryCalculatedFields(t.context, t.level, metadata, ['fullName']);
    try {
      t.current.getChild('lastName').setValue('Brown');
      await flush();
      assert.match(String(mounted.getErrors().get('fullName')), expected);
      assert.equal(t.current.getChild('fullName').getValue(), 'Unchanged');
      assert.equal(mounted.isSaveBlocked(), true);
    } finally {
      mounted.dispose();
    }
  }
});
