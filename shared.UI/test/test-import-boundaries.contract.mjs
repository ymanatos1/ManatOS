import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { findTestImportErrors } from '../scripts/check-test-imports.mjs';

test('Vitest preflight detects missing relative test imports and missing modern exports', () => {
  const root = mkdtempSync(join(tmpdir(), 'manatos-test-boundary-'));
  try {
    mkdirSync(join(root, 'test'));
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src/index.ts'), 'export const present = 1;\n');
    writeFileSync(
      join(root, 'test/example.test.ts'),
      [
        "import { present, legacyOwner } from '../src/index.js';",
        "import { missing } from '../src/missing.js';",
        "import { legacyOwner } from '@manatos/shared-ui';",
      ].join('\n'),
    );
    const errors = findTestImportErrors(
      join(root, 'test'),
      new Map([
        [resolve(root, 'src/index.js'), new Set(['present'])],
        ['@manatos/shared-ui', new Set(['present'])],
      ]),
    );
    assert.equal(errors.length, 3);
    assert.match(errors[0], /does not export runtime symbol legacyOwner/);
    assert.match(errors[1], /unresolved relative import/);
    assert.match(errors[2], /does not export runtime symbol legacyOwner/);
    writeFileSync(join(root, 'src/missing.ts'), 'export const missing = 1;\n');
    writeFileSync(
      join(root, 'test/example.test.ts'),
      [
        "import { present, type LegacyType } from '../src/index.js';",
        "import { missing } from '../src/missing.js';",
        "import type { LegacyType } from '@manatos/shared-ui';",
      ].join('\n'),
    );
    assert.deepEqual(
      findTestImportErrors(
        join(root, 'test'),
        new Map([
          [resolve(root, 'src/index.js'), new Set(['present'])],
          ['@manatos/shared-ui', new Set(['present'])],
        ]),
      ),
      [],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Vitest preflight rejects legacy owners mounted through modern EJS debugger fixtures', () => {
  const root = mkdtempSync(join(tmpdir(), 'manatos-ejs-debugger-boundary-'));
  try {
    const tests = join(root, 'shared.UI.EJS', 'test');
    mkdirSync(tests, { recursive: true });
    const file = join(tests, 'debugger.test.ts');
    writeFileSync(
      file,
      [
        "import { ApplicationState } from '@manatos/shared-ui/legacy-oracle';",
        "const state = new ApplicationState('EJS', '1', runtime);",
        'mountDebugger(host, { state });',
      ].join('\n'),
    );
    assert.match(findTestImportErrors(tests).join('\n'), /native CTX2 owner/);
    writeFileSync(
      file,
      [
        "import { Ctx2ApplicationState } from '@manatos/shared-ui';",
        "const state = new Ctx2ApplicationState('EJS', '1', runtime);",
        'mountDebugger(host, { state });',
      ].join('\n'),
    );
    assert.deepEqual(findTestImportErrors(tests), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('test preflight covers Node contracts and rejects nonportable template paths', () => {
  const root = mkdtempSync(join(tmpdir(), 'manatos-template-test-portability-'));
  try {
    const tests = join(root, 'shared.UI.EJS', 'test');
    mkdirSync(tests, { recursive: true });
    const file = join(tests, 'example.contract.mjs');
    writeFileSync(file, "const path = 'some/path';\npath.includes('/templates/');\n");
    assert.match(findTestImportErrors(tests).join('\n'), /nonportable HTML template path check/);
    writeFileSync(
      file,
      "const path = 'some/path';\npath.split(/[\\\\/]/).includes('templates');\n",
    );
    assert.deepEqual(findTestImportErrors(tests), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('preflight accepts generated helper imports backed by TypeScript source', () => {
  const root = mkdtempSync(join(tmpdir(), 'manatos-generated-test-helper-'));
  try {
    const tests = join(root, 'shared.UI.NG', 'test');
    const src = join(root, 'shared.UI.NG', 'src', 'runtime');
    mkdirSync(tests, { recursive: true });
    mkdirSync(src, { recursive: true });
    const file = join(tests, 'example.contract.mjs');
    writeFileSync(file, "import { helper } from '../dist/runtime/native-helper.js';\n");
    assert.match(findTestImportErrors(tests).join('\n'), /unresolved relative import/);
    writeFileSync(join(src, 'native-helper.ts'), 'export const helper = 1;\n');
    assert.deepEqual(findTestImportErrors(tests), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
