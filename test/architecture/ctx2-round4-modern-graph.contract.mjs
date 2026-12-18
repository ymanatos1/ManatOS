/** Modern runtime must never import legacy CTX; frozen EJS0 keeps historic root. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as modern from '../../shared/dist/modern.js';
import * as historical from '../../shared/dist/index.js';

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const packageExports = {
  '@manatos/shared': 'shared/dist/index.js',
  '@manatos/shared/modern': 'shared/dist/modern.js',
  '@manatos/shared/context2': 'shared/dist/context2/index.js',
  '@manatos/shared/node': 'shared/dist/node.js',
  '@manatos/shared/metadata/ui': 'shared/dist/metadata/ui/index.js',
  '@manatos/shared/metadata/bo': 'shared/dist/metadata/bo/index.js',
  '@manatos/shared/expressions': 'shared/dist/expressions/index.js',
  '@manatos/shared/presentation/entry-representation':
    'shared/dist/presentation/entry-representation.js',
  '@manatos/shared/presentation/picture-value': 'shared/dist/presentation/picture-value.js',
  '@manatos/shared/domain/company-platform': 'shared/dist/domain/company-platform.js',
  '@manatos/shared/errors/app-error': 'shared/dist/errors/app-error.js',
  '@manatos/shared-ui': 'shared.UI/dist/index.js',
  '@manatos/shared-ui/legacy-oracle': 'shared.UI/dist/legacy-oracle.js',
  '@manatos/shared-ui-ejs': 'shared.UI.EJS/dist/index.js',
};
const banned = [
  'shared/dist/context/context-tree-runtime.js',
  'shared/dist/context/ctx-eval-environment.js',
  'shared/dist/expressions/evaluator.js',
  'shared.UI/dist/application-state.js',
  'shared.UI/dist/components/entry/EntryRuntime.js',
  'shared.UI/dist/components/list/ListPageRuntime.js',
  'shared.UI/dist/popups/popup-runtime.js',
  'shared.UI/dist/runtime/surface/host-runtime.js',
  'shared.UI/dist/runtime/surface/host-level-runtime.js',
  'shared.UI/dist/runtime/surface/embedded-runtime.js',
  'shared.UI/dist/legacy-oracle.js',
];
const imports =
  /\b(?:import|export)\s+(?:[^;\n]*?\s+from\s*)?["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;
function graph(entry) {
  const seen = new Set(),
    queue = [resolve(repository, entry)];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    assert.ok(existsSync(file), `missing compiled dependency: ${relative(repository, file)}`);
    seen.add(file);
    const text = readFileSync(file, 'utf8');
    for (const [, stat, dynamic] of text.matchAll(imports)) {
      const specifier = stat || dynamic;
      let target;
      if (specifier.startsWith('.')) target = resolve(dirname(file), specifier);
      else if (specifier in packageExports) target = resolve(repository, packageExports[specifier]);
      else if (specifier.startsWith('@manatos/'))
        assert.fail(`untracked workspace import ${specifier} from ${file}`);
      if (target) queue.push(target);
    }
  }
  return new Set([...seen].map((path) => relative(repository, path).replaceAll('\\', '/')));
}
function sourceFiles(dir) {
  return readdirSync(resolve(repository, dir), { withFileTypes: true }).flatMap((item) => {
    const sub = `${dir}/${item.name}`;
    return item.isDirectory() ? sourceFiles(sub) : /\.tsx?$/.test(item.name) ? [sub] : [];
  });
}

test('modern Shared runtime exports strict evaluation and no old CTX owner', () => {
  assert.equal(Object.hasOwn(modern, 'ContextTreeRuntime'), false);
  assert.equal(Object.hasOwn(modern, 'CtxEvalEnvironment'), false);
  assert.equal(Object.hasOwn(modern, 'evaluateExpression'), false);
  assert.equal(typeof modern.evaluateExpressionScoped, 'function');
  assert.equal(typeof modern.recordEvalEnvironment, 'object');
  assert.equal(typeof historical.ContextTreeRuntime, 'function');
  assert.equal(typeof historical.evaluateExpression, 'function');
});

test('legacy EJS0 expressions remain exactly on original compatibility facade', () => {
  const caller = { source: 'test', purpose: 'EJS0 historical evaluator compatibility' };
  const root = { fields: { number: { value: 17 } } };
  assert.equal(historical.evaluateExpression('fields.number.value + 2', root, root, caller), 19);
  assert.equal(
    modern.evaluateExpressionScoped('fields.number.value + 2', root, root, caller, {
      environment: modern.recordEvalEnvironment,
    }),
    19,
  );
  assert.throws(
    () => modern.evaluateExpressionScoped('1', root, root, caller, {}),
    /explicit evaluation environment/i,
  );
  const ejs0 = readFileSync(
    resolve(repository, 'ui.EJS0/src/routes/sysbo/shared/data-access.ts'),
    'utf8',
  );
  assert.match(ejs0, /from '@manatos\/shared'/);
});

for (const entry of [
  'shared/dist/modern.js',
  'shared.UI/dist/index.js',
  'shared.UI.EJS/dist/index.js',
]) {
  test(`${entry} compiled static runtime graph cannot reach old context/evaluator/UI owners`, () => {
    const all = graph(entry);
    for (const forbidden of banned)
      assert.equal(all.has(forbidden), false, `${entry} reaches ${forbidden}`);
    assert.ok(all.has('shared/dist/modern.js'));
    assert.equal(all.has('shared/dist/index.js'), false, `${entry} reaches legacy Shared barrel`);
  });
}

test('modern API, NG1 and EJS1 source never imports the historical Shared root', () => {
  for (const dir of ['api/src', 'ui.NG1/src', 'ui.EJS1/src', 'shared.UI.NG/src']) {
    for (const path of sourceFiles(dir)) {
      const source = readFileSync(resolve(repository, path), 'utf8');
      assert.doesNotMatch(source, /['"]@manatos\/shared['"]/, path);
    }
  }
});

test('Shared UI/EJS historical modules cannot reconnect root via production graph', () => {
  for (const entry of ['shared.UI/dist/index.js', 'shared.UI.EJS/dist/index.js']) {
    const all = graph(entry);
    assert.equal(
      [...all].some((p) => p.includes('legacy-reactivity.js')),
      false,
    );
    assert.equal(
      [...all].some((p) => p.includes('legacy-popup-reactivity.js')),
      false,
    );
  }
  assert.ok(existsSync(resolve(repository, 'shared.UI/dist/legacy-oracle.js')));
});

test('native EJS1 dirty-close caller retains the original CTX2-safe export', async () => {
  const ui = await import('../../shared.UI/dist/index.js');
  assert.equal(typeof ui.dirtyEntryInUiChain, 'function');
  const browser = readFileSync(resolve(repository, 'ui.EJS1/src/browser.ts'), 'utf8');
  assert.match(browser, /dirtyEntryInUiChain/);
  assert.equal(
    graph('shared.UI/dist/index.js').has('shared.UI/dist/runtime/surface/entry-dirty-level.js'),
    true,
  );
});
