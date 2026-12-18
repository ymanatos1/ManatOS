import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import {
  findAngularPackageImportErrors,
  findBrowserNodeImportErrors,
} from '../scripts/check-package-imports.mjs';

test('all Angular package source imports resolve without JS declaration specifiers', () => {
  assert.deepEqual(findAngularPackageImportErrors(), []);
});

test('package import gate rejects broken declaration and source links', () => {
  const root = mkdtempSync(join(tmpdir(), 'manatos-ng-imports-'));
  try {
    const broken = [
      "import type { Parent } from './parent.js';",
      "export { Unknown } from './unknown';",
    ];
    writeFileSync(join(root, 'owner.ts'), broken.join('\n'));
    writeFileSync(join(root, 'parent.ts'), 'export interface Parent {}');
    const failures = findAngularPackageImportErrors(root);
    assert.equal(failures.length, 2);
    assert.ok(failures.some((failure) => failure.includes('JS extension')));
    assert.ok(failures.some((failure) => failure.includes('unresolved relative')));
    writeFileSync(join(root, 'owner.ts'), `import type { Parent } from './parent';`);
    assert.deepEqual(findAngularPackageImportErrors(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('semantic Popup parent dependency emits as a resolvable type-only declaration', () => {
  const file = new URL(
    '../src/runtime/surfaces/ng-native-semantic-popup-owner.ts',
    import.meta.url,
  );
  const source = readFileSync(file, 'utf8');
  const compilerOptions = { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 };
  const js = ts.transpileModule(source, { fileName: file.pathname, compilerOptions }).outputText;
  const declaration = ts.transpileDeclaration(source, {
    fileName: file.pathname,
    compilerOptions: { ...compilerOptions, declaration: true },
  });
  assert.equal(declaration.diagnostics.length, 0);
  assert.doesNotMatch(js, /ng-native-popup-parents/);
  assert.match(
    declaration.outputText,
    /import type \{ NgNativePopupParents \} from '\.\/ng-native-popup-parents';/,
  );
});

test('browser import gate rejects indirect Node-only dependencies in both UI hosts', () => {
  const root = mkdtempSync(join(tmpdir(), 'manatos-browser-node-boundary-'));
  try {
    const ng = join(root, 'ui.NG1/src');
    const ejs = join(root, 'ui.EJS1/src');
    const shared = join(root, 'shared.UI.EJS/src');
    mkdirSync(ng, { recursive: true });
    mkdirSync(ejs, { recursive: true });
    mkdirSync(shared, { recursive: true });
    writeFileSync(join(ng, 'main.ts'), "import './nested.js';\n");
    writeFileSync(join(ng, 'nested.ts'), "import '@manatos/shared-ui/node';\n");
    writeFileSync(join(ejs, 'browser.ts'), "import '@manatos/shared-ui-ejs';\n");
    writeFileSync(join(shared, 'index.ts'), "export * from './bridge.js';\n");
    writeFileSync(join(shared, 'bridge.ts'), "import 'node:crypto';\n");

    const errors = findBrowserNodeImportErrors(root);
    assert.equal(errors.length, 2);
    assert.ok(errors.some((error) => error.includes('@manatos/shared-ui/node')));
    assert.ok(errors.some((error) => error.includes('node:crypto')));

    writeFileSync(join(ng, 'nested.ts'), 'export const safe = true;\n');
    writeFileSync(join(shared, 'bridge.ts'), 'export const safe = true;\n');
    assert.deepEqual(findBrowserNodeImportErrors(root), []);

    writeFileSync(join(ng, 'nested.ts'), "require('fs/promises');\n");
    assert.match(findBrowserNodeImportErrors(root).join('\n'), /fs\/promises/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
