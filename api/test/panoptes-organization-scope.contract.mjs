import test from 'node:test';
import assert from 'node:assert/strict';
import { resolvePanoptesOrganizationScope } from '../dist/auth/platforms/panoptes-organization-scope.js';

const principal = (id, principalType, parentId, userId = null, rootId = null) => ({
  id,
  principalType,
  parentId,
  userId,
  rootId,
});
const rows = (...records) => new Map(records.map((record) => [record.id, record]));
const resolve = (principals, userId) =>
  resolvePanoptesOrganizationScope(
    {
      committedAuthorizationRows(key) {
        assert.equal(key, 'sys-principals');
        return principals;
      },
    },
    userId,
  );

const hierarchy = () =>
  rows(
    principal('phoenix', 'Company', null),
    principal('spiros', 'Person', 'phoenix', 'user-spiros'),
    principal('pentagon', 'Company', ''),
    principal('pentagonos', 'Person', 'pentagon', 'user-pentagonos'),
    principal('a', 'Company', 'pentagon'),
    principal('b', 'Company', 'pentagon'),
    principal('a-group', 'Group', 'a'),
    principal('a-group-2', 'Group', 'a-group'),
    principal('a-person', 'Person', 'a-group-2', 'user-a', 'pentagon'),
    principal('b-person', 'Person', 'b', 'user-b', 'pentagon'),
    principal('a-subsidiary', 'Company', 'a'),
    principal('a-subsidiary-person', 'Person', 'a-subsidiary', 'user-a-sub'),
  );

test('P2: two independent companies and subsidiary scopes follow actual parent links', () => {
  const data = hierarchy();
  const expected = [
    ['user-spiros', 'spiros', 'phoenix', ['phoenix', 'spiros']],
    ['user-pentagonos', 'pentagonos', 'pentagon', [...data.keys()].slice(2)],
    [
      'user-a',
      'a-person',
      'a',
      ['a', 'a-group', 'a-group-2', 'a-person', 'a-subsidiary', 'a-subsidiary-person'],
    ],
    ['user-b', 'b-person', 'b', ['b', 'b-person']],
    ['user-a-sub', 'a-subsidiary-person', 'a-subsidiary', ['a-subsidiary', 'a-subsidiary-person']],
  ];
  for (const [userId, personId, companyId, members] of expected) {
    const scope = resolve(data, userId);
    assert.equal(scope.personId, personId);
    assert.equal(scope.companyId, companyId);
    assert.ok(Object.isFrozen(scope));
    for (const [id, record] of data) {
      assert.equal(scope.containsPrincipal(id), members.includes(id), `${userId}: ${id}`);
      if (record.userId)
        assert.equal(scope.containsUser(record.userId), members.includes(id), `${userId}: user`);
    }
    assert.equal(scope.containsPrincipal('missing'), false);
    assert.equal(scope.containsUser('unlinked'), false);
  }
});

test('omitted root parentId preserves nearest Company scope and tenant isolation', () => {
  const data = hierarchy();
  delete data.get('phoenix').parentId;
  delete data.get('pentagon').parentId;
  const phoenix = resolve(data, 'user-spiros');
  assert.equal(phoenix.companyId, 'phoenix');
  assert.equal(phoenix.rootId, 'phoenix');
  assert.equal(phoenix.containsUser('user-spiros'), true);
  assert.equal(phoenix.containsPrincipal('pentagon'), false);
  const subsidiary = resolve(data, 'user-a');
  assert.equal(subsidiary.companyId, 'a');
  assert.equal(subsidiary.rootId, 'pentagon');
  assert.equal(subsidiary.containsPrincipal('a-subsidiary'), true);
  assert.equal(subsidiary.containsPrincipal('b'), false);
  assert.equal(subsidiary.containsPrincipal('pentagon'), false);
  assert.equal(subsidiary.containsPrincipal('phoenix'), false);
  for (const parentId of [false, 0, {}, [], 'missing']) {
    data.set('pentagon', { ...data.get('pentagon'), parentId });
    assert.equal(resolve(data, 'user-a'), null);
  }
});

test('P2: rootId cannot expand or shrink scope; only Person links identify Users', () => {
  const data = hierarchy();
  data.set('spiros', { ...data.get('spiros'), rootId: 'pentagon' });
  data.set('b-person', { ...data.get('b-person'), rootId: 'phoenix' });
  data.set('system', principal('system', 'System', 'phoenix', null, 'phoenix'));
  data.set('invalid-person', principal('invalid-person', 'Person', 'system', 'invalid-user'));
  data.set('invalid-company', principal('invalid-company', 'Company', 'a-group'));
  const scope = resolve(data, 'user-spiros');
  assert.equal(scope.companyId, 'phoenix');
  assert.equal(scope.containsUser('user-b'), false);
  assert.equal(scope.containsPrincipal('system'), false);
  assert.equal(scope.containsUser('invalid-user'), false);
  assert.equal(resolve(data, 'user-a').containsPrincipal('invalid-company'), false);
  assert.equal(resolve(data, 'invalid-user'), null);
});

test('P2: ambiguous identity links never establish or confer User membership', () => {
  const data = hierarchy();
  data.set('duplicate', principal('duplicate', 'Person', 'b', 'user-a'));
  data.set('invalid-link', principal('invalid-link', 'Group', 'phoenix', 'user-spiros'));
  data.set('invalid-key', principal('different-id', 'Person', 'pentagon', 'user-b'));
  assert.equal(resolve(data, 'user-a'), null);
  assert.equal(resolve(data, 'user-spiros'), null);
  assert.equal(resolve(data, 'user-b'), null);
  const scope = resolve(data, 'user-pentagonos');
  assert.equal(scope.containsUser('user-a'), false);
  assert.equal(scope.containsUser('user-b'), false);
  assert.equal(scope.containsPrincipal('a-person'), true);
  assert.equal(scope.containsPrincipal('invalid-key'), false);
});

test('P2: unresolved, malformed and cyclic ancestry fails closed', () => {
  for (const parentId of [null, '', undefined, 'missing', 'spiros', 42]) {
    const data = hierarchy();
    data.set('spiros', { ...data.get('spiros'), parentId });
    assert.equal(resolve(data, 'user-spiros'), null, String(parentId));
  }
  const data = hierarchy();
  data.set('a', { ...data.get('a'), parentId: 'a-subsidiary' });
  assert.equal(resolve(data, 'user-a'), null);
  assert.equal(resolve(data, 'user-a-sub'), null);
  assert.equal(resolve(data, 'user-b').companyId, 'b');
  data.set('b', { ...data.get('b'), parentId: 'missing' });
  assert.equal(resolve(data, 'user-b'), null);
  data.set('group-root', principal('group-root', 'Group', null));
  data.set('group-only', principal('group-only', 'Person', 'group-root', 'group-user'));
  assert.equal(resolve(data, 'group-user'), null);
  assert.equal(resolve(data, 'absent-user'), null);
  assert.equal(resolve(null, 'user-spiros'), null);
  assert.equal(resolve(data, ''), null);
});

test('P2: scope is a detached operation snapshot and each resolution observes fresh links', () => {
  const data = hierarchy();
  const previous = resolve(data, 'user-spiros');
  data.set('spiros', { ...data.get('spiros'), parentId: 'a-group' });
  const current = resolve(data, 'user-spiros');
  assert.equal(previous.companyId, 'phoenix');
  assert.equal(previous.containsUser('user-a'), false);
  assert.equal(current.companyId, 'a');
  assert.equal(current.containsUser('user-a'), true);
  assert.equal(current.containsUser('user-pentagonos'), false);
  data.delete('spiros');
  assert.equal(resolve(data, 'user-spiros'), null);
});

test('P2: very deep hierarchies are iterative and independent of stored row order', () => {
  const depth = 12000;
  const records = [principal('company', 'Company', null)];
  let parentId = 'company';
  for (let i = 0; i < depth; i++) {
    const id = `group-${i}`;
    records.push(principal(id, 'Group', parentId));
    parentId = id;
  }
  records.push(principal('person', 'Person', parentId, 'deep-user'));
  const scope = resolve(rows(...records.reverse()), 'deep-user');
  assert.equal(scope.companyId, 'company');
  assert.equal(scope.containsUser('deep-user'), true);
  assert.equal(scope.containsPrincipal('group-0'), true);
  assert.equal(scope.containsPrincipal(`group-${depth - 1}`), true);
});
