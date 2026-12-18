/** Phase4B3 intent-first: original List DOM renderer is owner-neutral and CTX2 imports it directly. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Ctx2UiRoot } from '@manatos/shared-ui';
import { ContextTreeRuntime } from '@manatos/shared';
import {
  mountListPageHostWithRuntime,
  mountCtx2ListPageHost,
  renderListPageHost,
} from '../dist/index.js';
import { mountListPageHost } from '../dist/components/list/ListPageHost.js';
import { mountListPageHostWithRuntime as neutralListHost } from '../dist/components/list/ListPresentationHost.js';
const source = (file) =>
  readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '../src/components/list', file),
    'utf8',
  );
const root = () =>
  new Ctx2UiRoot({ clientKind: 'phase4b3-list', clientVersion: '1', runtimeMode: 'test' });
const emptyScope = { querySelector: () => null };

test('4B3 native List renderer imports only the neutral DOM host, never the legacy owner module', () => {
  const native = source('Ctx2ListPageHost.ts');
  const neutral = source('ListPresentationHost.ts');
  assert.match(native, /from ['"]\.\/ListPresentationHost\.js['"]/);
  assert.doesNotMatch(native, /ListPageHost\.js/);
  assert.doesNotMatch(neutral, /\bContextTreeRuntime\b|\bUiListPageRuntime\b|\bApplicationState\b/);
  assert.match(neutral, /mountListPageHostWithRuntime/);
});

test('4B3 preserves original exported common renderer as EXACT same function, not a fork', () => {
  assert.strictEqual(mountListPageHostWithRuntime, neutralListHost);
  assert.equal(typeof mountListPageHost, 'function');
  assert.equal(typeof mountCtx2ListPageHost, 'function');
  assert.equal(typeof renderListPageHost, 'function');
});

test('4B3 native List missing DOM preflight cannot allocate a physical List node', () => {
  const state = root();
  try {
    assert.throws(() => mountCtx2ListPageHost(emptyScope, state, 'sys-users'), /not mounted/);
    assert.equal(state.context.getNode('ctx.ui.level'), null);
  } finally {
    state.dispose();
  }
});

test('4B3 native Popup List without exact physical parent fails before any CTX allocation', () => {
  const state = root();
  try {
    assert.throws(
      () => mountCtx2ListPageHost(emptyScope, state, 'sys-users', 'EN', { host: 'popup' }),
      /requires its CTX2 parent/,
    );
    assert.equal(state.context.getNode('ctx.ui.level'), null);
  } finally {
    state.dispose();
  }
});

test('4B3 legacy List facade retains original allocation and rendering path for compatibility', () => {
  const legacy = source('ListPageHost.ts');
  assert.match(legacy, /new UiListPageRuntime\(/);
  assert.match(legacy, /mountListPageHostWithRuntime\(/);
  assert.match(legacy, /ListPresentationHost\.js/);
  const context = new ContextTreeRuntime({ ui: {} });
  assert.throws(() => mountListPageHost(emptyScope, context, 'sys-users'), /not mounted/);
  assert.equal(context.get('ctx.ui.level'), undefined);
});

test('4B3 native renderer keeps original observable DOM lifecycle, rendering and disposal calls', () => {
  const neutral = source('ListPresentationHost.ts');
  for (const token of [
    'updateList(',
    'updateListOpening(',
    'mountListNativeInteractions(',
    'disposeNative()',
    'overlays.closeOwned(host)',
    'filterObserver?.disconnect()',
    'runtime.dispose()',
    'host.dataset.uiLevelPath',
    'openingActivity',
    'refreshActivity',
    'mountCompositionLanguage(',
    'compositionLanguage.dispose()',
  ])
    assert.ok(neutral.includes(token), `Missing original behavior: ${token}`);
});
