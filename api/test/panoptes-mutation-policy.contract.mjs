import assert from 'node:assert/strict';
import test from 'node:test';
import { ForbiddenAppError, createRuntimeUserPermissions } from '@manatos/shared/modern';
import {
  assertPanoptesProposedMutation,
  preparePanoptesMutationAccess,
  validatePanoptesCompanyIntegrity,
} from '../dist/auth/platforms/panoptes-mutation-policy.js';

const rows = (...records) => new Map(records.map((record) => [record.id, record]));
const user = (id, role = 'User') => ({
  id,
  role,
  platformId: 'panoptes',
  enabled: true,
  emailVerified: false,
});
const principal = (id, principalType, parentId, rootId, userId = null) => ({
  id,
  principalType,
  parentId,
  rootId,
  userId,
  platformId: 'panoptes',
  enabled: true,
});
const subject = { userId: 's', userName: 'Spiros', role: 'Superuser', platformId: 'panoptes' };
const fixture = () => ({
  sysUsers: rows(
    user('s', 'Superuser'),
    user('other'),
    user('super', 'Superuser'),
    user('p', 'Superuser'),
    user('foreign'),
  ),
  sysPrincipals: rows(
    principal('phoenix', 'Company', null, null),
    principal('person-s', 'Person', 'phoenix', 'phoenix', 's'),
    principal('subsidiary', 'Company', 'phoenix', 'phoenix'),
    principal('person-other', 'Person', 'subsidiary', 'phoenix', 'other'),
    principal('group', 'Group', 'phoenix', 'phoenix'),
    principal('person-super', 'Person', 'group', 'phoenix', 'super'),
    principal('unlinked', 'Person', 'group', 'phoenix'),
    principal('pentagon', 'Company', null, null),
    principal('person-p', 'Person', 'pentagon', 'pentagon', 'p'),
    principal('foreign-person', 'Person', 'pentagon', 'pentagon', 'foreign'),
  ),
});
const change = (state, collection, id, fields) => {
  const records = state[collection];
  records.set(id, { ...records.get(id), ...fields });
};
const attempt = (operation, allowed) => {
  const before = fixture();
  const after = structuredClone(before);
  operation(after);
  const validate = () => assertPanoptesProposedMutation(subject, before, after);
  if (allowed) assert.doesNotThrow(validate);
  else assert.throws(validate, ForbiddenAppError);
  assert.deepEqual(before, fixture(), 'policy never changes the committed state');
};

test('P5: complete User/Person creation and ordinary in-scope updates are eligible', () => {
  attempt((state) => {
    state.sysUsers.set('new', user('new'));
    change(state, 'sysPrincipals', 'unlinked', { userId: 'new' });
  }, true);
  attempt((state) => {
    state.sysUsers.set('new', user('new'));
    state.sysPrincipals.set(
      'new-person',
      principal('new-person', 'Person', 'subsidiary', 'phoenix', 'new'),
    );
  }, true);
  attempt((state) => {
    change(state, 'sysUsers', 'other', { name: 'Renamed' });
    change(state, 'sysPrincipals', 'person-other', { parentId: 'group' });
  }, true);
  attempt((state) => {
    state.sysPrincipals.set(
      'new-company',
      principal('new-company', 'Company', 'subsidiary', 'phoenix'),
    );
    state.sysPrincipals.set('new-group', principal('new-group', 'Group', 'new-company', 'phoenix'));
  }, true);
  attempt((state) => {
    change(state, 'sysPrincipals', 'person-other', { userId: null });
    change(state, 'sysPrincipals', 'unlinked', { userId: 'other' });
  }, true);
});

test('Delegated User creation requires User role and Panoptes; an owned account may initially be unassociated', () => {
  for (const fields of [
    { role: 'Admin' },
    { role: 'Superuser' },
    { role: 'Guest' },
    { platformId: 'protocrm' },
    { platformId: null },
    { emailVerified: true },
  ]) {
    attempt((state) => {
      state.sysUsers.set('new', { ...user('new'), ...fields });
      change(state, 'sysPrincipals', 'unlinked', { userId: 'new' });
    }, false);
  }
  attempt((state) => state.sysUsers.set('new', user('new')), false);
  attempt((state) => state.sysUsers.set('new', { ...user('new'), createdById: 'p' }), false);
  attempt((state) => state.sysUsers.set('new', { ...user('new'), createdById: 's' }), true);
  attempt((state) => {
    state.sysUsers.set('new', user('new'));
    change(state, 'sysPrincipals', 'foreign-person', { userId: 'new' });
  }, false);
  attempt((state) => {
    state.sysUsers.set('new', user('new'));
    change(state, 'sysPrincipals', 'group', { userId: 'new' });
  }, false);
});

test('P5: current-record eligibility and protected identity restrictions cannot be bypassed', () => {
  for (const id of ['s', 'other']) {
    for (const fields of [{ role: 'Admin' }, { platformId: 'protocrm' }])
      attempt((state) => change(state, 'sysUsers', id, fields), false);
  }
  for (const id of ['foreign', 'super'])
    attempt((state) => change(state, 'sysUsers', id, { name: 'changed' }), false);
  for (const id of ['phoenix', 'person-s', 'person-super', 'pentagon'])
    attempt((state) => change(state, 'sysPrincipals', id, { name: 'changed' }), false);
  attempt((state) => change(state, 'sysUsers', 's', { name: 'self-service' }), true);
  attempt((state) => state.sysUsers.delete('other'), false);
  attempt((state) => state.sysPrincipals.delete('unlinked'), false);
  attempt((state) => change(state, 'sysPrincipals', 'group', { parentId: 'subsidiary' }), false);
});

test('P5: both association directions reject acquisition, orphaning and ambiguous links', () => {
  attempt((state) => change(state, 'sysPrincipals', 'unlinked', { userId: 'foreign' }), false);
  attempt((state) => change(state, 'sysPrincipals', 'person-other', { userId: null }), false);
  attempt((state) => change(state, 'sysPrincipals', 'unlinked', { userId: 'other' }), false);
  attempt((state) => change(state, 'sysPrincipals', 'unlinked', { userId: 'missing' }), false);
  attempt((state) => change(state, 'sysPrincipals', 'unlinked', { userId: 'super' }), false);
});

test('P5: ancestry and actual proposed state, never claimed rootId, determine admission', () => {
  for (const fields of [
    { parentId: null, rootId: null },
    { parentId: 'pentagon', rootId: 'phoenix' },
    { parentId: 'unlinked' },
    { parentId: 'missing' },
    { parentId: 'phoenix', rootId: 'pentagon' },
    { principalType: 'System' },
    { platformId: 'protocrm' },
  ])
    attempt((state) => change(state, 'sysPrincipals', 'unlinked', fields), false);
  attempt(
    (state) => change(state, 'sysPrincipals', 'subsidiary', { parentId: 'subsidiary' }),
    false,
  );
  attempt(
    (state) => state.sysPrincipals.set('new', principal('new', 'Company', 'group', 'phoenix')),
    false,
  );
  attempt(
    (state) => state.sysPrincipals.set('new', principal('new', 'System', 'phoenix', 'phoenix')),
    false,
  );
});

test('P5: subsidiary Superuser cannot use common root to change parent or sibling organizations', () => {
  const before = fixture();
  before.sysUsers.set('subs-user', user('subs-user', 'Superuser'));
  before.sysPrincipals.set(
    'subs-person',
    principal('subs-person', 'Person', 'subsidiary', 'phoenix', 'subs-user'),
  );
  const actor = { ...subject, userId: 'subs-user' };
  const after = structuredClone(before);
  after.sysPrincipals.set('new', principal('new', 'Person', 'subsidiary', 'phoenix'));
  assert.doesNotThrow(() => assertPanoptesProposedMutation(actor, before, after));
  change(after, 'sysPrincipals', 'new', { parentId: 'phoenix' });
  assert.throws(() => assertPanoptesProposedMutation(actor, before, after), ForbiddenAppError);
});

test('P5: transaction validation is selected only by the authenticated active Panoptes runtime', async () => {
  const { prepareActivePlatformMutation } = await import('../dist/auth/platform-policy.js');
  const assertActivePlatformMutation = (before, after) =>
    prepareActivePlatformMutation(before)?.validate(after);
  const { apiContextRuntime } = await import('../dist/context/api-context-runtime.js');
  const before = fixture();
  const after = structuredClone(before);
  change(after, 'sysUsers', 'foreign', { name: 'changed' });
  const run = (platform, actor, execute) =>
    apiContextRuntime.runRequest('mutation-policy', { method: 'PUT', path: '/test' }, async () => {
      try {
        apiContextRuntime.setUser({
          ...actor,
          permissions:
            actor.permissions ??
            createRuntimeUserPermissions(actor.role, {
              panoptes: { platformAccess: true },
            }),
        });
        apiContextRuntime.setPlatform(platform);
        execute();
      } finally {
        apiContextRuntime.endRequest();
      }
    });
  await run('panoptes', subject, () =>
    assert.throws(() => assertActivePlatformMutation(before, after), ForbiddenAppError),
  );
  await run('protocrm', subject, () =>
    assert.doesNotThrow(() => assertActivePlatformMutation(before, after)),
  );
  await run(
    'panoptes',
    { ...subject, permissions: createRuntimeUserPermissions(subject.role) },
    () => {
      assert.equal(prepareActivePlatformMutation(before), undefined);
    },
  );
  await run('panoptes', { ...subject, role: 'Admin' }, () =>
    assert.doesNotThrow(() => assertActivePlatformMutation(before, after)),
  );
  await run('panoptes', { ...subject, role: 'User' }, () =>
    assert.doesNotThrow(() => assertActivePlatformMutation(before, after)),
  );
  assert.doesNotThrow(() => assertActivePlatformMutation(before, after));
  let captured;
  await run('panoptes', subject, () => {
    captured = prepareActivePlatformMutation(before);
  });
  assert.equal(typeof captured?.validate, 'function');
  assert.throws(() => captured.validate(after), ForbiddenAppError);
});

test('P5: Principal extension rows have the same organization and record restrictions', () => {
  const before = fixture();
  before.extensions = {
    principals_panoptes: rows({ id: 'subsidiary', companyRole: 'Contractor' }),
  };
  for (const id of ['subsidiary', 'phoenix', 'pentagon', 'missing']) {
    const after = structuredClone(before);
    after.extensions.principals_panoptes.set(id, { id, companyRole: 'GuardSupplier' });
    const validate = () => assertPanoptesProposedMutation(subject, before, after);
    if (id === 'subsidiary') assert.doesNotThrow(validate);
    else assert.throws(validate, ForbiddenAppError);
  }
});

test('P5: delegated CRUD cannot bypass protected authentication operations', () => {
  for (const fields of [
    { emailVerified: true },
    { emailVerifiedAt: '2026-12-08T00:00:00.000Z' },
    { emailVerificationSource: 'internal' },
    { passwordHash: 'untrusted' },
    { passwordChangedAt: '2026-12-08T00:00:00.000Z' },
  ]) {
    attempt((state) => change(state, 'sysUsers', 'other', fields), false);
    attempt((state) => {
      state.sysUsers.set('new', { ...user('new'), ...fields });
      change(state, 'sysPrincipals', 'unlinked', { userId: 'new' });
    }, false);
  }
});

test('Pending identities allow confirmation of an owned, initially unassociated User', async () => {
  const { preparePanoptesMutationAccess } =
    await import('../dist/auth/platforms/panoptes-mutation-policy.js');
  const before = fixture();
  const after = structuredClone(before);
  const access = preparePanoptesMutationAccess(subject, before);
  after.sysUsers.set('new', { ...user('new'), createdById: 's' });
  assert.equal(access.pending(after, 'sys-users', 'new', 'reference'), true);
  assert.equal(access.pending(after, 'sys-users', 'new', 'confirmation'), true);
  assert.equal(access.identityAssignment(after, 'unlinked', 'new'), true);
  assert.equal(access.identityAssignment(after, undefined, 'new'), true);
  for (const [key, id] of [
    ['sys-users', 's'],
    ['sys-users', 'super'],
    ['sys-users', 'foreign'],
    ['sys-principals', 'phoenix'],
    ['sys-principals', 'person-s'],
    ['sys-principals', 'foreign-person'],
  ]) {
    assert.equal(
      key === 'sys-users'
        ? access.identityAssignment(after, 'unlinked', id)
        : access.identityAssignment(after, id, 'new'),
      false,
      id,
    );
    assert.equal(access.pending(after, key, id, 'reference'), false, id);
  }
  assert.doesNotThrow(() => access.validate(after));
  change(after, 'sysPrincipals', 'unlinked', { userId: 'new' });
  assert.equal(access.pending(after, 'sys-users', 'new', 'confirmation'), true);
  assert.doesNotThrow(() => access.validate(after));
  change(after, 'sysUsers', 'new', { role: 'Admin' });
  assert.equal(access.pending(after, 'sys-users', 'new', 'reference'), false);
  assert.throws(() => access.validate(after), ForbiddenAppError);
  assert.equal(access.pending(after, 'sys-licenses', 'new', 'reference'), false);
});

test('P5b: provisional Principal membership and committed authorization never overlap', async () => {
  const { preparePanoptesMutationAccess } =
    await import('../dist/auth/platforms/panoptes-mutation-policy.js');
  const before = fixture();
  const after = structuredClone(before);
  const access = preparePanoptesMutationAccess(subject, before);
  after.sysPrincipals.set('new', principal('new', 'Person', 'group', 'phoenix'));
  assert.equal(access.pending(after, 'sys-principals', 'new', 'confirmation'), true);
  assert.equal(before.sysPrincipals.has('new'), false);
  change(after, 'sysPrincipals', 'new', { parentId: 'pentagon', rootId: 'pentagon' });
  assert.equal(access.pending(after, 'sys-principals', 'new', 'confirmation'), false);
  assert.throws(() => access.validate(after), ForbiddenAppError);
  change(after, 'sysPrincipals', 'new', { parentId: 'group', rootId: 'phoenix' });
  change(after, 'sysPrincipals', 'person-s', { parentId: 'pentagon', rootId: 'pentagon' });
  assert.equal(access.pending(after, 'sys-principals', 'new', 'reference'), false);
});

test('P5b: subsidiary defaults and the canonical derived root use committed ancestry only', async () => {
  const {
    prepareActivePlatformMutation,
    activePlatformCreateDefaults,
    activePlatformDerivedExpression,
  } = await import('../dist/auth/platform-policy.js');
  const { apiContextRuntime } = await import('../dist/context/api-context-runtime.js');
  const { sysBOPrincipalsMetadata } = await import('@manatos/shared/modern');
  const before = fixture();
  before.sysUsers.set('subs-user', user('subs-user', 'Superuser'));
  before.sysPrincipals.set(
    'subs-person',
    principal('subs-person', 'Person', 'subsidiary', 'phoenix', 'subs-user'),
  );
  const actor = { ...subject, userId: 'subs-user' };
  const store = {
    committedUser: (id) => before.sysUsers.get(id) ?? null,
    committedAuthorizationRows: (key) => (key === 'sys-principals' ? before.sysPrincipals : null),
  };
  const run = (platform, who, execute) =>
    apiContextRuntime.runRequest('p5b-defaults', { method: 'GET', path: '/test' }, async () => {
      try {
        apiContextRuntime.setUser({
          ...who,
          permissions:
            who.permissions ??
            createRuntimeUserPermissions(who.role, {
              panoptes: { platformAccess: true },
            }),
        });
        apiContextRuntime.setPlatform(platform);
        execute();
      } finally {
        apiContextRuntime.endRequest();
      }
    });
  const input = Object.freeze({ name: 'Test' });
  await run('panoptes', actor, () => {
    assert.deepEqual(activePlatformCreateDefaults(store, 'sys-principals', input), {
      parentId: 'subsidiary',
      ...input,
    });
    assert.deepEqual(activePlatformCreateDefaults(store, 'sys-users', input), {
      role: 'User',
      ...input,
    });
    assert.deepEqual(activePlatformCreateDefaults(store, 'sys-users', input, 'draft'), {
      role: 'User',
      platformId: 'panoptes',
      emailVerified: false,
      hasPassword: false,
      ...input,
    });
    assert.deepEqual(activePlatformCreateDefaults(store, 'sys-principals', input, 'draft'), {
      parentId: 'subsidiary',
      platformId: 'panoptes',
      ...input,
    });
    assert.deepEqual(activePlatformCreateDefaults(store, 'sys-principals', { parentId: null }), {
      parentId: null,
    });
    assert.deepEqual(activePlatformCreateDefaults(store, 'sys-users', { role: 'Admin' }), {
      role: 'Admin',
    });
    assert.equal(
      activePlatformDerivedExpression(store, 'TraverseEntity', [
        'subsidiary',
        'sys-principals',
        'parentId',
        'id',
      ]),
      'phoenix',
    );
    for (const args of [
      ['phoenix', 'sys-principals', 'parentId', 'id'],
      ['pentagon', 'sys-principals', 'parentId', 'id'],
      ['subsidiary', 'sys-principals', 'parentId', 'name'],
      ['subsidiary', 'sys-principals', 'parentId'],
      ['subs-person', 'sys-principals', 'parentId', 'id'],
    ])
      assert.equal(activePlatformDerivedExpression(store, 'TraverseEntity', args), undefined);
    const after = structuredClone(before);
    after.sysPrincipals.set('new', principal('new', 'Person', 'subsidiary', 'phoenix'));
    const access = prepareActivePlatformMutation(before);
    const root = (relationship, key = 'sys-principals', targetId = 'phoenix') =>
      access.derivedReference(
        after,
        'sys-principals',
        sysBOPrincipalsMetadata.fieldDefinition,
        relationship,
        after.sysPrincipals.get('new'),
        key,
        targetId,
      );
    assert.equal(root(sysBOPrincipalsMetadata.relationships.root), true);
    assert.equal(root(sysBOPrincipalsMetadata.relationships.parent), false);
    assert.equal(root(sysBOPrincipalsMetadata.relationships.root, 'sys-users'), false);
    assert.equal(
      root(sysBOPrincipalsMetadata.relationships.root, 'sys-principals', 'pentagon'),
      false,
    );
    change(after, 'sysPrincipals', 'new', { rootId: 'pentagon' });
    assert.equal(root(sysBOPrincipalsMetadata.relationships.root), false);
  });
  // Every inactive or non-delegated request must bypass all mutation hooks,
  // including their authority reads. An admitted policy cannot leak into a later request.
  const inactiveStore = {
    committedUser: () => assert.fail('inactive policy read a User'),
    committedAuthorizationRows: () => assert.fail('inactive policy read a collection'),
  };
  const assertInactive = (hasGuardMutationAccess = false) => {
    assert.strictEqual(activePlatformCreateDefaults(inactiveStore, 'sys-principals', input), input);
    assert.equal(
      activePlatformDerivedExpression(inactiveStore, 'TraverseEntity', [
        'subsidiary',
        'sys-principals',
        'parentId',
        'id',
      ]),
      undefined,
    );
    const mutation = prepareActivePlatformMutation(before);
    if (hasGuardMutationAccess) assert.equal(typeof mutation?.validate, 'function');
    else assert.equal(mutation, undefined);
  };
  for (const [platform, who] of [
    [null, actor],
    ['protocrm', actor],
    ['panoptes', { ...actor, role: 'Admin' }],
    ['panoptes', { ...actor, role: 'User' }],
    ['panoptes', { ...actor, role: 'Guest' }],
    ['panoptes', { ...actor, permissions: createRuntimeUserPermissions(actor.role) }],
  ]) {
    await run(platform, who, () => assertInactive(platform === 'panoptes' && who.role === 'User'));
  }
  assertInactive();
});

test('P5b: contact side effects cannot bypass the still-undefined related-entity policy', () => {
  for (const key of [
    'sysEmailAddresses',
    'sysPrincipalEmailAddresses',
    'sysTelephoneNumbers',
    'sysPrincipalTelephoneNumbers',
    'sysAddresses',
    'sysPrincipalAddresses',
  ]) {
    const before = fixture();
    before[key] = new Map();
    const after = structuredClone(before);
    after[key].set('foreign', { id: 'foreign' });
    assert.throws(
      () => assertPanoptesProposedMutation(subject, before, after),
      ForbiddenAppError,
      key,
    );
    // Compare the operation's full snapshot, even if an explicit transaction
    // retains only the original authorization collections separately.
    const committed = fixture();
    assert.doesNotThrow(() => assertPanoptesProposedMutation(subject, committed, before, before));
    assert.throws(
      () => assertPanoptesProposedMutation(subject, committed, after, before),
      ForbiddenAppError,
    );
  }
});

test('C2: transaction admission and validation share one committed hierarchy projection', async () => {
  const { preparePanoptesMutationAccess } =
    await import('../dist/auth/platforms/panoptes-mutation-policy.js');
  const before = fixture();
  const after = structuredClone(before);
  let scans = 0;
  class ObservedPrincipals extends Map {
    [Symbol.iterator]() {
      scans++;
      return super[Symbol.iterator]();
    }
  }
  before.sysPrincipals = new ObservedPrincipals(before.sysPrincipals);
  const access = preparePanoptesMutationAccess(subject, before);
  assert.equal(scans, 0, 'admission alone needs no hierarchy scan');
  assert.equal(access.identityAssignment(after, 'unlinked', 'other'), true);
  assert.equal(access.identityAssignment(after, 'person-other', 'other'), true);
  assert.equal(scans, 1, 'both endpoints use the same committed scope');
  change(after, 'sysUsers', 'other', { name: 'Updated' });
  assert.doesNotThrow(() => access.validate(after));
  assert.equal(scans, 2, 'final validation only scans committed rows for changes');
  assert.equal(access.identityAssignment(after, 'foreign-person', 'other'), false);
  assert.equal(scans, 2);
});

test('C2: Account self-service and no-op transactions do not resolve organizational scope', () => {
  const before = fixture();
  before.sysPrincipals.delete('person-s');
  const after = structuredClone(before);
  let scans = 0;
  class ObservedPrincipals extends Map {
    [Symbol.iterator]() {
      scans++;
      return super[Symbol.iterator]();
    }
  }
  before.sysPrincipals = new ObservedPrincipals(before.sysPrincipals);
  assert.doesNotThrow(() => assertPanoptesProposedMutation(subject, before, after));
  assert.equal(scans, 1, 'only the changed-row comparison');
  change(after, 'sysUsers', 's', { name: 'Self-service' });
  assert.doesNotThrow(() => assertPanoptesProposedMutation(subject, before, after));
  assert.equal(scans, 2);
  change(after, 'sysUsers', 's', { role: 'Admin' });
  assert.throws(() => assertPanoptesProposedMutation(subject, before, after), ForbiddenAppError);
});

test('C2: final validation sees fresh proposed ancestry after provisional admission', async () => {
  const { preparePanoptesMutationAccess } =
    await import('../dist/auth/platforms/panoptes-mutation-policy.js');
  const before = fixture();
  const after = structuredClone(before);
  const access = preparePanoptesMutationAccess(subject, before);
  after.sysPrincipals.set('new', principal('new', 'Person', 'subsidiary', 'phoenix'));
  assert.equal(access.pending(after, 'sys-principals', 'new', 'confirmation'), true);
  assert.doesNotThrow(() => access.validate(after));
  change(after, 'sysPrincipals', 'new', { parentId: 'pentagon', rootId: 'pentagon' });
  assert.equal(access.pending(after, 'sys-principals', 'new', 'confirmation'), false);
  assert.throws(() => access.validate(after), ForbiddenAppError);
  change(after, 'sysPrincipals', 'new', { parentId: 'subsidiary', rootId: 'phoenix' });
  assert.doesNotThrow(() => access.validate(after));
  change(after, 'sysPrincipals', 'group', { parentId: 'subsidiary' });
  assert.throws(() => access.validate(after), ForbiddenAppError, 'indirect elevated identity move');
});

test('omitted root parentId permits scoped mutation and canonical root-only repairs', () => {
  const before = fixture();
  delete before.sysPrincipals.get('phoenix').parentId;
  delete before.sysPrincipals.get('pentagon').parentId;
  change(before, 'sysPrincipals', 'foreign-person', { rootId: 'wrong' });
  const after = structuredClone(before);
  after.sysPrincipals.set('new-group', principal('new-group', 'Group', 'phoenix', 'phoenix'));
  change(after, 'sysPrincipals', 'foreign-person', { rootId: 'pentagon' });
  assert.doesNotThrow(() => assertPanoptesProposedMutation(subject, before, after));
  change(after, 'sysPrincipals', 'foreign-person', { name: 'Unauthorized' });
  assert.throws(() => assertPanoptesProposedMutation(subject, before, after), ForbiddenAppError);
  delete after.sysPrincipals.get('foreign-person').name;
  change(after, 'sysPrincipals', 'new-group', { parentId: 'pentagon', rootId: 'pentagon' });
  assert.throws(() => assertPanoptesProposedMutation(subject, before, after), ForbiddenAppError);
});

test('C2: canonical root-only repairs remain distinct from delegated updates', () => {
  const before = fixture();
  change(before, 'sysPrincipals', 'foreign-person', { rootId: 'wrong' });
  const after = structuredClone(before);
  change(after, 'sysPrincipals', 'foreign-person', { rootId: 'pentagon' });
  assert.doesNotThrow(() => assertPanoptesProposedMutation(subject, before, after));
  change(after, 'sysPrincipals', 'foreign-person', { rootId: 'phoenix' });
  assert.throws(() => assertPanoptesProposedMutation(subject, before, after), ForbiddenAppError);
  change(after, 'sysPrincipals', 'foreign-person', { rootId: 'pentagon', name: 'Unauthorized' });
  assert.throws(() => assertPanoptesProposedMutation(subject, before, after), ForbiddenAppError);
});

test('C3: pending pair admission shares one fresh proposed hierarchy and final confirmation remains stricter', async () => {
  const { preparePanoptesMutationAccess } =
    await import('../dist/auth/platforms/panoptes-mutation-policy.js');
  const before = fixture();
  const after = structuredClone(before);
  after.sysUsers.set('new-user', user('new-user'));
  after.sysPrincipals.set('new-person', principal('new-person', 'Person', 'group', 'phoenix'));
  let scans = 0;
  class ObservedPrincipals extends Map {
    [Symbol.iterator]() {
      scans++;
      return super[Symbol.iterator]();
    }
  }
  after.sysPrincipals = new ObservedPrincipals(after.sysPrincipals);
  const access = preparePanoptesMutationAccess(subject, before);
  assert.equal(access.identityAssignment(after, 'new-person', 'new-user'), true);
  assert.equal(scans, 1, 'one proposed scope for both endpoints');
  assert.equal(access.identityAssignment(after, 'new-person', undefined), false);
  assert.equal(access.identityAssignment(after, null, 'new-user'), false);
  assert.equal(access.pending(after, 'sys-users', 'other', 'reference'), false);
  assert.equal(scans, 1, 'invalid or committed endpoints require no proposed scan');
  assert.equal(access.pending(after, 'sys-users', 'new-user', 'confirmation'), false);
  assert.equal(access.pending(after, 'sys-users', 'new-user', undefined), false);
  assert.equal(access.pending(after, 'sys-users', 'new-user', false), false);
  assert.equal(access.pending(after, 'sys-users', 'other', 'reference'), false);
  change(after, 'sysPrincipals', 'new-person', { userId: 'new-user' });
  assert.equal(access.pending(after, 'sys-users', 'new-user', 'confirmation'), true);
  assert.doesNotThrow(() => access.validate(after));
  change(after, 'sysPrincipals', 'new-person', { parentId: 'pentagon', rootId: 'pentagon' });
  assert.equal(access.identityAssignment(after, 'new-person', 'new-user'), false);
  assert.equal(access.pending(after, 'sys-users', 'new-user', 'confirmation'), false);
  assert.throws(() => access.validate(after), ForbiddenAppError);
});

test('C3: pending User admission and final validation reject the same protected values', async () => {
  const { preparePanoptesMutationAccess } =
    await import('../dist/auth/platforms/panoptes-mutation-policy.js');
  const before = fixture();
  for (const fields of [
    { role: 'Superuser' },
    { platformId: 'protocrm' },
    { emailVerified: true },
    { emailVerifiedAt: '' },
    { emailVerificationSource: '' },
    { passwordHash: '' },
    { passwordChangedAt: '' },
  ]) {
    const after = structuredClone(before);
    after.sysUsers.set('new-user', { ...user('new-user'), ...fields });
    change(after, 'sysPrincipals', 'unlinked', { userId: 'new-user' });
    const access = preparePanoptesMutationAccess(subject, before);
    assert.equal(access.pending(after, 'sys-users', 'new-user', 'reference'), false);
    assert.equal(access.identityAssignment(after, 'unlinked', 'new-user'), false);
    assert.throws(() => access.validate(after), ForbiddenAppError);
  }
});

test('C4: an admitted Panoptes transaction does not treat the actor creation platform as entitlement', () => {
  const before = fixture();
  change(before, 'sysUsers', 's', { platformId: 'protocrm' });
  const after = structuredClone(before);
  change(after, 'sysUsers', 'other', { name: 'Updated' });
  assert.doesNotThrow(() => assertPanoptesProposedMutation(subject, before, after));
  change(before, 'sysUsers', 's', { enabled: false });
  assert.throws(() => assertPanoptesProposedMutation(subject, before, after), ForbiddenAppError);
});

test('Contextual ordinary Saving validates requiredness and locks for the authorized operation only', async (t) => {
  const { persistRecordValues } = await import('../dist/services/sysbo/record-saving.js');
  const { apiContextRuntime } = await import('../dist/context/api-context-runtime.js');
  const { panoptesPolicy } = await import('../dist/auth/platforms/panoptes-policy.js');
  const { ValidationAppError } = await import('@manatos/shared/modern');
  const state = fixture();
  const store = {
    committedUser: (id) => state.sysUsers.get(id) ?? null,
    committedAuthorizationRows: (key) => (key === 'sys-principals' ? state.sysPrincipals : null),
  };
  const parent = '123e4567-e89b-42d3-a456-000000000001';
  const photo = { revision: parent, contentType: 'image/png', size: 1 };
  const before = {
    id: 'unlinked',
    principalType: 'Person',
    parentId: parent,
    name: 'Editable',
    description: 'Before',
    photo,
    pictures: [{ ...photo, id: parent }],
  };
  const fields = {
    principalType: {
      key: 'principalType',
      label: 'Type',
      order: 1,
      type: 'enum',
      enumValues: ['Person', 'Company', 'Group'],
      required: true,
    },
    parentId: { key: 'parentId', label: 'Parent', order: 2, type: 'reference', nullable: true },
    name: { key: 'name', label: 'Name', order: 3, type: 'string' },
    description: {
      key: 'description',
      label: 'Description',
      order: 4,
      type: 'string',
      required: true,
      nullable: true,
    },
    photo: {
      key: 'photo',
      label: 'Photo',
      order: 5,
      type: 'picture',
      required: true,
      nullable: true,
      applicationManaged: true,
    },
    pictures: {
      key: 'pictures',
      label: 'Pictures',
      order: 6,
      type: 'pictures',
      nullable: true,
      applicationManaged: true,
    },
  };
  const originalFields = structuredClone(fields);
  let saved;
  let writes = 0;
  const owner = {
    entityKey: 'sys-principals',
    platformId: 'panoptes',
    fields,
    extensionCollections: () => new Map(),
    createDefaults: (values) => ({ principalType: 'Person', parentId: parent, ...values }),
    authorizeRead: async () => {},
    persist: async (current, values) => {
      writes++;
      return (saved = { ...current, ...values });
    },
    read: async () => saved,
    applyPictures: async (_record, values) => {
      saved = { ...saved, ...values };
      return values;
    },
    publicRecord: (record) => record,
  };
  const run = (platform, role, execute) =>
    apiContextRuntime.runRequest('contextual-save', { method: 'POST', path: '/test' }, async () => {
      try {
        apiContextRuntime.setUser({
          ...subject,
          role,
          permissions: createRuntimeUserPermissions(role, {
            panoptes: { platformAccess: true },
            protocrm: { platformAccess: true },
          }),
        });
        apiContextRuntime.setPlatform(platform);
        return await execute();
      } finally {
        apiContextRuntime.endRequest();
      }
    });
  const save = async (values, original = before) => {
    const result = await persistRecordValues(store, owner, original, values);
    return result.confirm();
  };
  await run('panoptes', 'Superuser', async () => {
    // Real production policy, not a mock: parent is mandatory, type is locked.
    await assert.rejects(save({ parentId: null }), ForbiddenAppError);
    await assert.rejects(save({ principalType: 'Company' }), ForbiddenAppError);
    assert.equal(writes, 0);
    assert.equal((await save({ name: 'Renamed' })).name, 'Renamed');
  });
  const originalRule = panoptesPolicy.fieldRestriction;
  t.mock.method(panoptesPolicy, 'fieldRestriction', (actor, storage, entity, key, mode, record) => {
    if (actor.role === 'Superuser' && entity === 'sys-principals' && key === 'description')
      return record.name === 'Lock'
        ? { required: false, editable: false, readOnlyValue: 'Locked' }
        : { required: false };
    if (actor.role === 'Superuser' && entity === 'sys-principals') {
      if (key === 'photo') return { required: false };
      if (key === 'pictures') return { required: true };
    }
    return originalRule(actor, storage, entity, key, mode, record);
  });
  await run('panoptes', 'Superuser', async () => {
    assert.equal((await save({ description: null })).description, null);
    assert.equal((await save({ photo: null })).photo, null);
    await assert.rejects(save({ pictures: [] }), /A required picture is missing/);
    const count = writes;
    await assert.rejects(save({ name: 'Lock', description: 'Forged' }), ForbiddenAppError);
    await assert.rejects(save({ name: 'Lock' }), ForbiddenAppError);
    assert.equal(writes, count);
    const locked = await save({ name: 'Lock', description: 'Locked' });
    assert.equal(locked.description, 'Locked');
    await assert.rejects(save({ description: 'Forged' }, locked), ForbiddenAppError);
  });
  for (const [platform, role] of [
    ['panoptes', 'Admin'],
    ['protocrm', 'Superuser'],
  ])
    await run(platform, role, async () => {
      await assert.rejects(save({ description: null }), ValidationAppError);
      await assert.rejects(save({ photo: null }), /A required picture is missing/);
      assert.deepEqual((await save({ pictures: [] })).pictures, []);
      assert.equal((await save({ parentId: null })).parentId, null);
    });
  assert.deepEqual(fields, originalFields);
});

test('Only the creator can complete initial association; every subsequent update requires an eligible Person', async () => {
  const { preparePanoptesMutationAccess } =
    await import('../dist/auth/platforms/panoptes-mutation-policy.js');
  for (const [createdById, eligible] of [
    ['s', true],
    ['p', false],
    [undefined, false],
  ]) {
    const before = fixture();
    before.sysUsers.set('new', { ...user('new'), createdById, createdBy: 'Spiros' });
    const after = structuredClone(before);
    const access = preparePanoptesMutationAccess(subject, before);
    assert.equal(access.identityAssignment(after, 'unlinked', 'new'), eligible);
    assert.equal(access.identityAssignment(after, 'foreign-person', 'new'), false);
    change(after, 'sysUsers', 'new', { name: 'Updated' });
    assert.throws(
      () => access.validate(after),
      ForbiddenAppError,
      'an ordinary Update cannot leave it unassociated',
    );
    change(after, 'sysPrincipals', 'unlinked', { userId: 'new' });
    if (eligible) assert.doesNotThrow(() => access.validate(after));
    else assert.throws(() => access.validate(after), ForbiddenAppError);
  }
  const before = fixture();
  before.sysUsers.set('new', { ...user('new'), createdById: 's' });
  change(before, 'sysPrincipals', 'foreign-person', { userId: 'new' });
  const after = structuredClone(before);
  change(after, 'sysPrincipals', 'unlinked', { userId: 'new' });
  assert.throws(() => assertPanoptesProposedMutation(subject, before, after), ForbiddenAppError);
});

test('Panoptes creator deletions preserve contextual integrity and protected identities', () => {
  const validate = (before, changeState, allowed) => {
    const after = structuredClone(before);
    changeState(after);
    const run = () => assertPanoptesProposedMutation(subject, before, after);
    if (allowed) assert.doesNotThrow(run);
    else assert.throws(run, ForbiddenAppError);
  };
  for (const createdById of ['s', 'p', undefined]) {
    const before = fixture();
    before.sysUsers.set('pending', { ...user('pending'), createdById });
    validate(before, (state) => state.sysUsers.delete('pending'), createdById === 's');
    change(before, 'sysUsers', 'other', { createdById });
    validate(
      before,
      (state) => {
        state.sysUsers.delete('other');
        change(state, 'sysPrincipals', 'person-other', { userId: null });
      },
      createdById === 's',
    );
    validate(before, (state) => state.sysUsers.delete('other'), false);
    change(before, 'sysPrincipals', 'unlinked', { createdById });
    before.extensions = { principals_panoptes: rows({ id: 'unlinked' }) };
    validate(
      before,
      (state) => {
        state.sysPrincipals.delete('unlinked');
        state.extensions.principals_panoptes.delete('unlinked');
      },
      createdById === 's',
    );
  }
  const before = fixture();
  for (const id of ['s', 'super', 'foreign']) change(before, 'sysUsers', id, { createdById: 's' });
  for (const id of ['phoenix', 'person-s', 'person-super', 'foreign-person', 'person-other'])
    change(before, 'sysPrincipals', id, { createdById: 's' });
  for (const id of ['s', 'super', 'foreign'])
    validate(before, (state) => state.sysUsers.delete(id), false);
  for (const id of ['phoenix', 'person-s', 'person-super', 'foreign-person', 'person-other'])
    validate(before, (state) => state.sysPrincipals.delete(id), false);
  validate(before, (state) => change(state, 'sysUsers', 'other', { createdById: 's' }), false);
  validate(
    before,
    (state) => change(state, 'sysPrincipals', 'unlinked', { createdById: 's' }),
    false,
  );
});

test('P01 permits only Contractor Superusers to create an owned independent End Customer', () => {
  const before = fixture();
  before.extensions = {
    principals_panoptes: rows(
      { id: 'phoenix', companyRole: 'Contractor' },
      { id: 'pentagon', companyRole: 'GuardSupplier' },
    ),
  };
  const after = structuredClone(before);
  after.sysPrincipals.set('customer', {
    ...principal('customer', 'Company', null, null),
    createdById: 's',
  });
  after.extensions.principals_panoptes.set('customer', {
    id: 'customer',
    companyRole: 'EndCustomer',
  });
  const access = preparePanoptesMutationAccess(subject, before);
  assert.equal(access.pending(after, 'sys-principals', 'customer', 'reference'), true);
  assert.equal(access.pending(after, 'sys-principals', 'customer', 'confirmation'), true);
  assert.doesNotThrow(() => access.validate(after));
  assert.doesNotThrow(() => validatePanoptesCompanyIntegrity(before, after));
  for (const change of [
    { parentId: 'phoenix', rootId: 'phoenix' },
    { parentId: 'pentagon', rootId: 'pentagon' },
    { createdById: 'p' },
    { userId: 'other' },
    { rootId: 'phoenix' },
  ]) {
    const invalid = structuredClone(after);
    invalid.sysPrincipals.set('customer', { ...invalid.sysPrincipals.get('customer'), ...change });
    // A subordinate End Customer is excluded by the all-actor integrity rule.
    if (change.parentId === 'phoenix')
      assert.throws(() => validatePanoptesCompanyIntegrity(before, invalid));
    else assert.throws(() => access.validate(invalid), ForbiddenAppError);
  }
  const wrongRole = structuredClone(after);
  wrongRole.extensions.principals_panoptes.set('customer', {
    id: 'customer',
    companyRole: 'GuardSupplier',
  });
  assert.throws(() => access.validate(wrongRole), ForbiddenAppError);
  const supplier = { ...subject, userId: 'p' };
  const supplierDraft = structuredClone(after);
  supplierDraft.sysPrincipals.get('customer').createdById = 'p';
  assert.throws(
    () => assertPanoptesProposedMutation(supplier, before, supplierDraft),
    ForbiddenAppError,
  );
});

test('P01 company integrity validates all three Project references and locks referenced roles', () => {
  const before = fixture();
  before.sysPrincipals.set('customer', principal('customer', 'Company', null, null));
  before.extensions = {
    principals_panoptes: rows(
      { id: 'phoenix', companyRole: 'Contractor' },
      { id: 'pentagon', companyRole: 'GuardSupplier' },
      { id: 'customer', companyRole: 'EndCustomer' },
    ),
  };
  before.sysProjects = rows();
  const after = structuredClone(before);
  after.sysProjects.set('project', {
    id: 'project',
    contractorCompanyId: 'phoenix',
    customerCompanyId: 'customer',
    assignedToCompanyId: 'pentagon',
  });
  assert.doesNotThrow(() => validatePanoptesCompanyIntegrity(before, after));
  for (const [field, invalidId] of [
    ['contractorCompanyId', 'customer'],
    ['customerCompanyId', 'pentagon'],
    ['assignedToCompanyId', 'phoenix'],
  ]) {
    const invalid = structuredClone(after);
    invalid.sysProjects.get('project')[field] = invalidId;
    assert.throws(
      () => validatePanoptesCompanyIntegrity(before, invalid),
      /incompatible Company role/,
    );
  }
  for (const id of ['phoenix', 'pentagon', 'customer']) {
    const invalid = structuredClone(after);
    invalid.extensions.principals_panoptes.get(id).companyRole = 'GuardSupplierAffiliate';
    assert.throws(() => validatePanoptesCompanyIntegrity(after, invalid), /Company role is locked/);
  }
  const invalidParent = structuredClone(after);
  invalidParent.sysPrincipals.get('customer').parentId = 'phoenix';
  assert.throws(
    () => validatePanoptesCompanyIntegrity(after, invalidParent),
    /empty Parent principal/,
  );
  const legacy = structuredClone(after);
  legacy.sysProjects.get('project').customerCompanyId = 'phoenix';
  assert.doesNotThrow(() => validatePanoptesCompanyIntegrity(legacy, structuredClone(legacy)));
});
