import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MANATOS_COMPANY,
  resolvePlatform,
  createRuntimeUserContext,
  createRuntimeUserPermissions,
} from '@manatos/shared/modern';
import { Ctx2UiPopupRuntime } from '../../dist/popups/ctx2-popup-runtime.js';
import { CHANGE_REPORT_POPUP } from '../../dist/components/common/change-report/popup-definition.js';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';
import { pendingPictureDescriptor } from '../../dist/components/picture/PictureEditor.js';
import { UiSurfaceResourceFailure } from '../../dist/runtime/surface/resource-port.js';
import { entryDirtyClosePresentation } from '../../dist/components/entry/EntryDirtyClosePresentation.js';
import { entryChangeReportForLevel } from '../../dist/components/common/change-report/change-report.js';
const ID = '123e4567-e89b-42d3-a456-426614174000';
const EMAIL = '223e4567-e89b-42d3-a456-426614174000';
const tick = () => new Promise((resolve) => setImmediate(resolve));
const collection = (rows) => ({
  rows,
  total: rows.length,
  complete: true,
  writeAllowed: true,
  references: {},
  error: null,
});
async function fixture(
  operation,
  {
    incomplete = false,
    reject = false,
    creating = false,
    children,
    savedChildren,
    savedCollections,
    confirm = false,
    capability = { writeAllowed: true },
    refreshProjection = (value) => value,
    relatedProjection = () => collection([]),
    prepareRoot,
  } = {},
) {
  const root = new Ctx2UiRoot({
    clientKind: 'related-saving',
    clientVersion: '1',
    runtimeMode: 'test',
  });
  const calls = [];
  const record = {
    id: ID,
    name: 'A Company',
    principalType: 'Company',
    parentId: null,
    rootId: null,
    enabled: true,
    __recordRevision: 'loaded',
    __surfaceCapabilities: { read: true, update: true },
  };
  let page;
  try {
    prepareRoot?.(root);
    if (children) {
      const entity = root.context.getNode('ctx.runtime.entities.sysPrincipals');
      const policy = { kind: 'children', remove: 'unlink' };
      entity
        .getChild('metadata')
        .getChild('relationships')
        .getChild('parent')
        .getChild('policies')
        .addChild('collectionWrite', policy)
        .populate(policy, false);
      const field = { key: 'testPictures', label: 'Pictures', type: 'pictures', order: 999 };
      entity
        .getChild('metadata')
        .getChild('fieldDefinition')
        .addChild('testPictures', field)
        .populate(field, false);
      const declaration = {
        label: 'Children',
        entityKey: 'sys-principals',
        source: {
          kind: 'entity-query',
          relationshipKey: 'parent',
          filterField: 'parentId',
          currentField: 'id',
        },
      };
      entity
        .getChild('ui-metadata')
        .getChild('record')
        .getChild('relatedCollections')
        .addChild('testChildren', declaration)
        .populate(declaration, false);
    }
    page = new Ctx2UiEntryPageRuntime(root, 'sys-principals', undefined, {
      invocation: { purpose: creating ? 'create' : 'edit', recordId: creating ? 'new' : ID },
      enableUpdate: true,
      enableCreate: true,
      resourcePort: {
        async request(q) {
          calls.push(q);
          if (q.kind === 'sysbo.entry')
            return refreshProjection({
              ...record,
              relatedCollections: {
                emailAddresses: incomplete
                  ? { rows: [], total: 1, complete: false }
                  : { ...collection([{ id: EMAIL, address: 'old@example.test' }]), ...capability },
                ...(children ? { testChildren: collection(children) } : {}),
              },
            });
          if (q.kind === 'sysbo.entry-draft') {
            const draft = { ...record };
            delete draft.id;
            delete draft.__recordRevision;
            return {
              ...draft,
              relatedCollections: { emailAddresses: { ...collection([]), ...capability } },
              __surfaceCapabilities: { create: true },
            };
          }
          if (q.kind === 'sysbo.expression-function') return { value: null };
          if (q.kind === 'sysbo.related') return relatedProjection(q);
          if (q.kind === 'sysbo.entry-save') {
            if (reject) throw new UiSurfaceResourceFailure(422, 'Invalid collection.');
            if (confirm && q.payload.deletionConfirmation !== 'a'.repeat(64))
              throw new UiSurfaceResourceFailure(
                409,
                'Confirmation required.',
                'RECORD_SAVE_DELETE_CONFIRMATION_REQUIRED',
                'rejected',
                {
                  token: 'a'.repeat(64),
                  impacts: [
                    {
                      objectKey: 'sys-principals',
                      relationship: 'parent',
                      action: 'unlink',
                      count: 1,
                    },
                  ],
                },
              );
            return {
              ...record,
              __recordRevision: 'saved',
              relatedCollections: {
                emailAddresses: collection([{ id: EMAIL, address: 'new@example.test' }]),
                ...savedCollections,
                ...(children ? { testChildren: collection(savedChildren) } : {}),
              },
            };
          }
          throw new Error('Unexpected request: ' + q.kind);
        },
      },
    });
    for (
      let i = 0;
      i < 80 && (page.level.state.entry.loading || page.level.state.entry.calcsPending);
      i++
    )
      await tick();
    assert.equal(page.level.state.entry.loading, false, String(page.level.state.entry.error));
    await operation(page, calls, root);
  } finally {
    page?.dispose();
    root.dispose();
  }
}

test('canonical collection-only draft is dirty, submits once, and adopts authoritative rows', async () => {
  await fixture(async (page, calls) => {
    assert.equal(page.setRelatedCollectionRows('licenses', []), false);
    assert.equal(page.setRelatedCollectionRows('emailAddresses', [{ id: EMAIL }]), true);
    assert.equal(page.level.state.entry.dirty, false, 'unchanged identity is omitted');
    assert.equal(
      page.setRelatedCollectionRows('emailAddresses', [{ address: 'new@example.test' }]),
      true,
    );
    assert.equal(page.level.state.entry.dirty, true);
    assert.equal(page.level.state.entry.saveReady, true, JSON.stringify(page.level.state.entry));
    const report = entryDirtyClosePresentation(
      page.level,
      'EN',
      page.runtimeCatalogue,
    ).reviewChanges();
    assert.equal(report.count, 1);
    assert.equal(report.nodes[0].children[0].children[0].id, 'collection:emailAddresses');
    assert.equal(report.nodes[0].children[0].children[0].status, '1 → 1');
    assert.deepEqual(entryChangeReportForLevel(page.level, 'EN', page.runtimeCatalogue), report);
    assert.doesNotMatch(JSON.stringify(report), /(?:old|new)@example\.test/);
    const saved = await page.save();
    assert.equal(saved.id, ID);
    const payload = calls.find((q) => q.kind === 'sysbo.entry-save').payload;
    assert.deepEqual({ ...payload.record }, {});
    assert.deepEqual(payload.relatedCollections, {
      emailAddresses: { rows: [{ address: 'new@example.test' }] },
    });
    assert.equal(page.level.data.relatedCollections.emailAddresses.pendingRows, undefined);
    assert.equal(
      page.level.data.relatedCollections.emailAddresses.rows[0].address,
      'new@example.test',
    );
    assert.equal(page.level.state.entry.dirty, false);
    assert.equal(entryChangeReportForLevel(page.level, 'EN', page.runtimeCatalogue), null);
    assert.equal(Object.hasOwn(page.level.data.current, 'relatedCollections'), false);
  });
});

test('incomplete related projection cannot be replaced; rejected Save preserves the staged draft', async () => {
  await fixture(
    async (page) => {
      assert.equal(page.setRelatedCollectionRows('emailAddresses', []), false);
    },
    { incomplete: true },
  );
  await fixture(
    async (page) => {
      assert.equal(page.setRelatedCollectionRows('emailAddresses', []), true);
      assert.equal(await page.save(), null);
      assert.deepEqual(page.level.data.relatedCollections.emailAddresses.pendingRows, []);
      assert.equal(page.level.state.entry.dirty, true);
      assert.equal(page.setRelatedCollectionRows('emailAddresses', null), true);
      assert.equal(page.level.state.entry.dirty, false);
    },
    { reject: true },
  );
});

test('new Entry can stage declared collection values without reading a nonexistent record', async () => {
  await fixture(
    async (page, calls) => {
      assert.equal(
        page.setRelatedCollectionRows('emailAddresses', [{ address: 'new@example.test' }]),
        true,
      );
      assert.equal(page.level.state.entry.dirty, true);
      assert.equal(page.level.state.entry.saveReady, true, JSON.stringify(page.level.state.entry));
      const saved = await page.save();
      assert.equal(saved.id, ID);
      const payload = calls.find((q) => q.kind === 'sysbo.entry-save').payload;
      assert.equal(payload.recordId, null);
      assert.deepEqual(payload.relatedCollections, {
        emailAddresses: { rows: [{ address: 'new@example.test' }] },
      });
    },
    { creating: true },
  );
});

const CHILD = '323e4567-e89b-42d3-a456-426614174000';
const OTHER_CHILD = '423e4567-e89b-42d3-a456-426614174000';
const photo = { contentType: 'image/png', size: 12, revision: 'stored-photo' };
const first = { ...photo, id: '523e4567-e89b-42d3-a456-426614174000', revision: 'stored-first' };
const second = { ...photo, id: '623e4567-e89b-42d3-a456-426614174000', revision: 'stored-second' };
const child = { id: CHILD, name: 'Child', photo, testPictures: [first, second] };
const other = { ...child, id: OTHER_CHILD, name: 'Other' };

test('A4b.2 unchanged child picture descriptors never become upload intents during another change', async () => {
  const saved = { ...child, name: 'Changed' };
  await fixture(
    async (page, calls) => {
      assert.equal(
        page.setRelatedCollectionRows('testChildren', [structuredClone(child), other]),
        true,
      );
      assert.equal(page.level.state.entry.dirty, false);
      assert.equal(page.setRelatedCollectionRows('testChildren', [saved]), true);
      assert.equal(page.level.state.entry.saveReady, true);
      assert.equal((await page.save())?.id, ID);
      const payload = calls.find((q) => q.kind === 'sysbo.entry-save').payload;
      assert.deepEqual(payload.relatedCollections.testChildren.rows, [
        { id: CHILD, name: 'Changed' },
      ]);
      assert.deepEqual(page.level.data.relatedCollections.testChildren.rows, [saved]);
      assert.equal(page.level.state.entry.dirty, false);
      assert.equal(page.setRelatedCollectionRows('testChildren', [saved]), true);
      assert.equal(page.level.state.entry.dirty, false);
    },
    { children: [child, other], savedChildren: [saved] },
  );
});

test('A4b.2 changed child pictures serialize only actual changes and adopt authoritative descriptors', async () => {
  const dataBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
  const prepared = {
    contentType: 'image/png',
    size: Buffer.byteLength(dataBase64, 'base64'),
    dataBase64,
  };
  const pending = pendingPictureDescriptor(prepared, 'pending:child');
  const saved = {
    ...child,
    photo: { ...photo, size: prepared.size, revision: 'saved-photo' },
    testPictures: [second, first],
  };
  await fixture(
    async (page, calls) => {
      page.content.pictureResources.add(pending, prepared);
      assert.equal(
        page.setRelatedCollectionRows('testChildren', [
          { id: CHILD, photo: pending, testPictures: [second, first] },
        ]),
        true,
      );
      assert.equal((await page.save())?.id, ID);
      const payload = calls.find((q) => q.kind === 'sysbo.entry-save').payload;
      assert.deepEqual(payload.relatedCollections.testChildren.rows, [
        {
          id: CHILD,
          photo: { contentType: 'image/png', dataBase64 },
          testPictures: [{ id: second.id }, { id: first.id }],
        },
      ]);
      assert.deepEqual(page.level.data.relatedCollections.testChildren.rows, [saved]);
      assert.equal(page.content.pictureResources.ids().length, 0);
    },
    { children: [child], savedChildren: [saved] },
  );
});

test('A4b.2 explicit child picture clearing survives serialization; rejected Save retains the draft', async () => {
  const intended = { id: CHILD, photo: null, testPictures: [] };
  await fixture(
    async (page, calls) => {
      assert.equal(page.setRelatedCollectionRows('testChildren', [intended]), true);
      assert.equal(await page.save(), null);
      const payload = calls.find((q) => q.kind === 'sysbo.entry-save').payload;
      assert.deepEqual(payload.relatedCollections.testChildren.rows, [intended]);
      assert.deepEqual(page.level.data.relatedCollections.testChildren.pendingRows, [intended]);
      assert.deepEqual(page.level.data.relatedCollections.testChildren.rows, [child]);
    },
    { children: [child], savedChildren: [], reject: true },
  );
});

test('A5b deletion confirmation is explicit and cancellation retains the unchanged draft', async () => {
  await fixture(
    async (page, calls) => {
      page.setRelatedCollectionRows('emailAddresses', [{ address: 'new@example.test' }]);
      assert.equal(await page.save(), null);
      assert.equal(page.level.state.entry.saveRecoveryAction, 'confirm');
      assert.equal(await page.save(), null);
      page.cancelSaveConfirmation();
      assert.equal(page.level.state.entry.saveReady, true);
      assert.equal(
        page.level.data.relatedCollections.emailAddresses.pendingRows[0].address,
        'new@example.test',
      );
      assert.equal(await page.save(), null);
      assert.equal((await page.resumeSave()).id, ID);
      const submissions = calls.filter((q) => q.kind === 'sysbo.entry-save').map((q) => q.payload);
      assert.equal(submissions.length, 3);
      assert.notEqual(submissions[0].submissionId, submissions[1].submissionId);
      assert.deepEqual(submissions[2], { ...submissions[1], deletionConfirmation: 'a'.repeat(64) });
      assert.equal(page.level.state.entry.dirty, false);
    },
    { confirm: true },
  );
});

test('collection editor occurrences discover missing authorized resources in both platform catalogues', async () => {
  for (const platform of ['protocrm', 'panoptes']) {
    const root = new Ctx2UiRoot({
      clientKind: 'related-editor-resource',
      clientVersion: '1',
      runtimeMode: 'test',
    });
    let page;
    const related = [];
    try {
      root.selectPlatform(resolvePlatform(MANATOS_COMPANY, platform));
      page = new Ctx2UiEntryPageRuntime(root, 'sys-principals', undefined, {
        invocation: { purpose: 'view', recordId: ID },
        resourcePort: {
          async request(q) {
            if (q.kind === 'sysbo.entry')
              return {
                id: ID,
                name: 'Company',
                principalType: 'Company',
                enabled: true,
                relatedCollections: {
                  emailAddresses: collection([{ id: EMAIL, address: 'old@example.test' }]),
                },
              };
            if (q.kind === 'sysbo.related') {
              related.push(q.collectionKey);
              return collection([]);
            }
            if (q.kind === 'sysbo.expression-function') return { value: null };
            throw new Error('Unexpected request: ' + q.kind);
          },
        },
      });
      for (let i = 0; i < 80; i++) {
        const data = page.level.data.relatedCollections ?? {};
        if (
          ['emailAddresses', 'telephoneNumbers', 'addresses'].every(
            (key) => data[key]?.complete && !data[key]?.loading,
          )
        )
          break;
        await tick();
      }
      assert.deepEqual(related.filter((key) => key !== 'licenses').sort(), [
        'addresses',
        'telephoneNumbers',
      ]);
      const resources = page.level.data.relatedCollections;
      assert.equal(resources.emailAddresses.rows[0].address, 'old@example.test');
      assert.equal(resources.telephoneNumbers.complete, true);
      assert.equal(resources.addresses.complete, true);
      assert.equal(
        page.setRelatedCollectionRows('emailAddresses', []),
        false,
        'read-only discovery is not write authority',
      );
    } finally {
      page?.dispose();
      root.dispose();
    }
  }
});

test('Owner-mediated collection staging requires explicit API admission in create and edit', async () => {
  for (const creating of [false, true]) {
    for (const writeAllowed of [false, undefined]) {
      await fixture(
        async (page, calls) => {
          assert.equal(page.level.data.relatedCollections.emailAddresses.complete, true);
          assert.equal(
            page.setRelatedCollectionRows('emailAddresses', [{ address: 'denied@example.test' }]),
            false,
          );
          assert.equal(page.level.data.relatedCollections.emailAddresses.pendingRows, undefined);
          assert.equal(page.level.state.entry.dirty, false);
          assert.equal(
            calls.some((q) => q.kind === 'sysbo.entry-save'),
            false,
          );
        },
        { creating, capability: { writeAllowed } },
      );
    }
  }
});

test('Owner-mediated collection revocation retains the accepted draft and prevents Save', async () => {
  for (const creating of [false, true]) {
    const capability = { writeAllowed: true };
    await fixture(
      async (page, calls) => {
        const intended = [{ address: 'pending@example.test' }];
        assert.equal(page.setRelatedCollectionRows('emailAddresses', intended), true);
        capability.writeAllowed = false;
        page.content.invalidateRecords();
        for (let i = 0; i < 80 && !page.level.state.entry.recoveryFailed; i++) await tick();
        assert.equal(page.level.state.entry.recoveryFailed, true);
        assert.equal(page.level.data.relatedCollections.emailAddresses.writeAllowed, false);
        assert.deepEqual(page.level.data.relatedCollections.emailAddresses.pendingRows, intended);
        assert.equal(page.level.state.entry.saveReady, false);
        assert.equal(await page.save(), null);
        assert.equal(
          calls.some((q) => q.kind === 'sysbo.entry-save'),
          false,
        );
      },
      { creating, capability },
    );
  }
});

test('C12 staged collections use fresh authorized rows, not blocked draft evidence', async () => {
  const capability = { writeAllowed: true };
  let authorized = null;
  await fixture(
    async (page, calls) => {
      const { uiEntryTabs } = await import('../../dist/components/entry/EntryMetadata.js');
      const tabs = uiEntryTabs('sys-principals', 'EN', {
        runtime: page.runtimeCatalogue,
        mode: page.level.state.entry.mode,
        permissions: page.level.state.entry.permissions,
        record: page.level.data.current,
        viewKey: page.level.state.entry.uiViewKey,
        expressionContext: page.presentationExpressionContext,
      });
      const email = tabs
        .find((tab) => tab.id === 'contact')
        .layout.find((item) => item.component?.options?.sourceKey === 'emailAddresses');
      page.selectTab('contact');
      const intended = [{ address: 'pending@example.test' }];
      assert.equal(page.setRelatedCollectionRows('emailAddresses', intended), true);
      const baseline = structuredClone(page.level.data.relatedCollections.emailAddresses.rows);
      capability.writeAllowed = false;
      authorized = [{ id: EMAIL, address: 'visible@example.test' }];
      page.content.invalidateRecords();
      for (let i = 0; i < 80 && !page.level.state.entry.recoveryFailed; i++) await tick();
      let data = page.level.data.relatedCollections.emailAddresses;
      assert.deepEqual(data.draftBaselineRows, baseline);
      assert.deepEqual(data.pendingRows, intended);
      assert.deepEqual(data.rows, authorized);
      let model = page.collectionEditorPresentation(email, 'EN');
      assert.deepEqual(
        model.rows.map((row) => row.text),
        ['visible@example.test'],
      );
      assert.equal(model.canAdd, false);
      assert.doesNotMatch(JSON.stringify(model), /pending@example|old@example/);
      // Further revocation must still refresh a retained, already blocked draft.
      authorized = [];
      page.content.invalidateRecords();
      for (let i = 0; i < 80 && page.level.data.relatedCollections.emailAddresses.rows.length; i++)
        await tick();
      data = page.level.data.relatedCollections.emailAddresses;
      model = page.collectionEditorPresentation(email, 'EN');
      assert.deepEqual(data.rows, []);
      assert.deepEqual(data.draftBaselineRows, baseline);
      assert.deepEqual(data.pendingRows, intended);
      assert.deepEqual(model.rows, []);
      assert.equal(page.level.state.entry.recoveryFailed, true);
      assert.equal(await page.save(), null);
      assert.equal(
        calls.some((q) => q.kind === 'sysbo.entry-save'),
        false,
      );
    },
    {
      capability,
      refreshProjection: (record) =>
        authorized === null
          ? record
          : {
              ...record,
              relatedCollections: {
                ...record.relatedCollections,
                emailAddresses: {
                  ...collection(authorized),
                  writeAllowed: capability.writeAllowed,
                },
              },
            },
    },
  );
});

test('C12 unfinished item remains cancellable but its retained Fields are not presented', async () => {
  const capability = { writeAllowed: true };
  let unavailable = false;
  await fixture(
    async (page, calls) => {
      const { uiEntryTabs } = await import('../../dist/components/entry/EntryMetadata.js');
      const tabs = uiEntryTabs('sys-principals', 'EN', {
        runtime: page.runtimeCatalogue,
        mode: page.level.state.entry.mode,
        permissions: page.level.state.entry.permissions,
        record: page.level.data.current,
        viewKey: page.level.state.entry.uiViewKey,
        expressionContext: page.presentationExpressionContext,
      });
      const email = tabs
        .find((tab) => tab.id === 'contact')
        .layout.find((item) => item.component?.options?.sourceKey === 'emailAddresses');
      page.selectTab('contact');
      assert.equal(
        page.performCollectionEditorAction(email.layoutId, 'emailAddresses', {
          kind: 'edit',
          itemKey: page.content.collectionItemMembers('emailAddresses')[0].key,
        }),
        true,
      );
      assert.equal(page.content.setCollectionItemField('address', 'local@example.test'), true);
      unavailable = true;
      page.content.invalidateRecords();
      for (let i = 0; i < 80 && page.level.data.relatedCollections.emailAddresses.rows.length; i++)
        await tick();
      const model = page.collectionEditorPresentation(email, 'EN');
      assert.deepEqual(model.rows, []);
      assert.deepEqual(model.draft.fields, []);
      assert.equal(model.draft.canAccept, false);
      assert.doesNotMatch(JSON.stringify(model), /old@example|local@example/);
      assert.equal(page.level.data.collectionItemDraft.current.address, 'local@example.test');
      assert.equal(page.level.state.entry.saveReady, false);
      assert.equal(await page.save(), null);
      assert.equal(
        calls.some((q) => q.kind === 'sysbo.entry-save'),
        false,
      );
      assert.equal(
        page.performCollectionEditorAction(email.layoutId, 'emailAddresses', { kind: 'cancel' }),
        true,
      );
      assert.equal(page.level.data.collectionItemDraft, undefined);
      assert.equal(page.level.data.relatedCollections.emailAddresses.draftBaselineRows, undefined);
    },
    {
      capability,
      refreshProjection: (record) => {
        if (unavailable) throw new UiSurfaceResourceFailure(503, 'Unavailable');
        return record;
      },
    },
  );
});

test('C12 explicit conflict reload replaces an unfinished item even if its editor is unavailable', async () => {
  for (const creating of [false, true]) {
    const capability = { writeAllowed: true };
    await fixture(
      async (page, calls) => {
        assert.equal(page.content.beginCollectionItem('emailAddresses'), true);
        assert.equal(page.content.setCollectionItemField('address', 'local@example.test'), true);
        capability.writeAllowed = false;
        page.content.invalidateRecords();
        for (let i = 0; i < 80 && !page.level.state.entry.recoveryFailed; i++) await tick();
        assert.equal(page.level.state.entry.saveRecoveryAction, 'reload');
        assert.ok(page.level.data.collectionItemDraft);
        capability.writeAllowed = true;
        await page.content.resumeSave();
        assert.equal(page.level.data.collectionItemDraft, undefined);
        assert.equal(page.level.state.entry.recoveryFailed, false);
        assert.equal(page.level.state.entry.dirty, false);
        assert.equal(
          page.level.data.relatedCollections.emailAddresses.draftBaselineRows,
          undefined,
        );
        assert.equal(
          calls.some((q) => q.kind === 'sysbo.entry-save'),
          false,
        );
      },
      { creating, capability },
    );
  }
});

test('C12 unchanged authorized membership preserves an editable staged collection', async () => {
  await fixture(async (page, calls) => {
    const intended = [{ address: 'pending@example.test' }];
    assert.equal(page.setRelatedCollectionRows('emailAddresses', intended), true);
    page.content.invalidateRecords();
    for (
      let i = 0;
      i < 80 &&
      (calls.filter((q) => q.kind === 'sysbo.entry').length < 2 || page.level.state.entry.loading);
      i++
    )
      await tick();
    const data = page.level.data.relatedCollections.emailAddresses;
    assert.equal(data.writeAllowed, true);
    assert.deepEqual(data.pendingRows, intended);
    assert.equal(data.draftBaselineRows, undefined);
    assert.equal(page.level.state.entry.saveReady, true);
  });
});

test('inline item draft uses typed CTX2 Fields, blocks Save, and stages only on Accept', async () => {
  await fixture(async (page, calls) => {
    const owner = page.content;
    const original = owner.collectionItemMembers('emailAddresses');
    assert.equal(original.length, 1);
    assert.equal(owner.beginCollectionItem('emailAddresses', original[0].key), true);
    assert.equal(page.level.state.entry.dirty, false);
    assert.equal(page.level.state.entry.saveReady, false);
    assert.equal(entryChangeReportForLevel(page.level, 'EN', page.runtimeCatalogue), null);
    await owner.load();
    assert.equal(page.level.data.collectionItemDraft.original.address, 'old@example.test');
    assert.equal(owner.beginCollectionItem('emailAddresses'), false);
    const draftNode = page.surface.nodes.data.getChild('collectionItemDraft');
    const field = draftNode.getChild('current').getChild('address');
    assert.equal(field.getKind(), 'field');
    assert.equal(field.getType(), 'email');
    assert.equal(owner.setCollectionItemField('address', ' NEW@EXAMPLE.TEST '), true);
    assert.equal(draftNode.getChild('current').getChild('address'), field);
    assert.equal(page.level.data.collectionItemDraft.original.address, 'old@example.test');
    assert.equal(page.level.data.collectionItemDraft.current.address, ' NEW@EXAMPLE.TEST ');
    assert.equal(page.level.state.entry.dirty, true);
    const review = entryChangeReportForLevel(page.level, 'EN', page.runtimeCatalogue);
    assert.equal(review.count, 1);
    assert.match(JSON.stringify(review), /Unfinished item edit/);
    assert.doesNotMatch(JSON.stringify(review), /old@example\.test/);
    assert.equal(owner.setCollectionItemField('address', 'old@example.test'), true);
    assert.equal(page.level.state.entry.dirty, false);
    assert.equal(page.level.state.entry.saveReady, false);
    assert.equal(entryChangeReportForLevel(page.level, 'EN', page.runtimeCatalogue), null);
    assert.equal(owner.setCollectionItemField('address', ' NEW@EXAMPLE.TEST '), true);
    assert.equal(await page.save(), null);
    assert.equal(
      calls.some((q) => q.kind === 'sysbo.entry-save'),
      false,
    );
    assert.equal(page.level.data.relatedCollections.emailAddresses.pendingRows, undefined);
    assert.equal(owner.acceptCollectionItem(), true);
    assert.equal(page.level.data.collectionItemDraft, undefined);
    assert.equal(page.level.state.entry.saveReady, true);
    assert.deepEqual(page.level.data.relatedCollections.emailAddresses.pendingRows, [
      { address: 'new@example.test' },
    ]);
    assert.equal((await page.save())?.id, ID);
    assert.deepEqual(calls.find((q) => q.kind === 'sysbo.entry-save').payload.relatedCollections, {
      emailAddresses: { rows: [{ address: 'new@example.test' }] },
    });
  });
});

test('inline collection item duplicate, cancel and original membership restoration', async () => {
  await fixture(async (page) => {
    const owner = page.content;
    const old = owner.collectionItemMembers('emailAddresses')[0].key;
    assert.equal(owner.beginCollectionItem('emailAddresses'), true);
    assert.equal(owner.setCollectionItemField('address', 'OLD@example.test'), true);
    assert.equal(owner.acceptCollectionItem(), false);
    assert.equal(page.level.data.collectionItemDraft.issue, 'duplicate');
    assert.equal(page.level.data.collectionItemDraft.current.address, 'OLD@example.test');
    assert.equal(owner.setCollectionItemField('address', 'bad'), true);
    assert.equal(owner.acceptCollectionItem(), false);
    assert.equal(page.level.data.collectionItemDraft.issue, 'invalid');
    assert.equal(owner.cancelCollectionItem(), true);
    assert.equal(page.level.state.entry.dirty, false);
    assert.equal(owner.removeCollectionItem('emailAddresses', old), true);
    assert.deepEqual(page.level.data.relatedCollections.emailAddresses.pendingRows, []);
    assert.equal(owner.beginCollectionItem('emailAddresses'), true);
    assert.equal(owner.setCollectionItemField('address', 'old@example.test'), true);
    assert.equal(owner.acceptCollectionItem(), true);
    assert.equal(page.level.data.relatedCollections.emailAddresses.pendingRows, undefined);
    assert.equal(page.level.state.entry.dirty, false);
    assert.equal(owner.beginCollectionItem('emailAddresses'), true);
    assert.equal(owner.setCollectionItemField('address', 'second@example.test'), true);
    assert.equal(owner.acceptCollectionItem(), true);
    const added = owner
      .collectionItemMembers('emailAddresses')
      .find((item) => item.key === 'second@example.test');
    assert.ok(added);
    assert.equal(owner.removeCollectionItem('emailAddresses', added.key), true);
    assert.equal(page.level.data.relatedCollections.emailAddresses.pendingRows, undefined);
    assert.equal(page.level.state.entry.dirty, false);
  });
});

test('pristine item blocks an otherwise save-ready Entry without contributing a change', async () => {
  await fixture(async (page, calls) => {
    const owner = page.content;
    await owner.setField('enabled', false);
    assert.equal(page.level.state.entry.saveReady, true);
    const before = entryChangeReportForLevel(page.level, 'EN', page.runtimeCatalogue);
    assert.equal(owner.beginCollectionItem('emailAddresses'), true);
    assert.equal(page.level.state.entry.dirty, true);
    assert.equal(page.level.state.entry.saveReady, false);
    assert.deepEqual(entryChangeReportForLevel(page.level, 'EN', page.runtimeCatalogue), before);
    assert.equal(await page.save(), null);
    assert.equal(
      calls.some((q) => q.kind === 'sysbo.entry-save'),
      false,
    );
    assert.equal(owner.cancelCollectionItem(), true);
    assert.equal(page.level.state.entry.saveReady, true);
  });
});

test('authorization revocation still blocks a pristine open item without making it dirty', async () => {
  const capability = { writeAllowed: true };
  await fixture(
    async (page, calls) => {
      const owner = page.content;
      assert.equal(owner.beginCollectionItem('emailAddresses'), true);
      assert.equal(page.level.state.entry.dirty, false);
      capability.writeAllowed = false;
      owner.invalidateRecords();
      for (let i = 0; i < 80 && !page.level.state.entry.recoveryFailed; i++) await tick();
      assert.equal(page.level.state.entry.recoveryFailed, true);
      assert.equal(page.level.state.entry.dirty, false);
      assert.equal(owner.setCollectionItemField('address', 'denied@example.test'), false);
      assert.equal(owner.acceptCollectionItem(), false);
      assert.equal(await page.save(), null);
      assert.equal(
        calls.some((q) => q.kind === 'sysbo.entry-save'),
        false,
      );
      assert.equal(owner.cancelCollectionItem(), true);
    },
    { capability },
  );
});

test('inline item admission and authorization revocation preserve the unfinished draft', async () => {
  for (const creating of [false, true]) {
    const capability = { writeAllowed: true };
    await fixture(
      async (page, calls) => {
        const owner = page.content;
        assert.equal(owner.beginCollectionItem('emailAddresses'), true);
        assert.equal(owner.setCollectionItemField('address', 'draft@example.test'), true);
        capability.writeAllowed = false;
        owner.invalidateRecords();
        for (let i = 0; i < 80 && !page.level.state.entry.recoveryFailed; i++) await tick();
        assert.equal(page.level.state.entry.recoveryFailed, true);
        assert.equal(page.level.data.collectionItemDraft.current.address, 'draft@example.test');
        assert.equal(owner.setCollectionItemField('address', 'denied@example.test'), false);
        assert.equal(owner.acceptCollectionItem(), false);
        assert.equal(await page.save(), null);
        assert.equal(
          calls.some((q) => q.kind === 'sysbo.entry-save'),
          false,
        );
        assert.equal(owner.cancelCollectionItem(), true);
      },
      { creating, capability },
    );
  }
});

test('same item lifecycle handles structured telephone and address identity inputs', async () => {
  await fixture(async (page, calls) => {
    const owner = page.content;
    for (
      let i = 0;
      i < 80 &&
      (!owner.collectionItemMembers('telephoneNumbers') ||
        !owner.collectionItemMembers('addresses'));
      i++
    )
      await tick();
    assert.equal(owner.beginCollectionItem('telephoneNumbers'), true);
    assert.equal(owner.setCollectionItemField('countryCode', '+30'), true);
    assert.equal(owner.setCollectionItemField('number', '2101234567'), true);
    assert.equal(owner.acceptCollectionItem(), true);
    assert.deepEqual(page.level.data.relatedCollections.telephoneNumbers.pendingRows, [
      { countryCode: '+30', number: '2101234567' },
    ]);
    assert.equal(owner.beginCollectionItem('telephoneNumbers'), true);
    owner.setCollectionItemField('countryCode', '0030');
    owner.setCollectionItemField('number', '2101234567');
    assert.equal(owner.acceptCollectionItem(), false);
    assert.equal(page.level.data.collectionItemDraft.issue, 'duplicate');
    assert.equal(owner.cancelCollectionItem(), true);
    assert.equal(owner.beginCollectionItem('addresses'), true);
    assert.equal(owner.setCollectionItemField('addressLine1', 'Example 1'), true);
    assert.equal(owner.setCollectionItemField('city', 'Athens'), true);
    assert.equal(owner.acceptCollectionItem(), false);
    assert.equal(page.level.data.collectionItemDraft.fields.country.valid, false);
    assert.equal(owner.setCollectionItemField('country', 'Greece'), true);
    for (const [field, validValue] of [
      ['addressLine1', '  Example 1  '],
      ['city', '  Athens  '],
      ['country', 'Greece'],
    ]) {
      assert.equal(owner.setCollectionItemField(field, '  \t '), true);
      assert.equal(owner.acceptCollectionItem(), false);
      assert.equal(page.level.data.collectionItemDraft.fields[field].valid, false);
      assert.equal(owner.setCollectionItemField(field, validValue), true);
    }
    assert.equal(owner.acceptCollectionItem(), true);
    assert.equal(
      page.level.data.relatedCollections.addresses.pendingRows[0].addressLine1,
      'Example 1',
    );
    assert.equal(page.level.data.relatedCollections.addresses.pendingRows[0].city, 'Athens');
    assert.equal(
      page.level.data.relatedCollections.addresses.pendingRows[0].recipientOrAttention,
      '',
    );
    assert.equal(
      calls.some((q) => q.kind === 'sysbo.entry-save'),
      false,
    );
  });
});

test('Contact replacements retain canonical identities and reject invalid structured inputs', async () => {
  const telephone = {
    id: '423e4567-e89b-42d3-a456-426614174000',
    countryCode: '+30',
    number: '2101234567',
    fullNumber: '+302101234567',
  };
  const address = {
    id: '523e4567-e89b-42d3-a456-426614174000',
    recipientOrAttention: '',
    organization: '',
    addressLine1: 'Example 1',
    addressLine2: '',
    addressLine3: '',
    poBox: '',
    postalCode: '',
    city: 'Athens',
    stateOrProvince: '',
    country: 'Greece',
    formattedAddress: 'Example 1, Athens, Greece',
  };
  await fixture(
    async (page, calls) => {
      const owner = page.content;
      for (const key of ['telephoneNumbers', 'addresses']) {
        for (let i = 0; i < 80 && !owner.collectionItemMembers(key); i++) await tick();
        assert.ok(owner.collectionItemMembers(key));
      }
      const phone = owner.collectionItemMembers('telephoneNumbers')[0];
      assert.equal(owner.beginCollectionItem('telephoneNumbers', phone.key), true);
      assert.equal(owner.acceptCollectionItem(), true);
      assert.equal(page.level.data.relatedCollections.telephoneNumbers.pendingRows, undefined);
      assert.equal(owner.beginCollectionItem('telephoneNumbers', phone.key), true);
      owner.setCollectionItemField('number', '210-abc');
      assert.equal(owner.acceptCollectionItem(), false);
      assert.equal(page.level.data.collectionItemDraft.issue, 'invalid');
      owner.setCollectionItemField('number', '210 765 4321');
      assert.equal(owner.acceptCollectionItem(), true);
      assert.deepEqual(page.level.data.relatedCollections.telephoneNumbers.pendingRows, [
        { countryCode: '+30', number: '210 765 4321' },
      ]);
      assert.deepEqual(page.level.data.relatedCollections.telephoneNumbers.rows, [telephone]);
      const addr = owner.collectionItemMembers('addresses')[0];
      assert.equal(owner.beginCollectionItem('addresses', addr.key), true);
      owner.setCollectionItemField('addressLine1', 'x'.repeat(201));
      assert.equal(owner.acceptCollectionItem(), false);
      assert.equal(page.level.data.collectionItemDraft.fields.addressLine1.valid, false);
      owner.setCollectionItemField('addressLine1', 'Example 2');
      assert.equal(owner.acceptCollectionItem(), true);
      const staged = page.level.data.relatedCollections.addresses.pendingRows[0];
      assert.equal(staged.addressLine1, 'Example 2');
      assert.equal(Object.hasOwn(staged, 'id'), false);
      assert.deepEqual(page.level.data.relatedCollections.addresses.rows, [address]);
      assert.equal(
        calls.some((q) => q.kind === 'sysbo.entry-save'),
        false,
      );
    },
    {
      refreshProjection: (record) => ({
        ...record,
        relatedCollections: {
          ...record.relatedCollections,
          telephoneNumbers: collection([telephone]),
          addresses: collection([address]),
        },
      }),
    },
  );
});

test('inline editor cannot start under denied or missing owner collection capability', async () => {
  for (const creating of [false, true]) {
    for (const writeAllowed of [false, undefined]) {
      await fixture(
        async (page) => {
          assert.equal(page.content.beginCollectionItem('emailAddresses'), false);
          assert.equal(page.level.data.collectionItemDraft, undefined);
          assert.equal(page.level.state.entry.dirty, false);
        },
        { creating, capability: { writeAllowed } },
      );
    }
  }
});

test('registered Collection Editors use canonical item Fields and do not route into parent Fields', async () => {
  await fixture(async (page, calls) => {
    const { uiEntryTabs } = await import('../../dist/components/entry/EntryMetadata.js');
    const tabs = uiEntryTabs('sys-principals', 'EN', {
      runtime: page.runtimeCatalogue,
      mode: page.level.state.entry.mode,
      permissions: page.level.state.entry.permissions,
      record: page.level.data.current,
      viewKey: page.level.state.entry.uiViewKey,
      expressionContext: page.presentationExpressionContext,
    });
    const tabIndex = tabs.findIndex((tab) => tab.id === 'contact');
    const email = tabs[tabIndex].layout.find(
      (item) => item.component?.options?.sourceKey === 'emailAddresses',
    );
    const phone = tabs[tabIndex].layout.find(
      (item) => item.component?.options?.sourceKey === 'telephoneNumbers',
    );
    const address = tabs[tabIndex].layout.find(
      (item) => item.component?.options?.sourceKey === 'addresses',
    );
    const event = (value, control = 'text') => ({
      type: 'control-input',
      control,
      value,
      completed: true,
    });
    assert.equal(
      page.performCollectionEditorAction(email.layoutId, 'emailAddresses', { kind: 'add' }),
      false,
    );
    page.selectTab('contact');
    assert.equal(page.collectionEditorPresentation(email, 'EN').canAdd, true);
    assert.equal(page.collectionEditorPresentation(email, 'EN').rows[0].text, 'old@example.test');
    assert.equal(page.collectionEditorPresentation(email, 'EN').icon, 'envelope');
    assert.equal(page.collectionEditorPresentation(phone, 'EN').icon, 'telephone');
    assert.equal(page.collectionEditorPresentation(address, 'EN').icon, 'geo-alt');
    assert.equal(
      page.performCollectionEditorAction(email.layoutId, 'emailAddresses', { kind: 'add' }),
      true,
    );
    const draft = page.collectionEditorPresentation(email, 'EN').draft;
    assert.ok(draft);
    const field = draft.fields[0].field;
    assert.equal(field.type, 'email');
    assert.equal(field.fieldToolsVisible, false);
    assert.equal(draft.modified, false);
    assert.equal(draft.canAccept, false);
    assert.equal(page.level.state.entry.dirty, false);
    assert.equal(page.level.state.entry.saveReady, false);
    assert.equal(
      page.performCollectionEditorAction(email.layoutId, 'emailAddresses', { kind: 'accept' }),
      false,
    );
    const typeAddress = (value) =>
      page.dispatchFieldInteraction('address', event(value), field.layoutId, tabIndex);
    typeAddress('bad');
    assert.equal(page.collectionEditorPresentation(email, 'EN').draft.modified, true);
    assert.equal(page.collectionEditorPresentation(email, 'EN').draft.canAccept, false);
    assert.equal(page.collectionEditorPresentation(email, 'EN').draft.fields[0].field.valid, false);
    assert.deepEqual(page.collectionEditorPresentation(email, 'EN').draft.fields[0].field.issues, [
      'Invalid email address.',
    ]);
    assert.deepEqual(page.collectionEditorPresentation(email, 'EL').draft.fields[0].field.issues, [
      'Μη έγκυρη διεύθυνση email.',
    ]);
    typeAddress('OLD@example.test');
    const duplicate = page.collectionEditorPresentation(email, 'EN').draft;
    assert.equal(duplicate.canAccept, false);
    assert.match(duplicate.issue, /already/);
    assert.match(page.collectionEditorPresentation(email, 'EL').draft.issue, /υπάρχει/);
    assert.equal(page.level.data.relatedCollections.emailAddresses.pendingRows, undefined);
    assert.equal(page.collectionEditorPresentation(phone, 'EN').canAdd, false);
    assert.ok(
      page.embedded.findComponentPath(
        (definition) => definition.collectionItem === true && definition.field === 'address',
      ),
    );
    assert.equal(
      page.dispatchFieldInteraction('address', event('unscoped@example.test')).handled,
      false,
    );
    assert.equal(
      page.dispatchFieldInteraction(
        'address',
        event('other@example.test'),
        'incorrect-layout',
        tabIndex,
      ).handled,
      false,
    );
    page.dispatchFieldInteraction('address', event(' NEW@EXAMPLE.TEST '), field.layoutId, tabIndex);
    assert.equal(page.level.data.collectionItemDraft.current.address, 'new@example.test');
    assert.equal(page.level.data.current.address, undefined);
    assert.equal(page.collectionEditorPresentation(email, 'EN').draft.canAccept, true);
    assert.equal(page.collectionEditorPresentation(email, 'EN').draft.issue, null);
    assert.equal(
      page.performCollectionEditorAction(email.layoutId, 'emailAddresses', { kind: 'accept' }),
      true,
    );
    assert.equal(
      page.embedded.findComponentPath((definition) => definition.collectionItem === true),
      null,
    );
    assert.ok(
      page
        .collectionEditorPresentation(email, 'EN')
        .rows.some((row) => row.text === 'new@example.test'),
    );
    for (
      let i = 0;
      i < 80 &&
      (!page.collectionEditorPresentation(phone, 'EN').canAdd ||
        !page.collectionEditorPresentation(address, 'EN').canAdd);
      i++
    )
      await tick();
    assert.equal(
      page.performCollectionEditorAction(phone.layoutId, 'telephoneNumbers', { kind: 'add' }),
      true,
    );
    const phoneDraft = page.collectionEditorPresentation(phone, 'EN').draft;
    assert.equal(phoneDraft.canAccept, false);
    const code = phoneDraft.fields.find((item) => item.field.field === 'countryCode').field;
    const number = phoneDraft.fields.find((item) => item.field.field === 'number').field;
    assert.equal(code.type, 'string');
    assert.ok(code.options.some((option) => option.value === '+30'));
    assert.deepEqual(
      code.options.slice(0, 2).map((option) => option.value),
      ['+44', '+30'],
    );
    const greekCode = page
      .collectionEditorPresentation(phone, 'EL')
      .draft.fields.find((item) => item.field.field === 'countryCode').field;
    assert.deepEqual(
      greekCode.options.slice(0, 2).map((option) => option.value),
      ['+30', '+44'],
    );
    assert.equal(new Set(code.options.map((option) => option.value)).size, code.options.length);
    assert.deepEqual(
      [...code.options].map((option) => option.value).sort(),
      [...greekCode.options].map((option) => option.value).sort(),
    );
    assert.equal(code.placeholder, 'Choose country');
    assert.equal(number.type, 'string');
    assert.equal(number.inputType, 'tel');
    assert.equal(number.placeholder, 'Telephone number');
    page.dispatchFieldInteraction('countryCode', event('+30', 'text'), code.layoutId, tabIndex);
    assert.equal(page.level.data.collectionItemDraft.current.countryCode, null);
    page.dispatchFieldInteraction(
      'countryCode',
      event('not-an-option', 'select'),
      code.layoutId,
      tabIndex,
    );
    assert.equal(page.level.data.collectionItemDraft.current.countryCode, null);
    page.dispatchFieldInteraction('countryCode', event('+30', 'select'), code.layoutId, tabIndex);
    assert.equal(page.collectionEditorPresentation(phone, 'EN').draft.canAccept, false);
    page.dispatchFieldInteraction('number', event('2101234567'), number.layoutId, tabIndex);
    assert.equal(page.collectionEditorPresentation(phone, 'EN').draft.canAccept, true);
    assert.equal(page.level.data.collectionItemDraft.current.countryCode, '+30');
    assert.equal(
      page.performCollectionEditorAction(phone.layoutId, 'telephoneNumbers', { kind: 'accept' }),
      true,
    );
    assert.match(
      page.collectionEditorPresentation(phone, 'EN').rows[0].text.replace(/[^+0-9]/g, ''),
      /\+302101234567/,
    );
    assert.equal(
      page.performCollectionEditorAction(address.layoutId, 'addresses', { kind: 'add' }),
      true,
    );
    const addressDraft = page.collectionEditorPresentation(address, 'EN').draft;
    assert.equal(addressDraft.canAccept, false);
    const country = addressDraft.fields.find((item) => item.field.field === 'country').field;
    assert.deepEqual(
      country.options.slice(0, 2).map((option) => option.value),
      ['United Kingdom', 'Greece'],
    );
    const greekCountry = page
      .collectionEditorPresentation(address, 'EL')
      .draft.fields.find((item) => item.field.field === 'country').field;
    assert.deepEqual(
      greekCountry.options.slice(0, 2).map((option) => option.value),
      ['Greece', 'United Kingdom'],
    );
    const change = (key, value, control) => {
      const field = addressDraft.fields.find((item) => item.field.field === key).field;
      page.dispatchFieldInteraction(key, event(value, control), field.layoutId, tabIndex);
    };
    change('addressLine1', 'Example 1');
    change('city', 'Athens');
    assert.equal(page.collectionEditorPresentation(address, 'EN').draft.canAccept, false);
    change('country', 'Greece', 'select');
    assert.equal(page.collectionEditorPresentation(address, 'EN').draft.canAccept, true);
    assert.equal(
      page.performCollectionEditorAction(address.layoutId, 'addresses', { kind: 'accept' }),
      true,
    );
    assert.match(
      page.collectionEditorPresentation(address, 'EN').rows[0].text,
      /Example 1, Athens, Greece/,
    );
    assert.equal(
      calls.some((q) => q.kind === 'sysbo.entry-save'),
      false,
    );
    assert.deepEqual(page.level.state.embeddedErrors, {});
  });
});

test('Contact collection item edits across tabs submit one parent transaction and preserve rejected membership', async () => {
  const expected = {
    emailAddresses: { rows: [{ id: EMAIL }, { address: 'new@example.test' }] },
    telephoneNumbers: { rows: [{ countryCode: '+30', number: '2101234567' }] },
    addresses: {
      rows: [
        {
          recipientOrAttention: '',
          organization: '',
          addressLine1: 'Example 1',
          addressLine2: '',
          addressLine3: '',
          poBox: '',
          postalCode: '',
          city: 'Athens',
          stateOrProvince: '',
          country: 'Greece',
        },
      ],
    },
  };
  const savedCollections = {
    emailAddresses: collection([
      { id: EMAIL, address: 'old@example.test' },
      { id: '323e4567-e89b-42d3-a456-426614174000', address: 'new@example.test' },
    ]),
    telephoneNumbers: collection([
      {
        id: '423e4567-e89b-42d3-a456-426614174000',
        countryCode: '+30',
        number: '2101234567',
        fullNumber: '+302101234567',
      },
    ]),
    addresses: collection([
      {
        id: '523e4567-e89b-42d3-a456-426614174000',
        ...expected.addresses.rows[0],
        formattedAddress: 'Example 1, Athens, Greece',
      },
    ]),
  };
  for (const reject of [false, true]) {
    await fixture(
      async (page, calls) => {
        const owner = page.content;
        for (const key of Object.keys(expected)) {
          for (let i = 0; i < 80 && !owner.collectionItemMembers(key); i++) await tick();
          assert.ok(owner.collectionItemMembers(key), key);
        }
        page.selectTab('contact');
        assert.equal(owner.beginCollectionItem('emailAddresses'), true);
        assert.equal(owner.setCollectionItemField('address', 'new@example.test'), true);
        page.selectTab('general');
        assert.equal(page.level.data.collectionItemDraft.current.address, 'new@example.test');
        assert.equal(page.level.state.entry.saveReady, false);
        page.selectTab('contact');
        assert.equal(owner.acceptCollectionItem(), true);
        for (const [key, values] of Object.entries({
          telephoneNumbers: { countryCode: '+30', number: '2101234567' },
          addresses: { addressLine1: 'Example 1', city: 'Athens', country: 'Greece' },
        })) {
          for (let i = 0; i < 80 && !owner.collectionItemMembers(key); i++) await tick();
          assert.equal(owner.beginCollectionItem(key), true);
          for (const [field, value] of Object.entries(values))
            assert.equal(owner.setCollectionItemField(field, value), true);
          assert.equal(owner.acceptCollectionItem(), true);
        }
        assert.equal(calls.filter((q) => q.kind === 'sysbo.entry-save').length, 0);
        assert.equal(page.level.state.entry.saveReady, true);
        const saved = await page.save();
        assert.equal(calls.filter((q) => q.kind === 'sysbo.entry-save').length, 1);
        assert.deepEqual(
          calls.find((q) => q.kind === 'sysbo.entry-save').payload.relatedCollections,
          expected,
        );
        if (reject) {
          assert.equal(saved, null);
          assert.equal(page.level.state.entry.dirty, true);
          for (const [key, value] of Object.entries(expected))
            assert.deepEqual(page.level.data.relatedCollections[key].pendingRows, value.rows);
        } else {
          assert.equal(saved.id, ID);
          assert.equal(page.level.state.entry.dirty, false);
          for (const key of Object.keys(expected)) {
            assert.equal(page.level.data.relatedCollections[key].pendingRows, undefined);
            assert.deepEqual(
              page.level.data.relatedCollections[key].rows,
              savedCollections[key].rows,
            );
          }
        }
      },
      { reject, savedCollections },
    );
  }
});

test('Collection item keyboard and outside-click policies share the native Field order and preserve drafts', async () => {
  const {
    uiCollectionEditorKeyboardAction,
    uiCollectionEditorOwnsKey,
    uiCollectionEditorShouldCancelOutside,
    focusUiCollectionItem,
  } = await import('../../dist/browser/native-component-events.js');
  const previous = Object.fromEntries(
    ['Element', 'HTMLInputElement', 'HTMLSelectElement'].map((name) => [name, globalThis[name]]),
  );
  const focusState = { element: undefined };
  class NativeElement {
    constructor(field, properties = {}) {
      this.field = field;
      Object.assign(this, properties);
    }
    closest(selector) {
      if (selector === '[data-entry-field]') return this.field;
      if (selector === '[hidden], .is-readonly') return this.hidden ? this : null;
      if (selector === '[aria-expanded="true"]') return this.expanded ? this : null;
      if (selector === '.manatos-collection-draft:not([hidden])') return this.draft ?? null;
      if (selector === '[role="dialog"]') return this.dialog ?? null;
      return null;
    }
    matches() {
      return this.disabled || this.readOnly || this.proxy || false;
    }
    getClientRects() {
      return this.hidden ? [] : [{}];
    }
    focus() {
      focusState.element = this;
    }
  }
  class NativeInput extends NativeElement {
    type = 'text';
  }
  class NativeSelect extends NativeElement {}
  Object.assign(globalThis, {
    Element: NativeElement,
    HTMLInputElement: NativeInput,
    HTMLSelectElement: NativeSelect,
  });
  try {
    const firstField = {},
      lastField = {};
    const first = new NativeInput(firstField);
    const sameField = new NativeInput(firstField);
    const hidden = new NativeInput({}, { hidden: true });
    const readonly = new NativeInput({}, { readOnly: true });
    const proxy = new NativeSelect({}, { proxy: true });
    const selector = new NativeElement({});
    const last = new NativeInput(lastField);
    const multiline = new NativeElement(lastField);
    const controls = [first, sameField, hidden, readonly, proxy, selector, last, multiline];
    const draft = new NativeElement(null, {
      isConnected: true,
      contains: (target) => controls.includes(target),
      querySelectorAll: () => controls,
    });
    for (const control of controls) control.draft = draft;
    const event = (key, target = first, extra = {}) => ({
      key,
      target,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.stopped = true;
      },
      ...extra,
    });
    focusUiCollectionItem(draft);
    assert.equal(focusState.element, first);
    const advance = event('Enter');
    assert.equal(uiCollectionEditorKeyboardAction(advance, draft, false), null);
    assert.equal(focusState.element, selector);
    assert.equal(advance.defaultPrevented, true);
    assert.equal(advance.stopped, true);
    const accept = event('Enter', last);
    assert.equal(uiCollectionEditorKeyboardAction(accept, draft, true), 'accept');
    assert.equal(accept.stopped, true);
    const blocked = event('Enter', last);
    assert.equal(uiCollectionEditorKeyboardAction(blocked, draft, false), null);
    assert.equal(blocked.stopped, true);
    assert.equal(uiCollectionEditorKeyboardAction(event('Escape'), draft, false), 'cancel');
    assert.equal(uiCollectionEditorOwnsKey(event('Escape')), true);
    assert.equal(uiCollectionEditorOwnsKey(event('Tab')), false);
    for (const guard of [
      'defaultPrevented',
      'isComposing',
      'repeat',
      'altKey',
      'ctrlKey',
      'metaKey',
      'shiftKey',
    ])
      assert.equal(
        uiCollectionEditorKeyboardAction(event('Enter', last, { [guard]: true }), draft, true),
        null,
      );
    for (const target of [proxy, multiline, readonly]) {
      const native = event('Enter', target);
      assert.equal(uiCollectionEditorKeyboardAction(native, draft, true), null);
      assert.equal(native.stopped, undefined);
    }
    selector.expanded = true;
    assert.equal(uiCollectionEditorKeyboardAction(event('Escape', selector), draft, true), null);
    const outside = new NativeElement(null);
    const overlay = new NativeElement(null);
    const pointer = (target, path = [], extra = {}) => ({
      target,
      button: 0,
      composedPath: () => path,
      ...extra,
    });
    const owns = (target) => target === overlay;
    assert.equal(uiCollectionEditorShouldCancelOutside(pointer(outside), draft, false, owns), true);
    assert.equal(uiCollectionEditorShouldCancelOutside(pointer(outside), draft, true, owns), false);
    assert.equal(
      uiCollectionEditorShouldCancelOutside(pointer(first, [first, draft]), draft, false, owns),
      false,
    );
    assert.equal(
      uiCollectionEditorShouldCancelOutside(pointer(overlay), draft, false, owns),
      false,
    );
    assert.equal(
      uiCollectionEditorShouldCancelOutside(
        pointer(outside, [], { button: 2 }),
        draft,
        false,
        owns,
      ),
      false,
    );
    outside.dialog = {};
    assert.equal(
      uiCollectionEditorShouldCancelOutside(pointer(outside), draft, false, owns),
      false,
    );
    draft.hidden = true;
    assert.equal(
      uiCollectionEditorShouldCancelOutside(pointer(outside), draft, false, owns),
      false,
    );
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  }
});

// F1: unavailable is not an authoritative empty membership or a grant denial.
const settle = async (predicate) => {
  for (let i = 0; i < 100 && !predicate(); i++) await tick();
  assert.ok(predicate(), 'Entry refresh did not settle');
};

test('F1 failed invalidated refresh protects clean Entries and retries without a Save', async () => {
  let unavailable = false;
  await fixture(
    async (page, calls) => {
      assert.equal(page.level.data.relatedCollections.emailAddresses.rows.length, 1);
      unavailable = true;
      page.content.invalidateRecords();
      await settle(() => page.level.state.entry.saveRecoveryAction === 'retry');
      const resource = page.level.data.relatedCollections.emailAddresses;
      assert.deepEqual(resource.rows, []);
      assert.deepEqual(resource.references, {});
      assert.equal(resource.total, null);
      assert.equal(resource.complete, false);
      assert.equal(page.level.state.entry.dirty, false);
      assert.equal(page.level.state.entry.saveReady, false);
      unavailable = false;
      await page.content.resumeSave();
      assert.equal(page.level.state.entry.recoveryFailed, false);
      assert.equal(page.level.data.relatedCollections.emailAddresses.rows.length, 1);
      assert.ok(!calls.some((q) => q.kind === 'sysbo.entry-save'));
    },
    {
      refreshProjection: (record) => {
        if (unavailable) throw new UiSurfaceResourceFailure(503, 'Unavailable');
        return record;
      },
    },
  );
});

test('F1 ordinary Field draft remains blocked after failed refresh and recovers without discarding changes', async () => {
  let unavailable = false;
  await fixture(
    async (page, calls) => {
      await page.content.setField('enabled', false);
      assert.equal(page.level.state.entry.dirty, true);
      unavailable = true;
      page.content.invalidateRecords();
      await settle(() => page.level.state.entry.saveRecoveryAction === 'retry');
      assert.equal(page.level.state.entry.saveReady, false);
      assert.equal(page.level.data.current.enabled, false);
      assert.equal(await page.save(), null);
      unavailable = false;
      await page.content.resumeSave();
      assert.equal(page.level.state.entry.recoveryFailed, false);
      assert.equal(page.level.data.current.enabled, false);
      assert.equal(page.level.state.entry.saveReady, true);
      assert.ok(!calls.some((q) => q.kind === 'sysbo.entry-save'));
    },
    {
      refreshProjection: (record) => {
        if (unavailable) throw new UiSurfaceResourceFailure(503, 'Unavailable');
        return record;
      },
    },
  );
});

test('F1 retry preserves a collection draft; Change Report never reads retained membership counts', async () => {
  let unavailable = false;
  await fixture(
    async (page, calls) => {
      const intended = [{ address: 'pending@example.test' }, { address: 'second@example.test' }];
      assert.equal(page.setRelatedCollectionRows('emailAddresses', intended), true);
      unavailable = true;
      page.content.invalidateRecords();
      await settle(() => page.level.state.entry.saveRecoveryAction === 'retry');
      const resource = page.level.data.relatedCollections.emailAddresses;
      assert.deepEqual(resource.rows, []);
      assert.deepEqual(resource.pendingRows, intended);
      assert.equal(resource.draftBaselineRows.length, 1);
      const report = entryChangeReportForLevel(page.level, 'EN', page.runtimeCatalogue);
      const node = report.nodes[0].children.find((n) => n.id === 'collections').children[0];
      assert.equal(node.status, 'Draft retained');
      assert.doesNotMatch(JSON.stringify(report), /1 → 2|pending@example|old@example/);
      unavailable = false;
      await page.content.resumeSave();
      assert.equal(page.level.state.entry.recoveryFailed, false);
      assert.equal(page.level.state.entry.saveReady, true);
      assert.deepEqual(page.level.data.relatedCollections.emailAddresses.pendingRows, intended);
      assert.equal(page.level.data.relatedCollections.emailAddresses.draftBaselineRows, undefined);
      assert.ok(!calls.some((q) => q.kind === 'sysbo.entry-save'));
    },
    {
      refreshProjection: (record) => {
        if (unavailable) throw new UiSurfaceResourceFailure(503, 'Unavailable');
        return record;
      },
    },
  );
});

test('F1 individual collection errors and malformed rich envelopes cannot publish stale presentation', async () => {
  for (const kind of ['envelope', 'transport', 'malformed-rich']) {
    let unavailable = false;
    await fixture(
      async (page) => {
        assert.equal(page.level.data.relatedCollections.emailAddresses.rows.length, 1);
        unavailable = true;
        if (kind === 'malformed-rich') page.content.invalidateRecords();
        else page.content.refreshRelated('emailAddresses');
        await settle(
          () =>
            !!page.level.data.relatedCollections.emailAddresses.error &&
            !page.level.data.relatedCollections.emailAddresses.loading,
        );
        const resource = page.level.data.relatedCollections.emailAddresses;
        assert.deepEqual(resource.rows, [], kind);
        assert.deepEqual(resource.references, {}, kind);
        assert.equal(resource.total, null, kind);
        assert.equal(resource.complete, false, kind);
        assert.equal(page.setRelatedCollectionRows('emailAddresses', []), false, kind);
        unavailable = false;
        page.content.retryRelated('emailAddresses');
        await settle(() => page.level.data.relatedCollections.emailAddresses.complete === true);
        assert.equal(page.level.data.relatedCollections.emailAddresses.rows.length, 1);
      },
      {
        relatedProjection: (q) => {
          if (q.collectionKey !== 'emailAddresses') return collection([]);
          if (unavailable && kind === 'transport')
            throw new UiSurfaceResourceFailure(503, 'Unavailable');
          if (unavailable)
            return {
              ...collection([{ id: EMAIL, address: 'old@example.test' }]),
              error: 'Unavailable',
            };
          return collection([{ id: EMAIL, address: 'visible@example.test' }]);
        },
        refreshProjection: (record) =>
          unavailable && kind === 'malformed-rich'
            ? {
                ...record,
                relatedCollections: {
                  emailAddresses: {
                    ...record.relatedCollections.emailAddresses,
                    error: 'Unavailable',
                  },
                },
              }
            : record,
      },
    );
  }
});

test('F1 actual same-user grant change invalidates surviving Entry and retires a stale report snapshot', async () => {
  const identity = {
    id: '323e4567-e89b-42d3-a456-426614174000',
    name: 'Delegate',
    role: 'Superuser',
  };
  const user = (root, read, update) =>
    createRuntimeUserContext(
      identity,
      createRuntimeUserPermissions(
        identity.role,
        { panoptes: { platformAccess: true } },
        {
          'sys-principals': { read, update },
        },
      ),
    );
  let update = true;
  await fixture(
    async (page, calls, root) => {
      assert.equal(
        page.setRelatedCollectionRows('emailAddresses', [{ address: 'pending@example.test' }]),
        true,
      );
      const report = new Ctx2UiPopupRuntime(root, CHANGE_REPORT_POPUP, {
        parent: page.surface,
        invocation: {
          params: { report: entryChangeReportForLevel(page.level, 'EN', page.runtimeCatalogue) },
        },
      });
      try {
        update = false;
        root.setUser(user(root, true, false));
        assert.equal(page.isActive, true);
        assert.equal(report.isActive, false);
        assert.equal(page.level.state.entry.saveReady, false);
        assert.deepEqual(page.level.data.relatedCollections.emailAddresses.rows, []);
        await settle(
          () => page.level.state.entry.recoveryFailed && !page.level.state.entry.loading,
        );
        assert.equal(page.level.state.entry.mode, 'view');
        assert.equal(
          page.level.data.relatedCollections.emailAddresses.rows.length,
          1,
          'read authority retained',
        );
        assert.equal(page.level.data.relatedCollections.emailAddresses.writeAllowed, false);
        assert.deepEqual(page.level.data.relatedCollections.emailAddresses.pendingRows, [
          { address: 'pending@example.test' },
        ]);
        assert.equal(await page.save(), null);
        assert.ok(!calls.some((q) => q.kind === 'sysbo.entry-save'));
      } finally {
        report.dispose();
      }
    },
    {
      prepareRoot: (root) => {
        root.selectPlatform(resolvePlatform(MANATOS_COMPANY, 'panoptes'));
        root.setUser(user(root, true, true), 'password');
      },
      refreshProjection: (record) => ({ ...record, __surfaceCapabilities: { read: true, update } }),
    },
  );
});

test('F1 a newer grant change prevents an in-flight older Entry projection from restoring stale rows', async () => {
  const identity = {
    id: '323e4567-e89b-42d3-a456-426614174000',
    name: 'Delegate',
    role: 'Superuser',
  };
  const user = (root, update) =>
    createRuntimeUserContext(
      identity,
      createRuntimeUserPermissions(
        identity.role,
        { panoptes: { platformAccess: true } },
        {
          'sys-principals': { read: true, update },
        },
      ),
    );
  let defer = false,
    release,
    update = true;
  await fixture(
    async (page, calls, root) => {
      defer = true;
      page.content.invalidateRecords();
      await settle(() => !!release);
      update = false;
      root.setUser(user(root, false));
      assert.deepEqual(page.level.data.relatedCollections.emailAddresses.rows, []);
      defer = false;
      release();
      await settle(
        () =>
          calls.filter((q) => q.kind === 'sysbo.entry').length >= 3 &&
          !page.level.state.entry.loading,
      );
      assert.equal(page.level.state.entry.mode, 'view');
      assert.equal(page.level.state.entry.permissions.update, false);
      assert.deepEqual(page.level.data.relatedCollections.emailAddresses.rows, []);
      assert.equal(page.level.state.entry.saveReady, false);
    },
    {
      prepareRoot: (root) => {
        root.selectPlatform(resolvePlatform(MANATOS_COMPANY, 'panoptes'));
        root.setUser(user(root, true), 'password');
      },
      refreshProjection: (record) => {
        const projected = {
          ...record,
          __surfaceCapabilities: { read: true, update },
          relatedCollections: update
            ? record.relatedCollections
            : { emailAddresses: { ...collection([]), writeAllowed: false } },
        };
        if (defer)
          return new Promise((resolve) => {
            release = () => resolve(projected);
          });
        return projected;
      },
    },
  );
});

test('F1 unchanged same-user grants do not invalidate; a stale denial cannot destroy a restored draft', async () => {
  const identity = {
    id: '323e4567-e89b-42d3-a456-426614174000',
    name: 'Delegate',
    role: 'Superuser',
  };
  const user = (update) =>
    createRuntimeUserContext(
      identity,
      createRuntimeUserPermissions(
        identity.role,
        { panoptes: { platformAccess: true } },
        {
          'sys-principals': { read: true, update },
        },
      ),
    );
  let deny,
    defer = false;
  await fixture(
    async (page, calls, root) => {
      const count = () => calls.filter((q) => q.kind === 'sysbo.entry').length;
      const initial = count();
      root.setUser(user(true), 'password');
      await tick();
      assert.equal(count(), initial);
      await page.content.setField('enabled', false);
      assert.equal(page.level.state.entry.dirty, true);
      defer = true;
      const initiallySaveReady = page.level.state.entry.saveReady;
      root.setUser(user(false));
      await settle(() => !!deny);
      root.setUser(user(true));
      defer = false;
      deny();
      await settle(() => count() >= initial + 2 && !page.level.state.entry.loading);
      assert.equal(page.level.data.current.enabled, false);
      assert.equal(page.level.state.entry.mode, 'edit');
      assert.equal(page.level.state.entry.recoveryFailed, false);
      assert.equal(
        page.level.state.entry.saveReady,
        initiallySaveReady,
        JSON.stringify(page.level.state.entry),
      );
      assert.equal(page.level.data.relatedCollections.emailAddresses.rows.length, 1);
      assert.ok(!calls.some((q) => q.kind === 'sysbo.entry-save'));
    },
    {
      prepareRoot: (root) => {
        root.selectPlatform(resolvePlatform(MANATOS_COMPANY, 'panoptes'));
        root.setUser(user(true), 'password');
      },
      refreshProjection: (record) =>
        defer
          ? new Promise((resolve, reject) => {
              deny = () => reject(new UiSurfaceResourceFailure(403, 'Earlier denial'));
            })
          : record,
    },
  );
});

test('F3 explicit None Read scope retires persisted Entries without waiting for a refresh', async () => {
  const identity = {
    id: '323e4567-e89b-42d3-a456-426614174000',
    name: 'Delegate',
    role: 'Superuser',
  };
  const user = (read, scope = read ? 'full' : 'none', role = identity.role) =>
    createRuntimeUserContext(
      { ...identity, role },
      {
        ...createRuntimeUserPermissions(
          role,
          { panoptes: { platformAccess: true } },
          {
            'sys-principals': { read, update: read, create: true },
          },
        ),
        entityOperationScopes: {
          panoptes: {
            'sys-principals': {
              read: scope,
              update: read ? 'full' : 'none',
              create: 'full',
              delete: 'none',
            },
          },
        },
      },
    );
  const prepareRoot = (root) => {
    root.selectPlatform(resolvePlatform(MANATOS_COMPANY, 'panoptes'));
    root.setUser(user(true), 'password');
  };
  for (const dirty of [false, true]) {
    await fixture(
      async (page, calls, root) => {
        let report;
        if (dirty) {
          assert.equal(
            page.setRelatedCollectionRows('emailAddresses', [{ address: 'pending@example.test' }]),
            true,
          );
          report = new Ctx2UiPopupRuntime(root, CHANGE_REPORT_POPUP, {
            parent: page.surface,
            invocation: {
              params: {
                report: entryChangeReportForLevel(page.level, 'EN', page.runtimeCatalogue),
              },
            },
          });
        }
        root.setUser(user(false));
        assert.equal(page.isActive, false, 'revoked Entry must retire synchronously');
        if (report)
          assert.equal(report.isActive, false, 'nested retained snapshot must also retire');
        assert.equal(root.context.getNode('ctx.ui.level'), null);
        assert.ok(!calls.some((q) => q.kind === 'sysbo.entry-save'));
      },
      { prepareRoot },
    );
  }
  await fixture(
    async (page, calls, root) => {
      root.setUser(user(false));
      assert.equal(page.isActive, true, 'unsaved Create is not a persisted Read');
      await settle(
        () => !page.level.state.entry.loading && page.level.state.entry.permissions.create === true,
      );
      assert.equal(page.level.state.entry.mode, 'create');
      assert.ok(!calls.some((q) => q.kind === 'sysbo.entry-save'));
    },
    { creating: true, prepareRoot },
  );
  await fixture(
    async (page, calls, root) => {
      root.setUser(user(false, 'scoped'));
      assert.equal(page.isActive, true, 'no collection admission does not imply no record Read');
      await settle(
        () => !page.level.state.entry.loading && page.level.state.entry.permissions.read === true,
      );
      assert.equal(page.level.data.current.id, ID);
      assert.ok(!calls.some((q) => q.kind === 'sysbo.entry-save'));
      root.setUser(user(false));
      assert.equal(page.isActive, false, 'scope change alone can explicitly deny Read');
    },
    { prepareRoot },
  );
  await fixture(
    async (page, calls, root) => {
      assert.equal(
        page.setRelatedCollectionRows('emailAddresses', [{ address: 'new@example.test' }]),
        true,
      );
      assert.equal(page.level.state.entry.saveReady, true, JSON.stringify(page.level.state.entry));
      assert.equal((await page.save())?.id, ID, JSON.stringify(page.level.state.entry));
      root.setUser(user(false, 'none', 'Admin'));
      assert.equal(page.isActive, false, 'confirmed Create is now a persisted record');
      assert.equal(calls.filter((q) => q.kind === 'sysbo.entry-save').length, 1);
    },
    {
      creating: true,
      prepareRoot: (root) => {
        root.selectPlatform(resolvePlatform(MANATOS_COMPANY, 'panoptes'));
        root.setUser(user(true, 'full', 'Admin'), 'password');
      },
    },
  );
});

test('R2 unconfirmed Read hides retained drafts and reports until a fresh authorized projection', async () => {
  for (const dirty of [false, true]) {
    let unavailable = false;
    await fixture(
      async (page, calls) => {
        if (dirty) await page.content.setField('enabled', false);
        unavailable = true;
        page.content.invalidateRecords(true);
        assert.equal(page.level.state.entry.authorizationRefreshPending, true);
        assert.doesNotMatch(page.level.state.entry.caption, /A Company/);
        assert.deepEqual(page.level.state.entry.permissions, {});
        assert.equal(entryChangeReportForLevel(page.level, 'EN', page.runtimeCatalogue), null);
        await settle(() => page.level.state.entry.saveRecoveryAction === 'retry');
        assert.equal(page.level.state.entry.authorizationRefreshPending, true);
        assert.equal(page.level.data.current.name, 'A Company');
        assert.equal(page.level.data.current.enabled, !dirty);
        assert.equal(page.level.state.entry.dirty, dirty);
        assert.equal(page.level.state.entry.saveReady, false);
        assert.equal(entryChangeReportForLevel(page.level, 'EN', page.runtimeCatalogue), null);
        unavailable = false;
        await page.content.resumeSave();
        assert.equal(page.level.state.entry.authorizationRefreshPending, false);
        assert.equal(page.level.state.entry.permissions.read, true);
        assert.equal(page.level.data.current.enabled, !dirty);
        assert.equal(page.level.state.entry.dirty, dirty);
        assert.equal(page.level.data.relatedCollections.emailAddresses.rows.length, 1);
        assert.ok(!calls.some((q) => q.kind === 'sysbo.entry-save'));
      },
      {
        refreshProjection: (record) => {
          if (unavailable) throw new UiSurfaceResourceFailure(503, 'Unavailable');
          return record;
        },
      },
    );
  }
});

test('WR-03 restores staged memberships and an unfinished collection item independently', async () => {
  for (const invalid of [false, true]) {
    let snapshot;
    await fixture(async (page) => {
      assert.equal(
        page.setRelatedCollectionRows('emailAddresses', [{ address: 'new@example.test' }]),
        true,
      );
      assert.equal(page.content.beginCollectionItem('emailAddresses'), true);
      assert.equal(
        page.content.setCollectionItemField('address', invalid ? 'bad' : 'unfinished@example.test'),
        true,
      );
      if (invalid) assert.equal(page.content.acceptCollectionItem(), false);
      const capture = await page.surface.captureRecovery();
      assert.equal(capture.status, 'captured');
      snapshot = capture.snapshot;
    });
    await fixture(async (page, calls) => {
      await page.surface.restoreRecovery(snapshot);
      assert.deepEqual(page.level.data.relatedCollections.emailAddresses.pendingRows, [
        { address: 'new@example.test' },
      ]);
      assert.equal(
        page.level.data.collectionItemDraft.current.address,
        invalid ? 'bad' : 'unfinished@example.test',
      );
      assert.equal(page.level.data.collectionItemDraft.issue, invalid ? 'invalid' : undefined);
      assert.equal(page.level.state.entry.dirty, true);
      assert.ok(!calls.some((q) => q.kind === 'sysbo.entry-save'));
    });
  }
});

// Exercise the real metadata-declared Panoptes component and owning Entry
// runtime. Only the transport is substituted; persistence is covered by the
// API integration suite. No independent schedule or exception Save is exposed.
test('private Availability drafts remain owned by the Entry and reconcile only its authoritative Save', async () => {
  const { uiEntryTabs } = await import('../../dist/components/entry/EntryMetadata.js');
  const { resolveAvailabilityLayout } =
    await import('../../dist/components/entry/AvailabilityPresentation.js');
  const root = new Ctx2UiRoot({
    clientKind: 'availability-entry-contract',
    clientVersion: '1',
    runtimeMode: 'test',
  });
  const ownerId = '423e4567-e89b-42d3-a456-426614174000';
  const scheduleId = '523e4567-e89b-42d3-a456-426614174000';
  const exceptionId = '623e4567-e89b-42d3-a456-426614174000';
  const employerId = '723e4567-e89b-42d3-a456-426614174000';
  const from = '2027-01-04T08:00:00.000Z';
  const until = '2027-01-04T09:00:00.000Z';
  const normal = {
    weekdays: 'YYYYYnn',
    startTime: 480,
    endTime: 960,
    validFrom: null,
    validUntil: null,
  };
  const exception = { validFrom: from, validUntil: until, available: false, description: null };
  const guard = { name: 'Guard', enabled: true, employerCompanyId: employerId, principalId: null };
  const absent = { status: 'ready', writeAllowed: true, record: null, relatedCollections: {} };
  const committed = {
    ...guard,
    id: ownerId,
    __recordRevision: 'saved-availability',
    __surfaceCapabilities: { read: true, update: true },
    ownedRecords: {
      availability: {
        status: 'ready',
        writeAllowed: true,
        record: { ...normal, id: scheduleId, enabled: true, name: scheduleId },
        relatedCollections: {
          exceptions: collection([
            { ...exception, id: exceptionId, enabled: true, name: exceptionId },
          ]),
        },
      },
    },
  };
  const writes = [];
  let page;
  try {
    root.selectPlatform(resolvePlatform(MANATOS_COMPANY, 'panoptes'));
    const resourcePort = {
      async request(q) {
        if (q.kind === 'sysbo.entry-draft')
          return {
            ...guard,
            __surfaceCapabilities: { create: true },
            ownedRecords: { availability: absent },
          };
        if (q.kind === 'sysbo.entry') return structuredClone(committed);
        if (q.kind === 'sysbo.related') return collection([]);
        if (q.kind === 'sysbo.expression-function') return { value: null };
        if (q.kind === 'sysbo.entry-save') {
          writes.push(structuredClone(q.payload));
          return structuredClone(committed);
        }
        throw new Error('Unexpected request: ' + q.kind);
      },
    };
    async function open(creating) {
      page = new Ctx2UiEntryPageRuntime(root, 'sys-guards', undefined, {
        invocation: { purpose: creating ? 'create' : 'edit', recordId: creating ? 'new' : ownerId },
        enableCreate: true,
        enableUpdate: true,
        resourcePort,
      });
      for (
        let i = 0;
        i < 80 && (page.level.state.entry.loading || page.level.state.entry.calcsPending);
        i++
      )
        await tick();
      assert.equal(page.level.state.entry.loading, false, String(page.level.state.entry.error));
      assert.ok(page.level.data.current, String(page.level.state.entry.error));
      const tab = uiEntryTabs('sys-guards', 'EN', {
        mode: page.level.state.entry.mode,
        permissions: page.level.state.entry.permissions,
        record: page.level.data.current,
        viewKey: page.level.state.entry.uiViewKey,
        runtime: root,
        expressionContext: page.presentationExpressionContext,
      }).find((tab) => tab.id === 'availability');
      const item = tab?.layout.find(
        (layout) => layout.kind === 'component' && layout.component.key === 'availability',
      );
      assert.ok(item, 'the effective owner declares an Availability component');
      page.selectTab(tab.id);
      const scope = resolveAvailabilityLayout(item, 'sys-guards', root);
      const editor = scope?.layout.find(
        (layout) => layout.kind === 'component' && layout.component.key === 'collection-editor',
      );
      assert.ok(editor);
      return { item, editor };
    }
    const resource = () => page.level.data.ownedRecords.availability;
    async function stage({ item, editor }) {
      assert.equal(page.availabilityPresentation(item, 'EN').present, false);
      assert.equal(await page.setAvailabilityPresent(item.layoutId, 'availability', true), true);
      assert.equal(resource().current.id, undefined, 'no fabricated private identity');
      for (const [field, value] of Object.entries(normal))
        assert.equal(page.content.setOwnedRecordField('availability', field, value), true);
      assert.equal(
        page.performCollectionEditorAction(
          editor.layoutId,
          'exceptions',
          { kind: 'add' },
          'availability',
        ),
        true,
      );
      for (const [field, value] of Object.entries(exception))
        assert.equal(page.content.setCollectionItemField(field, value, 'availability'), true);
      assert.equal(
        page.performCollectionEditorAction(
          editor.layoutId,
          'exceptions',
          { kind: 'accept' },
          'availability',
        ),
        true,
      );
      assert.equal(resource().relatedCollections.exceptions.pendingRows.length, 1);
      assert.equal(resource().relatedCollections.exceptions.pendingRows[0].id, undefined);
      assert.equal(page.level.state.entry.dirty, true);
      assert.equal(writes.length, 0, 'private edits have not touched the Save transport');
    }
    await stage(await open(true));
    assert.equal(page.content.cancelOwnedRecordChanges('availability'), true);
    assert.equal(resource().current, null);
    assert.equal(writes.length, 0);
    page.dispose();
    page = undefined;
    // Reopen a new draft: the cancelled private schedule did not escape its Entry.
    await stage(await open(true));
    assert.equal(page.level.state.entry.saveReady, true, JSON.stringify(page.level.state.entry));
    assert.equal((await page.save())?.id, ownerId);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].recordId, null);
    assert.equal(writes[0].record.availabilityId, undefined);
    assert.deepEqual({ ...writes[0].ownedRecords.availability.record }, normal);
    const submitted = writes[0].ownedRecords.availability.relatedCollections.exceptions.rows;
    assert.equal(submitted.length, 1);
    assert.deepEqual({ ...submitted[0] }, exception);
    assert.equal(resource().current.id, scheduleId);
    assert.equal(resource().relatedCollections.exceptions.rows[0].id, exceptionId);
    assert.equal(resource().relatedCollections.exceptions.pendingRows, undefined);
    assert.equal(page.level.state.entry.dirty, false);
    page.dispose();
    page = undefined;
    const { item, editor } = await open(false);
    const member = page.content.collectionItemMembers('exceptions', 'availability')[0];
    assert.equal(
      page.performCollectionEditorAction(
        editor.layoutId,
        'exceptions',
        { kind: 'remove', itemKey: member.key },
        'availability',
      ),
      true,
    );
    assert.deepEqual(resource().relatedCollections.exceptions.pendingRows, []);
    assert.equal(
      await page.setAvailabilityPresent(item.layoutId, 'availability', false, async () => false),
      false,
    );
    assert.equal(resource().current.id, scheduleId);
    assert.equal(
      await page.setAvailabilityPresent(item.layoutId, 'availability', false, async () => true),
      true,
    );
    assert.equal(resource().current, null);
    assert.equal(await page.setAvailabilityPresent(item.layoutId, 'availability', true), true);
    assert.equal(resource().current.id, scheduleId);
    assert.equal(resource().relatedCollections.exceptions.rows[0].id, exceptionId);
    assert.equal(
      page.level.state.entry.dirty,
      false,
      'undoing removal restores the persisted baseline',
    );
    assert.equal(writes.length, 1, 'no autonomous private Save or deletion');
  } finally {
    page?.dispose();
    root.dispose();
  }
});
