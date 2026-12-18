import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FlowRunner } from '../../dist/flows/flowRunner.js';
import { LegacyFlowRunner } from '../../dist/flows/legacy-flow-runner.js';
import { createUiNavigationState } from '../../dist/navigation/ui-navigation.js';
import { createLegacyUiNavigationState } from '../../dist/navigation/legacy-ui-navigation.js';
import { executeCtxCliCommand } from '../../dist/debugger/cli/ctx-cli-engine.js';
import { executeLegacyCtxCliCommand } from '../../dist/debugger/cli/legacy-ctx-cli.js';
import * as modern from '../../dist/index.js';
import * as historical from '../../dist/legacy-oracle.js';

const source = (rel) => readFileSync(new URL('../../' + rel, import.meta.url), 'utf8');

test('R6 modern Flow rejects an incorrect owner instead of selecting legacy storage', () => {
  assert.throws(() => new FlowRunner({}, {}, {}, {}), /requires native Ctx2UiRoot/);
  assert.equal(typeof LegacyFlowRunner, 'function');
  assert.equal(historical.LegacyFlowRunner, LegacyFlowRunner);
  assert.equal(Object.hasOwn(modern, 'LegacyFlowRunner'), false);
  assert.doesNotMatch(source('src/flows/flowRunner.ts'), /class LegacyFlowStorage/);
});

test('R6 modern navigation shares one business policy with explicit historical adapter', () => {
  assert.equal(typeof createUiNavigationState, 'function');
  assert.equal(historical.createLegacyUiNavigationState, createLegacyUiNavigationState);
  assert.equal(Object.hasOwn(modern, 'createLegacyUiNavigationState'), false);
  assert.doesNotMatch(
    source('src/navigation/ui-navigation.ts'),
    /ContextTreeRuntime|\.evaluateExpression\(/,
  );
});

test('R6 debugger and CLI historical readers are isolated from modern export', () => {
  assert.equal(typeof executeCtxCliCommand, 'function');
  assert.equal(typeof executeLegacyCtxCliCommand, 'function');
  assert.equal(typeof historical.projectCtxNodeProperties, 'function');
  assert.equal(Object.hasOwn(modern, 'executeLegacyCtxCliCommand'), false);
  assert.equal(Object.hasOwn(modern, 'LegacyFlowRunner'), false);
  assert.doesNotMatch(source('src/debugger/ctx-inspection.ts'), /from ['"]@manatos\/shared['"]/);
});

test('R6 modern Shared types and UI component contracts are storage-neutral', () => {
  const sh = readFileSync(new URL('../../../shared/src/modern.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(sh, /export type\s*\{[^}]*ContextTreeRuntime/s);
  const comp = source('src/runtime/component.ts');
  assert.doesNotMatch(comp, /ContextTreeRuntime/);
  assert.match(comp, /UiEmbeddedExpressionContext/);
  const entry = source('src/components/entry/EntryMetadata.ts');
  assert.doesNotMatch(entry, /ContextTreeRuntime/);
  assert.match(entry, /UiEntryPresentationExpressionContext/);
});

test('R6 old owners remain accessible through explicit historical oracle only', () => {
  assert.equal(typeof historical.ApplicationState, 'function');
  assert.equal(typeof historical.UiEntryPageRuntime, 'function');
  assert.equal(typeof historical.UiReactivityRuntime, 'function');
  assert.equal(Object.hasOwn(modern, 'UiReactivityRuntime'), false);
  assert.equal(Object.hasOwn(modern, 'ApplicationState'), false);
});

test('R6 modern Entry declarations expose narrow capabilities, not old CTX owner types', () => {
  for (const file of [
    'dist/components/entry/EntryContentRuntime.d.ts',
    'dist/components/entry/EntryEditState.d.ts',
    'dist/components/entry/EntryExternalInvalidations.d.ts',
  ]) {
    const declaration = source(file);
    assert.doesNotMatch(
      declaration,
      /\bContextTreeRuntime\b|\bContextTreeMutation\b|\bManatOSRuntimeRootContext\b/,
      `${file} must not expose historical CTX owner types`,
    );
  }
  // Historical Entry owner remains available for oracle/differential tests.
  assert.match(source('dist/components/entry/EntryRuntime.d.ts'), /ContextTreeRuntime/);
  assert.equal(typeof historical.UiEntryPageRuntime, 'function');
});

test('R6 modern surface declarations do not pull in the historical embedded owner', () => {
  assert.doesNotMatch(
    source('dist/index.d.ts'),
    /from ['"]\.\/runtime\/surface\/embedded-runtime\.js['"]/,
  );
  assert.match(source('dist/runtime/component.d.ts'), /interface UiEmbeddedSurfaceLevel/);
  assert.match(source('dist/runtime/surface/embedded-runtime.d.ts'), /ContextTreeRuntime/);
});

test('R6 shared Flow/navigation helpers retain their public API without exposing historical CTX owners', () => {
  assert.equal(typeof modern.FlowRunner, 'function');
  assert.equal(typeof modern.FlowRunnerCore, 'function');
  assert.equal(typeof modern.createUiNavigationState, 'function');
  assert.equal(typeof modern.createUiNavigationStateFromSource, 'function');
  assert.equal(typeof historical.LegacyFlowRunner, 'function');
  assert.equal(typeof historical.createLegacyUiNavigationState, 'function');
  assert.doesNotMatch(source('dist/flows/flowRunner.d.ts'), /ContextTreeRuntime/);
  assert.doesNotMatch(source('dist/navigation/ui-navigation.d.ts'), /ContextTreeRuntime/);
});

test('R6 modern public declarations resolve common domain types through the modern Shared entrypoint', () => {
  for (const file of ['dist/index.d.ts', 'dist/api/apiHandler.d.ts']) {
    assert.doesNotMatch(source(file), /import\(['"]@manatos\/shared['"]\)/);
    assert.doesNotMatch(source(file), /from ['"]@manatos\/shared['"]/);
  }
  assert.match(source('dist/api/apiHandler.d.ts'), /RuntimeUserIdentity/);
});
