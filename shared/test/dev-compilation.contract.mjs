import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { verificationTimeouts } from './support/verification-timeouts.mjs';

const compiler = fileURLToPath(new URL('../scripts/compile.mjs', import.meta.url));
const timeout = verificationTimeouts.hook;

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'manatos-dev-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(directory, 'src'));
  writeFileSync(
    join(directory, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        module: 'NodeNext',
        types: [],
        strict: true,
        rootDir: 'src',
        outDir: 'dist',
        declaration: true,
        sourceMap: true,
      },
      include: ['src/**/*.ts'],
    }),
  );
  const source = (value) => writeFileSync(join(directory, 'src', 'value.ts'), value);
  source('export const value = 1;\nexport type Label = string;\n');
  const ready = join(directory, 'dist-host', 'runtime-ready.txt');
  return {
    directory,
    source,
    snapshot: () => ({
      content: readFileSync(ready, 'utf8'),
      mtime: statSync(ready, { bigint: true }).mtimeNs,
      runtime: readFileSync(join(directory, 'dist', 'value.js'), 'utf8'),
    }),
    build: (...nodeOptions) =>
      spawnSync(process.execPath, [...nodeOptions, compiler], {
        cwd: directory,
        encoding: 'utf8',
      }),
  };
}

// Read compiler completion notifications, not a guessed filesystem quiet period.
function watch(directory) {
  const child = spawn(process.execPath, [compiler, '--watch'], {
    cwd: directory,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const lines = createInterface({ input: child.stdout });
  const pending = [];
  let diagnostics = '';
  let failure;
  let wake;
  child.stderr.on('data', (chunk) => {
    diagnostics += chunk.toString();
  });
  lines.on('line', (line) => {
    diagnostics += `${line}\n`;
    const completion = /Found (\d+) errors?\. Watching for file changes\./.exec(line);
    if (completion) pending.push(Number(completion[1]));
    wake?.();
  });
  const exited = new Promise((resolve) => {
    child.on('close', (code) => {
      failure = new Error(`Compiler watcher exited (${code}): ${diagnostics}`);
      wake?.();
      resolve();
    });
    child.on('error', (error) => {
      failure = error;
      wake?.();
    });
  });
  return {
    async completion() {
      if (pending.length === 0 && !failure) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            wake = undefined;
            reject(new Error(`Compiler watcher did not complete: ${diagnostics}`));
          }, timeout);
          wake = () => {
            if (pending.length === 0 && !failure) return;
            clearTimeout(timer);
            wake = undefined;
            resolve();
          };
        });
      }
      if (failure) throw failure;
      return pending.shift();
    },
    async close() {
      child.kill();
      await exited;
      lines.close();
    },
  };
}

test('ordinary Shared builds publish only successful changed runtime output', (t) => {
  const project = fixture(t);
  assert.equal(project.build().status, 0);
  const initial = project.snapshot();
  assert.match(initial.content, /^[a-f0-9]{64}\n$/);
  assert.equal(project.build().status, 0);
  assert.deepEqual(project.snapshot(), initial);

  project.source('export const value = 1;\nexport type Label = number;\n');
  assert.equal(project.build().status, 0);
  assert.deepEqual(project.snapshot(), initial);

  project.source("export const value: number = 'invalid';\n");
  assert.notEqual(project.build().status, 0);
  assert.deepEqual(project.snapshot(), initial);

  project.source('export const value = 2;\nexport type Label = number;\n');
  assert.equal(project.build().status, 0);
  assert.notEqual(project.snapshot().content, initial.content);
  assert.notEqual(project.snapshot().runtime, initial.runtime);
  const changed = project.snapshot();
  assert.equal(project.build().status, 0);
  assert.deepEqual(project.snapshot(), changed);
});

test('atomic readiness publication tolerates a temporary Windows rename denial', (t) => {
  const project = fixture(t);
  assert.equal(project.build().status, 0);
  const initial = project.snapshot();
  const preload = join(project.directory, 'rename-denial.mjs');
  writeFileSync(
    preload,
    `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const rename = fs.renameSync;
let remaining = 2;
fs.renameSync = (source, destination) => {
  if (String(destination).endsWith('runtime-ready.txt') && remaining-- > 0) {
    throw Object.assign(new Error('Temporary sharing violation'), { code: 'EPERM' });
  }
  return rename(source, destination);
};
syncBuiltinESMExports();
`,
  );
  project.source('export const value = 2;\n');
  const result = project.build('--import', pathToFileURL(preload).href);
  assert.equal(result.status, 0, result.stderr);
  assert.notEqual(project.snapshot().content, initial.content);
  assert.notEqual(project.snapshot().runtime, initial.runtime);
});

test('watch compilation publishes after success, suppresses identical builds and recovers', async (t) => {
  const project = fixture(t);
  const first = watch(project.directory);
  let second;
  try {
    assert.equal(await first.completion(), 0);
    const initial = project.snapshot();
    second = watch(project.directory);
    assert.equal(await second.completion(), 0);
    assert.deepEqual(project.snapshot(), initial);

    project.source('export const value = 1;\nexport type Label = number;\n');
    assert.deepEqual(await Promise.all([first.completion(), second.completion()]), [0, 0]);
    assert.deepEqual(project.snapshot(), initial);

    project.source("export const value: number = 'invalid';\n");
    const errors = await Promise.all([first.completion(), second.completion()]);
    assert.ok(errors.every((count) => count > 0));
    assert.deepEqual(project.snapshot(), initial);

    project.source('export const value = 3;\nexport type Label = string;\n');
    assert.deepEqual(await Promise.all([first.completion(), second.completion()]), [0, 0]);
    assert.notEqual(project.snapshot().content, initial.content);
    assert.notEqual(project.snapshot().runtime, initial.runtime);
    const changed = project.snapshot();
    assert.equal(project.build().status, 0);
    assert.deepEqual(project.snapshot(), changed);
  } finally {
    await Promise.all([first.close(), second?.close()]);
  }
});
