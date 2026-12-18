/** Pre-test import and fixture preflight for every UIS workspace.
 * Build-only checks do not validate test imports or filesystem fixture patterns. */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const uisTests = [
  'shared',
  'shared.UI',
  'shared.UI.NG',
  'shared.UI.EJS',
  'ui.EJS0',
  'ui.NG1',
  'ui.EJS1',
].map((workspace) => resolve(packageRoot, '..', workspace, 'test'));

function* testFiles(root) {
  for (const item of readdirSync(root, { withFileTypes: true })) {
    const absolute = join(root, item.name);
    if (item.isDirectory()) yield* testFiles(absolute);
    else if (item.isFile() && /\.(?:test|spec|contract)\.(?:ts|tsx|js|mjs)$/.test(item.name)) {
      yield absolute;
    }
  }
}

function sourceTarget(file, specifier) {
  const target = resolve(dirname(file), specifier);
  const jsSuffix = /\.(?:js|mjs|cjs)$/.exec(target)?.[0];
  const candidates = jsSuffix
    ? [
        target,
        target.slice(0, -jsSuffix.length) + '.ts',
        target.slice(0, -jsSuffix.length) + '.tsx',
        target.slice(0, -jsSuffix.length) + '.d.ts',
      ]
    : /\.(?:ts|tsx|json|css|html)$/.test(target)
      ? [target]
      : [target, target + '.ts', target + '.tsx', target + '.js', join(target, 'index.ts')];
  // Native Angular/NG1 test helpers are emitted by their own test build, not
  // by ng-packagr. At this earlier preflight stage their source is the contract.
  const source = target.replace(/[\\/]dist(?:-ctx2)?[\\/]/, '/src/');
  if (source !== target && jsSuffix) {
    const stem = source.slice(0, -jsSuffix.length);
    candidates.push(stem + '.ts', stem + '.tsx');
  }
  return { target, exists: candidates.some(existsSync) };
}

/** `exported` identifies the true runtime exports of the compiled UIS barrels. */
export function findTestImportErrors(testRoots, exported = new Map()) {
  const failures = [];
  for (const root of Array.isArray(testRoots) ? testRoots : [testRoots]) {
    for (const file of testFiles(root)) {
      const text = readFileSync(file, 'utf8');
      const source = ts.createSourceFile(
        file,
        text,
        ts.ScriptTarget.Latest,
        true,
        file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );
      // A modern EJS debugger requires its single real CTX2 application owner.
      // Historical parity oracles belong in separate tests, not as its mounted fixture.
      if (
        file.replaceAll('\\', '/').includes('/shared.UI.EJS/test/') &&
        /\b(?:mountDebugger|createDebugger|createCtxProperties)\s*\(/.test(text) &&
        (/\bnew\s+(?:ApplicationState|ContextTreeRuntime)\s*(?:<|\()/.test(text) ||
          /Object\.defineProperty\(\s*state\s*,\s*['"]context['"]/.test(text))
      ) {
        failures.push(`${file}: modern EJS debugger fixture must use a native CTX2 owner`);
      }
      // Node contract tests were formerly skipped here, leaving platform-specific
      // fixture bugs invisible until the final Windows test stage. HTML template
      // discovery must not depend on POSIX separators in joined filesystem paths.
      const visit = (node) => {
        if (
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === 'includes' &&
          node.arguments.length === 1 &&
          ts.isStringLiteral(node.arguments[0]) &&
          node.arguments[0].text === '/templates/'
        ) {
          failures.push(`${file}: nonportable HTML template path check (use path segments)`);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      for (const statement of source.statements) {
        if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
          continue;
        }
        const specifier = statement.moduleSpecifier.text;
        const relative = specifier.startsWith('.');
        const { target, exists } = relative
          ? sourceTarget(file, specifier)
          : { target: specifier, exists: true };
        // A pure type augmentation is erased before execution.
        if (!exists && !statement.importClause?.isTypeOnly) {
          failures.push(`${file}: unresolved relative import ${specifier}`);
          continue;
        }
        const symbols = exported.get(target);
        if (!symbols || statement.importClause?.isTypeOnly) continue;
        if (statement.importClause?.name && !symbols.has('default')) {
          failures.push(`${file}: ${specifier} does not export a default runtime symbol`);
        }
        const bindings = statement.importClause?.namedBindings;
        if (!bindings || !ts.isNamedImports(bindings)) continue;
        for (const element of bindings.elements) {
          const imported = (element.propertyName ?? element.name).text;
          if (!element.isTypeOnly && !symbols.has(imported)) {
            failures.push(`${file}: ${specifier} does not export runtime symbol ${imported}`);
          }
        }
      }
    }
  }
  return failures;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const modern = new Set(Object.keys(await import('../dist/index.js')));
  const legacy = new Set(Object.keys(await import('../dist/legacy-oracle.js')));
  const exported = new Map([
    [resolve(packageRoot, 'src/index.js'), modern],
    [resolve(packageRoot, 'src/legacy-oracle.js'), legacy],
    ['@manatos/shared-ui', modern],
    ['@manatos/shared-ui/legacy-oracle', legacy],
  ]);
  const errors = findTestImportErrors(uisTests, exported);
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  } else {
    console.log('UIS test import boundaries: PASS (all 7 workspaces, Vitest + Node)');
  }
}
