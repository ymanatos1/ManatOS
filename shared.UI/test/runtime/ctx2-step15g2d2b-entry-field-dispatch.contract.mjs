/** G2D2B2: native Entry Field semantics, before opening the EJS1 Popup gate. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const newRoot = () =>
  new Ctx2UiRoot({ clientKind: 'g2d2-entry-field', clientVersion: '1', runtimeMode: 'test' });
const port = {
  async request(query) {
    if (query.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
    if (query.kind === 'sysbo.entry')
      return { id: ID, name: 'Alice', enabled: true, __surfaceCapabilities: { update: true } };
    throw Error('Unexpected ' + query.kind);
  },
};
async function mounted(mode = 'edit', permissions = { update: true }) {
  const root = newRoot();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      invocation: { purpose: mode, recordId: ID },
      permissions,
      resourcePort: port,
    });
    for (let i = 0; i < 90 && page.level.state.entry.loading; i++)
      await new Promise((resolve) => setImmediate(resolve));
    assert.equal(page.level.state.entry.loading, false, String(page.level.state.entry.error));
    assert.ok(
      page.embedded.findComponentPath((d) => d.kind === 'field-string' && d.field === 'name'),
    );
    return {
      root,
      page,
      dispose() {
        page.dispose();
        root.dispose();
      },
    };
  } catch (error) {
    page?.dispose();
    root.dispose();
    throw error;
  }
}

test('G2D2B2 registered native Field input commits exactly to original Entry business owner', async () => {
  const t = await mounted();
  try {
    const node = t.page.records.field('current', 'name');
    const result = t.page.dispatchFieldInteraction('name', {
      type: 'control-input',
      control: 'text',
      value: '  Grace  ',
    });
    assert.equal(result.handled, true);
    assert.equal(t.page.level.data.current.name, '  Grace  ');
    assert.strictEqual(t.page.records.field('current', 'name'), node);
    assert.equal(t.page.level.state.fields.name.dirty, true);
    const ignored = t.page.dispatchFieldInteraction(
      'name',
      { type: 'control-input', control: 'text', value: 'Bad' },
      'not-the-existing-layout',
    );
    assert.equal(ignored.handled, false);
    assert.equal(t.page.level.data.current.name, '  Grace  ');
  } finally {
    t.dispose();
  }
});

test('G2D2B2 native registered Field Tools reuse typed policy and Entry history without a second writer', async () => {
  const t = await mounted();
  try {
    await t.page.setField('name', '  Grace  ');
    assert.equal(await t.page.performFieldTool('name', 'copy'), '  Grace  ');
    assert.equal(await t.page.performFieldTool('name', 'trim'), null);
    assert.equal(t.page.level.data.current.name, 'Grace');
    assert.equal(await t.page.performFieldTool('name', 'clear'), null);
    assert.equal(t.page.level.data.current.name, null);
    await t.page.performFieldTool('name', 'revert');
    assert.equal(t.page.level.data.current.name, 'Alice');
  } finally {
    t.dispose();
  }
});

test('G2D2B2 native view does not write even for forged native editable control events', async () => {
  const t = await mounted('view', { update: false });
  try {
    t.page.dispatchFieldInteraction('name', {
      type: 'control-input',
      control: 'text',
      value: 'Forged',
    });
    assert.equal(t.page.level.data.current.name, 'Alice');
    assert.equal(await t.page.performFieldTool('name', 'clear'), null);
    assert.equal(t.page.level.data.current.name, 'Alice');
    assert.equal(await t.page.performFieldTool('name', 'copy'), 'Alice');
  } finally {
    t.dispose();
  }
});

test('G2D2B2 retired native Entry rejects dispatch and cannot mutate reopened owner', async () => {
  const t = await mounted();
  const former = t.page;
  t.dispose();
  const root = newRoot();
  let next;
  try {
    next = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      invocation: { purpose: 'view', recordId: ID },
      resourcePort: port,
    });
    assert.throws(
      () =>
        former.dispatchFieldInteraction('name', {
          type: 'control-input',
          control: 'text',
          value: 'Late',
        }),
      /retired|disposed|inactive/i,
    );
    await assert.rejects(
      () => former.performFieldTool('name', 'clear'),
      /retired|disposed|inactive/i,
    );
    assert.notEqual(next.level.data.current?.name, 'Late');
  } finally {
    next?.dispose();
    root.dispose();
  }
});

test('G2D2B2 reference-input effects cannot bypass unimplemented authorized selection', async () => {
  const root = newRoot();
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-users', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      permissions: { update: true },
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          return {
            id: ID,
            __recordRevision: 'created-revision',
            name: 'Alice',
            principalId: null,
            firstName: 'Alice',
            lastName: 'L',
            __surfaceCapabilities: { update: true },
          };
        },
      },
    });
    for (let i = 0; i < 90 && page.level.state.entry.loading; i++)
      await new Promise((r) => setImmediate(r));
    assert.equal(page.level.state.entry.loading, false, String(page.level.state.entry.error));
    const before = page.level.data.current.principalId;
    assert.throws(
      () =>
        page.dispatchFieldInteraction('principalId', {
          type: 'control-input',
          control: 'text',
          value: ID,
        }),
      /reference.*authorized|reference.*integrated/i,
    );
    assert.equal(page.level.data.current.principalId, before);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('G2D2B2 conflicting component effects never reach native Entry Field state', async () => {
  const t = await mounted();
  try {
    const original = t.page.embedded.dispatchEvent;
    t.page.embedded.dispatchEvent = () => ({
      handled: true,
      consumed: false,
      preventDefault: false,
      effects: [
        { type: 'set-field', field: 'name', value: 'First' },
        { type: 'set-field', field: 'name', value: 'Conflicting' },
      ],
    });
    assert.throws(
      () =>
        t.page.dispatchFieldInteraction('name', {
          type: 'control-input',
          control: 'text',
          value: 'First',
        }),
      /Conflicting.*Field effects/,
    );
    assert.equal(t.page.level.data.current.name, 'Alice');
    t.page.embedded.dispatchEvent = original;
    const originalAction = t.page.embedded.dispatchAction;
    t.page.embedded.dispatchAction = () => [
      { type: 'field-set', field: 'name', value: 'First' },
      { type: 'field-set', field: 'name', value: 'Conflicting' },
    ];
    await assert.rejects(
      () => t.page.performFieldTool('name', 'clear'),
      /Inconsistent.*Tools policy/,
    );
    assert.equal(t.page.level.data.current.name, 'Alice');
    t.page.embedded.dispatchAction = originalAction;
  } finally {
    t.dispose();
  }
});

test('G2D2B2 event callback retiring its own physical surface cannot commit stale effects', async () => {
  const t = await mounted();
  let disposed = false;
  try {
    t.page.embedded.dispatchEvent = () => {
      t.page.surface.dispose();
      disposed = true;
      return {
        handled: true,
        consumed: false,
        preventDefault: false,
        effects: [{ type: 'set-field', field: 'name', value: 'Late' }],
      };
    };
    assert.throws(
      () =>
        t.page.dispatchFieldInteraction('name', {
          type: 'control-input',
          control: 'text',
          value: 'Late',
        }),
      /retired|disposed|inactive/i,
    );
    assert.equal(t.root.context.getNode(t.page.levelPath), null);
    assert.equal(disposed, true);
  } finally {
    t.dispose();
  }
});

test('G2D2B2 native EJS Create facade preserves opt-in and API-grant safety barrier', async () => {
  const root = newRoot();
  let page,
    requests = 0;
  const draft = {
    name: 'Draft',
    fullName: 'Draft Application',
    version: '0.0.1',
    enabled: true,
    __surfaceCapabilities: { create: true },
  };
  try {
    const api = {
      async request(q) {
        if (q.kind === 'sysbo.entry-draft') return draft;
        if (q.kind === 'sysbo.entry-save') {
          requests++;
          return {
            id: ID,
            __recordRevision: 'created-revision',
            name: 'Saved',
            fullName: 'Saved Application',
            version: '0.0.1',
            enabled: true,
          };
        }
        if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
        throw Error('Unexpected ' + q.kind);
      },
    };
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      host: 'popup',
      invocation: { purpose: 'create', recordId: 'new' },
      resourcePort: api,
    });
    for (let i = 0; i < 90 && page.level.state.entry.loading; i++)
      await new Promise((r) => setImmediate(r));
    assert.equal(page.level.state.entry.loading, false);
    await page.setField('name', 'Ready');
    assert.equal(await page.create(), null);
    assert.equal(requests, 0);
  } finally {
    page?.dispose();
    root.dispose();
  }
  const root2 = newRoot();
  let granted;
  try {
    const api = {
      async request(q) {
        if (q.kind === 'sysbo.entry-draft') return draft;
        if (q.kind === 'sysbo.entry-save') {
          requests++;
          return {
            id: ID,
            __recordRevision: 'created-revision',
            name: 'Ready',
            fullName: 'Draft Application',
            version: '0.0.1',
            enabled: true,
          };
        }
        if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
        throw Error('Unexpected ' + q.kind);
      },
    };
    granted = new Ctx2UiEntryPageRuntime(root2, 'sys-applications', undefined, {
      host: 'popup',
      invocation: { purpose: 'create', recordId: 'new' },
      resourcePort: api,
      enableCreate: true,
    });
    for (let i = 0; i < 90 && granted.level.state.entry.loading; i++)
      await new Promise((r) => setImmediate(r));
    await granted.setField('name', 'Ready');
    assert.equal(granted.level.state.entry.saveReady, true);
    assert.equal((await granted.create())?.id, ID);
    assert.equal(requests, 1);
    assert.equal(await granted.create(), null);
  } finally {
    granted?.dispose();
    root2.dispose();
  }
});

test('G2D2B2 native EJS Update facade cannot bypass the default-disabled Save gate', async () => {
  const t = await mounted();
  try {
    await t.page.setField('name', 'Unsaved');
    assert.equal(await t.page.save(), null);
    assert.equal(t.page.level.data.current.name, 'Unsaved');
  } finally {
    t.dispose();
  }
});

test('modern Enum selection reuses the canonical icon spacing in both hosts', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (path) => readFile(new URL('../../../' + path, import.meta.url), 'utf8');
  for (const [templatePath, cssPath] of [
    [
      'shared.UI.NG/src/components/sys-bo/fields/types/EnumField.html',
      'shared.UI.NG/src/components/sys-bo/fields/FieldDisplay.css',
    ],
    [
      'shared.UI.EJS/src/components/entry/fields/types/EnumField.html',
      'shared.UI.EJS/assets/styles/fields/FieldDisplay.css',
    ],
  ]) {
    const template = await read(templatePath);
    const css = await read(cssPath);
    assert.match(template, /class="manatos-field-enum" data-entry-enum-current/);
    assert.match(css, /\.manatos-field-enum\s*\{[^}]*display:\s*inline-flex;[^}]*gap:\s*6px;/);
    assert.match(css, /\.manatos-enum-menu button\s*\{[^}]*display:\s*flex;[^}]*gap:\s*6px;/);
  }
});
