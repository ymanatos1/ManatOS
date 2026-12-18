/** Preservation: legacy/sys-principals editable input policy is not defeated
 * by the normal non-Person "name" self-fallback calculation. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';
import { deriveEntryFieldState } from '../../dist/components/entry/EntryEditState.js';
import { entryDirtyClosePresentation } from '../../dist/components/entry/EntryDirtyClosePresentation.js';
import { dirtyEntryInUiChain } from '../../dist/runtime/surface/entry-dirty-level.js';
const ID = '123e4567-e89b-42d3-a456-426614174000';
const tick = () => new Promise((resolve) => setImmediate(resolve));
function record(principalType = 'Person', update = true) {
  return {
    id: ID,
    name: principalType === 'Person' ? 'Root Person' : 'A Company',
    ...(principalType === 'Person' ? { firstName: 'Root', lastName: 'Person' } : {}),
    principalType,
    description: 'Original description',
    parentId: null,
    rootId: null,
    __surfaceCapabilities: { update },
  };
}
const port = (r) => ({
  async request(q) {
    if (q.kind === 'sysbo.entry') return r;
    if (q.kind === 'sysbo.expression-function') return { value: null };
    if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
    throw Error('Unexpected request: ' + q.kind);
  },
});
async function mount(r, platformId) {
  const root = new Ctx2UiRoot({
    clientKind: 'principal-audit',
    clientVersion: '1',
    runtimeMode: 'test',
  });
  if (platformId) root.selectPlatform({ id: platformId });
  const page = new Ctx2UiEntryPageRuntime(root, 'sys-principals', undefined, {
    invocation: { purpose: 'edit', recordId: ID },
    resourcePort: port(r),
  });
  for (let i = 0; i < 80 && page.content.level.state.entry.loading; i++) await tick();
  for (let i = 0; i < 80 && page.content.level.state.entry.calcsPending; i++) await tick();
  assert.equal(
    page.content.level.state.entry.loading,
    false,
    String(page.content.level.state.entry.error),
  );
  return {
    root,
    page,
    close: () => {
      page.dispose();
      root.dispose();
    },
  };
}
test('principal Person ordinary inputs remain editable while name and rootId calculations stay live', async () => {
  const r = record();
  const old = deriveEntryFieldState('sys-principals', r, r, 'edit', { read: true, update: true });
  assert.equal(old.fields.firstName.editable, true);
  const a = await mount(r);
  try {
    for (const field of ['firstName', 'lastName', 'principalType', 'parentId'])
      assert.equal(
        a.page.content.level.state.fields[field].editable,
        old.fields[field].editable,
        field,
      );
    const name = a.page.records.field('current', 'name');
    const oldName = name.getValue();
    await a.page.content.setField('firstName', 'New');
    await tick();
    assert.equal(a.page.records.field('current', 'firstName').getValue(), 'New');
    assert.equal(name.getValue(), 'New Person');
    assert.notEqual(name.getValue(), oldName);
    await a.page.content.setField('principalType', 'Company');
    await tick();
    await a.page.content.setField('firstName', 'Other');
    await tick();
    assert.equal(name.getValue(), 'New Person', 'Company self-fallback preserves existing name');
    await a.page.content.setField('principalType', 'Person');
    await tick();
    assert.equal(
      name.getValue(),
      'Other Person',
      'switching back to Person reactivates derived name',
    );
    assert.equal(a.page.content.level.state.entry.calcsPending, false);
  } finally {
    a.close();
  }
});
test('direct non-Person Principals edit without Person-only Fields', async () => {
  for (const principalType of ['Company', 'Group', 'System']) {
    const a = await mount(record(principalType));
    try {
      assert.equal(a.page.records.branch('current').getChild('firstName'), null, principalType);
      assert.equal(a.page.records.branch('current').getChild('lastName'), null, principalType);
      assert.equal(a.page.content.level.state.entry.error, null, principalType);
      assert.equal(a.page.content.level.state.fields.name.editable, true, principalType);
      assert.equal(a.page.content.level.state.fields.description.editable, true, principalType);
      await a.page.content.setField('name', `Changed ${principalType}`);
      await a.page.content.setField('description', 'Updated description');
      await tick();
      assert.equal(a.page.records.field('current', 'name').getValue(), `Changed ${principalType}`);
      assert.equal(
        a.page.records.field('current', 'description').getValue(),
        'Updated description',
      );
      assert.equal(a.page.content.level.state.entry.calcsPending, false);
      assert.equal(a.page.content.level.state.entry.error, null);
      assert.equal(a.page.records.field('original', 'name').getValue(), 'A Company');
    } finally {
      a.close();
    }
  }
});
test('R2 omitted optional active-branch Field evaluates as null without a physical placeholder', async () => {
  const partial = { ...record('Person') };
  delete partial.firstName;
  const a = await mount(partial);
  try {
    await a.page.content.setField('lastName', 'Changed');
    for (let i = 0; i < 10 && a.page.content.level.state.entry.calcsPending; i++) await tick();
    await tick();
    assert.equal(a.page.records.field('current', 'name').getValue(), 'Changed');
    assert.equal(a.page.records.branch('current').getChild('firstName'), null);
    assert.equal(Object.hasOwn(a.page.level.data.current, 'firstName'), false);
    assert.equal(a.page.level.state.fields.firstName.dirty, false);
    assert.equal(a.page.level.state.entry.error, null);
    assert.equal(a.page.level.state.entry.blocked, false);
  } finally {
    a.close();
  }
});

test('Panoptes Company role edits locally and its four enum icons are declared', async () => {
  const a = await mount({ ...record('Company'), companyRole: null }, 'panoptes');
  try {
    assert.deepEqual(
      a.root.enumItems('CompanyRole').map(({ value, icon }) => [value, icon]),
      [
        ['EndCustomer', 'person-check'],
        ['Contractor', 'briefcase'],
        ['GuardSupplier', 'shield-check'],
        ['GuardSupplierAffiliate', 'diagram-3'],
      ],
    );
    assert.equal(a.page.content.level.state.fields.companyRole.visible, true);
    assert.equal(a.page.content.level.state.fields.companyRole.editable, true);
    assert.equal(a.page.content.level.state.fields.parentId.editable, true);
    assert.equal(a.page.records.field('current', 'companyRole').getValue(), null);
    await a.page.content.setField('companyRole', 'Contractor');
    assert.equal(a.page.records.field('current', 'companyRole').getValue(), 'Contractor');
    assert.equal(a.page.records.field('original', 'companyRole').getValue(), null);
    const dirty = dirtyEntryInUiChain(a.root.context);
    assert.ok(dirty);
    const report = entryDirtyClosePresentation(dirty, 'EN', a.root).reviewChanges();
    for (const language of ['EN', 'EL']) {
      const localized = report.localized[language];
      assert.equal(localized.count, 1);
      const detail = localized.nodes[0].children[0].details[0];
      assert.equal(detail.key, 'companyRole');
      assert.equal(detail.to.icon, 'briefcase');
    }
    await a.page.content.setField('principalType', 'Group');
    await tick();
    assert.equal(a.page.content.level.state.fields.companyRole.visible, false);
    assert.equal(a.page.content.level.state.entry.error, null);
  } finally {
    a.close();
  }
});
test('principal source edit still blocked by explicit denied Update grant', async () => {
  const a = await mount(record('Person', false));
  try {
    assert.equal(a.page.content.level.state.fields.firstName.editable, false);
    await a.page.content.setField('firstName', 'New');
    assert.equal(a.page.records.field('current', 'firstName').getValue(), 'Root');
  } finally {
    a.close();
  }
});

test('R1 Principal completion normalizes both names through the same Field owner', async () => {
  const a = await mount(record('Person'), 'panoptes');
  try {
    const page = a.page;
    const first = page.records.field('current', 'firstName');
    const last = page.records.field('current', 'lastName');
    const full = page.records.field('current', 'name');
    let writes = 0;
    const off = first.subscribe('change', () => writes++, { includeDescendants: false });
    page.dispatchFieldInteraction('firstName', {
      type: 'control-input',
      control: 'text',
      value: 'spiros',
    });
    await tick();
    assert.equal(first.getValue(), 'spiros');
    assert.equal(full.getValue(), 'spiros Person');
    page.dispatchFieldInteraction('firstName', { type: 'control-complete' });
    await tick();
    assert.equal(first.getValue(), 'Spiros');
    assert.equal(full.getValue(), 'Spiros Person');
    page.dispatchFieldInteraction('firstName', { type: 'focusout' });
    assert.equal(writes, 2, 'one raw edit and one normalized edit, no duplicate');
    page.dispatchFieldInteraction('lastName', {
      type: 'control-input',
      completed: true,
      control: 'text',
      value: 'manatos',
    });
    await tick();
    assert.equal(last.getValue(), 'Manatos');
    assert.equal(full.getValue(), 'Spiros Manatos');
    assert.equal(page.records.field('original', 'firstName').getValue(), 'Root');
    assert.equal(page.records.field('original', 'lastName').getValue(), 'Person');
    assert.equal(page.level.state.entry.calcsPending, false);
    assert.equal(page.level.state.entry.error, null);
    off();
  } finally {
    a.close();
  }
});

test('R2 an omitted Principal parent is a null calculation input without materializing parentId', async () => {
  const partial = { ...record('Person') };
  delete partial.parentId;
  delete partial.rootId;
  const a = await mount(partial);
  try {
    assert.equal(a.page.level.data.current.rootId, null);
    assert.equal(a.page.level.data.original.rootId, null);
    assert.equal(Object.hasOwn(a.page.level.data.current, 'parentId'), false);
    assert.equal(Object.hasOwn(a.page.level.data.original, 'parentId'), false);
    assert.equal(a.page.level.state.fields.parentId.dirty, false);
    await a.page.content.setField('lastName', 'Changed');
    await tick();
    assert.equal(a.page.level.data.current.name, 'Root Changed');
    assert.equal(a.page.level.data.current.rootId, null);
    assert.equal(a.page.level.state.entry.error, null);
    assert.equal(a.page.level.state.entry.blocked, false);
  } finally {
    a.close();
  }
});

test('R3 Principal Create and Update restore a sparse committed projection on pages and popups', async () => {
  for (const host of ['page', 'popup']) {
    const root = new Ctx2UiRoot({
      clientKind: 'principal-save',
      clientVersion: '1',
      runtimeMode: 'test',
    });
    root.selectPlatform({ id: 'panoptes' });
    let page;
    let saved;
    const submissions = [];
    const grants = { read: true, update: true };
    let reads = 0;
    try {
      page = new Ctx2UiEntryPageRuntime(root, 'sys-principals', undefined, {
        host,
        invocation: { recordId: 'new' },
        enableCreate: true,
        enableUpdate: true,
        resourcePort: {
          async request(q) {
            if (q.kind === 'sysbo.entry-draft')
              return {
                name: null,
                firstName: null,
                lastName: null,
                parentId: null,
                rootId: null,
                userId: null,
                description: null,
                principalType: 'Person',
                enabled: true,
                platformId: 'panoptes',
                __surfaceCapabilities: { create: true },
              };
            if (q.kind === 'sysbo.entry-save') {
              submissions.push(q.payload);
              assert.equal(Object.hasOwn(q.payload.record, 'parentId'), false);
              assert.equal(Object.hasOwn(q.payload.record, 'rootId'), false);
              const record = { ...saved, ...q.payload.record };
              saved = {
                ...record,
                id: ID,
                name: [record.firstName, record.lastName].filter(Boolean).join(' '),
                platformId: 'panoptes',
                __recordRevision: `saved-${submissions.length}`,
                __surfaceCapabilities: grants,
              };
              // The actual API is allowed to omit untouched nullable Fields.
              // In particular, it need not return the draft's null parentId.
              return saved;
            }
            if (q.kind === 'sysbo.entry') {
              reads++;
              assert.equal(q.recordId, ID);
              return saved;
            }
            if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
            throw Error('Unexpected request: ' + q.kind);
          },
        },
      });
      for (let i = 0; i < 80 && page.level.state.entry.loading; i++) await tick();
      assert.equal(page.level.state.entry.error, null, host);
      for (const [field, value] of [
        ['firstName', 'spiros'],
        ['lastName', 'manatos'],
      ]) {
        page.dispatchFieldInteraction(field, { type: 'control-input', control: 'text', value });
        page.dispatchFieldInteraction(field, { type: 'control-complete' });
      }
      for (let i = 0; i < 80 && page.level.state.entry.calcsPending; i++) await tick();
      assert.equal(page.level.data.current.name, 'Spiros Manatos', host);
      assert.equal(page.level.state.entry.saveReady, true, host);
      const first = page.records.field('current', 'firstName');
      assert.ok(await page.content.create(), String(page.level.state.entry.error));
      assert.equal(submissions.length, 1);
      assert.equal(submissions[0].recordId, null);
      assert.equal(page.level.data.current.id, ID);
      assert.equal(page.level.data.current.name, 'Spiros Manatos');
      assert.equal(page.level.data.current.rootId, null);
      assert.equal(Object.hasOwn(page.level.data.current, 'parentId'), false);
      assert.equal(page.level.state.fields.parentId.dirty, false);
      assert.equal(page.level.state.entry.mode, 'edit');
      assert.equal(page.level.state.entry.dirty, false);
      assert.equal(page.level.state.entry.saveRecoveryAction, null);
      assert.equal(page.level.state.entry.error, null);
      assert.strictEqual(page.records.field('current', 'firstName'), first);
      assert.deepEqual(page.level.data.current, page.level.data.original);
      assert.equal(await page.content.save(), null);
      page.dispatchFieldInteraction('lastName', {
        type: 'control-input',
        control: 'text',
        value: 'changed',
        completed: true,
      });
      for (let i = 0; i < 80 && page.level.state.entry.calcsPending; i++) await tick();
      assert.equal(page.level.data.current.name, 'Spiros Changed');
      assert.ok(await page.content.save(), String(page.level.state.entry.error));
      assert.equal(submissions.length, 2);
      assert.equal(submissions[1].recordId, ID);
      assert.equal(submissions[1].revision, 'saved-1');
      assert.deepEqual(
        { ...submissions[1].record },
        { name: 'Spiros Changed', lastName: 'Changed' },
      );
      assert.equal(page.level.state.entry.dirty, false);
      assert.equal(page.level.state.entry.error, null);
      assert.equal(page.level.data.current.rootId, null);
      await page.content.load();
      assert.equal(reads, 1);
      assert.equal(page.level.data.current.name, 'Spiros Changed');
      assert.equal(page.level.data.current.rootId, null);
      assert.equal(page.level.state.entry.error, null);
      assert.deepEqual(page.level.data.current, page.level.data.original);
      assert.equal(submissions.length, 2);
    } finally {
      page?.dispose();
      root.dispose();
    }
  }
});

test('R3 a failed committed Principal refresh reports its cause and recovers without resubmitting', async () => {
  const root = new Ctx2UiRoot({
    clientKind: 'principal-recovery',
    clientVersion: '1',
    runtimeMode: 'test',
  });
  const parentId = '223e4567-e89b-42d3-a456-426614174000';
  root.selectPlatform({ id: 'panoptes' });
  let page;
  let writes = 0;
  let reads = 0;
  let resolverAvailable = true;
  let current = {
    ...record(),
    parentId,
    rootId: parentId,
    enabled: true,
    platformId: 'panoptes',
    __recordRevision: 'initial',
    __surfaceCapabilities: { read: true, update: true },
    references: {
      'sys-principals': [
        { id: parentId, name: 'Parent', principalType: 'Company', platformId: 'panoptes' },
      ],
    },
  };
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-principals', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      enableUpdate: true,
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.entry') {
            reads++;
            assert.equal(q.recordId, ID);
            return current;
          }
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          if (q.kind === 'sysbo.expression-function') {
            if (!resolverAvailable) throw Error('Hierarchy lookup unavailable');
            return { value: parentId };
          }
          if (q.kind === 'sysbo.entry-save') {
            writes++;
            current = { ...current, ...q.payload.record, __recordRevision: `saved-${writes}` };
            resolverAvailable = false;
            return current;
          }
          throw Error('Unexpected request: ' + q.kind);
        },
      },
    });
    for (let i = 0; i < 80 && page.level.state.entry.loading; i++) await tick();
    assert.equal(page.level.state.entry.error, null);
    await page.content.setField('description', 'Committed description');
    assert.equal(page.level.state.entry.saveReady, true);
    assert.equal(await page.content.save(), null);
    assert.equal(writes, 1);
    assert.equal(page.level.state.entry.saveRecoveryAction, 'refresh');
    assert.equal(page.level.data.current, null);
    assert.equal(page.level.state.entry.dirty, false);
    assert.match(page.level.state.entry.error, /Hierarchy lookup unavailable/);
    assert.equal(await page.content.save(), null);
    assert.equal(await page.content.resumeSave(), null);
    assert.equal(reads, 2);
    assert.equal(page.level.state.entry.saveRecoveryAction, 'refresh');
    assert.match(page.level.state.entry.error, /Hierarchy lookup unavailable/);
    assert.equal(writes, 1);
    resolverAvailable = true;
    assert.equal((await page.content.resumeSave()).id, ID);
    assert.equal(reads, 3);
    assert.equal(writes, 1);
    assert.equal(page.level.state.entry.saveRecoveryAction, null);
    assert.equal(page.level.state.entry.error, null);
    assert.equal(page.level.data.current.description, 'Committed description');
    assert.equal(page.level.data.current.rootId, parentId);
    assert.equal(page.level.state.entry.dirty, false);
    assert.deepEqual(page.level.data.current, page.level.data.original);
  } finally {
    page?.dispose();
    root.dispose();
  }
});
