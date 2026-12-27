/** EJS1 15G2A: native List mounting preflight and one-owner boundaries.
 * Full DOM/HTTP acceptance remains a subsequent G2 cutover gate. */
import test from 'node:test';
import { Window } from 'happy-dom';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  collectComponentTemplates,
  isComponentTemplatePath,
} from './support/component-template-fixtures.mjs';
import assert from 'node:assert/strict';
import {
  Ctx2UiListRuntime,
  Ctx2UiRoot,
  createUiFieldBehavior,
  uiListFilterFields,
} from '@manatos/shared-ui';
import {
  MANATOS_COMPANY,
  compileExpression,
  createRuntimeUserContext,
  createRuntimeUserPermissions,
  evaluateCompiledExpressionScoped,
  recordEvalEnvironment,
} from '@manatos/shared/modern';
import {
  mountCtx2ListPageHost,
  mountListPageHostWithRuntime,
  renderListPageHost,
} from '../dist/index.js';
import { mountListPageHost } from '../dist/components/list/ListPageHost.js';
import { renderListCell } from '../dist/components/list/ListCell.js';
import { updateListSuperFilters } from '../dist/components/list/header/ListSuperFilters.js';
import { updateListFilter } from '../dist/components/list/header/ListFilter.js';
import { mountListNativeInteractions } from '../dist/components/list/ListNativeInteractions.js';
const root = () =>
  new Ctx2UiRoot({ clientKind: 'EJS1-native-host', clientVersion: '1', runtimeMode: 'test' });
const emptyScope = { querySelector: () => null };

test('EJS template fixtures load identical Entry and List HTML across host path separators', () => {
  assert.equal(isComponentTemplatePath('/src/components/entry/templates/EntryTab.html'), true);
  assert.equal(isComponentTemplatePath(String.raw`C:\src\entry\templates\EntryTab.html`), true);
  assert.equal(isComponentTemplatePath('/src/components/templates-old/EntryTab.html'), false);
  const componentRoot = join(dirname(fileURLToPath(import.meta.url)), '../src/components');
  const templates = collectComponentTemplates(componentRoot);
  for (const name of [
    'EntryTab',
    'EntryPageHost',
    'ListFilter',
    'ListSuperFilters',
    'EntryAction',
  ]) {
    assert.ok(templates.get(name)?.trim(), `Missing fixture ${name}`);
  }
});

test('15G2 EJS1 exports only native List mount; isolated legacy oracle remains separately callable', () => {
  assert.equal(typeof mountListPageHost, 'function');
  assert.equal(typeof mountListPageHostWithRuntime, 'function');
  assert.equal(typeof mountCtx2ListPageHost, 'function');
});

test('15G2 EJS1 native List requires its actual DOM mount before making a CTX2 owner', () => {
  const owner = root();
  try {
    assert.throws(
      () => mountCtx2ListPageHost(emptyScope, owner, 'sys-users'),
      /List page host is not mounted/,
    );
    assert.equal(owner.context.getNode('ctx.ui.level'), null);
  } finally {
    owner.dispose();
  }
});

test('15G2 EJS1 rejects Popup List without physical native parent, before DOM or CTX writes', () => {
  const owner = root();
  try {
    assert.throws(
      () => mountCtx2ListPageHost(emptyScope, owner, 'sys-users', 'EN', { host: 'popup' }),
      /requires its CTX2 parent owner/,
    );
    assert.equal(owner.context.getNode('ctx.ui.level'), null);
  } finally {
    owner.dispose();
  }
});

test('15G2 EJS1 native and legacy mounts share actual unchanged List/child HTML templates', () => {
  const componentRoot = join(dirname(fileURLToPath(import.meta.url)), '../src/components');
  const templates = collectComponentTemplates(componentRoot);
  const previous = globalThis.document;
  globalThis.document = {
    querySelector(selector) {
      const match = /^template\[data-uis-component-template="([A-Za-z][A-Za-z0-9]*)"\]$/.exec(
        selector,
      );
      return match && templates.has(match[1]) ? { innerHTML: templates.get(match[1]) } : null;
    },
  };
  try {
    const markup = renderListPageHost('EN');
    assert.match(markup, /data-list-page-host/);
    assert.match(markup, /data-list-layout="ListHeader"/);
    assert.match(markup, /data-list-layout="ListSuperFilters"/);
    assert.ok(
      markup.indexOf('data-list-count') < markup.indexOf('data-list-layout="ListSuperFilters"'),
    );
    assert.ok(
      markup.indexOf('data-list-refresh') < markup.indexOf('data-list-layout="ListSuperFilters"') &&
        markup.indexOf('data-list-layout="ListSuperFilters"') <
          markup.indexOf('data-list-toggle-filters'),
    );
    assert.match(markup, /data-list-layout="ListPagination"/);
    assert.match(markup, /data-list/);
    assert.doesNotMatch(markup, /<!--\s*UIS:(?:List|Header|Pagination)\s*-->/);
  } finally {
    globalThis.document = previous;
  }
});

test('native EJS1 Page/Popup List and Entry Popup use live CTX2 platform on requests', () => {
  const components = join(dirname(fileURLToPath(import.meta.url)), '../src/components');
  const nativeList = readFileSync(join(components, 'list/Ctx2ListPageHost.ts'), 'utf8');
  const nativeEntryPopup = readFileSync(join(components, 'entry/EntryPopupHost.ts'), 'utf8');
  assert.match(
    nativeList,
    /createUiBrowserSurfaceResourcePort\(fetch, \(\) => root\.currentPlatformId\)/,
  );
  assert.match(
    nativeEntryPopup,
    /createUiBrowserSurfaceResourcePort\(fetch, \(\) => this\.tree\.currentPlatformId\)/,
  );
});

test('super-filter buttons render localized captions with icons and retain selection', () => {
  const element = (tagName) => ({
    tagName,
    dataset: {},
    children: [],
    attributes: new Map(),
    append(child) {
      this.children.push(child);
    },
    replaceChildren(...children) {
      this.children = children;
    },
    setAttribute(name, value) {
      this.attributes.set(name, value);
    },
  });
  const region = element('div');
  region.ownerDocument = { createElement: element };
  region.querySelectorAll = () =>
    region.children.flatMap((group) =>
      group.children.filter((child) => child.dataset.listSuperFilterAction),
    );
  const tool = { querySelector: () => null };
  const host = {
    ownerDocument: region.ownerDocument,
    querySelector: (selector) =>
      selector === '[data-list-layout="ListSuperFilters"]' ? tool : region,
  };
  const option = { value: true, label: { EN: 'Enabled', EL: 'Ενεργός' }, selected: true };
  const group = { id: 'enabled', label: 'Enabled', visible: true, options: [option] };
  const level = {
    state: { list: { superFilters: [group] } },
    control: {
      invocation: { entityName: 'sysUsers', presentation: {}, behavior: { selection: 'none' } },
    },
  };
  updateListSuperFilters(host, level, 'EN');
  const [button] = region.querySelectorAll();
  assert.equal(button.title, 'Enabled');
  assert.equal(button.attributes.get('aria-label'), 'Enabled');
  assert.equal(button.attributes.get('aria-pressed'), 'true');
  assert.equal(button.children.length, 2);
  assert.equal(button.children[0].tagName, 'i');
  assert.equal(button.children[0].className, 'bi bi-funnel');
  assert.equal(button.children[0].attributes.get('aria-hidden'), 'true');
  assert.equal(button.children[1].textContent, 'Enabled');
  assert.equal(button.dataset.listSuperFilterAction, 'enabled:0');
  option.disabled = true;
  updateListSuperFilters(host, level, 'EN');
  assert.equal(button.disabled, true);
  assert.equal(button.attributes.get('aria-pressed'), 'true');
  option.disabled = false;
  option.selected = false;
  updateListSuperFilters(host, level, 'EN');
  assert.equal(button.disabled, false);
  assert.strictEqual(region.querySelectorAll()[0], button);
  assert.equal(button.attributes.get('aria-pressed'), 'false');
  updateListSuperFilters(host, level, 'EL');
  const [localized] = region.querySelectorAll();
  assert.equal(localized.title, 'Ενεργός');
  assert.equal(localized.children[1].textContent, 'Ενεργός');
  assert.equal(localized.attributes.get('aria-label'), 'Ενεργός');
  assert.equal(localized.attributes.get('aria-pressed'), 'false');
});

test('super-filter presentation is shared globally by both modern hosts, including non-entity popups', () => {
  const repo = join(dirname(fileURLToPath(import.meta.url)), '../..');
  const read = (file) => readFileSync(join(repo, file), 'utf8');
  const common = 'shared.UI/src/pages/entities/UISActionButtons.css';
  const css = read(common);
  assert.match(css, /\.manatos-list-super-filters\[hidden\]\s*\{\s*display: none;/);
  const selected =
    "button.manatos-list-btn.manatos-list-super-filter[aria-pressed='true']:not(:disabled)";
  assert.ok(css.includes(selected));
  assert.ok(css.indexOf(selected) > css.indexOf('.manatos-list-btn:hover:not(:disabled)'));
  assert.match(css, /\.manatos-list-super-filter\[aria-pressed='false'\]/);
  assert.ok(read('ui.NG1/angular.json').includes('../' + common));
  assert.ok(
    read('ui.EJS1/views/index.ejs').includes('/_manatos/pages/entities/UISActionButtons.css'),
  );
  for (const file of [
    'shared.UI/src/pages/entities/Styles.css',
    'shared.UI.NG/src/components/sys-bo/list/List.css',
    'shared.UI.EJS/assets/styles/list/List.css',
  ]) {
    assert.doesNotMatch(read(file), /\.manatos-list-super-filter\[aria-pressed/);
  }
});

test('native button and icon clicks drive canonical List queries, including an empty result and replacement scope', async () => {
  const owner = root();
  const enumItems = owner.enumItems.bind(owner);
  owner.enumItems = (key) => {
    const items = enumItems(key);
    if (key !== 'SysPlatform' || !items) return items;
    return ['protocrm', 'panoptes'].flatMap((value) =>
      items.filter((item) => item.value === value),
    );
  };
  const entityUIMetadata = owner.entityUIMetadata.bind(owner);
  owner.entityUIMetadata = (key) => {
    const ui = entityUIMetadata(key);
    return key === 'sys-users' && ui ? { ...ui, superFilters: ['role'] } : ui;
  };
  const actor = { id: 'list-actor', name: 'Actor', role: 'Admin' };
  owner.selectPlatform(MANATOS_COMPANY.platforms.find((p) => p.id === 'panoptes'));
  owner.setUser(
    createRuntimeUserContext(
      actor,
      createRuntimeUserPermissions(
        actor.role,
        { protocrm: { platformAccess: true }, panoptes: { platformAccess: true } },
        { 'sys-users': { read: true } },
      ),
    ),
  );
  const records = [
    {
      id: '00000000-0000-4000-8000-000000000001',
      name: 'CRM',
      platformId: 'protocrm',
      role: 'Admin',
    },
    {
      id: '00000000-0000-4000-8000-000000000002',
      name: 'Panoptes',
      platformId: 'panoptes',
      role: 'User',
    },
  ];
  const requests = [];
  const port = {
    async request(request) {
      assert.equal(request.kind, 'sysbo.list');
      requests.push(request);
      const source = request.query.listExceptions;
      const predicate = source ? compileExpression(source) : undefined;
      const items = predicate
        ? records.filter(
            (row) =>
              evaluateCompiledExpressionScoped(
                predicate,
                row,
                row,
                { source: 'other', purpose: 'EJS native route' },
                { environment: recordEvalEnvironment },
              ) !== true,
          )
        : records;
      return {
        items,
        paging: { total: items.length, page: 1, pageSize: 10, totalPages: 1 },
        references: {},
        imageVariants: {},
      };
    },
  };
  const originalElement = globalThis.Element;
  const originalNode = globalThis.Node;
  const doc = new EventTarget();
  const listeners = new Map();
  class ElementFixture {
    dataset = {};
    attributes = new Map();
    children = [];
    parent = null;
    ownerDocument = doc;
    constructor(tagName) {
      this.tagName = tagName;
    }
    append(child) {
      child.parent = this;
      this.children.push(child);
    }
    replaceChildren(...children) {
      for (const child of this.children) child.parent = null;
      this.children = [];
      for (const child of children) this.append(child);
    }
    setAttribute(name, value) {
      this.attributes.set(name, value);
    }
    getAttribute(name) {
      if (name === 'data-list-super-filter-action')
        return this.dataset.listSuperFilterAction ?? null;
      return this.attributes.get(name) ?? null;
    }
    closest(selector) {
      if (selector === '[data-list-super-filter-action]' && this.dataset.listSuperFilterAction)
        return this;
      return this.parent?.closest(selector) ?? null;
    }
    contains(node) {
      return node === this || this.children.some((child) => child.contains(node));
    }
  }
  doc.createElement = (tagName) => new ElementFixture(tagName);
  const host = new ElementFixture('section');
  const region = new ElementFixture('div');
  host.append(region);
  const tool = { querySelector: () => null };
  host.querySelector = (selector) =>
    selector === '[data-list-layout="ListSuperFilters"]' ? tool : region;
  region.querySelectorAll = () =>
    region.children.flatMap((group) =>
      group.children.filter((child) => child.dataset.listSuperFilterAction),
    );
  host.addEventListener = (type, listener) => listeners.set(type, listener);
  host.removeEventListener = (type) => listeners.delete(type);
  globalThis.Element = ElementFixture;
  globalThis.Node = ElementFixture;
  let runtime, release, unsubscribe;
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const mount = () => {
    runtime = new Ctx2UiListRuntime(owner, 'sys-users', port);
    const render = () => updateListSuperFilters(host, runtime.level, 'EN');
    render();
    unsubscribe = runtime.subscribe(render);
    release = mountListNativeInteractions(host, runtime, undefined, () => runtime.isActive);
  };
  const state = (group = 'platform') =>
    region
      .querySelectorAll()
      .filter((button) => button.dataset.listSuperFilterAction.startsWith(group + ':'))
      .map((button) => button.attributes.get('aria-pressed'));
  async function click(index, icon = false) {
    const button = region.querySelectorAll()[index];
    const count = requests.length;
    listeners.get('click')({
      type: 'click',
      target: icon ? button.children[0] : button,
      cancelable: true,
      preventDefault() {},
      stopPropagation() {},
    });
    await tick();
    assert.equal(requests.length, count + 1);
    assert.equal(runtime.level.state.list.loading, false);
    assert.strictEqual(region.querySelectorAll()[index], button);
  }
  try {
    mount();
    await tick();
    assert.deepEqual(state(), ['false', 'true']);
    assert.equal(runtime.level.state.list.total, 1);
    await click(0, true);
    assert.deepEqual(state(), ['true', 'true']);
    assert.equal(runtime.level.state.list.total, 2);
    assert.equal(requests.at(-1).query.listExceptions, undefined);
    await click(1);
    assert.deepEqual(state(), ['true', 'false']);
    assert.deepEqual(
      runtime.level.data.list.map((row) => row.name),
      ['CRM'],
    );
    await click(0, true);
    assert.deepEqual(state(), ['false', 'false']);
    assert.equal(runtime.level.state.list.total, 0);
    assert.equal(runtime.level.state.list.loadSucceeded, true);
    await click(1);
    assert.deepEqual(state(), ['false', 'true']);
    assert.deepEqual(
      runtime.level.data.list.map((row) => row.name),
      ['Panoptes'],
    );
    owner.selectPlatform(MANATOS_COMPANY.platforms.find((p) => p.id === 'protocrm'));
    assert.equal(runtime.isActive, false);
    release();
    unsubscribe();
    runtime.dispose();
    mount();
    await tick();
    assert.deepEqual(state(), ['true', 'false']);
    assert.deepEqual(
      runtime.level.data.list.map((row) => row.name),
      ['CRM'],
    );
    await click(1, true);
    assert.deepEqual(state(), ['true', 'true']);
    assert.equal(runtime.level.state.list.total, 2);
    assert.ok(state('role').length > 1);
    assert.ok(state('role').every((selected) => selected === 'true'));
    const adminIndex = runtime.level.state.list.superFilters
      .find((group) => group.id === 'role')
      .options.findIndex((option) => option.value === 'Admin');
    const buttonIndex = region
      .querySelectorAll()
      .findIndex((button) => button.dataset.listSuperFilterAction === 'role:' + adminIndex);
    assert.ok(buttonIndex >= 0);
    await click(buttonIndex, true);
    assert.equal(state('role')[adminIndex], 'false');
    assert.deepEqual(state(), ['true', 'true']);
    assert.deepEqual(
      runtime.level.data.list.map((row) => row.name),
      ['Panoptes'],
    );
  } finally {
    release?.();
    unsubscribe?.();
    runtime?.dispose();
    owner.dispose();
    globalThis.Element = originalElement;
    globalThis.Node = originalNode;
  }
});

test('selector footer renders Clear only for an invocation allowing an empty result', async () => {
  const { renderSurfaceActions } = await import('../dist/components/surfaces/SurfaceActions.js');
  assert.doesNotMatch(
    renderSurfaceActions('list', 'popup', 'sys-users', 'EN'),
    /data-surface-action="clear"/,
  );
  assert.match(
    renderSurfaceActions('list', 'popup', 'sys-users', 'EN', [], '', true),
    /data-surface-action="clear"/,
  );
  assert.match(renderSurfaceActions('list', 'popup', 'sys-users', 'EL', [], '', true), /Κενό/);
  assert.equal(renderSurfaceActions('list', 'page', 'sys-users', 'EN', [], '', true), '');
});

test('P3 EJS1 ListCell renders permission explanations with the current language and safe parameters', () => {
  const templates = collectComponentTemplates(
    join(dirname(fileURLToPath(import.meta.url)), '../src/components'),
  );
  const previous = globalThis.document;
  globalThis.document = {
    querySelector(selector) {
      const match = /^template\[data-uis-component-template="([A-Za-z][A-Za-z0-9]*)"\]$/.exec(
        selector,
      );
      return match && templates.has(match[1]) ? { innerHTML: templates.get(match[1]) } : null;
    },
  };
  const owner = root();
  try {
    const column = { field: 'create', caption: 'Create' };
    const behavior = createUiFieldBehavior('user-entity-permissions', 'create', owner);
    const row = {
      create: 'scoped',
      __fieldExplanations: {
        create: [
          {
            code: 'panoptesUserCreate',
            organizationName: 'PHOENIX & "Company"',
            allowedValues: ['User'],
          },
        ],
      },
    };
    const render = (language, record = row) =>
      renderListCell(behavior, 'create', record.create, 0, language, record, {}, column);
    const en = render('EN');
    const el = render('EL');
    assert.match(en, /title="Create Users in Panoptes/);
    assert.match(el, /title="Δημιουργία χρηστών στον Πανόπτη/);
    assert.match(en, /Allowed User roles: User\./);
    assert.match(el, /Επιτρεπόμενοι ρόλοι χρηστών: Χρήστης\./);
    for (const html of [en, el]) {
      assert.match(html, /PHOENIX &amp; &quot;Company&quot;/);
      assert.equal((html.match(/manatos-field-badge--warning/g) ?? []).length, 1);
    }
    assert.doesNotMatch(render('EN', { create: 'scoped' }), /title="/);
  } finally {
    owner.dispose();
    globalThis.document = previous;
  }
});

function filterDocument() {
  const templates = collectComponentTemplates(
    join(dirname(fileURLToPath(import.meta.url)), '../src/components'),
  );
  const win = new Window();
  const doc = win.document;
  const previous = new Map(
    [
      'document',
      'HTMLElement',
      'HTMLInputElement',
      'HTMLSelectElement',
      'HTMLTextAreaElement',
      'Event',
      'Node',
      'Element',
    ].map((key) => [key, globalThis[key]]),
  );
  for (const key of previous.keys()) globalThis[key] = win[key];
  for (const [name, html] of templates) {
    const template = doc.createElement('template');
    template.dataset.uisComponentTemplate = name;
    template.innerHTML = html;
    doc.body.append(template);
  }
  for (const name of ['TextField', 'EnumField']) {
    const template = doc.createElement('template');
    template.dataset.manatosFieldTemplate = name;
    template.innerHTML = readFileSync(
      new URL(`../src/components/entry/fields/types/${name}.html`, import.meta.url),
      'utf8',
    );
    doc.body.append(template);
  }
  return {
    doc,
    restore() {
      for (const [key, value] of previous) {
        if (value === undefined) delete globalThis[key];
        else globalThis[key] = value;
      }
    },
  };
}

test('P9 hidden filters retain their locale but reconcile live values and metadata', () => {
  const { doc, restore } = filterDocument();
  const owner = root();
  const filterFields = { 'sys-users': ['role', 'name'], 'sys-principals': ['principalType'] };
  const runtime = {
    entityMetadata: (key) => owner.entityMetadata(key),
    entityUIMetadata: (key) => {
      const ui = owner.entityUIMetadata(key);
      return {
        ...ui,
        superFilters: [],
        list: {
          common: { ...ui.list.common, filterFields: filterFields[key] },
          views: { main: { label: 'Fixture' } },
        },
      };
    },
    enumItems: (key) => owner.enumItems(key),
  };
  const fields = uiListFilterFields('sys-users', 'EN', 'main', runtime);
  const host = doc.createElement('div');
  host.innerHTML = '<div data-list-layout="ListFilter"><div data-list-filter-panel></div></div>';
  doc.body.append(host);
  const panel = host.querySelector('[data-list-filter-panel]');
  const control = (field) => panel.querySelector(`[data-list-filter-name="${field}"]`);
  const level = {
    state: { list: { filtersVisible: false, filtersDocked: false, view: 'main' } },
    data: { filters: { name: 'new value', role: 'User' } },
  };
  try {
    updateListFilter(host, level, 'sys-users', 'EN', runtime);
    updateListFilter(host, level, 'sys-users', 'EL', runtime);
    assert.equal(panel.dataset.filterLanguage, 'EN');
    const nameInput = control('name');
    const roleSelect = control('role');
    assert.equal(nameInput.value, 'new value');
    assert.equal(roleSelect.value, 'User');
    assert.equal(roleSelect.options[0].textContent, 'All');
    assert.equal(
      panel.querySelector('[data-list-filter-field="name"] span').textContent,
      `${fields.find((field) => field.field === 'name').caption}:`,
    );

    level.state.list.filtersVisible = true;
    updateListFilter(host, level, 'sys-users', 'EL', runtime);
    assert.equal(panel.dataset.filterLanguage, 'EL');
    assert.ok(control('name') === nameInput, 'Retains the focused text control');
    assert.ok(control('role') === roleSelect, 'Retains the enum control');
    assert.equal(roleSelect.options[0].textContent, 'Όλα');
    assert.equal(nameInput.value, 'new value');
    assert.equal(roleSelect.value, 'User');

    level.state.list.filtersVisible = false;
    updateListFilter(host, level, 'sys-principals', 'EN', runtime);
    assert.equal(panel.dataset.filterLanguage, 'EL');
    assert.equal(nameInput.isConnected, false);
    assert.equal(roleSelect.isConnected, false);
    for (const field of uiListFilterFields('sys-principals', 'EL', 'main', runtime))
      assert.equal(
        panel.querySelector(`[data-list-filter-field="${field.field}"] span`).textContent,
        `${field.caption}:`,
      );
  } finally {
    restore();
    owner.dispose();
  }
});

test('EJS docking restores the same visible filter panel without retiring its List', () => {
  const { doc, restore } = filterDocument();
  const owner = root();
  const scope = doc.createElement('main');
  scope.innerHTML = renderListPageHost();
  doc.body.append(scope);
  const toggle = scope.querySelector('[data-list-toggle-filters]');
  toggle.getBoundingClientRect = () => ({
    top: 20,
    bottom: 56,
    left: 20,
    right: 100,
    width: 80,
    height: 36,
  });
  let list;
  let mounted;
  try {
    mounted = mountListPageHostWithRuntime(scope, 'sys-users', 'EN', {}, () => {
      list = new Ctx2UiListRuntime(owner, 'sys-users');
      return list;
    });
    const panel = scope.querySelector('[data-list-filter-panel]');
    const dock = panel.querySelector('[data-list-filter-dock]');
    toggle.click();
    assert.ok(panel.parentElement === doc.body, 'Opening floats the panel');
    dock.click();
    assert.equal(list.isActive, true);
    assert.equal(list.level.state.list.filtersDocked, true);
    assert.ok(
      scope.querySelector('[data-list-filter-panel]') === panel,
      'Docking restores the panel',
    );
    assert.equal(panel.hidden, false);
    dock.click();
    assert.equal(list.level.state.list.filtersDocked, false, 'Undock dispatches once');
    assert.equal(list.level.state.list.filtersVisible, true, 'Undock keeps the panel open');
    assert.ok(panel.parentElement === doc.body, 'Undocking floats the panel');
    toggle.click();
    assert.equal(panel.hidden, true);
    toggle.click();
    assert.ok(panel.parentElement === doc.body, 'Reopening floats the panel');
  } finally {
    mounted?.destroy();
    owner.dispose();
    restore();
  }
});
