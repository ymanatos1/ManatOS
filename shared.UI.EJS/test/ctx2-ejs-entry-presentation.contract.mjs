/** G2D2B4: original EJS Entry markup reads the existing native CTX2 Entry business owner. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectComponentTemplates } from './support/component-template-fixtures.mjs';
import { ContextTreeRuntime } from '@manatos/shared';
import { Ctx2UiRoot, Ctx2UiEntryPageRuntime } from '@manatos/shared-ui';
import { UiEntryPageRuntime } from '@manatos/shared-ui/legacy-oracle';
import {
  renderEntryPageContents,
  renderCtx2EntryPageContents,
} from '../dist/components/entry/EntryPageHost.js';

const UUID = '123e4567-e89b-42d3-a456-426614174000';
const metadataRoot = join(dirname(fileURLToPath(import.meta.url)), '../src/components');
const templates = collectComponentTemplates(metadataRoot);
const withTemplates = async (task) => {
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
    return await task();
  } finally {
    globalThis.document = previous;
  }
};
const create = async () => {
  const root = new Ctx2UiRoot({
    clientKind: 'ejs-entry-renderer',
    clientVersion: '1',
    runtimeMode: 'test',
  });
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-applications', undefined, {
      invocation: { purpose: 'edit', recordId: UUID },
      permissions: { update: true },
      resourcePort: {
        async request(req) {
          if (req.kind === 'sysbo.entry') return { id: UUID, name: 'Alice & Co', enabled: true };
          if (req.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          throw Error('Unexpected resource request ' + req.kind);
        },
      },
    });
    for (let i = 0; i < 80 && page.level.state.entry.loading; i++)
      await new Promise((resolve) => setImmediate(resolve));
    assert.equal(page.level.state.entry.loading, false);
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
};

test('G2D2B4 EJS original Entry template renders a real native Entry business projection', () =>
  withTemplates(async () => {
    const x = await create();
    try {
      const native = renderCtx2EntryPageContents(x.page, 'sys-applications', 'EN', 'page');
      assert.match(native, /data-entry-layout="Entry"/);
      assert.match(native, /data-entry-layout="Tabs"/);
      assert.match(native, /data-entry-layout="Actions"/);
      assert.match(native, /data-entry-tab-index=/);
      assert.doesNotMatch(native, /<!--\s*UIS:(?:Tabs|Panels|Actions)\s*-->/);
      const direct = renderEntryPageContents(
        x.page.level,
        'sys-applications',
        'EN',
        'page',
        x.page.presentationExpressionContext,
      );
      assert.equal(native, direct, 'native and original EJS rendering must be one implementation');
      assert.strictEqual(x.root.context.getNode(x.page.levelPath), x.page.surface.level);
    } finally {
      x.dispose();
    }
  }));

test('G2D2B4 native EJS renderer does not allow entity spoofing or detached owners', () =>
  withTemplates(async () => {
    const x = await create();
    try {
      assert.throws(
        () => renderCtx2EntryPageContents(x.page, 'sys-users', 'EN', 'page'),
        /entity|mismatch/i,
      );
      assert.throws(
        () => renderCtx2EntryPageContents(x.page, 'sys-applications', 'EN', 'popup'),
        /host|mismatch/i,
      );
      x.page.dispose();
      assert.throws(
        () => renderCtx2EntryPageContents(x.page, 'sys-applications', 'EN', 'page'),
        /retired|inactive|active/i,
      );
      assert.equal(x.root.context.getNode(x.page.levelPath), null);
    } finally {
      x.dispose();
    }
  }));

test('G2D2B4 read-only markup rendering does not mutate native Entry Fields or ownership', () =>
  withTemplates(async () => {
    const x = await create();
    try {
      const node = x.page.records.branch('current').getChild('name');
      const before = node.getValue();
      const owner = x.page.surface.level;
      for (let i = 0; i < 5; i++)
        renderCtx2EntryPageContents(x.page, 'sys-applications', 'EL', 'page');
      assert.strictEqual(x.page.surface.level, owner);
      assert.strictEqual(x.root.context.getNode(x.page.levelPath), owner);
      assert.equal(node.getValue(), before);
    } finally {
      x.dispose();
    }
  }));

test('G2D2B4 structural-only CTX2 Entry cannot be presented as a loaded EJS business Entry', () =>
  withTemplates(() => {
    const root = new Ctx2UiRoot({
      clientKind: 'ejs-structural-negative',
      clientVersion: '1',
      runtimeMode: 'test',
    });
    let page;
    try {
      page = new Ctx2UiEntryPageRuntime(
        root,
        'sys-applications',
        {
          original: { id: UUID, name: 'Only structural' },
          current: { id: UUID, name: 'Only structural' },
        },
        { invocation: { purpose: 'view' } },
      );
      assert.throws(
        () => renderCtx2EntryPageContents(page, 'sys-applications', 'EN', 'page'),
        /business presentation unavailable/i,
      );
      assert.strictEqual(root.context.getNode(page.levelPath), page.surface.level);
    } finally {
      page?.dispose();
      root.dispose();
    }
  }));

test('G2D2B4 native markup matches the real legacy Entry business renderer for an existing record', () =>
  withTemplates(async () => {
    const x = await create();
    const tree = new ContextTreeRuntime({ ui: {} });
    let legacy;
    try {
      legacy = new UiEntryPageRuntime(
        tree,
        'sys-applications',
        UUID,
        {
          async request(req) {
            if (req.kind === 'sysbo.entry') return { id: UUID, name: 'Alice & Co', enabled: true };
            if (req.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
            throw Error('Unexpected legacy resource ' + req.kind);
          },
        },
        { mode: 'edit', permissions: { update: true } },
      );
      for (let i = 0; i < 80 && legacy.level.state.entry.loading; i++)
        await new Promise((resolve) => setImmediate(resolve));
      assert.equal(legacy.level.state.entry.loading, false);
      const original = renderEntryPageContents(
        legacy.level,
        'sys-applications',
        'EN',
        'page',
        tree,
      );
      const native = renderCtx2EntryPageContents(x.page, 'sys-applications', 'EN', 'page');
      assert.equal(native, original);
      assert.equal(x.page.level.state.entry.mode, legacy.level.state.entry.mode);
      assert.equal(x.page.level.state.entry.uiViewKey, legacy.level.state.entry.uiViewKey);
    } finally {
      legacy?.dispose();
      x.dispose();
    }
  }));

test('G2D2B4 reentrant native owner retirement during template composition rejects stale markup', () =>
  withTemplates(async () => {
    const x = await create();
    try {
      const lookup = globalThis.document.querySelector;
      let retired = false;
      globalThis.document.querySelector = function (selector) {
        if (!retired && selector.includes('EntryTab')) {
          retired = true;
          x.page.dispose();
        }
        return lookup.call(this, selector);
      };
      assert.throws(
        () => renderCtx2EntryPageContents(x.page, 'sys-applications', 'EN', 'page'),
        /retired|active/i,
      );
      assert.equal(retired, true, 'the fixture did not retire during template rendering');
      assert.equal(x.root.context.getNode(x.page.levelPath), null);
    } finally {
      x.dispose();
    }
  }));
