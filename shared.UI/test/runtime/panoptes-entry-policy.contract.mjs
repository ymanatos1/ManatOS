import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MANATOS_COMPANY,
  createRuntimeUserContext,
  createRuntimeUserPermissions,
  compileExpression,
  evaluateCompiledExpressionScoped,
  recordEvalEnvironment,
} from '@manatos/shared/modern';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';
import {
  deriveEntryFieldState,
  reconcileEntryReadOnlyValues,
} from '../../dist/components/entry/EntryEditState.js';
import { panoptesEntryPolicyModule } from '../../dist/policies/platforms/panoptes-entry-policy.js';
import {
  uiEntryFieldPresentation,
  uiEntryTabs,
} from '../../dist/components/entry/EntryMetadata.js';
import {
  requestAuthenticatedSysBOEntry,
  requestAuthenticatedSysBOEntryDraft,
  requestAuthenticatedSysBOReferenceChoice,
} from '../../dist/node/resources/sysbo-list.js';

const id = (n) => `123e4567-e89b-42d3-a456-${String(n).padStart(12, '0')}`;
const SELF = id(1),
  USER = id(2),
  COMPANY = id(3),
  GROUP = id(4),
  PERSON = id(5),
  FOREIGN = id(6);
const platform = (key) => MANATOS_COMPANY.platforms.find((p) => p.id === key);
const tick = () => new Promise((resolve) => setImmediate(resolve));
function root(role = 'Superuser', selected = 'panoptes', access = true) {
  const owner = new Ctx2UiRoot({ clientKind: 'p4', clientVersion: '1', runtimeMode: 'test' });
  owner.selectPlatform(platform(selected));
  projectOwner(owner, role, access);
  return owner;
}
function projectOwner(owner, role = 'Superuser', access = true) {
  owner.setUser(
    createRuntimeUserContext(
      { id: SELF, name: 'Operator', role },
      createRuntimeUserPermissions(
        role,
        {
          panoptes: { platformAccess: access },
          protocrm: { platformAccess: true },
        },
        { 'sys-users': { read: true }, 'sys-principals': { read: true } },
      ),
    ),
    'password',
  );
}
const candidate = (candidateId, principalType, field, available = true) => ({
  id: candidateId,
  name: principalType,
  principalType,
  __referenceFieldAvailability: { [field]: available },
});
const userDraft = () => ({
  name: 'Member',
  firstName: 'New',
  lastName: 'Member',
  email: 'member@example.org',
  role: 'User',
  emailVerified: false,
  hasPassword: false,
  principalId: null,
  enabled: true,
  platformId: 'panoptes',
  references: {
    'sys-principals': [
      candidate(PERSON, 'Person', 'principalId'),
      candidate(COMPANY, 'Company', 'principalId'),
      candidate(FOREIGN, 'Person', 'principalId', false),
    ],
  },
  __surfaceCapabilities: { create: true },
});
const principalDraft = () => ({
  principalType: 'Person',
  firstName: 'New',
  lastName: 'Member',
  name: 'New Member',
  enabled: true,
  parentId: COMPANY,
  rootId: COMPANY,
  userId: null,
  platformId: 'panoptes',
  references: {
    'sys-principals': [
      candidate(COMPANY, 'Company', 'parentId'),
      candidate(GROUP, 'Group', 'parentId'),
      candidate(PERSON, 'Person', 'parentId'),
    ],
    'sys-users': [
      { id: USER, name: 'Ordinary', role: 'User', __referenceFieldAvailability: { userId: true } },
      {
        id: SELF,
        name: 'Elevated',
        role: 'Superuser',
        __referenceFieldAvailability: { userId: true },
      },
    ],
  },
  __surfaceCapabilities: { create: true },
  __preparedDraftProjection: true,
});
async function open(owner, entity, record, onChoice, mode = 'create', recordId = 'new') {
  const page = new Ctx2UiEntryPageRuntime(owner, entity, undefined, {
    host: 'popup',
    invocation: { purpose: mode, recordId },
    enableCreate: true,
    enableUpdate: true,
    resourcePort: {
      async request(q) {
        if (q.kind === 'sysbo.entry-draft' || q.kind === 'sysbo.entry')
          return structuredClone(record);
        if (q.kind === 'sysbo.expression-function') return { value: COMPANY };
        if (q.kind === 'sysbo.reference-choice' || q.kind === 'sysbo.list') return onChoice(q);
        if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
        throw Error('Unexpected request: ' + q.kind);
      },
    },
  });
  for (let i = 0; i < 100 && page.level.state.entry.loading; i++) await tick();
  for (let i = 0; i < 100 && page.level.state.entry.calcsPending; i++) await tick();
  assert.equal(page.level.state.entry.loading, false);
  assert.equal(page.level.state.entry.error, null);
  return page;
}
function display(owner, page, entity, field) {
  const level = page.level;
  return uiEntryFieldPresentation(
    entity,
    field,
    level.data.current[field],
    'EN',
    undefined,
    level.data.current.id,
    level.data.references,
    level.state.fields[field],
    undefined,
    level.data.referenceCatalogueStatus,
    level.state.entry.uiViewKey,
    owner,
  );
}

test('inverse Reference keeps the authorized Person caption and disables an already-linked candidate', async () => {
  const previous = globalThis.fetch;
  const owner = root();
  const free = id(7);
  const unknown = id(8);
  const principal = {
    id: PERSON,
    principalType: 'Person',
    firstName: 'Spiros',
    lastName: 'Manatos',
    name: 'Spiros Manatos',
    platformId: 'panoptes',
    userId: SELF,
  };
  const source = { ...userDraft(), id: USER, references: {} };
  let page;
  try {
    globalThis.fetch = async (input) => {
      const { pathname } = new URL(input);
      const data = pathname.endsWith('/$capabilities')
        ? { capabilities: { read: true, update: true } }
        : pathname.endsWith(`/SysUsers/${USER}`)
          ? source
          : pathname.endsWith('/SysPrincipals')
            ? {
                items: [
                  principal,
                  { ...principal, id: free, userId: null, firstName: 'Free', name: 'Free Manatos' },
                  {
                    id: unknown,
                    principalType: 'Person',
                    name: 'Projected Person',
                    platformId: 'panoptes',
                  },
                  { ...principal, id: COMPANY, principalType: 'Company', name: 'PHOENIX' },
                ],
                paging: { total: 1000 },
              }
            : null;
      assert.ok(data, `Unexpected request ${pathname}`);
      return Response.json({ data });
    };
    const record = await requestAuthenticatedSysBOEntry(
      'http://example.test',
      'token',
      'sys-users',
      USER,
      undefined,
      undefined,
      'panoptes',
    );
    const rows = new Map(record.references['sys-principals'].map((row) => [row.id, row]));
    assert.equal(rows.get(PERSON).name, 'Spiros Manatos');
    page = await open(
      owner,
      'sys-users',
      record,
      () => {
        throw Error('Rendering a candidate must not request selection authorization.');
      },
      'edit',
      USER,
    );
    const choices = new Map(
      display(owner, page, 'sys-users', 'principalId').relatedCandidates.map((c) => [c.id, c]),
    );
    assert.equal(choices.size, 3);
    assert.equal(choices.has(COMPANY), false);
    assert.equal(choices.get(PERSON).name, 'Spiros Manatos');
    assert.ok(choices.get(PERSON).icons.length >= 2);
    assert.equal(choices.get(PERSON).unavailable, true);
    assert.ok(choices.get(PERSON).unavailableReason);
    assert.equal(choices.get(free).unavailable, false);
    assert.equal(rows.get(unknown).name, 'Projected Person');
    assert.equal(choices.get(unknown).name, 'Projected Person');
    assert.equal(choices.get(unknown).unavailable, true);
    assert.equal(rows.get(PERSON).__referenceFieldDisabledReason.principalId, 'already-linked');
    assert.equal(
      rows.get(unknown).__referenceFieldDisabledReason.principalId,
      'catalogue-unavailable',
    );
    // A link already owned by this Entry is not a uniqueness conflict.
    principal.userId = USER.toUpperCase();
    source.principalId = PERSON;
    const own = await requestAuthenticatedSysBOEntry(
      'http://example.test',
      'token',
      'sys-users',
      USER,
      undefined,
      undefined,
      'panoptes',
    );
    assert.equal(
      own.references['sys-principals'].find((row) => row.id === PERSON).__referenceFieldAvailability
        .principalId,
      true,
    );
  } finally {
    globalThis.fetch = previous;
    page?.dispose();
    owner.dispose();
  }
});

test('direct unique Reference uses the target inverse projection even when the linked owner is off-page', async () => {
  const previous = globalThis.fetch;
  const free = id(7);
  const occupied = id(8);
  const unknown = id(9);
  const offPage = id(10);
  const source = {
    ...principalDraft(),
    id: PERSON,
    userId: USER,
    references: { 'sys-users': [{ id: USER, name: 'Earlier caption' }] },
  };
  try {
    globalThis.fetch = async (input) => {
      const { pathname } = new URL(input);
      const data = pathname.endsWith('/$capabilities')
        ? { capabilities: { read: true, update: true, create: true } }
        : pathname.endsWith(`/SysPrincipals/${PERSON}`)
          ? source
          : pathname.endsWith('/$draft')
            ? { record: { ...principalDraft(), parentId: null, rootId: null, userId: null } }
            : pathname.endsWith('/SysUsers')
              ? {
                  items: [
                    { id: USER, name: 'Own', principalId: PERSON.toUpperCase() },
                    { id: free, name: 'Free', principalId: null },
                    { id: occupied, name: 'Occupied', principalId: offPage },
                    { id: unknown, name: 'Unknown' },
                  ].map((row) => ({ ...row, platformId: 'panoptes', role: 'User' })),
                  paging: { total: 1000 },
                }
              : pathname.endsWith('/SysPrincipals')
                ? { items: [], paging: { total: 1000 } }
                : null;
      assert.ok(data, `Unexpected request ${pathname}`);
      return Response.json({ data });
    };
    const record = await requestAuthenticatedSysBOEntry(
      'http://example.test',
      'token',
      'sys-principals',
      PERSON,
      undefined,
      undefined,
      'panoptes',
    );
    const rows = new Map(record.references['sys-users'].map((row) => [row.id, row]));
    assert.equal(rows.get(USER).__referenceFieldAvailability.userId, true);
    assert.equal(rows.get(free).__referenceFieldAvailability.userId, true);
    assert.equal(rows.get(occupied).__referenceFieldAvailability.userId, false);
    assert.equal(rows.get(USER).name, 'Own');
    assert.equal(rows.get(occupied).__referenceFieldDisabledReason.userId, 'already-linked');
    assert.equal(rows.get(unknown).__referenceFieldAvailability.userId, false);
    assert.equal(rows.get(unknown).__referenceFieldDisabledReason.userId, 'catalogue-unavailable');
    assert.equal(Object.hasOwn(rows.get(occupied), 'principalId'), false);
    const draft = await requestAuthenticatedSysBOEntryDraft(
      'http://example.test',
      'token',
      'sys-principals',
      undefined,
      'panoptes',
    );
    const draftRows = new Map(draft.references['sys-users'].map((row) => [row.id, row]));
    assert.equal(draftRows.get(USER).__referenceFieldAvailability.userId, false);
    assert.equal(draftRows.get(free).__referenceFieldAvailability.userId, true);
  } finally {
    globalThis.fetch = previous;
  }
});

test('Panoptes User draft preserves the canonical layout, locks role/platform and has no mandatory Principal', async () => {
  const owner = root();
  let page;
  try {
    page = await open(owner, 'sys-users', userDraft(), () => {
      throw Error('A draft must not request Principal selection.');
    });
    assert.equal(page.level.data.current.role, 'User');
    assert.equal(page.level.data.current.emailVerified, false);
    assert.equal(page.level.data.current.hasPassword, false);
    assert.equal(page.level.data.original.role, 'User');
    assert.equal(page.level.data.current.platformId, 'panoptes');
    assert.equal(page.level.state.fields.role.editable, false);
    assert.equal(page.level.state.fields.platformId.editable, false);
    assert.equal(page.level.state.fields.principalId.editable, false);
    assert.equal(page.level.state.fields.principalId.required, false);
    assert.equal(page.level.state.fields.principalId.valid, true);
    assert.equal(
      uiEntryTabs('sys-users', 'EN', {
        runtime: owner,
        mode: 'create',
        permissions: { create: true },
      }).some((tab) => tab.fields.includes('principalId')),
      false,
    );
    assert.ok(
      !page.embedded.findComponentPath(
        (definition) => definition.kind === 'field-reference' && definition.field === 'principalId',
      ),
    );
    await page.setField('role', 'Admin');
    await page.setField('principalId', PERSON);
    assert.equal(page.level.data.current.role, 'User');
    assert.equal(page.level.data.current.principalId, null);
  } finally {
    page?.dispose();
    owner.dispose();
  }
});

test('Panoptes initial User association is required on the canonical Authentication tab during Update', async () => {
  const owner = root();
  let page;
  try {
    const record = { ...userDraft(), id: USER, __surfaceCapabilities: { update: true } };
    page = await open(
      owner,
      'sys-users',
      record,
      (q) => record.references['sys-principals'].find((c) => c.id === q.candidateId),
      'edit',
      USER,
    );
    const tabs = uiEntryTabs('sys-users', 'EN', {
      runtime: owner,
      mode: 'edit',
      permissions: { update: true },
    });
    assert.deepEqual(
      tabs.filter((tab) => tab.fields.includes('principalId')).map((tab) => tab.id),
      ['authentication'],
    );
    assert.equal(page.level.state.fields.principalId.editable, true);
    assert.equal(page.level.state.fields.principalId.required, true);
    assert.equal(page.level.state.fields.principalId.valid, false);
    assert.deepEqual(
      display(owner, page, 'sys-users', 'principalId')
        .relatedCandidates.map((c) => c.id)
        .sort(),
      [PERSON, FOREIGN].sort(),
    );
    assert.equal(
      await page.selectAuthorizedReference('principalId', 'sys-principals', COMPANY),
      false,
    );
    assert.equal(
      await page.selectAuthorizedReference('principalId', 'sys-principals', FOREIGN),
      false,
    );
    assert.equal(
      await page.selectAuthorizedReference('principalId', 'sys-principals', PERSON),
      true,
    );
    assert.equal(page.level.data.current.principalId, PERSON);
    assert.equal(page.level.state.fields.principalId.valid, true);
    await page.setField('principalId', null);
    assert.equal(page.level.data.current.principalId, null);
    assert.equal(page.level.state.fields.principalId.valid, false);
    assert.equal(page.level.state.entry.saveReady, false);
  } finally {
    page?.dispose();
    owner.dispose();
  }
});

for (const expires of [false, true]) {
  test(`Saved unassociated Panoptes User is clean but incomplete ${expires ? 'after ReSignIn' : 'without session expiration'}`, async () => {
    const { pendingPictureDescriptor } =
      await import('../../dist/components/picture/PictureEditor.js');
    const { dirtyEntryInUiChain } = await import('../../dist/runtime/surface/entry-dirty-level.js');
    const { createUiBrowserSurfaceResourcePort, registerUiBrowserSessionRecovery } =
      await import('../../dist/browser/surface-resource-port.js');
    const { UiDirtyCloseCoordinator } =
      await import('../../dist/runtime/surface/dirty-close-coordinator.js');
    const owner = root();
    let page;
    const submissions = [];
    const choices = [];
    let recoveries = 0;
    let csrf = 0;
    const unregister = registerUiBrowserSessionRecovery(
      async () => {
        recoveries++;
        projectOwner(owner);
        return true;
      },
      () => 0,
    );
    const draft = { ...userDraft(), photo: null };
    const picture = { contentType: 'image/png', dataBase64: 'AQIDBA==', size: 4 };
    const pending = pendingPictureDescriptor(picture, 'pending:panoptes-user');
    const persisted = { size: 4, contentType: 'image/png', revision: 'saved-photo', id: USER };
    try {
      page = new Ctx2UiEntryPageRuntime(owner, 'sys-users', undefined, {
        host: 'page',
        invocation: { recordId: 'new' },
        enableCreate: true,
        enableUpdate: true,
        resourcePort: createUiBrowserSurfaceResourcePort(
          async (url, init) => {
            if (url.endsWith('/csrf'))
              return Response.json({ data: { csrfToken: `csrf-${++csrf}` } });
            if (url.includes('/entry-draft/')) return Response.json({ success: true, data: draft });
            if (url.includes('/related/'))
              return Response.json({ success: true, data: { rows: [], total: 0, complete: true } });
            if (url.includes('/reference-choice')) {
              choices.push(JSON.parse(init.body));
              return Response.json({
                success: true,
                data: candidate(PERSON, 'Person', 'principalId'),
              });
            }
            if (url.includes('/entry-save/')) {
              submissions.push({ body: init.body, headers: new Headers(init.headers) });
              if (expires && submissions.length === 1)
                return Response.json(
                  {
                    success: false,
                    error: {
                      code: 'SESSION_EXPIRED',
                      message: 'Expired',
                      execution: 'rejected-before-dispatch',
                    },
                  },
                  { status: 401 },
                );
              return Response.json({
                success: true,
                data: {
                  ...draft,
                  ...JSON.parse(init.body).record,
                  id: USER,
                  photo: persisted,
                  __recordRevision: 'saved-user',
                  __surfaceCapabilities: { read: true, update: true },
                },
              });
            }
            throw Error('Unexpected request: ' + url);
          },
          () => owner.currentPlatformId,
        ),
      });
      for (let i = 0; i < 100 && page.level.state.entry.loading; i++) await tick();
      for (let i = 0; i < 100 && page.level.state.entry.calcsPending; i++) await tick();
      assert.equal(page.level.state.entry.error, null);
      assert.equal(page.level.state.fields.principalId.required, false);
      page.content.pictureResources.add(pending, picture);
      await page.content.setField('photo', pending);
      assert.equal(page.level.state.entry.saveReady, true);
      assert.equal((await page.content.save()).id, USER);
      for (let i = 0; i < 100 && page.level.state.entry.calcsPending; i++) await tick();
      const { state, data } = page.level;
      assert.equal(state.entry.mode, 'edit');
      assert.equal(state.entry.error, null);
      assert.equal(state.entry.calcsPending, false);
      assert.equal(state.entry.dirty, false);
      assert.equal(state.entry.valid, false);
      assert.equal(state.entry.saveReady, false);
      assert.equal(state.fields.principalId.required, true);
      assert.equal(state.fields.principalId.valid, false);
      assert.equal(state.fields.principalId.dirty, false);
      assert.equal(state.fields.photo.dirty, false);
      assert.deepEqual(data.original, data.current);
      assert.deepEqual(data.current.photo, persisted);
      assert.deepEqual(data.history, {});
      assert.equal(page.content.pictureResources.ids().length, 0);
      assert.equal(dirtyEntryInUiChain(owner.context), null);
      assert.equal(await page.content.save(), null);
      assert.equal(submissions.length, expires ? 2 : 1);
      assert.equal(recoveries, expires ? 1 : 0);
      assert.deepEqual(JSON.parse(submissions[0].body).record.photo, {
        contentType: picture.contentType,
        dataBase64: picture.dataBase64,
      });
      if (expires) {
        assert.equal(submissions[0].body, submissions[1].body);
        assert.equal(submissions[1].headers.get('x-manatos-expected-user-id'), SELF);
        assert.notEqual(
          submissions[0].headers.get('x-manatos-csrf'),
          submissions[1].headers.get('x-manatos-csrf'),
        );
      }
      let exits = 0;
      new UiDirtyCloseCoordinator().requestExit(
        () => dirtyEntryInUiChain(owner.context) !== null,
        () => exits++,
        {
          open: () => {
            throw Error('A committed clean Entry must not prompt for unsaved changes.');
          },
        },
      );
      assert.equal(exits, 1);
      assert.equal(page.level.control.invocation.recordId, 'new');
      assert.equal(page.level.data.original.id, USER);
      assert.equal(
        await page.selectAuthorizedReference('principalId', 'sys-principals', PERSON),
        true,
      );
      assert.equal(choices.length, 1);
      assert.equal(choices[0].sourceId, USER);
      assert.deepEqual(choices[0].sourceDraft, {});
      assert.equal(page.level.data.current.principalId, PERSON);
    } finally {
      unregister();
      page?.dispose();
      owner.dispose();
    }
  });
}

test('Panoptes Superuser Company Create completes cleanly under its retained List owner', async () => {
  const { Ctx2UiListRuntime } = await import('../../dist/components/list/Ctx2ListRuntime.js');
  const { entryRestoredCreate } = await import('../../dist/components/entry/EntryMetadata.js');
  const { dirtyEntryInUiChain } = await import('../../dist/runtime/surface/entry-dirty-level.js');
  const owner = root();
  const draft = { ...principalDraft(), companyRole: null };
  const savedProjection = { ...draft };
  delete savedProjection.__preparedDraftProjection;
  let list, page;
  let writes = 0;
  try {
    list = new Ctx2UiListRuntime(owner, 'sys-principals');
    page = new Ctx2UiEntryPageRuntime(owner, 'sys-principals', undefined, {
      host: 'page',
      parent: list.surface,
      invocation: { recordId: 'new', purpose: 'create' },
      enableCreate: true,
      enableUpdate: true,
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.entry-draft') return structuredClone(draft);
          if (q.kind === 'sysbo.expression-function') return { value: COMPANY };
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          if (q.kind === 'sysbo.entry-save') {
            writes++;
            return {
              ...savedProjection,
              ...q.payload.record,
              id: FOREIGN,
              rootId: COMPANY,
              __recordRevision: 'saved-company',
              __surfaceCapabilities: { read: true, update: true },
            };
          }
          throw Error('Unexpected request: ' + q.kind);
        },
      },
    });
    for (let i = 0; i < 100 && page.level.state.entry.loading; i++) await tick();
    for (let i = 0; i < 100 && page.level.state.entry.calcsPending; i++) await tick();
    await page.setField('principalType', 'Company');
    await page.setField('name', 'New subsidiary');
    await page.setField('companyRole', 'GuardSupplierAffiliate');
    for (let i = 0; i < 100 && page.level.state.entry.calcsPending; i++) await tick();
    assert.equal(page.level.state.entry.saveReady, true, page.level.state.entry.error);
    const result = await page.save();
    assert.equal(result?.id, FOREIGN, page.level.state.entry.error);
    assert.equal(writes, 1);
    assert.equal(page.level.state.entry.saveNotice, null);
    assert.equal(entryRestoredCreate(page.level, true)?.record.id, FOREIGN);
    assert.equal(dirtyEntryInUiChain(owner.context), null);
    page.dispose();
    page = undefined;
    assert.equal(list.isActive, true);
    assert.equal(owner.context.getNode(list.levelPath + '.level'), null);
  } finally {
    page?.dispose();
    list?.dispose();
    owner.dispose();
  }
});

for (const scenario of [
  'person-close',
  'company-close',
  'stay',
  'notice',
  'recover',
  'revoked',
  'user-close',
  'user-stay',
]) {
  test(`walkthrough B06: ${scenario} with real CTX2 account-scope retirement`, async () => {
    const { Ctx2ApplicationState } = await import('../../dist/runtime/ctx2-application-state.js');
    const { createMemoryUiStateRuntime } = await import('../../dist/state/ui-state-runtime.js');
    const { Ctx2UiListRuntime } = await import('../../dist/components/list/Ctx2ListRuntime.js');
    const { entryRestoredCreate } = await import('../../dist/components/entry/EntryMetadata.js');
    const { RECORD_SAVING_NOTICE } = await import('@manatos/shared/modern');
    const state = new Ctx2ApplicationState('walkthrough', '1', createMemoryUiStateRuntime());
    const owner = state.nativeRoot;
    const actor = { id: SELF, name: 'Operator', role: 'Superuser' };
    const defaults = createRuntimeUserPermissions(
      actor.role,
      { panoptes: { platformAccess: true } },
      { 'sys-users': { read: true }, 'sys-principals': { read: true } },
    );
    const session = (revision) => ({
      status: 'authenticated',
      user: {
        ...actor,
        permissions: {
          ...defaults,
          platformRecordScopeRevisions: { panoptes: revision.repeat(64) },
        },
      },
      authMethod: 'password',
      expiresAt: Date.now() + 60_000,
    });
    const userScenario = scenario === 'user-close' || scenario === 'user-stay';
    const entityKey = userScenario ? 'sys-users' : 'sys-principals';
    const recordId = userScenario ? USER : FOREIGN;
    const stay = scenario === 'stay' || scenario === 'user-stay';
    const draft = userScenario ? userDraft() : { ...principalDraft(), companyRole: null };
    const savedProjection = { ...draft };
    delete savedProjection.__preparedDraftProjection;
    const submissions = [];
    let list,
      page,
      finish,
      started,
      reads = 0,
      invalid = 0;
    let destination = `/bo/${entityKey}/new`;
    let handedOff = 0;
    let scopeRevision = 'a';
    try {
      state.applyPlatformAuthorization({ session: session('a'), platformId: 'panoptes' });
      state.setUserSession('active', session('a').expiresAt);
      state.configureAccountRefresh(
        async () => {
          reads++;
          return session(scopeRevision);
        },
        () => invalid++,
        () => {},
      );
      list = new Ctx2UiListRuntime(owner, entityKey);
      page = new Ctx2UiEntryPageRuntime(owner, entityKey, undefined, {
        host: 'page',
        parent: list.surface,
        invocation: { recordId: 'new', purpose: 'create' },
        enableCreate: true,
        enableUpdate: true,
        resourcePort: {
          async request(q) {
            if (q.kind === 'sysbo.entry-draft') return structuredClone(draft);
            if (q.kind === 'sysbo.expression-function') return { value: COMPANY };
            if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
            if (q.kind === 'sysbo.entry-save') {
              submissions.push(q.payload);
              if (scenario === 'recover' && submissions.length === 1) throw Error('Lost response');
              const result = {
                ...savedProjection,
                ...submissions[0].record,
                id: recordId,
                ...(userScenario ? {} : { rootId: COMPANY }),
                __recordRevision: 'saved-record',
                __surfaceCapabilities: { read: true, update: true },
                ...(scenario === 'notice' ? { [RECORD_SAVING_NOTICE]: 'Invitation warning' } : {}),
              };
              scopeRevision = 'b';
              if (scenario === 'revoked') {
                return new Promise((resolve) => {
                  finish = () => resolve(result);
                  started = true;
                });
              }
              return result;
            }
            throw Error('Unexpected request: ' + q.kind);
          },
        },
      });
      for (let i = 0; i < 100 && page.level.state.entry.loading; i++) await tick();
      for (let i = 0; i < 100 && page.level.state.entry.calcsPending; i++) await tick();
      if (scenario === 'company-close') {
        await page.setField('principalType', 'Company');
        await page.setField('name', 'New subsidiary');
        await page.setField('companyRole', 'GuardSupplierAffiliate');
      } else {
        await page.setField('firstName', 'Pentagonakis');
      }
      for (let i = 0; i < 100 && page.level.state.entry.calcsPending; i++) await tick();
      assert.equal(page.level.state.entry.saveReady, true, page.level.state.entry.error);
      const handoff = (record) => {
        if (!record) return;
        assert.equal(page.isActive, true, 'the initiating Entry must own the handoff');
        assert.equal(reads, 0, 'the Save must not initiate a scope refresh before handoff');
        assert.equal(entryRestoredCreate(page.level, true)?.record.id, recordId);
        if (userScenario) {
          assert.equal(page.level.state.entry.dirty, false);
          assert.equal(page.level.state.fields.principalId.required, true);
        }
        const notice = page.level.state.entry.saveNotice;
        assert.equal(notice, scenario === 'notice' ? 'Invitation warning' : null);
        destination = stay || notice ? `/bo/${entityKey}/${record.id}` : `/bo/${entityKey}`;
        handedOff++;
        page.dispose();
        assert.equal(
          list.isActive,
          true,
          'the List still owns navigation until the policy refresh',
        );
      };
      const generation = owner.authorizationGeneration;
      const operation = page.save(handoff);
      if (scenario === 'revoked') {
        for (let i = 0; i < 100 && !started; i++) await tick();
        assert.ok(started);
        state.refreshAccount();
        for (let i = 0; i < 100 && page.isActive; i++) await tick();
        assert.equal(page.isActive, false, 'independent policy refresh remains immediate');
        finish();
        assert.equal(await operation, null);
        assert.equal(handedOff, 0);
      } else {
        if (scenario === 'recover') {
          assert.equal(await operation, null);
          assert.equal(page.level.state.entry.saveRecoveryAction, 'recover');
          assert.equal(reads, 0);
          assert.equal((await page.resumeSave(handoff))?.id, recordId);
          assert.deepEqual(submissions[1], {
            submissionId: submissions[0].submissionId,
            recover: true,
          });
        } else {
          assert.equal((await operation)?.id, recordId);
        }
        assert.equal(handedOff, 1);
        assert.equal(
          destination,
          stay || scenario === 'notice' ? `/bo/${entityKey}/${recordId}` : `/bo/${entityKey}`,
        );
      }
      for (let i = 0; i < 100 && list.isActive; i++) await tick();
      assert.equal(list.isActive, false, 'real scope refresh must still retire previous resources');
      assert.ok(owner.authorizationGeneration > generation);
      assert.equal(invalid, 0);
      assert.equal(submissions.length, scenario === 'recover' ? 2 : 1);
    } finally {
      page?.dispose();
      list?.dispose();
      state.destroy();
    }
  });
}

test('P4 Principal draft preserves server parent and derives allowed type/candidate choices', async () => {
  const owner = root();
  let page;
  try {
    page = await open(owner, 'sys-principals', principalDraft(), (q) => {
      assert.equal(q.sourceId, 'new');
      const target = q.field === 'userId' ? 'sys-users' : 'sys-principals';
      return principalDraft().references[target].find((c) => c.id === q.candidateId);
    });
    assert.equal(page.level.data.current.parentId, COMPANY);
    assert.equal(page.level.data.current.rootId, COMPANY);
    assert.equal(page.level.state.fields.rootId.editable, false);
    assert.equal(page.level.state.fields.parentId.required, true);
    assert.deepEqual(
      display(owner, page, 'sys-principals', 'principalType')
        .options.map((o) => o.value)
        .sort(),
      ['Company', 'Group', 'Person'],
    );
    assert.deepEqual(
      display(owner, page, 'sys-principals', 'parentId')
        .relatedCandidates.map((c) => c.id)
        .sort(),
      [COMPANY, GROUP].sort(),
    );
    assert.deepEqual(
      display(owner, page, 'sys-principals', 'userId').relatedCandidates.map((c) => c.id),
      [USER],
    );
    await page.setField('principalType', 'System');
    await page.setField('parentId', null);
    assert.equal(page.level.data.current.principalType, 'Person');
    assert.equal(page.level.data.current.parentId, null);
    assert.equal(page.level.state.fields.parentId.valid, false);
    assert.equal(page.level.state.entry.saveReady, false);
    assert.equal(await page.selectAuthorizedReference('userId', 'sys-users', SELF), false);
    assert.equal(await page.selectAuthorizedReference('parentId', 'sys-principals', GROUP), true);
    assert.equal(page.level.state.fields.parentId.valid, true);
    await page.setField('principalType', 'Company');
    await tick();
    assert.equal(page.level.data.current.principalType, 'Company');
    assert.deepEqual(
      display(owner, page, 'sys-principals', 'parentId').relatedCandidates.map((c) => c.id),
      [COMPANY],
    );
    assert.equal(await page.selectAuthorizedReference('parentId', 'sys-principals', GROUP), false);
    assert.equal(
      page.level.data.current.parentId,
      GROUP,
      'retain the draft rather than silently reparent',
    );
    assert.equal(page.level.state.fields.parentId.valid, false);
    assert.equal(page.level.state.entry.saveReady, false);
    assert.equal(await page.selectAuthorizedReference('parentId', 'sys-principals', COMPANY), true);
    assert.equal(page.level.state.fields.parentId.valid, true);
  } finally {
    page?.dispose();
    owner.dispose();
  }
});

test('P4 restrictions respect record capabilities, view policy, role, active platform and own identity', () => {
  const owner = root();
  try {
    const record = { id: USER, role: 'User', principalId: PERSON };
    const fields = (r, mode, permissions, view) =>
      deriveEntryFieldState('sys-users', r, r, mode, permissions, undefined, undefined, view, owner)
        .fields;
    assert.equal(fields(record, 'edit', { update: true }).principalId.editable, true);
    assert.equal(fields(record, 'edit', { update: true }).role.editable, false);
    assert.equal(
      fields({ ...record, id: SELF }, 'edit', { update: true }).principalId.editable,
      false,
    );
    assert.equal(
      fields({ ...record, role: 'Superuser' }, 'edit', { update: true }).principalId.editable,
      false,
    );
    assert.equal(fields(record, 'edit', { update: false }).principalId.editable, false);
    assert.equal(fields(record, 'edit', { update: true }, 'quickView').principalId.editable, false);
    assert.equal(fields(record, 'view', { update: true }).principalId.editable, false);
    owner.selectPlatform(platform('protocrm'));
    assert.equal(fields(record, 'edit', { update: true }).principalId.editable, false);
    owner.selectPlatform(platform('panoptes'));
    assert.equal(fields(record, 'edit', { update: true }).principalId.editable, true);
    const p = { principalType: 'Person', parentId: COMPANY };
    const derived = deriveEntryFieldState(
      'sys-principals',
      p,
      p,
      'edit',
      { update: true },
      undefined,
      undefined,
      undefined,
      owner,
    );
    assert.equal(derived.fields.principalType.editable, false);
  } finally {
    owner.dispose();
  }
  for (const [role, selected, access] of [
    ['Admin', 'panoptes', true],
    ['User', 'panoptes', true],
    ['Superuser', 'protocrm', true],
    ['Superuser', 'panoptes', false],
  ]) {
    const owner = root(role, selected, access);
    try {
      assert.equal(
        uiEntryTabs('sys-users', 'EN', {
          runtime: owner,
          mode: 'create',
          permissions: { create: true },
        }).some((tab) => tab.fields.includes('principalId')),
        false,
      );
    } finally {
      owner.dispose();
    }
  }
});

test('P4 BFF preserves only necessary candidate role and uses authenticated calculation for prepared parent', async () => {
  const previous = globalThis.fetch;
  const calls = [];
  try {
    globalThis.fetch = async (rawUrl, init) => {
      const url = String(rawUrl);
      calls.push(url);
      let data;
      if (url.includes('/$capabilities')) data = { capabilities: { create: true } };
      else if (url.includes('/$draft'))
        data = {
          record: {
            principalType: 'Person',
            name: null,
            firstName: null,
            lastName: null,
            parentId: COMPANY,
            rootId: null,
            userId: null,
          },
        };
      else if (url.includes('/expressions/evaluate-function')) {
        const body = JSON.parse(String(init.body));
        assert.equal(body.functionName, 'TraverseEntity');
        data = { value: COMPANY };
      } else if (url.includes('/$reference-choice'))
        data = {
          id: USER,
          name: 'Member',
          role: 'User',
          passwordHash: 'secret',
          __referenceFieldAvailability: { userId: true },
        };
      else if (url.includes('/SysUsers?'))
        data = {
          items: [{ id: USER, name: 'Member', role: 'User', passwordHash: 'secret' }],
          paging: { total: 1 },
        };
      else if (url.includes('/SysPrincipals?'))
        data = { items: [candidate(COMPANY, 'Company', 'parentId')], paging: { total: 1 } };
      else throw Error('Unexpected URL ' + url);
      return new Response(JSON.stringify({ data }), { status: 200 });
    };
    const draft = await requestAuthenticatedSysBOEntryDraft(
      'http://example.test',
      'token',
      'sys-principals',
      undefined,
      'panoptes',
    );
    assert.equal(draft.parentId, COMPANY);
    assert.equal(draft.rootId, COMPANY);
    assert.equal(draft.references['sys-users'][0].role, 'User');
    assert.equal(Object.hasOwn(draft.references['sys-users'][0], 'passwordHash'), false);
    assert.equal(calls.filter((url) => url.includes('/expressions/evaluate-function')).length, 1);
    const choice = {
      sourceEntity: 'sys-principals',
      sourceId: 'new',
      field: 'userId',
      candidateId: USER,
    };
    const approved = await requestAuthenticatedSysBOReferenceChoice(
      'http://example.test',
      'token',
      choice,
      undefined,
      'panoptes',
    );
    assert.equal(approved.role, 'User');
    assert.equal(Object.hasOwn(approved, 'passwordHash'), false);
    const normal = await requestAuthenticatedSysBOReferenceChoice(
      'http://example.test',
      'token',
      choice,
      undefined,
      'protocrm',
    );
    assert.equal(Object.hasOwn(normal, 'role'), false);
  } finally {
    globalThis.fetch = previous;
  }
});

test('Contextual Panoptes grant supersedes a static UI Field lock, not operation or BO protection', (t) => {
  const owner = root();
  try {
    const ui = owner.entityUIMetadata('sys-users');
    const modified = structuredClone(ui);
    modified.uiViews.main.record.fieldOverrides.principalId.editable = false;
    const originalMetadata = owner.entityUIMetadata.bind(owner);
    t.mock.method(owner, 'entityUIMetadata', (key) =>
      key === 'sys-users' ? modified : originalMetadata(key),
    );
    const record = { role: 'User', principalId: PERSON };
    const fields = (permissions, mode = 'edit', view) =>
      deriveEntryFieldState(
        'sys-users',
        record,
        record,
        mode,
        permissions,
        undefined,
        undefined,
        view,
        owner,
      ).fields;
    assert.equal(fields({ update: true }).principalId.editable, true);
    assert.equal(fields({ update: true }).principalId.required, true);
    assert.equal(fields({ update: true }).platformId.editable, false);
    assert.equal(fields({ update: false }).principalId.editable, false);
    assert.equal(fields({ create: true }, 'create').principalId.editable, false);
    assert.equal(fields({ create: true }, 'create').principalId.required, false);
    assert.equal(fields({ update: true }, 'view').principalId.editable, false);
    assert.equal(fields({ update: true }, 'edit', 'quickView').principalId.editable, false);
    assert.equal(modified.uiViews.main.record.fieldOverrides.principalId.editable, false);
    assert.deepEqual(owner.entityUIMetadata('sys-users'), modified);
    owner.selectPlatform(platform('protocrm'));
    assert.equal(fields({ update: true }).principalId.editable, false);
    assert.equal(fields({ update: true }).principalId.required, false);
  } finally {
    owner.dispose();
  }
});

test('Generic contextual Field precedence supports explicit false and conditional lock values', (t) => {
  const owner = root();
  try {
    // Synthetic future scenario exercises the existing extension contract; the
    // real Panoptes module is verified independently by the other tests.
    t.mock.method(panoptesEntryPolicyModule, 'resolve', (_subject, entity) => ({
      field(key, mode, record) {
        if (mode !== 'create') return undefined;
        if (['id', 'rootId', 'platformId', 'passwordHash', 'emailVerified'].includes(key))
          return { editable: true, visible: true };
        if (entity !== 'sys-principals') return undefined;
        if (key === 'name') return { required: false, editable: true };
        if (key === 'firstName') return { visible: false };
        if (key === 'companyRole') return { allowedValues: [] };
        if (key === 'parentId')
          return record.description === 'replace'
            ? { editable: false, readOnlyValue: GROUP }
            : { editable: record.description !== 'lock' };
        return undefined;
      },
    }));
    const record = { principalType: 'Person', parentId: COMPANY, name: null };
    const fields = (r = record, mode = 'create', permissions = { create: true }) =>
      deriveEntryFieldState(
        'sys-principals',
        record,
        r,
        mode,
        permissions,
        undefined,
        undefined,
        undefined,
        owner,
      ).fields;
    const before = fields();
    assert.equal(before.name.editable, true);
    assert.equal(before.name.required, false);
    assert.equal(before.name.valid, true);
    assert.equal(before.firstName.visible, false);
    assert.equal(before.id.editable, false);
    assert.equal(before.rootId.editable, false);
    assert.equal(before.platformId.editable, false);
    assert.equal(fields(record, 'edit', { update: true }).name.required, true);
    assert.equal(fields(record, 'create', { create: false }).name.required, true);
    assert.equal(fields(record, 'create', { create: false }).name.editable, false);
    assert.equal(fields({ ...record, companyRole: 'Contractor' }).companyRole.valid, false);
    assert.equal(fields({ ...record, companyRole: null }).companyRole.valid, true);
    const reconcile = (changed) =>
      reconcileEntryReadOnlyValues(
        'sys-principals',
        record,
        before,
        changed,
        'create',
        { create: true },
        undefined,
        undefined,
        owner,
      );
    const locked = { ...record, description: 'lock' };
    assert.equal(reconcile(locked), locked, 'contextual lock must not apply default null');
    assert.equal(fields(locked).parentId.editable, false);
    const replace = { ...record, description: 'replace' };
    assert.equal(reconcile(replace).parentId, GROUP);
    assert.equal(replace.parentId, COMPANY);
    const users = deriveEntryFieldState(
      'sys-users',
      {},
      {},
      'create',
      { create: true },
      undefined,
      undefined,
      undefined,
      owner,
    ).fields;
    assert.equal(users.passwordHash, undefined);
    assert.equal(users.emailVerified.editable, false);
    assert.equal(owner.entityMetadata('sys-principals').fieldDefinition.name.required, true);
  } finally {
    owner.dispose();
  }
});

test('Optional contextual enum can be cleared without admitting excluded values', async (t) => {
  const owner = root();
  let page;
  try {
    const resolve = panoptesEntryPolicyModule.resolve;
    t.mock.method(panoptesEntryPolicyModule, 'resolve', (subject, entity) => {
      const base = resolve(subject, entity);
      if (!base || entity !== 'sys-principals') return base;
      return {
        ...base,
        field: (key, mode, record) =>
          key === 'companyRole' ? { allowedValues: ['Contractor'] } : base.field(key, mode, record),
      };
    });
    const draft = { ...principalDraft(), principalType: 'Company', companyRole: 'Contractor' };
    page = await open(owner, 'sys-principals', draft, () => undefined);
    assert.equal(page.level.state.fields.companyRole.required, false);
    await page.setField('companyRole', 'GuardSupplier');
    assert.equal(page.level.data.current.companyRole, 'Contractor');
    await page.setField('companyRole', null);
    assert.equal(page.level.data.current.companyRole, null);
    assert.equal(page.level.state.fields.companyRole.valid, true);
  } finally {
    page?.dispose();
    owner.dispose();
  }
});

test('Picture collection validation respects contextual requiredness, including empty arrays', async () => {
  const { PicturesFieldBehavior } =
    await import('../../dist/components/fields/types/PicturesFieldBehavior.js');
  const behavior = new PicturesFieldBehavior();
  assert.deepEqual(behavior.validate([], true, []), ['Required value']);
  assert.deepEqual(behavior.validate([], false, []), []);
  assert.deepEqual(behavior.validate([{ id: COMPANY }], true, []), []);
});

test('Contextual allowedValues validates ordinary strings and preserves scenario isolation', async (t) => {
  const owner = root();
  let page;
  try {
    const resolve = panoptesEntryPolicyModule.resolve;
    t.mock.method(panoptesEntryPolicyModule, 'resolve', (subject, entity) => {
      const base = resolve(subject, entity);
      if (!base || entity !== 'sys-principals') return base;
      return {
        ...base,
        field: (key, mode, record) =>
          key === 'description' && mode === 'create'
            ? { allowedValues: record.firstName === 'Empty' ? [] : ['Allowed'] }
            : base.field(key, mode, record),
      };
    });
    const draft = { ...principalDraft(), description: 'Allowed' };
    const field = (changes, mode = 'create') => {
      const current = { ...draft, ...changes };
      return deriveEntryFieldState(
        'sys-principals',
        draft,
        current,
        mode,
        { create: true, update: true },
        undefined,
        undefined,
        undefined,
        owner,
      ).fields.description;
    };
    assert.equal(field({}).valid, true);
    assert.equal(field({ description: 'Excluded' }).valid, false);
    assert.equal(field({ description: 123 }).valid, false);
    assert.equal(field({ description: null }).valid, true);
    assert.equal(field({ firstName: 'Empty' }).valid, false);
    assert.equal(field({ firstName: 'Empty', description: '' }).valid, true);
    assert.equal(field({ description: 'Excluded' }, 'edit').valid, true);
    page = await open(owner, 'sys-principals', draft, () => undefined);
    assert.equal(page.level.state.fields.description.valid, true);
    await page.setField('description', 'Excluded');
    assert.equal(page.level.data.current.description, 'Allowed');
    await page.setField('description', null);
    assert.equal(page.level.state.fields.description.valid, true);
    await page.setField('description', 'Allowed');
    assert.equal(page.level.data.current.description, 'Allowed');
    page.dispose();
    page = undefined;
    owner.selectPlatform(platform('protocrm'));
    assert.equal(field({ description: 'Excluded' }).valid, true);
  } finally {
    page?.dispose();
    owner.dispose();
  }
});

test('R3 Panoptes User selector passes Person applicability and complete exclusions across pages', async () => {
  const owner = root();
  let page;
  const queries = [];
  const linked = { id: PERSON, principalType: 'Person', userId: SELF, platformId: 'panoptes' };
  const available = { id: FOREIGN, principalType: 'Person', userId: null, platformId: 'panoptes' };
  try {
    page = await open(
      owner,
      'sys-users',
      { ...userDraft(), id: USER, __surfaceCapabilities: { update: true } },
      async (q) => {
        queries.push(q);
        assert.equal(q.kind, 'sysbo.list');
        const n = Number(q.query.page);
        return { items: n === 1 ? [available] : [linked], paging: { page: n, totalPages: 2 } };
      },
      'edit',
      USER,
    );
    const invocation = await page.referenceListInvocation('principalId', 'sys-principals');
    assert.ok(invocation);
    assert.equal(invocation.purpose, 'select');
    assert.deepEqual(invocation.initialSelection, []);
    assert.deepEqual(invocation.rules.query.exclude, [PERSON]);
    assert.equal(queries.length, 2);
    assert.equal(queries[0].query.listExceptions, queries[1].query.listExceptions);
    const filter = compileExpression(invocation.rules.query.filter);
    const matches = (row) =>
      evaluateCompiledExpressionScoped(
        filter,
        row,
        row,
        { source: 'other', purpose: 'test applicability' },
        { environment: recordEvalEnvironment },
      );
    assert.equal(matches(linked), true);
    assert.equal(matches({ ...linked, principalType: 'Company' }), false);
    assert.equal(matches({ ...linked, platformId: 'protocrm' }), false);
  } finally {
    page?.dispose();
    owner.dispose();
  }
});

test('R3 existing one-to-one association remains available and stale preparation is cancelled', async () => {
  const owner = root();
  let page;
  let resolve;
  let delayed = false;
  try {
    page = await open(
      owner,
      'sys-users',
      { ...userDraft(), id: USER, principalId: PERSON, __surfaceCapabilities: { update: true } },
      async (q) => {
        assert.equal(q.kind, 'sysbo.list');
        if (delayed)
          return new Promise((done) => {
            resolve = done;
          });
        return {
          items: [{ id: PERSON, principalType: 'Person', userId: USER, platformId: 'panoptes' }],
          paging: { page: 1, totalPages: 1 },
        };
      },
      'edit',
      USER,
    );
    const invocation = await page.referenceListInvocation('principalId', 'sys-principals');
    assert.ok(invocation);
    assert.deepEqual(invocation.rules.query.exclude, []);
    assert.deepEqual(invocation.initialSelection, [PERSON]);
    assert.equal(invocation.behavior.allowClear, true);
    assert.equal(await page.selectAuthorizedReference('principalId', 'sys-principals', null), true);
    assert.equal(page.level.data.current.principalId, null);
    assert.equal(page.level.state.fields.principalId.dirty, true);
    assert.equal(page.level.state.fields.principalId.valid, false);
    assert.equal(page.level.state.entry.saveReady, false);
    delayed = true;
    const pending = page.referenceListInvocation('principalId', 'sys-principals');
    assert.equal(typeof resolve, 'function');
    await page.setField('name', 'Changed');
    resolve({ items: [], paging: { page: 1, totalPages: 0 } });
    assert.equal(await pending, null);
    let selectorOpen = true;
    const cancelled = page.referenceListInvocation(
      'principalId',
      'sys-principals',
      () => selectorOpen,
    );
    selectorOpen = false;
    resolve({ items: [], paging: { page: 1, totalPages: 0 } });
    assert.equal(await cancelled, null);
  } finally {
    page?.dispose();
    owner.dispose();
  }
});

test('R4 Reference creator restores metadata caller rules and reconciles Enum options with the effective platform policy', async () => {
  const owner = root();
  let page, child;
  try {
    page = await open(owner, 'sys-principals', principalDraft(), () => {
      throw Error('Unexpected candidate request');
    });
    const invocation = page.referenceCreateInvocation('parentId', 'sys-principals');
    assert.deepEqual(invocation.rules, {
      values: {},
      fields: { principalType: { allowedEnumItemTrait: 'isContainer' } },
    });
    assert.equal(page.referenceCreateInvocation('parentId', 'sys-users'), null);
    child = new Ctx2UiEntryPageRuntime(owner, 'sys-principals', undefined, {
      parent: page.surface,
      host: 'popup',
      invocation: { ...invocation, purpose: 'create', recordId: 'new' },
      enableCreate: true,
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.entry-draft') return principalDraft();
          if (q.kind === 'sysbo.expression-function') return { value: COMPANY };
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          throw Error('Unexpected resource ' + q.kind);
        },
      },
    });
    for (let i = 0; i < 100 && child.level.state.entry.loading; i++) await tick();
    assert.equal(child.level.state.entry.error, null);
    const allowed = child.level.state.fields.principalType.allowedValues;
    assert.ok(allowed.length > 0);
    assert.ok(!allowed.includes('Person'));
    assert.ok(allowed.includes(child.level.data.current.principalType));
    assert.deepEqual(child.level.control.invocation.rules.fields, invocation.rules.fields);
    assert.equal(child.level.state.entry.dirty, false);
    await child.content.setField('principalType', 'Person');
    assert.ok(allowed.includes(child.level.data.current.principalType));
    assert.ok(
      !display(owner, child, 'sys-principals', 'principalType').options.some(
        (o) => o.value === 'Person',
      ),
    );
  } finally {
    child?.dispose();
    page?.dispose();
    owner.dispose();
  }
});

test('R4 caller values cannot override the delegated platform role lock', async () => {
  const { seedEntryInvocationDraft } =
    await import('../../dist/components/entry/EntryEditState.js');
  const owner = root();
  try {
    const draft = userDraft();
    assert.throws(
      () =>
        seedEntryInvocationDraft(
          'sys-users',
          draft,
          { query: {}, values: { role: { fixed: 'Admin' } }, fields: {} },
          owner,
        ),
      /contextual Field lock/,
    );
    assert.equal(draft.role, 'User');
  } finally {
    owner.dispose();
  }
});

test('R4 caller Reference default outside the initial catalogue receives its authorized representation', async () => {
  const owner = root('Admin');
  let page;
  try {
    const seededId = id(20);
    const requests = [];
    page = new Ctx2UiEntryPageRuntime(owner, 'sys-principals', undefined, {
      host: 'popup',
      enableCreate: true,
      invocation: { recordId: 'new', rules: { values: { parentId: { fixed: seededId } } } },
      resourcePort: {
        async request(q) {
          requests.push(q);
          if (q.kind === 'sysbo.entry-draft') return principalDraft();
          if (q.kind === 'sysbo.expression-function') return { value: COMPANY };
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          if (q.kind === 'sysbo.references')
            return {
              'sys-principals': {
                [seededId]: { id: seededId, name: 'Parent company', principalType: 'Company' },
              },
            };
          throw Error('Unexpected resource ' + q.kind);
        },
      },
    });
    for (let i = 0; i < 100 && page.level.state.entry.loading; i++) await tick();
    assert.equal(page.level.state.entry.error, null);
    assert.equal(page.level.data.current.parentId, seededId);
    assert.equal(page.level.state.fields.parentId.editable, false);
    assert.equal(
      page.level.data.references['sys-principals'].find((r) => r.id === seededId)?.name,
      'Parent company',
    );
    assert.equal(requests.filter((q) => q.kind === 'sysbo.references').length, 1);
  } finally {
    page?.dispose();
    owner.dispose();
  }
});

test('optional Reference selector permits Clear through the existing Field edit path', async () => {
  const owner = root('Admin', 'protocrm');
  let page;
  const queries = [];
  try {
    page = await open(
      owner,
      'sys-users',
      {
        ...userDraft(),
        id: USER,
        principalId: PERSON,
        platformId: 'protocrm',
        __surfaceCapabilities: { update: true },
      },
      (q) => {
        queries.push(q);
        assert.equal(q.kind, 'sysbo.list');
        return {
          items: [{ id: PERSON, principalType: 'Person', userId: USER, platformId: 'protocrm' }],
          paging: { page: 1, totalPages: 1 },
        };
      },
      'edit',
      USER,
    );
    assert.equal(page.level.state.fields.principalId.editable, true);
    assert.equal(page.level.state.fields.principalId.required, false);
    const invocation = await page.referenceListInvocation('principalId', 'sys-principals');
    assert.equal(invocation.behavior.allowClear, true);
    assert.equal(
      await page.selectAuthorizedReference('principalId', 'sys-principals', null, () => false),
      false,
    );
    assert.equal(await page.selectAuthorizedReference('principalId', 'sys-users', null), false);
    assert.equal(page.level.data.current.principalId, PERSON);
    const before = queries.length;
    assert.equal(await page.selectAuthorizedReference('principalId', 'sys-principals', null), true);
    assert.equal(queries.length, before, 'clearing a nullable Reference is a local draft edit');
    assert.equal(page.level.data.current.principalId, null);
    assert.equal(page.level.data.original.principalId, PERSON);
    assert.equal(page.level.state.fields.principalId.dirty, true);
  } finally {
    page?.dispose();
    owner.dispose();
  }
});
