/** Round2: Angular runtime is native-only; original legacy oracle remains test-only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  Ctx2ApplicationState,
  createTransientUiStateRuntime,
  createCtx2DebuggerContext,
  projectCtxNodeProperties,
  executeCtxCliCommand,
} from '../../shared.UI/dist/index.js';
import { Ctx2 } from '../../shared/dist/context2/index.js';
import { ApplicationState } from '../../shared.UI/dist/legacy-oracle.js';
import { resolveNgDebuggerContext } from '../dist/runtime/ng-debugger-context.js';

const native = () => new Ctx2ApplicationState('Angular', '1', createTransientUiStateRuntime());
const legacy = () => new ApplicationState('Angular', '1', createTransientUiStateRuntime());
const ngSource = (path) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');

test('G3A native NG debugger observes original CTX2 node identities and immutable metadata', () => {
  const owner = native();
  try {
    const context = resolveNgDebuggerContext(owner);
    assert.equal(context.ctx2, owner.context);
    assert.equal(context.ctx2.getNode('ctx.system'), owner.context.getNode('ctx.system'));
    assert.equal(context.describe('ctx.company')?.kind, 'company-context');
    assert.equal(context.revision, owner.context.getRevision());
  } finally {
    owner.destroy();
  }
});

test('G3A native debugger reads remain read-only, including present-undefined physical nodes', () => {
  const owner = native();
  try {
    const node = owner.context.getNode('ctx.system').addChild('ngUndefined', undefined);
    const before = owner.context.getRevision();
    const context = resolveNgDebuggerContext(owner);
    assert.equal(context.describe(node.getPath())?.path, node.getPath());
    assert.equal(context.get(node.getPath()), undefined);
    assert.equal(context.describe('ctx.system.ngMissing'), null);
    assert.equal(owner.context.getRevision(), before);
    assert.equal(node.getValue(), undefined);
  } finally {
    owner.destroy();
  }
});

test('G3A native event notifications use original registry and unsubscribe cleanly', () => {
  const owner = native();
  try {
    const context = resolveNgDebuggerContext(owner);
    const events = [];
    const stop = context.subscribe((event) => events.push(event), {
      path: 'ctx.system.ngG3A',
      recursive: false,
    });
    const node = owner.context.getNode('ctx.system').addChild('ngG3A', 'a');
    node.setValue('b');
    assert.equal(context.get(node.getPath()), 'b');
    assert.equal(context.describe(node.getPath())?.path, node.getPath());
    assert.ok(events.some((event) => event.paths.includes(node.getPath())));
    const count = events.length;
    stop();
    node.setValue('c');
    assert.equal(events.length, count);
  } finally {
    owner.destroy();
  }
});

test('Round2 legacy debugger oracle is isolated from the native Angular resolver', () => {
  const owner = legacy();
  try {
    assert.ok(owner.context, 'historical evaluator/debugger reference still works in tests');
    const production = ngSource('runtime/ng-debugger-context.ts');
    assert.doesNotMatch(production, /\bApplicationState\b/);
    assert.match(production, /NgApplicationOwner\s*=\s*Ctx2ApplicationState/);
  } finally {
    owner.destroy();
  }
});

test('G3A independent native NG application owners cannot cross-read or retire one another', () => {
  const a = native(),
    b = native();
  try {
    const va = resolveNgDebuggerContext(a),
      vb = resolveNgDebuggerContext(b);
    assert.notEqual(va.ctx2, vb.ctx2);
    a.context.getNode('ctx.system').addChild('ngSecret', 'a');
    assert.equal(va.get('ctx.system.ngSecret'), 'a');
    assert.equal(vb.get('ctx.system.ngSecret'), undefined);
    a.destroy();
    assert.equal(b.nativeRoot.isReady, true);
    assert.equal(vb.ctx2, b.context);
  } finally {
    a.destroy();
    b.destroy();
  }
});

test('Round2 Angular debugger and companions consume only native application owners', () => {
  for (const path of [
    'components/debugger/Debugger.ts',
    'components/debugger/CtxViewer.ts',
    'components/debugger/ApiTrafficViewer.ts',
    'components/documentation/DocumentationPopup.ts',
    'components/documentation/DocumentationPopupManager.ts',
    'components/shell/Footer.ts',
  ]) {
    const content = ngSource(path);
    assert.match(content, /NgApplicationOwner/, `${path} must consume the native owner contract`);
  }
  assert.match(ngSource('components/debugger/Debugger.ts'), /boundState:\s*NgApplicationOwner/);
  const helper = ngSource('runtime/ng-debugger-context.ts');
  assert.match(helper, /NgApplicationOwner\s*=\s*Ctx2ApplicationState/);
  assert.doesNotMatch(helper, /\bApplicationState\b/);
});

test('G3A NG1 first-party debugger binds via one actual context resolver, no legacy tree mirror', () => {
  const app = readFileSync(
    new URL('../../ui.NG1/src/app/app.component.ts', import.meta.url),
    'utf8',
  );
  const html = readFileSync(
    new URL('../../ui.NG1/src/app/app.component.html', import.meta.url),
    'utf8',
  );
  assert.match(app, /resolveNgDebuggerContext\(this\.state\)/);
  assert.doesNotMatch(
    app,
    /imports:\s*\[[^\]]*resolveNgDebuggerContext/s,
    'plain resolver is not an Angular declaration',
  );
  assert.match(html, /\[context\]="debuggerContext"/);
  assert.match(
    app,
    /new\s+Ctx2ApplicationState\s*\(/,
    'the native application now owns the single live root',
  );
  assert.doesNotMatch(app, /new\s+ApplicationState\s*\(/, 'no legacy sibling may survive cutover');
  assert.match(
    app,
    /new\s+FlowRunner\(this\.state\.nativeRoot/,
    'FlowRunner uses the physical native UI root, not raw Ctx2',
  );
});

test('modern Angular debugger fixtures supply real CTX2 sources, not historical CTX objects', () => {
  for (const path of [
    'shared.UI.NG/test/components.test.ts',
    'shared.UI.NG/test/debugger-parity.test.ts',
    'ui.NG1/test/app.test.ts',
  ]) {
    const fixture = readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
    assert.match(fixture, /createCtx2DebuggerContext\s*\(/, `${path} must adapt a native CTX2`);
    assert.doesNotMatch(
      fixture,
      /new\s+ContextTreeRuntime\s*[<(]/,
      `${path} must not give a historical context to the native debugger`,
    );
    assert.doesNotMatch(
      fixture,
      /<manatos-debugger\b[^>]*\[context\]="state\.context"/s,
      `${path} must not bypass the native debugger adapter`,
    );
  }
});

test('native Angular CTX Properties projection rejects legacy-only read sources and supports CTX2', () => {
  const nativeTree = new Ctx2();
  nativeTree.getRoot().populate({
    company: { nested: { leaf: 'value' } },
    system: {},
    runtime: { subsystems: {}, entities: {}, enums: {}, user: null },
  });
  const nativeSource = createCtx2DebuggerContext(nativeTree);
  assert.equal(nativeSource.ctx2, nativeTree);
  assert.equal(nativeSource.describe('ctx.company.nested.leaf')?.path, 'ctx.company.nested.leaf');
  assert.ok(
    projectCtxNodeProperties(nativeSource, 'ctx.company.nested.leaf').main.some(
      (property) => property.name === 'Value' && property.value === 'value',
    ),
  );
  const historical = legacy();
  try {
    assert.throws(
      () => projectCtxNodeProperties(historical.context, 'ctx.company'),
      /requires a native CTX2 or detached snapshot source/,
    );
  } finally {
    historical.destroy();
  }
});

test('native Angular debugger CLI reaches its async capability delegate on real CTX2', async () => {
  const nativeTree = new Ctx2();
  nativeTree.getRoot().populate({ company: {}, system: {}, runtime: { enums: {} } });
  const calls = [];
  const expressionCapabilityDelegate = {
    capabilities: ['entityResolver'],
    async evaluateFunction(request) {
      calls.push(request);
      return 'root';
    },
  };
  const result = await executeCtxCliCommand({
    context: createCtx2DebuggerContext(nativeTree),
    currentPath: 'ctx',
    source: "TraverseEntity('parent', 'sys-principals', 'parentId', 'id')",
    expressionCapabilityDelegate,
  });
  assert.equal(result.output, 'root');
  assert.deepEqual(calls, [
    {
      functionName: 'TraverseEntity',
      capability: 'entityResolver',
      args: ['parent', 'sys-principals', 'parentId', 'id'],
    },
  ]);
});
