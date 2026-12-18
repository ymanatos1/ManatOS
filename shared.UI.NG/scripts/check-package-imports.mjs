/** Check Angular library source links before ng-packagr emits/bundles declarations.
 * This deliberately checks module specifiers, not ESM output: Angular package
 * source resolves .ts files while stand-alone Node contract helpers are built
 * separately. */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const defaultRoot = fileURLToPath(new URL('../src/', import.meta.url));

function* sourceFiles(root) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = join(root, entry.name);
    if (entry.isDirectory()) yield* sourceFiles(full);
    else if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name)) yield full;
  }
}

function moduleName(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    return node.moduleSpecifier;
  }
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
    return node.argument.literal;
  }
  if (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
  ) {
    return node.arguments[0];
  }
  return undefined;
}

/** Returns messages that represent actual Angular packaging-source errors. */
export function findAngularPackageImportErrors(sourceRoot = defaultRoot) {
  const failures = [];
  for (const file of sourceFiles(sourceRoot)) {
    const source = ts.createSourceFile(
      file,
      readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
      file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    function walk(node) {
      const literal = moduleName(node);
      if (literal && ts.isStringLiteralLike(literal)) {
        const specifier = literal.text;
        if (specifier.startsWith('./') || specifier.startsWith('../')) {
          if (['.js', '.mjs', '.cjs'].some((extension) => specifier.endsWith(extension))) {
            failures.push(`${file}: ${specifier}: JS extension in Angular TS source import`);
          } else {
            const target = resolve(dirname(file), specifier);
            const candidates = extname(specifier)
              ? [target]
              : [
                  target + '.ts',
                  target + '.tsx',
                  target + '.d.ts',
                  join(target, 'index.ts'),
                  join(target, 'index.tsx'),
                ];
            if (!candidates.some(existsSync)) {
              failures.push(`${file}: ${specifier}: unresolved relative source import`);
            }
          }
        }
      }
      ts.forEachChild(node, walk);
    }
    walk(source);
  }
  return failures;
}

// Browser entrypoints must never reach server-only imports, even indirectly.
// Resolve workspace sources, not built output, so this also runs before compilation.
const projectRoot = resolve(defaultRoot, '../../');
const browserEntries = [
  'shared.UI.NG/src/public-api.ts',
  'shared.UI.EJS/src/index.ts',
  'ui.NG1/src/main.ts',
  'ui.EJS1/src/browser.ts',
];
const nodeBuiltins = new Set(builtinModules.map((name) => name.replace(/^node:/, '')));
const workspaces = [
  ['@manatos/shared-ui-ng', 'shared.UI.NG', 'public-api.ts'],
  ['@manatos/shared-ui-ejs', 'shared.UI.EJS', 'index.ts'],
  ['@manatos/shared-ui', 'shared.UI', 'index.ts'],
  ['@manatos/shared', 'shared', 'index.ts'],
];

function sourceTarget(target) {
  const stem = target.replace(/\.(?:[cm]?js|tsx?)$/, '');
  const candidates = [
    target,
    ...['.ts', '.tsx', '.js', '.mjs', '.mts', '.cts'].map((suffix) => stem + suffix),
    join(target, 'index.ts'),
    join(target, 'index.js'),
  ];
  return candidates.find((candidate) => /\.[cm]?[jt]sx?$/.test(candidate) && existsSync(candidate));
}

function workspaceTarget(root, from, specifier) {
  if (specifier.startsWith('.')) return sourceTarget(resolve(dirname(from), specifier));
  for (const [prefix, folder, main] of workspaces) {
    if (specifier === prefix) return sourceTarget(join(root, folder, 'src', main));
    if (specifier.startsWith(prefix + '/')) {
      return sourceTarget(join(root, folder, 'src', specifier.slice(prefix.length + 1)));
    }
  }
  return undefined;
}

/** Detect Node-only imports reachable from NG1 or EJS1 browser sources. */
export function findBrowserNodeImportErrors(root = projectRoot, entries = browserEntries) {
  const failures = [];
  const visited = new Set();
  const pending = entries.map((entry) => resolve(root, entry));
  while (pending.length) {
    const file = pending.pop();
    if (visited.has(file) || !existsSync(file)) continue;
    visited.add(file);
    const source = ts.createSourceFile(
      file,
      readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    function walk(node) {
      const literal = moduleName(node);
      if (literal && ts.isStringLiteralLike(literal)) {
        const name = literal.text;
        if (
          name === '@manatos/shared/node' ||
          name.startsWith('@manatos/shared/node/') ||
          name === '@manatos/shared-ui/node' ||
          name.startsWith('@manatos/shared-ui/node/') ||
          name.startsWith('node:') ||
          nodeBuiltins.has(name)
        ) {
          failures.push(`${file}: browser import of server-only module ${name}`);
        } else {
          const target = workspaceTarget(root, file, name);
          if (target) {
            if (
              /\/src\/node\//.test(target.replaceAll('\\', '/')) ||
              target.replaceAll('\\', '/').endsWith('/src/node.ts')
            ) {
              failures.push(`${file}: browser import of server-only source ${name}`);
            } else {
              pending.push(target);
            }
          }
        }
      }
      ts.forEachChild(node, walk);
    }
    walk(source);
  }
  return failures;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const failures = [...findAngularPackageImportErrors(), ...findBrowserNodeImportErrors()];
  if (failures.length) {
    console.error(failures.join('\n'));
    process.exitCode = 1;
  } else {
    console.log('Angular source and browser/Node imports: PASS');
  }
}
