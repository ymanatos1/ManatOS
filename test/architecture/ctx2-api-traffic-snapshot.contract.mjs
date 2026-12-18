/** Detached API diagnostic inspection: no second context or live CTX owner. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ContextTreeRuntime } from '@manatos/shared';
import { createApiTrafficContextSource } from '../../shared.UI/dist/debugger/api-traffic/api-traffic-context.js';
import {
  projectCtxNode,
  projectCtxChildren,
  projectCtxNodeProperties,
  nearestExistingCtxPath,
  visitCtxTree,
  searchCtx,
} from '../../shared.UI/dist/debugger/ctx-inspection.js';

const sample = (ctx) => ({ path: 'ctx.api.request', ctx });

test('snapshot source is detached, nonmutable and offers present-undefined paths', () => {
  const raw = { company: { present: undefined, code: 'GR' }, list: [1, 2] };
  const source = createApiTrafficContextSource(sample(raw));
  assert.equal(source.snapshot, true);
  assert.equal(source.ctx2, undefined);
  assert.equal(typeof source.set, 'undefined');
  assert.equal(typeof source.subscribe, 'undefined');
  assert.equal(projectCtxNode(source, 'ctx.company.present')?.javascriptType, 'undefined');
  assert.equal(projectCtxNode(source, 'ctx.company.absent'), null);
  assert.equal(nearestExistingCtxPath(source, 'ctx.company.present'), 'ctx.company.present');
  raw.company.code = 'CH';
  assert.equal(source.get('ctx.company.code'), 'GR');
  assert.deepEqual(
    projectCtxChildren(source, 'ctx.list').map((x) => x.key),
    ['[0]', '[1]'],
  );
  assert.equal(projectCtxNode(source, 'ctx.list.map'), null);
  assert.equal(projectCtxNode(source, 'ctx.list.constructor'), null);
});

test('detached snapshot root order matches native debugger presentation without mutating its input', () => {
  const record = { system: {}, extraA: {}, runtime: {}, company: {}, extraB: {} };
  const source = createApiTrafficContextSource(sample(record));
  const expected = ['company', 'system', 'runtime', 'extraA', 'extraB'];
  assert.deepEqual(
    projectCtxChildren(source, 'ctx').map((node) => node.key),
    expected,
  );
  assert.deepEqual(Object.keys(record), ['system', 'extraA', 'runtime', 'company', 'extraB']);
});

test('normal diagnostic snapshot preserves legacy tree path and preview behavior', () => {
  const record = {
    company: { name: 'ManatOS' },
    requests: [
      { id: 'a', status: 200 },
      { id: 'b', status: 201 },
    ],
    'a.b': { value: null },
    count: 2,
  };
  const source = createApiTrafficContextSource(sample(record));
  const old = new ContextTreeRuntime(record);
  const selectedPaths = [
    'ctx',
    'ctx.company',
    'ctx.requests',
    'ctx.requests.a',
    'ctx.requests[1]',
    'ctx["a.b"]',
  ];
  for (const path of selectedPaths) {
    assert.equal(projectCtxNode(source, path)?.preview, projectCtxNode(old, path)?.preview, path);
    assert.deepEqual(
      projectCtxChildren(source, path).map((x) => [x.key, x.path]),
      projectCtxChildren(old, path).map((x) => [x.key, x.path]),
      path,
    );
  }
  assert.equal(projectCtxNode(source, 'ctx.requests.a.status')?.value, 200);
  assert.ok(searchCtx(source, 'ctx', 'ManatOS').some((x) => x.path === 'ctx.company.name'));
  const all = [];
  visitCtxTree(source, 'ctx', (x) => {
    all.push(x.path);
  });
  assert.ok(all.includes('ctx.requests.b.status'));
});

test('static properties remain inspectable, never claim live subscriber revisions', () => {
  const source = createApiTrafficContextSource(
    sample({ record: { field: { expression: '1+2', value: 3 } }, absent: undefined }),
  );
  const detail = projectCtxNodeProperties(source, 'ctx.record.field');
  assert.equal(detail.main.find((x) => x.name === 'Watchable')?.value, 'no');
  assert.equal(
    detail.main.some((x) => x.name === 'Revision'),
    false,
  );
  assert.deepEqual(detail.subscribers, []);
  assert.deepEqual(detail.subscriberRegistrations, []);
  assert.equal(projectCtxNodeProperties(source, 'ctx.record.nope').main.length, 0);
  assert.equal(
    projectCtxNodeProperties(source, 'ctx.absent').main.find((x) => x.name === 'Value')?.value,
    'undefined',
  );
});

test('snapshot defensively avoids accessors, prototype traversal and cyclic recursion', () => {
  let calls = 0;
  const raw = Object.create({ inherited: 'private' });
  Object.defineProperty(raw, 'secret', {
    enumerable: true,
    get() {
      calls++;
      throw Error('side effect');
    },
  });
  raw.good = { id: 'ok' };
  raw.self = raw;
  raw.deep = {};
  let cursor = raw.deep;
  for (let i = 0; i < 90; i++) {
    cursor.next = {};
    cursor = cursor.next;
  }
  const source = createApiTrafficContextSource(sample(raw));
  assert.equal(calls, 0);
  assert.equal(projectCtxNode(source, 'ctx.inherited'), null);
  assert.equal(projectCtxNode(source, 'ctx.good.constructor'), null);
  assert.equal(projectCtxNode(source, 'ctx.good.__proto__'), null);
  assert.equal(source.get('ctx.secret'), '[Accessor]');
  assert.equal(source.get('ctx.self'), '[Circular]');
  assert.ok(Object.isFrozen(source.get('ctx')));
  const visited = [];
  visitCtxTree(source, 'ctx', (x) => {
    visited.push(x.path);
  });
  assert.ok(visited.length < 150);
  assert.equal(calls, 0);
});

test('scalar snapshot roots retain the original value-wrapper behavior', () => {
  for (const input of [null, 0, 'hello', [1, 2]]) {
    const source = createApiTrafficContextSource(sample(input));
    assert.deepEqual(projectCtxNode(source, 'ctx.value')?.value, input);
    assert.ok(projectCtxNode(source, 'ctx'));
  }
});

test('both NG and EJS API traffic hosts use the same detached source', () => {
  const ng = readFileSync(
    new URL(
      '../../shared.UI.NG/src/components/debugger/apiTrafficViewer/tabs/ApiTrafficContextTab.ts',
      import.meta.url,
    ),
    'utf8',
  );
  const ejs = readFileSync(
    new URL(
      '../../shared.UI.EJS/src/components/debugger/apiTrafficViewer/tabs/ApiTrafficContextTab.ts',
      import.meta.url,
    ),
    'utf8',
  );
  for (const file of [ng, ejs]) {
    assert.match(file, /createApiTrafficContextSource/);
    assert.doesNotMatch(file, /createApiTrafficContextRuntime|ContextTreeRuntime/);
  }
});

test('sparse and decorated diagnostic arrays render without executing arbitrary array members', () => {
  const rows = new Array(3); // Preserve a true hole at index 0, not an undefined property.
  rows[1] = { id: 'unique', value: 7 };
  rows[2] = undefined;
  Object.defineProperty(rows, 'decorated', { enumerable: true, value: 'metadata' });
  const source = createApiTrafficContextSource(sample({ rows }));
  const children = projectCtxChildren(source, 'ctx.rows.$array');
  assert.deepEqual(
    children.map((x) => x.key),
    ['[0]', '[unique]', '[2]'],
  );
  assert.equal(projectCtxNode(source, 'ctx.rows.$array[0]').value, null);
  assert.equal(source.get('ctx.rows.$properties.decorated'), 'metadata');
  const visited = [];
  visitCtxTree(source, 'ctx', (x) => {
    visited.push(x.path);
  });
  assert.ok(visited.includes('ctx.rows.$array.unique.value'));
});

test('oversized and malformed diagnostic inputs stay bounded and do not invent owners', () => {
  const source = createApiTrafficContextSource(sample({ tooLarge: Array(10001).fill(3) }));
  assert.equal(source.get('ctx.tooLarge'), '[Truncated Array]');
  assert.equal(source.get('ctx.constructor'), undefined);
  assert.equal(source.describe('ctx.tooLarge[0]'), null);
  assert.equal(source.describe('ctx["unterminated]'), null);
  assert.equal(source.ctx2, undefined);
});
