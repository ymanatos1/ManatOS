import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { verificationTimeouts } from '../../shared/test/support/verification-timeouts.mjs';

const require = createRequire(import.meta.url);
const [command, ...args] = require('../package.json').scripts.dev.split(' ');

// Exercise the real configured tsx watcher with sibling workspace paths. The
// short-lived fixture server avoids real API/datastore/session side effects.
test(
  'API dev watches completed Shared runtime and its own sources',
  { timeout: verificationTimeouts.integration },
  async () => {
    assert.equal(command, 'tsx');
    const cli = require.resolve('tsx/cli');
    const root = mkdtempSync(join(tmpdir(), 'manatos-api-watch-'));
    const api = join(root, 'api');
    const runtime = join(root, 'shared', 'dist');
    const ready = join(root, 'shared', 'dist-host', 'runtime-ready.txt');
    mkdirSync(join(api, 'src'), { recursive: true });
    mkdirSync(runtime, { recursive: true });
    mkdirSync(join(root, 'shared', 'dist-host'), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    const server = (label) =>
      writeFileSync(
        join(api, 'src', 'server.ts'),
        `import { a } from '../../shared/dist/a.js';\nimport { b } from '../../shared/dist/b.js';\nconsole.log('RUN ${label}', a, b);\n`,
      );
    const emit = (file, value) =>
      writeFileSync(join(runtime, `${file}.js`), `export const ${file} = ${value};\n`);
    emit('a', 1);
    emit('b', 1);
    writeFileSync(ready, 'initial\n');
    server('initial');

    const child = spawn(process.execPath, [cli, ...args], {
      cwd: api,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const lines = createInterface({ input: child.stdout });
    const runs = [];
    let diagnostics = '';
    let failure;
    child.stderr.on('data', (chunk) => {
      diagnostics += chunk.toString();
    });
    child.on('error', (error) => {
      failure = error;
    });
    const closed = new Promise((resolve) => child.once('close', resolve));
    lines.on('line', (line) => {
      diagnostics += `${line}\n`;
      if (line.startsWith('RUN ')) runs.push(line);
    });
    async function waitForRun(count) {
      const deadline = Date.now() + verificationTimeouts.test;
      while (Date.now() < deadline) {
        if (failure) throw failure;
        if (child.exitCode !== null) throw new Error(diagnostics);
        if (runs.length >= count) return;
        await delay(100);
      }
      assert.fail(`Missing API run ${count}: ${diagnostics}`);
    }
    try {
      await waitForRun(1);
      assert.deepEqual(runs, ['RUN initial 1 1']);
      // Separated writes reproduce a compilation whose emit spans the tsx debounce.
      await delay(500);
      emit('a', 2);
      await delay(700);
      emit('b', 2);
      await delay(700);
      assert.deepEqual(runs, ['RUN initial 1 1']);

      writeFileSync(`${ready}.tmp`, 'complete\n');
      renameSync(`${ready}.tmp`, ready);
      await waitForRun(2);
      await delay(700);
      assert.deepEqual(runs, ['RUN initial 1 1', 'RUN initial 2 2']);

      server('updated');
      await waitForRun(3);
      assert.deepEqual(runs, ['RUN initial 1 1', 'RUN initial 2 2', 'RUN updated 2 2']);
    } finally {
      child.kill();
      await closed;
      lines.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
