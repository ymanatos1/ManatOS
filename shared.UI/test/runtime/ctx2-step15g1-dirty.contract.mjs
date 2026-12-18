/** Step 15G1C: same existing dirty-close policy on physical native Entry nodes. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiListRuntime } from '../../dist/components/list/Ctx2ListRuntime.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';
import { Ctx2 } from '@manatos/shared/context2';
import {
  captureEntryDiscardApproval,
  dirtyEntryInUiChain,
} from '../../dist/runtime/surface/entry-dirty-level.js';
import { UiDirtyCloseCoordinator } from '../../dist/runtime/surface/dirty-close-coordinator.js';
import {
  entryDirtyClosePresentation,
  entrySaveBlocksClose,
} from '../../dist/components/entry/EntryDirtyClosePresentation.js';
const ID = '123e4567-e89b-42d3-a456-426614174000';
const tick = () => new Promise((resolve) => setImmediate(resolve));
const root = () =>
  new Ctx2UiRoot({ clientKind: 'g1-dirty', clientVersion: '1', runtimeMode: 'test' });
const port = () => ({
  async request(q) {
    if (q.kind === 'sysbo.entry')
      return { id: ID, name: 'Ada', enabled: true, __surfaceCapabilities: { update: true } };
    if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
    throw Error('Unexpected ' + q.kind);
  },
});
async function ready(page) {
  for (let i = 0; i < 80 && page.content?.level.state.entry.loading; i++) await tick();
  assert.equal(
    page.content?.level.state.entry.loading,
    false,
    String(page.content?.level.state.entry.error),
  );
}
const createEntry = (owner, parent) =>
  new Ctx2UiEntryPageRuntime(owner, 'sys-applications', undefined, {
    host: parent ? 'popup' : 'page',
    ...(parent ? { parent } : {}),
    invocation: { recordId: ID, purpose: 'edit' },
    permissions: { update: true },
    resourcePort: port(),
  });

test('15G1 physical native Entry dirty-close projects only live own nodes on demand', async () => {
  const owner = root();
  let page;
  try {
    page = createEntry(owner);
    await ready(page);
    assert.equal(dirtyEntryInUiChain(owner.context), null);
    await page.content.setField('name', 'Grace');
    const dirty = dirtyEntryInUiChain(owner.context);
    assert.ok(dirty);
    assert.equal(dirty.control.kind, 'entry');
    assert.equal(dirty.data.current.name, 'Grace');
    assert.equal(dirty.data.original.name, 'Ada');
    assert.equal(dirty.state.entry.dirty, true);
    assert.equal(dirty.control.invocation.entityName, 'sysApplications');
    const presentation = entryDirtyClosePresentation(dirty, 'EN', owner);
    assert.ok(presentation.ownerLabel);
    assert.equal(typeof presentation.reviewChanges, 'function');
    assert.ok(presentation.reviewChanges());
    assert.equal(
      owner.context.getNode('ctx.ui.level.data.current').getValue(),
      undefined,
      'never populate a raw current-record mirror on the physical parent',
    );
    page.dispose();
    assert.equal(dirtyEntryInUiChain(owner.context), null);
  } finally {
    page?.dispose();
    owner.dispose();
  }
});

test('15G1 native dirty detection uses deepest attached Entry, then parent after child close', async () => {
  const owner = root();
  let list, parent, child;
  try {
    list = new Ctx2UiListRuntime(owner, 'sys-users');
    parent = createEntry(owner, list.surface);
    await ready(parent);
    await parent.content.setField('name', 'Parent change');
    assert.equal(dirtyEntryInUiChain(owner.context).data.current.name, 'Parent change');
    child = createEntry(owner, parent.surface);
    await ready(child);
    assert.equal(dirtyEntryInUiChain(owner.context).data.current.name, 'Parent change');
    await child.content.setField('name', 'Child change');
    assert.equal(dirtyEntryInUiChain(owner.context).data.current.name, 'Child change');
    child.dispose();
    assert.equal(dirtyEntryInUiChain(owner.context).data.current.name, 'Parent change');
    parent.dispose();
    assert.equal(dirtyEntryInUiChain(owner.context), null);
  } finally {
    child?.dispose();
    parent?.dispose();
    list?.dispose();
    owner.dispose();
  }
});

test('15G1 dirty-close uses native physical identities rather than a cached copied Entry', async () => {
  const owner = root();
  let page;
  try {
    page = createEntry(owner);
    await ready(page);
    const field = page.records.field('current', 'name');
    await page.content.setField('name', 'First');
    const snap = dirtyEntryInUiChain(owner.context);
    assert.equal(snap.data.current.name, 'First');
    await page.content.setField('name', 'Second');
    assert.strictEqual(page.records.field('current', 'name'), field);
    assert.equal(dirtyEntryInUiChain(owner.context).data.current.name, 'Second');
    assert.equal(
      snap.data.current.name,
      'First',
      'the prior display snapshot is not a live writable model',
    );
  } finally {
    page?.dispose();
    owner.dispose();
  }
});

test('an unresolved ancestor cannot be hidden by a deeper ordinary dirty Entry', async () => {
  const owner = root();
  let parent, child;
  try {
    parent = createEntry(owner);
    await ready(parent);
    child = createEntry(owner, parent.surface);
    await ready(child);
    await child.content.setField('name', 'Child change');
    const parentState = parent.surface.nodes.state.getChild('entry');
    const action = parentState.getChild('saveRecoveryAction');
    if (action) action.setValue('recover');
    else parentState.addChild('saveRecoveryAction', 'recover');
    const selected = dirtyEntryInUiChain(owner.context);
    assert.equal(selected.control.instanceId, parent.level.control.instanceId);
    assert.equal(selected.state.entry.dirty, false);
    assert.equal(entrySaveBlocksClose(selected.state.entry), true);
    assert.equal(entryDirtyClosePresentation(selected, 'EN', owner).canExit(), false);
    assert.equal(
      dirtyEntryInUiChain(owner.context, child.levelPath).control.instanceId,
      child.level.control.instanceId,
      'closing the child alone does not discard its parent',
    );
    parentState.getChild('saveRecoveryAction').setValue('confirm');
    assert.equal(
      dirtyEntryInUiChain(owner.context).control.instanceId,
      child.level.control.instanceId,
    );
  } finally {
    child?.dispose();
    parent?.dispose();
    owner.dispose();
  }
});

test('only an in-flight or uncertain write blocks ordinary close', () => {
  for (const action of [undefined, null, 'confirm', 'reload', 'refresh']) {
    assert.equal(entrySaveBlocksClose({ saving: false, saveRecoveryAction: action }), false);
    assert.equal(entrySaveBlocksClose({ saving: true, saveRecoveryAction: action }), true);
  }
  assert.equal(entrySaveBlocksClose({ saving: false, saveRecoveryAction: 'recover' }), true);
});

// Use real physical CTX2 nodes, including nonstructural Field branches.
function draftFixture() {
  const context = new Ctx2();
  const ui = context.getRoot().addChild('ui');
  const makeEntry = (parent) => {
    const owner = parent.addChild('level', undefined, null, 'ui-level');
    owner.addChild('control').addChild('kind', 'entry');
    const state = owner.addChild('state').addChild('entry');
    state.reconcile({
      dirty: true,
      mode: 'edit',
      saving: false,
      pendingProtectedOperationCount: 1,
      protectedOperationRevision: 1,
      caption: 'Original',
    });
    owner.addChild('layout');
    const data = owner.addChild('data');
    data.addChild('original').addChild('name', 'Original', 'string', 'field');
    const name = data.addChild('current').addChild('name', 'Draft', 'string', 'field');
    data.addChild('history').reconcile({});
    const related = data
      .addChild('relatedCollections')
      .addChild('children')
      .reconcile({
        pendingRows: [{ id: 'a', name: 'Draft child' }],
        page: 1,
      });
    return { owner, state, data, name, related };
  };
  return { context, ui, makeEntry, entry: makeEntry(ui) };
}

test('Discard approval ignores presentation changes but rejects a new Field draft', () => {
  const { context, entry } = draftFixture();
  const approval = captureEntryDiscardApproval(context);
  assert.equal(approval(), true);
  entry.state.getChild('caption').setValue('Updated caption');
  entry.related.getChild('page').setValue(2);
  entry.data.addChild('references').reconcile({ users: [{ id: 'a' }] });
  assert.equal(approval(), true);
  entry.name.setValue('Later edit');
  assert.equal(approval(), false);
});

test('Discard approval rejects new related membership and same-count private intent replacement', () => {
  const { context, entry } = draftFixture();
  const approval = captureEntryDiscardApproval(context);
  entry.related.getChild('pendingRows').reconcile([{ id: 'b' }]);
  assert.equal(approval(), false);
  const nextApproval = captureEntryDiscardApproval(context);
  entry.state.getChild('protectedOperationRevision').setValue(2);
  assert.equal(entry.state.getChild('pendingProtectedOperationCount').getValue(), 1);
  assert.equal(nextApproval(), false);
});

test('Discard approval ignores pristine collection editors but detects a subsequent edit', () => {
  const { context, entry } = draftFixture();
  const approval = captureEntryDiscardApproval(context);
  const draft = entry.data.addChild('collectionItemDraft').reconcile({
    collectionKey: 'children',
    entityKey: 'sys-principals',
    itemKey: null,
    original: { name: null },
    current: { name: null },
  });
  assert.equal(approval(), true);
  draft.getChild('current').getChild('name').setValue('New child');
  assert.equal(approval(), false);
  draft.getChild('current').getChild('name').setValue(null);
  assert.equal(approval(), true);
});

test('Discard approval tracks unfinished collection item business values, not presentation state', () => {
  const { context, entry } = draftFixture();
  const draft = entry.data.addChild('collectionItemDraft').reconcile({
    collectionKey: 'children',
    entityKey: 'sys-principals',
    itemKey: null,
    original: { name: null },
    current: { name: 'New child' },
    fields: { name: { valid: true } },
  });
  const approval = captureEntryDiscardApproval(context);
  assert.equal(approval(), true);
  draft.getChild('fields').getChild('name').getChild('valid').setValue(false);
  assert.equal(approval(), true);
  draft.getChild('current').getChild('name').setValue('Later draft');
  assert.equal(approval(), false);
  const after = captureEntryDiscardApproval(context);
  draft.delete();
  assert.equal(after(), false);
});

test('Discard approval rejects changed ancestor, new child, and replacement owner at same path', () => {
  const { context, ui, makeEntry, entry } = draftFixture();
  const first = captureEntryDiscardApproval(context);
  const child = makeEntry(entry.owner);
  assert.equal(first(), false);
  const both = captureEntryDiscardApproval(context);
  entry.name.setValue('Changed ancestor');
  assert.equal(both(), false);
  const childApproval = captureEntryDiscardApproval(context);
  child.owner.delete();
  makeEntry(entry.owner);
  assert.equal(childApproval(), false);
  const replacementApproval = captureEntryDiscardApproval(context);
  entry.owner.delete();
  makeEntry(ui);
  assert.equal(replacementApproval(), false);
});

test('Discard approval cannot cover an unresolved write or a newly dirty owner', () => {
  const { context, entry } = draftFixture();
  const approval = captureEntryDiscardApproval(context);
  entry.state.getChild('saving').setValue(true);
  assert.equal(approval(), false);
  assert.equal(captureEntryDiscardApproval(context)(), false);
  entry.state.getChild('saving').setValue(false);
  entry.state.getChild('dirty').setValue(false);
  const clean = captureEntryDiscardApproval(context);
  assert.equal(clean(), true);
  entry.state.getChild('dirty').setValue(true);
  assert.equal(clean(), false);
});

function hostNavigationFixture({
  saveThenEdit = false,
  captureApproval = false,
  editOnClose = false,
} = {}) {
  const coordinator = new UiDirtyCloseCoordinator();
  const assigned = [];
  let listener;
  let open = false;
  let decisions = 0;
  let dirty = true;
  let allowed = true;
  let fail = false;
  let revision = 0;
  const location = {
    origin: 'https://manatos.test',
    href: 'https://manatos.test/bo/sys-users/record',
    assign(url) {
      if (fail) throw new Error('navigation failed');
      assigned.push(url);
    },
  };
  const surfaces = {
    open(name) {
      assert.equal(name, 'semantic.unsavedChanges');
      open = true;
      decisions++;
      return {
        isOpen: () => open,
        onEvent: (callback) => (listener = callback),
        setBusy() {},
        close() {
          open = false;
          if (editOnClose) ++revision;
          listener('disposing');
        },
      };
    },
  };
  const isDirty = () => dirty;
  const navigate = (url) =>
    coordinator.requestHostNavigation(url, location, isDirty, surfaces, () => ({
      canExit: () => allowed,
      ...(captureApproval
        ? {
            captureDiscardApproval: () => {
              const approved = revision;
              return () => revision === approved;
            },
          }
        : {}),
      ...(saveThenEdit
        ? {
            allowSaving: true,
            save: async () => {
              dirty = false;
              return true;
            },
            onSaveSettled: () => {
              dirty = true;
            },
          }
        : {}),
    }));
  const unload = () => {
    const event = {
      warned: false,
      returnValue: undefined,
      preventDefault() {
        this.warned = true;
      },
    };
    coordinator.protectUnload(event, isDirty);
    assert.equal(event.returnValue, event.warned ? '' : undefined);
    return event.warned;
  };
  return {
    assigned,
    navigate,
    edit: () => {
      ++revision;
    },
    unload,
    discard: () => listener('dirty-close-discard'),
    save: () => listener('dirty-close-save'),
    cancel: () => {
      open = false;
      listener('disposing');
    },
    clean: () => {
      dirty = false;
    },
    block: () => {
      allowed = false;
    },
    fail: () => {
      fail = true;
    },
    get decisions() {
      return decisions;
    },
  };
}

test('same-origin host navigation waits for semantic approval and suppresses only its ensuing native warning', () => {
  const f = hostNavigationFixture();
  f.navigate('/');
  assert.equal(f.decisions, 1);
  assert.deepEqual(f.assigned, []);
  f.cancel();
  assert.deepEqual(f.assigned, []);
  assert.equal(f.unload(), true);
  f.navigate('/');
  f.discard();
  assert.deepEqual(f.assigned, ['https://manatos.test/']);
  assert.equal(f.unload(), false);
  assert.equal(f.unload(), true, 'a later native unload must still warn');
});

test('browser-native departure and fragment navigation do not open ManatOS confirmations', () => {
  const f = hostNavigationFixture();
  f.navigate('https://outside.test/');
  assert.equal(f.decisions, 0);
  assert.equal(f.unload(), true);
  f.navigate('#section');
  assert.equal(f.decisions, 0);
  assert.equal(f.unload(), true, 'hash change must not leave an unload bypass behind');
  assert.deepEqual(f.assigned, [
    'https://outside.test/',
    'https://manatos.test/bo/sys-users/record#section',
  ]);
});

test('clean host navigation needs no confirmation and an unresolved write cannot exit internally', () => {
  const clean = hostNavigationFixture();
  clean.clean();
  clean.navigate('/');
  assert.equal(clean.decisions, 0);
  assert.equal(clean.unload(), false);
  assert.deepEqual(clean.assigned, ['https://manatos.test/']);
  const blocked = hostNavigationFixture();
  blocked.block();
  blocked.navigate('/');
  assert.equal(blocked.decisions, 0);
  assert.deepEqual(blocked.assigned, []);
  assert.equal(blocked.unload(), true);
});

test('a failed approved host navigation cannot suppress the next native unload', () => {
  const f = hostNavigationFixture();
  f.navigate('/');
  f.fail();
  assert.throws(f.discard, /navigation failed/);
  assert.equal(f.unload(), true);
});

test('successful Save cannot suppress the native unload warning for later changes', async () => {
  const f = hostNavigationFixture({ saveThenEdit: true });
  f.navigate('/');
  f.save();
  await tick();
  assert.deepEqual(f.assigned, ['https://manatos.test/']);
  assert.equal(f.unload(), true);
});

test('full-document Discard approval is revalidated at unload', () => {
  const unchanged = hostNavigationFixture({ captureApproval: true });
  unchanged.navigate('/');
  unchanged.discard();
  assert.equal(unchanged.unload(), false);
  const changed = hostNavigationFixture({ captureApproval: true });
  changed.navigate('/');
  changed.discard();
  changed.edit();
  assert.equal(changed.unload(), true);
});

test('Discard captures the draft before decision disposal, not after it', () => {
  const f = hostNavigationFixture({ captureApproval: true, editOnClose: true });
  f.navigate('/');
  f.discard();
  assert.equal(f.unload(), true);
});
