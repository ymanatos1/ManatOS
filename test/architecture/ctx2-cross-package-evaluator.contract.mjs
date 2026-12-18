/** Source-level integration boundaries across independently built workspaces. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('first-party ownerless sites bind explicit environments while native scoped API remains forced', () => {
  const root = rootDir;
  const targets = [
    'api/src/services/sysbo/principal-service.ts',
    'shared/src/metadata/field-normalization.ts',
    'shared/src/metadata/subsystems/enum-registry.ts',
    'shared/src/metadata/bo/create-defaults.ts',
    'shared/src/presentation/entry-representation.ts',
    'shared.UI/src/components/entry/Ctx2EntryPageRuntime.ts',
    'shared.UI/src/components/entry/EntryMetadata.ts',
    'shared.UI/src/components/entry/EntryEditState.ts',
    'shared.UI/src/components/fields/registry.ts',
    'shared.UI/src/node/resources/sysbo-list.ts',
  ];
  for (const name of targets) {
    const source = readFileSync(join(root, name), 'utf8');
    assert.match(source, /environment:\s*recordEvalEnvironment/, name);
  }
  const api = readFileSync(join(root, 'api/src/context/api-context-runtime.ts'), 'utf8');
  assert.doesNotMatch(api, /ContextTreeEvaluationOptions/);
  assert.match(api, /environment:\s*this\.scopedEvalEnvironment\(/);
});

test('frozen EJS0 retains its original source and original evaluator imports', () => {
  const sources = [
    'ui.EJS0/src/navigation.ts',
    'ui.EJS0/src/runtime/projection/calculated-record-projector.ts',
    'ui.EJS0/src/routes/sysbo/shared/data-access.ts',
    'ui.EJS0/src/runtime/v2/expression.ts',
  ];
  for (const sourceName of sources) {
    const source = readFileSync(join(rootDir, sourceName), 'utf8');
    assert.match(source, /evaluate(CompiledExpression|Expression)/);
    assert.doesNotMatch(source, /evaluate(Expression|CompiledExpression)(Async)?Scoped/);
  }
});

test('modern strict exports have no production implicit-environment consumers', () => {
  const paths = [
    'api/src/context/api-context-runtime.ts',
    'api/src/services/sysbo/principal-service.ts',
    'shared/src/metadata/bo/create-defaults.ts',
    'shared/src/context2/ctx2-entry-calculations.ts',
    'shared.UI/src/components/entry/EntryMetadata.ts',
    'shared.UI/src/runtime/ctx2-reactivity.ts',
    'shared.UI/src/debugger/cli/ctx-cli-engine.ts',
  ];
  for (const name of paths) {
    const source = readFileSync(join(rootDir, name), 'utf8');
    assert.match(
      source,
      /evaluator-core\.js|evaluate(?:CompiledExpression|Expression)(?:Async)?Scoped as evaluate/,
      name,
    );
  }
});
