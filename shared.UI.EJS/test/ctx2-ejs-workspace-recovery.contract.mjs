/* global ui:readonly */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { collectComponentTemplates } from './support/component-template-fixtures.mjs';
import {
  openLayoutBrowser,
  skipHeadlessBrowserTests,
} from '../../shared.UI/test/support/entry-form-chromium.mjs';

async function mount(browser) {
  const root = resolve(import.meta.dirname, '../src/components');
  const controls = resolve(root, 'entry/fields/types');
  const { outputFiles } = await build({
    stdin: {
      resolveDir: import.meta.dirname,
      contents: `
    export * from '@manatos/shared-ui';
    export { allSysBOMetadata } from '@manatos/shared/modern';
    export * from '../dist/components/entry/EntryPageHost.js';
    export { BusyOverlay } from '../dist/components/shell/BusyOverlay.js';
    export * from '../dist/components/entry/picture/PictureEditorPopup.js';
    export * from '../dist/components/entry/fields/FieldComponents.js';
    export * from '../dist/components/entry/fields/FormField.js';
    export * from '../dist/components/pages/PageHost.js';
    export * from '../dist/components/administration/ConfigurationPageHost.js';
    export * from '../dist/components/administration/StoragePageHost.js';
    export * from '../../shared.UI/dist/browser/entry-renderer-recovery.js';
  `,
    },
    bundle: true,
    format: 'iife',
    globalName: 'ui',
    write: false,
    platform: 'browser',
    target: 'es2022',
  });
  const templates = [...collectComponentTemplates(root)].map(
    ([name, html]) =>
      '<template data-uis-component-template="' + name + '">' + html + '</template>',
  );
  for (const name of readdirSync(controls).filter((file) => file.endsWith('.html')))
    templates.push(
      '<template data-manatos-field-template="' +
        name.slice(0, -5) +
        '">' +
        readFileSync(resolve(controls, name), 'utf8') +
        '</template>',
    );
  const assets = resolve(import.meta.dirname, '../../shared.UI/dist/browser/rich-text');
  const runtime = readFileSync(resolve(assets, 'rich-text-runtime.js'), 'utf8');
  const editor = readFileSync(resolve(assets, 'rich-text-crepe-entry.js'), 'utf8');
  // Give the real editor bundle a document-local URL for the offline CDP fixture.
  const url = await browser.evaluate(
    'URL.createObjectURL(new Blob([' + JSON.stringify(editor) + '],{type:"text/javascript"}))',
  );
  await browser.evaluate(
    'document.body.innerHTML=' +
      JSON.stringify(templates.join('') + '<main></main><style>.d-none{display:none}</style>') +
      ';true',
  );
  await browser.evaluate(
    runtime.replace('/_manatos/rich-text/rich-text-crepe-entry.js', url) + '\n;true',
  );
  await browser.evaluate(outputFiles[0].text + '\n;true');
}

async function entryReplay() {
  const root = new ui.Ctx2UiRoot({
    clientKind: 'browser',
    clientVersion: '1',
    runtimeMode: 'test',
  });
  const id = '123e4567-e89b-42d3-a456-426614174000';
  const scope = document.querySelector('main');
  const tick = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const open = async () => {
    const page = new ui.Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      invocation: { purpose: 'edit', recordId: id },
      permissions: { update: true },
      enableUpdate: true,
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          if (q.kind !== 'sysbo.entry') throw Error('Unexpected request ' + q.kind);
          return {
            id,
            name: 'Original',
            fullName: 'Application',
            version: '1.2.3',
            details: 'Original details',
            enabled: true,
            __recordRevision: 'revision',
            __surfaceCapabilities: { read: true, update: true },
          };
        },
      },
    });
    while (page.level.state.entry.loading) await tick();
    scope.innerHTML = ui.renderEntryPageHost();
    const host = ui.mountCtx2EntryPageHost(scope, root, page, 'sys-applications', id);
    await tick();
    return { page, host };
  };
  const query = (selector) => scope.querySelector(selector);
  const old = await open();
  // Exercise an actual decoded two-picture batch before the Entry is captured.
  const canvas = document.createElement('canvas');
  canvas.width = 120;
  canvas.height = 100;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'red';
  ctx.fillRect(0, 0, 120, 100);
  const bytes = await new Promise((resolve) => canvas.toBlob(resolve));
  const files = ['first', 'second'].map(
    (name, index) =>
      new File([bytes], name + '.png', { type: 'image/png', lastModified: index + 1 }),
  );
  const policy = ui.pictureEditorPolicy('sys-applications', 'pictures', root);
  const picture = (sources) =>
    new ui.PictureEditorPopup(
      root,
      old.page.levelPath,
      'pictures',
      sources,
      true,
      policy,
      'EN',
      async () => {
        throw Error('Recovery must not accept pictures');
      },
      () => {},
      () => false,
      () => {},
      () => false,
      () => null,
      () => [],
      () => {},
      () => 100,
      old.page.surface,
    );
  const wait = async (predicate) => {
    for (let i = 0; i < 240 && !predicate(); i++) await tick();
    if (!predicate()) throw Error('Mounted editor did not become ready');
  };
  const editor = picture(files);
  editor.open();
  await wait(() => editor.loaded && !editor.busy);
  await editor.switchFile(1);
  const zoom = editor.dialog.querySelector('[data-picture-zoom]');
  zoom.value = '2';
  zoom.dispatchEvent(new Event('input', { bubbles: true }));
  const photo = await editor.surface.captureRecovery();
  if (photo.status !== 'captured') throw Error('Picture capture failed ' + photo.reason);
  editor.dispose();
  const replacement = picture(ui.pictureRecoveryFiles(photo.snapshot.state, policy));
  replacement.open();
  await replacement.surface.restoreRecovery(photo.snapshot);
  if (
    replacement.index !== 1 ||
    replacement.dialog.querySelector('[data-picture-zoom]').value !== '2'
  )
    throw Error('Picture renderer did not restore batch/zoom');
  replacement.dispose();

  const initialTab = old.page.level.state.entry.activeTab;
  old.page.selectTab('details');
  await tick();
  const rich = query('[data-entry-field="details"] [data-rich-text-field]');
  if (!rich) throw Error('Missing RichText Field');
  rich.querySelector('[data-rich-text-mode="visual"]').click();
  await wait(() => rich.querySelector('.ProseMirror'));
  await tick();
  const clean = await old.page.surface.captureRecovery();
  if (clean.status !== 'captured' || clean.snapshot.hasChanges)
    throw Error('Clean editor marked dirty or blocked');
  const visual = rich.querySelector('.ProseMirror');
  visual.focus();
  document.execCommand('insertText', false, 'Recovered ');
  const dirty = await old.page.surface.captureRecovery();
  if (
    dirty.status !== 'captured' ||
    !dirty.snapshot.hasChanges ||
    !old.page.level.data.current.details.includes('Recovered')
  )
    throw Error(
      'Visual input not captured ' +
        JSON.stringify([
          dirty.status,
          dirty.reason,
          dirty.snapshot?.hasChanges,
          old.page.level.data.current.details,
          visual.textContent,
          visual.isContentEditable,
          document.activeElement === visual,
        ]),
    );
  old.page.selectTab(initialTab);
  await tick();
  const field = query('[data-entry-field="name"] input[data-entry-control]');
  field.focus();
  field.value = 'Edited';
  field.dispatchEvent(new Event('input', { bubbles: true }));
  await tick();
  const version = query('[data-version-part="minor"]');
  version.focus();
  version.value = '002';
  const captured = await old.page.surface.captureRecovery();
  if (captured.status !== 'captured') throw Error('Capture failed ' + captured.reason);
  old.host.destroy();
  const next = await open();
  await next.page.surface.restoreRecovery(captured.snapshot);
  await tick();
  const recovered = query('[data-version-part="minor"]');
  const result = [
    next.page.level.data.original.name,
    next.page.level.data.current.name,
    next.page.level.data.current.version,
    recovered.value,
    document.activeElement === recovered,
    next.page.level.data.current.details.includes('Recovered'),
    !!query('[data-entry-field="details"] .ProseMirror'),
  ];
  next.host.destroy();
  root.dispose();
  return result;
}

const browserTest = skipHeadlessBrowserTests ? test.skip : test;

browserTest(
  'WR-03 EJS native Entry, visual Markdown and Picture batch round-trip after remount',
  async () => {
    const browser = await openLayoutBrowser();
    try {
      await mount(browser);
      assert.deepEqual(await browser.evaluate('(' + entryReplay.toString() + ')()'), [
        'Original',
        'Edited',
        '1.2.3',
        '002',
        true,
        true,
        true,
      ]);
    } finally {
      await browser.close();
    }
  },
);

async function fieldFamilies() {
  const root = new ui.Ctx2UiRoot({
    clientKind: 'browser',
    clientVersion: '1',
    runtimeMode: 'test',
  });
  const scope = document.querySelector('main');
  const id = '123e4567-e89b-42d3-a456-426614174000';
  const values = {
    guid: id,
    string: 'abc',
    boolean: true,
    enum: null,
    reference: null,
    email: 'a@example.org',
    telephone: '+302101234567',
    number: 12,
    date: '2026-12-17',
    datetime: '2026-12-17T10:20:00.000Z',
    duration: { years: 1, months: 2, days: 3 },
    version: '1.2.3',
    picture: null,
    pictures: [],
    richText: '**Hello**',
  };
  const result = [];
  for (const [kind, value] of Object.entries(values)) {
    const candidates = Object.keys(ui.allSysBOMetadata).flatMap((entity) =>
      Object.entries(root.entityMetadata(entity)?.fieldDefinition ?? {})
        .filter(([, field]) => field.type === kind && !field.sensitive)
        .map(([field, definition]) => ({ entity, field, definition })),
    );
    const candidate =
      candidates.find(({ definition }) => !definition.readOnly && !definition.generated) ||
      candidates[0];
    if (!candidate) throw Error('Missing metadata ' + kind);
    const { entity, field, definition } = candidate;
    const state = {
      visible: true,
      editable: !definition.readOnly && !definition.generated,
      dirty: false,
      valid: true,
      issues: [],
    };
    const presentation = ui.uiEntryFieldPresentation(
      entity,
      field,
      value,
      'EN',
      undefined,
      id,
      {},
      state,
      undefined,
      undefined,
      undefined,
      root,
    );
    const fieldView = { ...presentation, layoutId: 'field' };
    if (!presentation || ui.uiEntryNativeFieldKind(fieldView) !== kind)
      throw Error('Invalid Field fixture ' + kind + ' ' + entity + '.' + field);
    const level = { state: { fields: { [field]: state } }, data: { current: { [field]: value } } };
    const mount = () => {
      scope.innerHTML = ui.renderFormField(fieldView, root);
      ui.mountEntryFieldControls(scope);
      ui.updateEntryFieldControl(
        scope.querySelector('[data-entry-field]'),
        fieldView,
        undefined,
        root,
      );
    };
    mount();
    const bridge = {
      root: scope,
      ready: () => true,
      refresh: () => {},
      language: () => 'EN',
      retainInput: ui.retainEntryFieldInput,
    };
    const clean = ui.readEntryRenderer(bridge, level, entity, root, false);
    if (clean.inputs.length)
      throw Error('Clean projection differed ' + kind + ' ' + JSON.stringify(clean.inputs));
    const input = scope.querySelector(
      'input:not([type="checkbox"]):not([type="file"]), textarea[data-entry-control]',
    );
    if (
      state.editable &&
      input &&
      !input.disabled &&
      !input.readOnly &&
      [
        'string',
        'email',
        'telephone',
        'number',
        'date',
        'datetime',
        'duration',
        'version',
        'richText',
      ].includes(kind)
    ) {
      input.focus();
      input.value =
        kind === 'date'
          ? '2026-12-18'
          : kind === 'datetime'
            ? '2026-12-18T10:00'
            : kind === 'email'
              ? 'draft@example.org'
              : kind === 'telephone'
                ? '+302109876543'
                : ['number', 'version', 'duration'].includes(kind)
                  ? '7'
                  : 'unfinished';
      if (kind === 'version') scope.querySelector('[data-version-part="patch"]').value = '009';
      const snapshot = ui.readEntryRenderer(bridge, level, entity, root, true);
      if (snapshot.inputs.length !== (kind === 'version' ? 2 : 1))
        throw Error('Provisional input missing ' + kind);
      ui.disposeEntryFieldControls(scope);
      mount();
      await ui.restoreEntryRenderer(bridge, level, entity, root, snapshot, () => true);
      // The next host paint must preserve every restored part even when the
      // restored Entry becomes the parent of another focused surface.
      ui.updateEntryFieldControl(
        scope.querySelector('[data-entry-field]'),
        fieldView,
        undefined,
        root,
      );
      if (
        JSON.stringify(ui.readEntryRenderer(bridge, level, entity, root, true)) !==
        JSON.stringify(snapshot)
      )
        throw Error('Field restore differs ' + kind);
    }
    result.push(kind);
    ui.disposeEntryFieldControls(scope);
  }
  root.dispose();
  return result.sort();
}

browserTest(
  'WR-03 all fifteen EJS Field families use canonical projection and provisional input recovery',
  async () => {
    const browser = await openLayoutBrowser();
    try {
      await mount(browser);
      assert.deepEqual(await browser.evaluate('(' + fieldFamilies.toString() + ')()'), [
        'boolean',
        'date',
        'datetime',
        'duration',
        'email',
        'enum',
        'guid',
        'number',
        'picture',
        'pictures',
        'reference',
        'richText',
        'string',
        'telephone',
        'version',
      ]);
    } finally {
      await browser.close();
    }
  },
);

async function administrationReplay() {
  const scope = document.querySelector('main');
  const prototype = ui.UiBrowserAdministrationClient.prototype;
  const settings = [
    {
      id: 'size',
      name: 'Size',
      group: 'UI',
      value: '10',
      valueType: 'number',
      editable: true,
      enabled: true,
      sensitive: false,
      restartRequired: false,
    },
  ];
  const configuration = (id) => ({
    id,
    name: id,
    adapterId: 'a',
    sequence: 1,
    stage: 'ready',
    status: 'ready',
    settings: {},
    configuredSecretKeys: [],
  });
  prototype.configurations = async () => settings;
  prototype.storage = async () => ({
    currentConfigurationId: 'old',
    selectedConfigurationId: 'old',
    runningConfigurationId: 'old',
    configurations: [configuration('old'), configuration('new')],
    adapters: [{ id: 'a', name: 'Local', runtimeAvailable: true, capabilities: [], tabs: [] }],
    debugging: { apiStorageContextEnabled: false, outputDirectory: '/old' },
  });
  for (const name of [
    'setConfigurationValue',
    'selectStorageConfiguration',
    'updateStorageDebugging',
  ])
    prototype[name] = async () => {
      throw Error('Recovery must not submit ' + name);
    };
  const tick = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const open = async (kind) => {
    let host;
    if (kind === 'configuration') {
      scope.innerHTML = ui.renderConfigurationPageHost();
      host = ui.mountConfigurationPageHost(scope, () => 'EN', false);
    } else {
      scope.innerHTML = ui.renderStoragePageHost();
      host = ui.mountStoragePageHost(scope, () => 'EN', false, {});
    }
    await tick();
    const capability = ui.uiOrdinaryPageRecovery(() => ({
      route: { kind: 'administration', path: host.recovery.path },
      content: host.recovery,
    }));
    return { host, capability };
  };
  const set = (selector, value) => {
    const control = scope.querySelector(selector);
    if (!control) throw Error('Missing administration control ' + selector);
    control.value = value;
    control.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const result = [];
  for (const kind of ['configuration', 'storage']) {
    const old = await open(kind);
    if (kind === 'configuration') set('[data-configuration-input="size"]', '23');
    else {
      scope.querySelector('[data-storage-next-option="new"]').click();
      set('[data-storage-debug-path]', '/draft');
    }
    const captured = old.capability.capture();
    if (captured.status !== 'captured' || !captured.snapshot.hasChanges)
      throw Error('Administration draft not captured ' + kind);
    old.host.destroy();
    const next = await open(kind);
    await next.capability.apply(captured.snapshot.state, captured.snapshot.invocation);
    const ok = next.capability.verify(captured.snapshot.state, captured.snapshot.invocation);
    next.host.destroy();
    result.push(ok);
  }
  return result;
}

browserTest(
  'WR-03 EJS administration PageHosts restore real unapplied settings after remount',
  async () => {
    const browser = await openLayoutBrowser();
    try {
      await mount(browser);
      assert.deepEqual(await browser.evaluate('(' + administrationReplay.toString() + ')()'), [
        true,
        true,
      ]);
    } finally {
      await browser.close();
    }
  },
);

browserTest(
  'EJS reconnection keeps the workspace visible behind a blocking native modal and hands off to capture',
  async () => {
    const browser = await openLayoutBrowser();
    try {
      await mount(browser);
      const result = await browser.evaluate(`(() => {
      const page = document.querySelector('main');
      page.innerHTML = '<button>Edit</button>';
      const control = page.querySelector('button');
      const busy = new ui.UiBusyRuntime();
      const overlay = new ui.BusyOverlay(document, busy, () => 'EN');
      try {
        busy.updateReconnection(true, true, 1);
        const dialog = document.querySelector('.manatos-busy-panel');
        control.focus();
        const first = [dialog.matches(':modal'), document.activeElement !== control, !page.hidden, dialog.querySelector('h2').textContent, dialog.querySelector('p').textContent];
        busy.updateReconnection(true, true, 2);
        const second = dialog.querySelector('p').textContent;
        const finishCapture = busy.begin({ title: '@CM.CapturingWorkspace' });
        busy.updateReconnection(false, true, 3);
        const capture = [dialog.matches(':modal'), dialog.querySelector('h2').textContent];
        finishCapture();
        return { first, second, capture, closed: !dialog.open };
      } finally {
        overlay.destroy();
      }
    })()`);
      assert.deepEqual(result.first.slice(0, 3), [true, true, true]);
      assert.match(result.first[3], /Reconnecting/);
      assert.match(result.first[4], /1\/3/);
      assert.match(result.second, /2\/3/);
      assert.equal(result.capture[0], true);
      assert.match(result.capture[1], /Preserving your workspace/);
      assert.equal(result.closed, true);
    } finally {
      await browser.close();
    }
  },
);
