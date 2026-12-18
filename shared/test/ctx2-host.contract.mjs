/**
 * Permanent CTX2 host synthetic tests. This host constructs independent
 * CTX2 nodes; legacy CTX and its actual UI/API consumers are never modified.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2 } from '../dist/context2/ctx2.js';
import { MANATOS_COMPANY } from '../dist/domain/company-platform.js';
import { Ctx2Host } from '../dist/context2/ctx2-host.js';
import {
  createRuntimeCompanyContext,
  createHostSystemContext,
  createSystemContext,
} from '../dist/context/root-context.js';

const options = { clientKind: 'ctx2-test', clientVersion: '0.1.0', runtimeMode: 'test' };
function ui() {
  const host = new Ctx2Host();
  host.initializeUiRoot(options);
  return { host, ctx: host.getContext() };
}

test('UI host uses existing shared root factories and preserves the modern root layout', () => {
  const { host, ctx } = ui();
  assert.ok(host.getContext() instanceof Ctx2);
  assert.equal(host.getRoot(), ctx.getRoot());
  assert.deepEqual(
    host
      .getRoot()
      .getChildren()
      .map((node) => node.getName()),
    ['system', 'company', 'runtime', 'flow'],
  );
  assert.equal(ctx.getNode('ctx.ui'), null); // UI branch is lazily created.
  assert.equal(ctx.getNode('ctx.flow').getValue(), null);
  assert.deepEqual(ctx.getNode('ctx.system').getValue(), createHostSystemContext(options));
  const company = createRuntimeCompanyContext();
  assert.deepEqual(ctx.getNode('ctx.company').getValue(), company);
  assert.equal(ctx.getNode('ctx.company.name').getValue(), company.name);
  assert.equal(ctx.getNode('ctx.system.runtime.mode').getValue(), 'test');
  assert.equal(ctx.getNode('ctx.runtime.user').getValue(), null);
  assert.ok(ctx.getNode('ctx.runtime.subsystems'));
  assert.ok(ctx.getNode('ctx.runtime.entities'));
  assert.ok(ctx.getNode('ctx.runtime.enums'));
  assert.ok(ctx.getNode('ctx.company.platforms[0].id'));
});

test('API host uses actual API branch layout and shared factory projections', () => {
  const host = new Ctx2Host();
  host.initializeApiRoot({ ...options, clientKind: 'api' });
  const ctx = host.getContext();
  assert.deepEqual(
    host
      .getRoot()
      .getChildren()
      .map((node) => node.getName()),
    ['system', 'company', 'api'],
  );
  assert.equal(ctx.getNode('ctx.api').getChildren().length, 0);
  assert.equal(ctx.getNode('ctx.system.client.kind').getValue(), 'api');
  assert.deepEqual(
    ctx.getNode('ctx.system').getValue(),
    createSystemContext({ ...options, clientKind: 'api' }),
  );
  assert.equal(ctx.getNode('ctx.runtime'), null);
  assert.equal(ctx.getNode('$enums'), null);
  assert.equal(ctx.getNode('$entities'), null);
  assert.equal(ctx.getNode('ctx.enums'), null);
  assert.equal(ctx.getNode('ctx.entities'), null);
  assert.equal(ctx.getNode('ctx.flow'), null);
});

test('root factory materialization resolves every modern fixed alias by identity', () => {
  const { ctx } = ui();
  const names = ['$company', '$system', '$runtime', '$entities', '$enums', '$user', '$flow'];
  for (const name of names) {
    const def = ctx.getAliases().find((alias) => alias.name === name);
    assert.ok(def, `missing published alias ${name}`);
    assert.strictEqual(ctx.getNode(name), ctx.getNode(def.path), `alias ${name}`);
  }
  assert.equal(ctx.getNode('ctx'), ctx.getRoot());
  assert.equal(ctx.getNode('$'), ctx.getRoot());
  assert.equal(ctx.getNode('$ui'), null); // Not created until a surface opens.
  assert.ok(ctx.getNode('$enums').getChildren().length > 0);
  assert.ok(ctx.getNode('$entities').getChildren().length > 0);
  assert.strictEqual(ctx.getNode('$runtime.enums'), ctx.getNode('$enums'));
  assert.strictEqual(ctx.getNode('ctx.runtime').getNode('$enums'), ctx.getNode('$enums'));
});

test('initialization is exclusive and never reuses an occupied CTX root', () => {
  const { host, ctx } = ui();
  const system = ctx.getNode('ctx.system');
  assert.throws(() => host.initializeUiRoot(options), /already initialized/);
  assert.throws(() => host.initializeApiRoot(options), /already initialized/);
  assert.strictEqual(ctx.getNode('ctx.system'), system);
  const manuallyPopulated = new Ctx2();
  manuallyPopulated.getRoot().addChild('foreign');
  assert.throws(
    () => new Ctx2Host(manuallyPopulated).initializeUiRoot(options),
    /already initialized/,
  );
});

test('UI host publishes canonical namespaces and real nested level nodes', () => {
  const { host, ctx } = ui();
  const page = host.createUiLevel({ host: 'page', kind: 'list', instanceId: 'page1' });
  const popup = host.createUiLevel({ host: 'popup', kind: 'entry', instanceId: 'popup1' }, page);
  const embedded = host.createUiLevel({ host: 'embedded', kind: 'selector' }, popup);
  assert.equal(page.getPath(), 'ctx.ui.level');
  assert.equal(popup.getPath(), 'ctx.ui.level.level');
  assert.equal(embedded.getPath(), 'ctx.ui.level.level.level');
  for (const level of [page, popup, embedded]) {
    assert.equal(level.getKind(), 'ui-level');
    assert.deepEqual(
      level
        .getChildren()
        .slice(0, 4)
        .map((node) => node.getName()),
      ['control', 'state', 'layout', 'data'],
    );
    assert.equal(level.getNode('.data'), level.getChild('data'));
  }
  assert.equal(page.getNode('.control.host').getValue(), 'page');
  assert.equal(popup.getNode('.control.host').getValue(), 'popup');
  assert.strictEqual(ctx.getNode('ctx.ui.level.level.level'), embedded);
  const field = embedded.getChild('data').addChild('current').addChild('status', 'Active');
  assert.strictEqual(ctx.getNode('ctx.ui.level.level.level.data.current.status'), field);
  assert.strictEqual(field.getNode('$enums'), ctx.getNode('$enums'));
  assert.strictEqual(field.getNode('.status'), null);
});

test('UI levels cannot overlap or close while descendants remain; child-first disposal', () => {
  const { host, ctx } = ui();
  const page = host.createUiLevel({ host: 'page', kind: 'list' });
  const popup = host.createUiLevel({ host: 'popup', kind: 'entry' }, page);
  assert.throws(() => host.createUiLevel({ host: 'page', kind: 'other' }), /already active/);
  assert.throws(() => host.createUiLevel({ host: 'popup', kind: 'other' }, page), /already active/);
  assert.throws(() => host.closeUiLevel(page), /nested UI/);
  assert.strictEqual(ctx.getNode('ctx.ui.level.level'), popup);
  assert.equal(host.closeUiLevel(popup), true);
  assert.equal(host.closeUiLevel(popup), false);
  assert.equal(ctx.getNode('ctx.ui.level.level'), null);
  assert.equal(host.closeUiLevel(page), true);
  assert.equal(ctx.getNode('ctx.ui.level'), null);
  assert.ok(ctx.getNode('ctx.ui')); // UI namespace remains after the last level closes
});

test('UI lifecycle enforces host ownership, correct kind and valid controls', () => {
  const { host, ctx } = ui();
  const foreign = new Ctx2Host();
  foreign.initializeUiRoot(options);
  const otherLevel = foreign.createUiLevel({ host: 'page', kind: 'foreign' });
  assert.throws(
    () => host.createUiLevel({ host: 'page', kind: 'entry' }, otherLevel),
    /active UI chain/,
  );
  assert.equal(host.closeUiLevel(otherLevel), false);
  assert.throws(() => host.createUiLevel({ host: 'page', kind: ' ' }), /Invalid UI/);
  const level = host.createUiLevel({ host: 'page', kind: 'entry' });
  assert.throws(
    () => host.createUiLevel({ host: 'popup', kind: 'invalid' }, ctx.getNode('ctx.system')),
    /active UI chain/,
  );
  assert.equal(host.closeUiLevel(ctx.getRoot()), false);
  assert.equal(host.closeUiLevel(level), true);
});

test('Flow host builds proper controls, status, nested steps and node identity', () => {
  const { host, ctx } = ui();
  const flow = host.createFlow('auth.signin', 'flow-1');
  const first = host.createFlowStep('validate');
  const sub = host.createFlowStep('requestOtp', first);
  const last = host.createFlowStep('finish');
  assert.strictEqual(flow, ctx.getNode('$flow'));
  assert.equal(flow.getPath(), 'ctx.flow');
  assert.equal(ctx.getNode('ctx.flow.control.host').getValue(), 'flow');
  assert.equal(ctx.getNode('ctx.flow.control.kind').getValue(), 'flow');
  assert.equal(ctx.getNode('ctx.flow.control.status').getValue(), 'running');
  assert.equal(first.getPath(), 'ctx.flow.steps.validate');
  assert.equal(sub.getPath(), 'ctx.flow.steps.validate.steps.requestOtp');
  assert.equal(last.getPath(), 'ctx.flow.steps.finish');
  assert.equal(sub.getKind(), 'flow-step');
  assert.equal(sub.getNode('.control.status').getValue(), 'pending');
  assert.strictEqual(ctx.getNode('$flow.steps.validate.steps.requestOtp'), sub);
  sub.getNode('.control.status').setValue('running');
  assert.equal(
    ctx.getNode('ctx.flow.steps.validate.steps.requestOtp.control.status').getValue(),
    'running',
  );
  assert.strictEqual(ctx.getNode('ctx.flow.steps.finish'), last);
});

test('Flow lifetime rejects duplicates, invalid IDs, unrelated parents and absent flows', () => {
  const { host, ctx } = ui();
  assert.throws(() => host.createFlowStep('first'), /No active Flow/);
  assert.equal(host.closeFlow(), false);
  assert.throws(() => host.createFlow('', 'f1'), /required/);
  host.createFlow('auth.signin', 'f1');
  assert.throws(() => host.createFlow('duplicate', 'f2'), /already active/);
  const step = host.createFlowStep('first');
  const sibling = host.createFlowStep('second');
  assert.throws(() => host.createFlowStep('first'), /Duplicate Flow step/);
  for (const id of ['', 'has.dot', 'bad-name', '__proto__', 'constructor', 'prototype']) {
    assert.throws(() => host.createFlowStep(id), /Invalid Flow step/);
  }
  const foreign = new Ctx2Host();
  foreign.initializeUiRoot(options);
  foreign.createFlow('other', 'f2');
  const alienStep = foreign.createFlowStep('alien');
  assert.throws(() => host.createFlowStep('nested', alienStep), /does not belong/);
  assert.equal(host.deleteFlowStep(alienStep), false);
  assert.equal(host.deleteFlowStep(step), true);
  assert.equal(ctx.getNode('ctx.flow.steps.first'), null);
  assert.strictEqual(ctx.getNode('ctx.flow.steps.second'), sibling);
});

test('Flow teardown removes nested nodes, preserves Flow root and permits a fresh Flow', () => {
  const { host, ctx } = ui();
  const flow = ctx.getNode('$flow');
  host.createFlow('first', 'flow-1');
  const step = host.createFlowStep('main');
  const nested = host.createFlowStep('child', step);
  assert.equal(host.closeFlow(), true);
  assert.equal(host.closeFlow(), false);
  assert.strictEqual(ctx.getNode('ctx.flow'), flow);
  assert.equal(flow.getValue(), null);
  assert.deepEqual(flow.getChildren(), []);
  assert.equal(ctx.getNode('ctx.flow.steps.main'), null);
  assert.throws(() => nested.setValue('x'), /deleted/);
  host.createFlow('second', 'flow-2');
  assert.equal(ctx.getNode('ctx.flow.control.name').getValue(), 'second');
  assert.equal(ctx.getNode('ctx.flow.steps').getChildren().length, 0);
});

test('host operations use existing CTX2 add/set/lifecycle and consolidated notifications', () => {
  const host = new Ctx2Host();
  const ctx = host.getContext();
  host.initializeUiRoot(options);
  const changes = [];
  const unsub = ctx.subscribe((change) => changes.push({ ...change }));
  const page = host.createUiLevel({ host: 'page', kind: 'list' });
  host.closeUiLevel(page);
  host.createFlow('auth.signin', 'id1');
  const step = host.createFlowStep('submit');
  step.getNode('.control.status').setValue('completed');
  host.closeFlow();
  unsub();
  assert.ok(
    changes.some(
      (e) =>
        e.action === 'batch' &&
        e.changes.some((c) => c.action === 'add' && c.path === 'ctx.ui.level'),
    ),
  );
  assert.ok(changes.some((e) => e.action === 'deleting' && e.path === 'ctx.ui.level'));
  assert.ok(
    changes.some(
      (e) =>
        e.action === 'batch' &&
        e.changes.some((c) => c.action === 'add' && c.path === 'ctx.flow.steps.submit'),
    ),
  );
  assert.ok(
    changes.some((e) => e.action === 'set' && e.path === 'ctx.flow.steps.submit.control.status'),
  );
  assert.ok(changes.some((e) => e.action === 'deleting' && e.path === 'ctx.flow.steps.submit'));
});

test('unsupported cyclic factory projection fails cleanly, without leaving root fragments', () => {
  const company = { ...MANATOS_COMPANY };
  company.extraCycle = company;
  const host = new Ctx2Host();
  assert.throws(
    () => host.initializeUiRoot({ ...options, company }),
    /Cyclic root factory projection/,
  );
  assert.deepEqual(host.getRoot().getChildren(), []);
  // A recovered host can still initialize normally after rollback.
  assert.strictEqual(host.initializeUiRoot(options), host.getRoot());
  assert.ok(host.getContext().getNode('$enums'));
});

// Contextual # selectors are host-owned. The defining contract for bare # is
// the enclosing surface, NEVER the node itself or its immediate parent.
test('bare # resolves the nearest enclosing popup/page/embedded UI surface', () => {
  const { host, ctx } = ui();
  const page = host.createUiLevel({ host: 'page', kind: 'list' });
  const pageField = page.getChild('data').addChild('current').addChild('Name', 'Page');
  const popup = host.createUiLevel({ host: 'popup', kind: 'entry' }, page);
  const popupField = popup.getChild('data').addChild('current').addChild('Name', 'Popup');
  const embedded = host.createUiLevel({ host: 'embedded', kind: 'selection' }, popup);
  const embedField = embedded.getChild('data').addChild('current').addChild('Name', 'Embedded');
  for (const [from, surface] of [
    [page, page],
    [pageField, page],
    [popup, popup],
    [popupField, popup],
    [embedded, embedded],
    [embedField, embedded],
  ]) {
    assert.strictEqual(from.getNode('#'), surface);
    assert.strictEqual(ctx.getNode('#', from), surface);
    assert.notStrictEqual(from.getNode('#'), from.getParent());
  }
  assert.strictEqual(pageField.getNode('#'), page); // Not globally deepest level.
  assert.strictEqual(popupField.getNode('#'), popup);
  assert.strictEqual(embedField.getNode('#'), embedded);
  assert.strictEqual(ctx.getNode('#', ctx.getRoot()), null);
  assert.strictEqual(ctx.getNode('#', ctx.getNode('ctx.ui')), null);
  assert.strictEqual(ctx.getNode('#', ctx.getNode('ctx.runtime')), null);
});

test('selector traversal uses first fragment only and canonical node identities', () => {
  const { host, ctx } = ui();
  const page = host.createUiLevel({ host: 'page', kind: 'list' });
  const popup = host.createUiLevel({ host: 'popup', kind: 'entry' }, page);
  const from = popup.getChild('data').addChild('current').addChild('Name', 'Joe');
  const own = popup.getChild('data').getChild('current');
  assert.strictEqual(from.getNode('#.data.current'), own);
  assert.strictEqual(from.getNode('#data.current'), own);
  assert.strictEqual(from.getNode('#control.host'), popup.getNode('.control.host'));
  assert.equal(from.getNode('#control.host').getValue(), 'popup');
  assert.strictEqual(from.getNode('#level'), popup);
  for (const key of ['control', 'state', 'layout', 'data']) {
    assert.strictEqual(from.getNode(`#${key}`), popup.getChild(key));
    assert.strictEqual(from.getNode(`#.${key}`), popup.getChild(key));
  }
  assert.strictEqual(from.getNode('#.level'), null); // Popup contains no nested level yet.
  assert.strictEqual(ctx.getNode('#state', from), popup.getChild('state'));
  assert.strictEqual(ctx.getNode('#layout', from), popup.getChild('layout'));
});

test('literal # member remains accessible with leading dot or brackets', () => {
  const { host, ctx } = ui();
  const page = host.createUiLevel({ host: 'page', kind: 'list' });
  const current = page.getChild('data').addChild('current');
  const literalHash = current.addChild('#', 'hash');
  const literalLevel = current.addChild('#level', 'literal');
  const nested = current.addChild('children');
  nested.addChild('#', 'nested-hash');
  assert.strictEqual(current.getNode('.#'), literalHash);
  assert.strictEqual(current.getNode('["#"]'), literalHash);
  assert.strictEqual(current.getNode('.#level'), literalLevel);
  assert.strictEqual(current.getNode('["#level"]'), literalLevel);
  assert.strictEqual(current.getNode('children.#'), nested.getChild('#'));
  assert.strictEqual(current.getNode('children["#"]'), nested.getChild('#'));
  assert.strictEqual(current.getNode('#'), page);
  assert.strictEqual(current.getNode('#level'), page);
  assert.strictEqual(ctx.getNode('.#', current), literalHash);
  assert.strictEqual(current.getNode('##'), null);
  assert.strictEqual(current.getNode('#unknown'), null);
  assert.strictEqual(current.getNode('#.'), null);
  assert.strictEqual(current.getNode('#..data'), null);
});

test('nearest UI level wins even when it is not the deepest active surface', () => {
  const { host, ctx } = ui();
  const page = host.createUiLevel({ host: 'page', kind: 'list' });
  const pageData = page.getChild('data');
  const popup = host.createUiLevel({ host: 'popup', kind: 'entry' }, page);
  const embedded = host.createUiLevel({ host: 'embedded', kind: 'select' }, popup);
  assert.strictEqual(pageData.getNode('#'), page);
  assert.strictEqual(pageData.getNode('#data'), pageData);
  assert.strictEqual(popup.getNode('#'), popup);
  assert.strictEqual(embedded.getNode('#'), embedded);
  assert.strictEqual(ctx.getNode('ctx.runtime').getNode('#'), null);
});

test('bare # is UI-only; nested Flow steps use #flowstep and #flow', () => {
  const { host, ctx } = ui();
  const flow = host.createFlow('login', 'f1');
  const outer = host.createFlowStep('validate');
  const inner = host.createFlowStep('checkCredentials', outer);
  const outerData = outer.getChild('data').addChild('payload').addChild('user', 'a');
  const innerData = inner.getChild('data').addChild('payload').addChild('status', 'ok');
  for (const from of [outer, outerData, inner, innerData]) {
    assert.strictEqual(from.getNode('#'), null);
    assert.strictEqual(from.getNode('#level'), null);
    assert.strictEqual(from.getNode('#flow'), flow);
    assert.strictEqual(ctx.getNode('#flow', from), flow);
  }
  assert.strictEqual(outerData.getNode('#flowstep'), outer);
  assert.strictEqual(innerData.getNode('#flowstep'), inner);
  assert.strictEqual(innerData.getNode('#flowstep.data.payload.status'), innerData);
  assert.strictEqual(innerData.getNode('#.data.payload.status'), null);
  assert.strictEqual(ctx.getNode('#', innerData), null);
  assert.strictEqual(ctx.getNode('#', ctx.getNode('ctx.flow')), null);
  assert.strictEqual(ctx.getNode('#', ctx.getNode('ctx.flow.control')), null);
  assert.strictEqual(innerData.getNode('#control'), null);
});

test('#flowstep uses active pointer only when outside lexical Flow step', () => {
  const { host, ctx } = ui();
  const page = host.createUiLevel({ host: 'page', kind: 'entry' });
  const uiField = page.getChild('data').addChild('current').addChild('Name', 'X');
  const flow = host.createFlow('signin', 'f1');
  const step = host.createFlowStep('authorize');
  const sibling = host.createFlowStep('audit');
  const currentStep = ctx.getNode('ctx.flow.control.currentStep');
  assert.strictEqual(uiField.getNode('#'), page);
  assert.strictEqual(uiField.getNode('#level'), page);
  assert.strictEqual(uiField.getNode('#flow'), flow); // Active Flow without a selected step.
  assert.strictEqual(uiField.getNode('#flowstep'), null);
  currentStep.setValue({ kind: 'pointer', value: step.getPath() });
  assert.strictEqual(uiField.getNode('#'), page); // Active flow never hijacks #.
  assert.strictEqual(uiField.getNode('#flowstep'), step);
  assert.strictEqual(sibling.getNode('#flowstep'), sibling); // Lexical wins.
  currentStep.setValue({ kind: 'pointer', value: 'ctx.runtime' });
  assert.strictEqual(uiField.getNode('#flowstep'), null);
  assert.strictEqual(uiField.getNode('#flow'), flow);
  currentStep.setValue({ kind: 'pointer', value: step.getPath() });
  assert.equal(host.deleteFlowStep(step), true);
  assert.strictEqual(uiField.getNode('#flowstep'), null); // Stale pointer doesn't bind.
});

test('host exposes immutable selector definitions for evaluator and CLI help', () => {
  const { host, ctx } = ui();
  const selectors = host.getSelectors();
  assert.strictEqual(ctx.getHost(), host);
  assert.strictEqual(host.getSelectors(), selectors);
  assert.ok(Object.isFrozen(selectors));
  assert.deepEqual(
    selectors.map((def) => def.name),
    ['#', '#level', '#control', '#state', '#layout', '#data', '#flow', '#flowstep', '#api'],
  );
  assert.ok(selectors.every((def) => Object.isFrozen(def)));
  assert.throws(() => {
    selectors[0].description = 'tampered';
  }, TypeError);
  assert.throws(() => {
    selectors.push({ name: '#fake', description: 'not allowed' });
  }, TypeError);
  assert.strictEqual(ctx.getAliases().find((alias) => alias.name === '$').path, 'ctx');
});

test('host association is exclusive; standalone CTX2 # queries return null', () => {
  const context = new Ctx2();
  assert.strictEqual(context.getHost(), null);
  const plain = context.getRoot().addChild('plain');
  assert.strictEqual(plain.getNode('#'), null);
  assert.strictEqual(context.getNode('#', plain), null);
  const host = new Ctx2Host(context);
  assert.strictEqual(context.getHost(), host);
  assert.throws(() => new Ctx2Host(context), /already has a host/);
  assert.strictEqual(context.getHost(), host);
  const foreign = ui();
  const foreignNode = foreign.host.createUiLevel({ host: 'page', kind: 'foreign' });
  assert.strictEqual(context.getNode('#', foreignNode), null);
  assert.strictEqual(host.resolveSelector('#', foreignNode), null);
  assert.strictEqual(plain.getNode('#'), null);
});

test('closed UI and Flow contexts no longer resolve # and cannot affect siblings', () => {
  const { host, ctx } = ui();
  const page = host.createUiLevel({ host: 'page', kind: 'list' });
  const pageField = page.getChild('data').addChild('v');
  const popup = host.createUiLevel({ host: 'popup', kind: 'entry' }, page);
  const popupField = popup.getChild('data').addChild('v');
  assert.strictEqual(popupField.getNode('#'), popup);
  assert.equal(host.closeUiLevel(popup), true);
  assert.strictEqual(popupField.getNode('#'), null);
  assert.strictEqual(pageField.getNode('#'), page);
  host.createFlow('signin', 'f1');
  const step1 = host.createFlowStep('first');
  const step2 = host.createFlowStep('second');
  const deletedData = step1.getChild('data').addChild('v');
  const survivingData = step2.getChild('data').addChild('v');
  assert.equal(host.deleteFlowStep(step1), true);
  assert.strictEqual(deletedData.getNode('#'), null);
  assert.strictEqual(survivingData.getNode('#'), null);
  assert.strictEqual(survivingData.getNode('#flowstep'), step2);
  assert.strictEqual(survivingData.getNode('#flow'), ctx.getNode('ctx.flow'));
  assert.equal(host.closeUiLevel(page), true);
  assert.strictEqual(pageField.getNode('#'), null);
  assert.strictEqual(ctx.getNode('ctx.ui.level'), null);
});

test('a fake ui-level or flow-step outside host-controlled branches is not a # surface', () => {
  const { host, ctx } = ui();
  const fakeUi = ctx.getRoot().addChild('pretend', undefined, null, 'ui-level');
  const fakeFlow = fakeUi.addChild('alsoPretend', undefined, null, 'flow-step');
  assert.strictEqual(fakeUi.getNode('#'), null);
  assert.strictEqual(fakeFlow.getNode('#'), null);
  assert.strictEqual(fakeUi.getNode('#level'), null);
  assert.strictEqual(fakeFlow.getNode('#flowstep'), null);
  assert.strictEqual(host.resolveSelector('#', fakeFlow), null);
});

test('# remains available while UI nodes are linked in pre-delete notification', () => {
  const { host, ctx } = ui();
  const page = host.createUiLevel({ host: 'page', kind: 'list' });
  const popup = host.createUiLevel({ host: 'popup', kind: 'entry' }, page);
  const field = popup.getChild('data').addChild('current').addChild('Name', 'Joe');
  const popupPath = popup.getPath();
  const fieldPath = field.getPath();
  const seen = [];
  const off = ctx.subscribe((change) => {
    if (change.action !== 'deleting') return;
    const deletingNode = ctx.getNode(change.path);
    if (deletingNode) {
      seen.push([change.path, deletingNode.getNode('#'), ctx.getNode('#', deletingNode)]);
    }
  });
  host.closeUiLevel(popup);
  off();
  assert.ok(
    seen.some(
      ([path, surface1, surface2]) =>
        path === fieldPath && surface1 === popup && surface2 === popup,
    ),
  );
  assert.ok(
    seen.every(
      ([path, surface1, surface2]) =>
        path.startsWith(popupPath) && surface1 === popup && surface2 === popup,
    ),
  );
});

test('Flow #flowstep and #flow persist through step pre-delete and vanish on detachment', () => {
  const { host, ctx } = ui();
  const flow = host.createFlow('signin', 'f1');
  const step = host.createFlowStep('first');
  const data = step.getChild('data').addChild('field', true);
  const seen = [];
  const off = ctx.subscribe((change) => {
    if (change.action === 'deleting') {
      const deleting = ctx.getNode(change.path);
      if (deleting)
        seen.push([
          deleting.getNode('#'),
          deleting.getNode('#level'),
          deleting.getNode('#flow'),
          deleting.getNode('#flowstep'),
        ]);
    }
  });
  assert.equal(host.deleteFlowStep(step), true);
  off();
  assert.ok(seen.length >= 2);
  assert.ok(
    seen.every(
      ([ui, level, enclosingFlow, enclosingStep]) =>
        ui === null && level === null && enclosingFlow === flow && enclosingStep === step,
    ),
  );
  assert.strictEqual(data.getNode('#'), null);
  assert.strictEqual(data.getNode('#flow'), null);
  assert.strictEqual(data.getNode('#flowstep'), null);
});

test('# and #level are exact synonyms at every nested UI depth', () => {
  const { host, ctx } = ui();
  const page = host.createUiLevel({ host: 'page', kind: 'list' });
  const pageField = page.getChild('data').addChild('current').addChild('Name');
  const popup = host.createUiLevel({ host: 'popup', kind: 'entry' }, page);
  const popupField = popup.getChild('data').addChild('current').addChild('Name');
  const embedded = host.createUiLevel({ host: 'embedded', kind: 'select' }, popup);
  const embeddedField = embedded.getChild('data').addChild('current').addChild('Name');
  for (const [scope, level] of [
    [page, page],
    [pageField, page],
    [popup, popup],
    [popupField, popup],
    [embedded, embedded],
    [embeddedField, embedded],
  ]) {
    assert.strictEqual(scope.getNode('#'), level);
    assert.strictEqual(scope.getNode('#level'), level);
    assert.strictEqual(ctx.getNode('#', scope), ctx.getNode('#level', scope));
    assert.strictEqual(host.resolveSelector('#', scope), host.resolveSelector('#level', scope));
  }
  for (const scope of [ctx.getRoot(), ctx.getNode('ctx.ui'), ctx.getNode('ctx.runtime')]) {
    assert.strictEqual(scope.getNode('#'), null);
    assert.strictEqual(scope.getNode('#level'), null);
  }
});

test('every UI shorthand matches #.<member> and #level.<member> with nested members', () => {
  const { host, ctx } = ui();
  const page = host.createUiLevel({ host: 'page', kind: 'list' });
  const pageData = page.getChild('data').addChild('current');
  const pageField = pageData.addChild('Name', 'page');
  const popup = host.createUiLevel({ host: 'popup', kind: 'entry' }, page);
  const popupData = popup.getChild('data').addChild('current');
  const popupField = popupData.addChild('Name', 'popup');
  for (const [from, level, name] of [
    [pageField, page, 'page'],
    [popupField, popup, 'popup'],
  ]) {
    for (const key of ['control', 'state', 'data', 'layout']) {
      assert.strictEqual(from.getNode(`#${key}`), from.getNode(`#.${key}`));
      assert.strictEqual(from.getNode(`#${key}`), from.getNode(`#level.${key}`));
      assert.strictEqual(from.getNode(`#${key}`), level.getChild(key));
      assert.strictEqual(ctx.getNode(`#${key}`, from), ctx.getNode(`#.${key}`, from));
    }
    assert.strictEqual(from.getNode('#data.current.Name'), from.getNode('#.data.current.Name'));
    assert.strictEqual(
      from.getNode('#data.current.Name'),
      from.getNode('#level.data.current.Name'),
    );
    assert.equal(from.getNode('#data.current.Name').getValue(), name);
    assert.strictEqual(from.getNode('#control.host'), from.getNode('#.control.host'));
    assert.strictEqual(from.getNode('#state.absent'), from.getNode('#.state.absent'));
    assert.strictEqual(from.getNode('#layout.absent'), null);
  }
});

test('# never falls back to a Flow step; #flow and #flowstep are separate', () => {
  const { host, ctx } = ui();
  const flowRoot = ctx.getNode('$flow');
  assert.ok(flowRoot);
  assert.strictEqual(flowRoot.getNode('#flow'), null);
  assert.strictEqual(ctx.getRoot().getNode('#flow'), null);
  const flow = host.createFlow('login', 'f1');
  const outer = host.createFlowStep('prepare');
  const inner = host.createFlowStep('validate', outer);
  const field = inner.getChild('data').addChild('name');
  for (const node of [flow, flow.getChild('control'), outer, inner, field]) {
    assert.strictEqual(node.getNode('#'), null);
    assert.strictEqual(node.getNode('#level'), null);
    assert.strictEqual(node.getNode('#flow'), flow);
    assert.strictEqual(ctx.getNode('#flow', node), flow);
  }
  assert.strictEqual(field.getNode('#flowstep'), inner);
  assert.strictEqual(outer.getNode('#flowstep'), outer);
  assert.strictEqual(field.getNode('#flowstep.data.name'), field);
  assert.strictEqual(
    field.getNode('#flow.control.name'),
    flow.getChild('control').getChild('name'),
  );
  assert.strictEqual(field.getNode('#.control'), null);
  assert.notStrictEqual(field.getNode('#flow'), field.getNode('#flowstep'));
  assert.strictEqual(host.closeFlow(), true);
  assert.strictEqual(ctx.getRoot().getNode('#flow'), null);
  assert.strictEqual(field.getNode('#flow'), null);
  assert.strictEqual(field.getNode('#flowstep'), null);
  assert.strictEqual(ctx.getNode('$flow'), flow); // Alias exposes the persistent slot.
});

test('#flow from UI resolves active Flow without confusing #level or #flowstep', () => {
  const { host, ctx } = ui();
  const page = host.createUiLevel({ host: 'page', kind: 'entry' });
  const pageField = page.getChild('data').addChild('field');
  assert.strictEqual(pageField.getNode('#flow'), null);
  const flow = host.createFlow('authorize', 'f1');
  assert.strictEqual(pageField.getNode('#flow'), flow);
  assert.strictEqual(pageField.getNode('#'), page);
  assert.strictEqual(pageField.getNode('#level'), page);
  assert.strictEqual(pageField.getNode('#flowstep'), null);
  const step = host.createFlowStep('submit');
  ctx.getNode('ctx.flow.control.currentStep').setValue({ kind: 'pointer', value: step.getPath() });
  assert.strictEqual(pageField.getNode('#flow'), flow);
  assert.strictEqual(pageField.getNode('#flowstep'), step);
  assert.strictEqual(pageField.getNode('#data'), page.getChild('data'));
  assert.strictEqual(pageField.getNode('#.data'), page.getChild('data'));
  assert.strictEqual(host.closeFlow(), true);
  assert.strictEqual(pageField.getNode('#flow'), null);
  assert.strictEqual(pageField.getNode('#flowstep'), null);
  assert.strictEqual(pageField.getNode('#'), page);
});

test('#flow cannot cross into a foreign or deleted CTX2 tree', () => {
  const first = ui();
  const second = ui();
  const flow = first.host.createFlow('f', '1');
  const foreign = second.host.createUiLevel({ host: 'page', kind: 'other' });
  const local = first.host.createUiLevel({ host: 'page', kind: 'local' });
  const orphan = local.getChild('data').addChild('entry');
  assert.strictEqual(first.ctx.getNode('#flow', foreign), null);
  assert.strictEqual(first.host.resolveSelector('#flow', foreign), null);
  assert.strictEqual(second.ctx.getNode('#flow', foreign), null);
  assert.strictEqual(first.ctx.getNode('#flow', orphan), flow);
  first.host.closeUiLevel(local);
  assert.strictEqual(orphan.getNode('#flow'), null);
  assert.strictEqual(first.host.resolveSelector('#flow', orphan), null);
});

test('#flow is a first-fragment selector; literal #flow keys remain accessible', () => {
  const { host, ctx } = ui();
  const page = host.createUiLevel({ host: 'page', kind: 'entry' });
  const data = page.getChild('data');
  const literal = data.addChild('#flow', 'literal');
  const child = data.addChild('nested');
  child.addChild('#flow', 'nested-literal');
  assert.strictEqual(data.getNode('.#flow'), literal);
  assert.strictEqual(data.getNode('["#flow"]'), literal);
  assert.strictEqual(data.getNode('nested.#flow'), child.getChild('#flow'));
  assert.strictEqual(data.getNode('nested["#flow"]'), child.getChild('#flow'));
  assert.strictEqual(data.getNode('#flow'), null);
  const flow = host.createFlow('example', 'id');
  assert.strictEqual(data.getNode('#flow'), flow);
  assert.strictEqual(data.getNode('#flow.control.host'), flow.getChild('control').getChild('host'));
  assert.strictEqual(data.getNode('#flow.'), null);
  assert.strictEqual(data.getNode('#flow..control'), null);
  assert.strictEqual(data.getNode('##flow'), null);
  assert.strictEqual(ctx.getNode('.#flow', data), literal);
});

test('closing a Flow keeps #flow visible through nested step pre-delete callbacks', () => {
  const { host, ctx } = ui();
  const flow = host.createFlow('signin', 'id');
  const outer = host.createFlowStep('outer');
  const inner = host.createFlowStep('inner', outer);
  const leaf = inner.getChild('data').addChild('field');
  const observed = [];
  const stop = ctx.subscribe((change) => {
    if (change.action !== 'deleting') return;
    const deleting = ctx.getNode(change.path);
    if (!deleting || !change.path.includes('.steps.')) return;
    observed.push([
      deleting.getNode('#flow'),
      deleting.getNode('#'),
      deleting.getNode('#flowstep'),
    ]);
  });
  assert.equal(host.closeFlow(), true);
  stop();
  assert.ok(observed.length >= 3);
  assert.ok(
    observed.every(
      ([flowRoot, uiSurface, step]) =>
        flowRoot === flow && uiSurface === null && (step === outer || step === inner),
    ),
  );
  assert.strictEqual(leaf.getNode('#flow'), null);
  assert.strictEqual(ctx.getNode('#flow'), null);
});

test('populate merge preserves node identity, metadata and unrelated children', () => {
  const host = new Ctx2Host();
  const ctx = host.getContext();
  const target = ctx.getRoot().addChild('record', 'before', 'BO.Record', 'entry-data');
  const status = target.addChild('Status', 'Old', 'enum.Status', 'field');
  const old = status.addChild('detail', 42);
  const extra = target.addChild('Extra', 8);
  const source = { Status: 'Active', New: { Inner: 77 } };
  const events = [];
  ctx.subscribe((event) => events.push({ ...event }));
  assert.strictEqual(host.populate(target, source, false), target);
  assert.strictEqual(ctx.getNode('ctx.record.Status'), status);
  assert.strictEqual(status.getChild('detail'), old);
  assert.strictEqual(target.getChild('Extra'), extra);
  assert.equal(status.getValue(), 'Active');
  assert.equal(status.getType(), 'enum.Status');
  assert.equal(status.getKind(), 'field');
  assert.strictEqual(target.getValue(), source);
  assert.strictEqual(ctx.getNode('ctx.record.New.Inner').getValue(), 77);
  const afterFirst = events.length;
  host.populate(target, source, false);
  assert.equal(events.length, afterFirst, 'repopulation of identical source is a no-op');
  assert.equal(source.Status, 'Active', 'child value did not mutate source object');
  status.setValue('Changed');
  assert.equal(source.Status, 'Active', 'node value and parent raw object remain independent');
});

test('populate replace rebuilds children but retains the target and its immutable metadata', () => {
  const host = new Ctx2Host();
  const ctx = host.getContext();
  const target = ctx.getRoot().addChild('record', undefined, 'BO.Record', 'entry-data');
  const old = target.addChild('Status', 'A', 'enum.Status', 'field');
  const other = target.addChild('Unrelated', 123);
  host.populate(target, { Status: 'B', Created: true }, true);
  const newer = target.getChild('Status');
  assert.strictEqual(ctx.getNode('ctx.record'), target);
  assert.notStrictEqual(newer, old);
  assert.equal(newer.getType(), 'string', 'replacement children have no invented declarations');
  assert.equal(newer.getKind(), null);
  assert.equal(target.getType(), 'BO.Record');
  assert.equal(target.getKind(), 'entry-data');
  assert.equal(target.getChild('Unrelated'), null);
  assert.equal(other.delete(), false);
  assert.throws(() => old.setValue('C'), /deleted/);
  host.populate(target, null, true);
  assert.equal(target.getValue(), null);
  assert.deepEqual(target.getChildren(), []);
});

test('populate explicitly projects arrays, keeping array values independent of numeric children', () => {
  const host = new Ctx2Host();
  const ctx = host.getContext();
  const target = ctx.getRoot().addChild('rows');
  const original = [{ name: 'A' }, undefined, { name: 'C' }];
  delete original[1]; // An actual hole, not an element whose value is undefined.
  host.populate(target, original, true);
  assert.strictEqual(target.getValue(), original);
  assert.deepEqual(
    target.getChildren().map((n) => n.getName()),
    [0, 2],
  );
  const row0 = target.getChild(0);
  assert.equal(row0.getChild('name').getValue(), 'A');
  assert.equal(target.getChild('0'), null);
  host.populate(target, [{ name: 'B' }], false);
  assert.strictEqual(target.getChild(0), row0);
  assert.equal(row0.getChild('name').getValue(), 'B');
  assert.ok(target.getChild(2), 'merge retains unmatched indexed children');
  assert.equal(original[0].name, 'A');
  target.setValue(['new array']);
  assert.strictEqual(target.getChild(0), row0);
  assert.equal(row0.getChild('name').getValue(), 'B');
});

test('populate rejects cyclic source without any partial changes in either mode', () => {
  const host = new Ctx2Host();
  const ctx = host.getContext();
  const target = ctx.getRoot().addChild('target', 'old');
  const child = target.addChild('Child', 7);
  const cycle = { A: { x: 1 }, B: {} };
  cycle.B.again = cycle;
  const changes = [];
  ctx.subscribe((change) => changes.push(change));
  for (const replace of [false, true]) {
    assert.throws(() => host.populate(target, cycle, replace), /Cyclic root factory projection/);
    assert.equal(target.getValue(), 'old');
    assert.strictEqual(target.getChild('Child'), child);
    assert.equal(target.getChild('A'), null);
    assert.deepEqual(changes, []);
  }
  const shared = { x: 7 };
  host.populate(target, { A: shared, B: shared }, false); // DAG sharing is valid.
  assert.notStrictEqual(target.getChild('A'), target.getChild('B'));
  assert.strictEqual(target.getChild('A').getValue(), shared);
  assert.strictEqual(target.getChild('B').getValue(), shared);
});

test('populate rejects foreign and deleted target nodes', () => {
  const host = new Ctx2Host();
  const foreign = new Ctx2Host();
  const alien = foreign.getRoot().addChild('alien');
  assert.throws(() => host.populate(alien, { x: 1 }, false), /another CTX2/);
  const target = host.getRoot().addChild('target');
  assert.equal(target.delete(), true);
  assert.throws(() => host.populate(target, { x: 1 }, false), /another CTX2|deleted/);
});

test('populate snapshots source before mutating when a getter throws', () => {
  const host = new Ctx2Host();
  const target = host.getRoot().addChild('node', 'stable');
  const existing = target.addChild('keep', 1);
  const bad = { A: { x: 1 } };
  Object.defineProperty(bad, 'B', {
    enumerable: true,
    get() {
      throw new Error('bad getter');
    },
  });
  for (const replace of [false, true]) {
    assert.throws(() => host.populate(target, bad, replace), /bad getter/);
    assert.strictEqual(target.getChild('keep'), existing);
    assert.equal(target.getChild('A'), null);
    assert.equal(target.getValue(), 'stable');
  }
});
