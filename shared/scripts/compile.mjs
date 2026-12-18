import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const config = resolve('tsconfig.json');
const output = resolve('dist');
const readyDirectory = resolve('dist-host');
const readyFile = resolve(readyDirectory, 'runtime-ready.txt');

// Publish only after a successful complete compilation. Runtime bytes (not
// timestamps, declarations or source maps) determine whether consumers reload.
function publishRuntimeReady() {
  const files = readdirSync(output, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => relative(output, resolve(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(JSON.stringify(file));
    hash.update(
      createHash('sha256')
        .update(readFileSync(resolve(output, file)))
        .digest(),
    );
  }
  const ready = `${hash.digest('hex')}\n`;
  mkdirSync(readyDirectory, { recursive: true });
  if (ts.sys.readFile(readyFile) === ready) return;

  // Atomic publication keeps the readiness signal independent of partial writes.
  const temporary = `${readyFile}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, ready);
    // Windows can temporarily deny replacement while another watcher or reader
    // has the readiness file open. Preserve atomic publication and recheck the
    // content before retrying: another compiler may already have published it.
    const delay = new Int32Array(new SharedArrayBuffer(4));
    for (let attempt = 0; ; attempt += 1) {
      if (ts.sys.readFile(readyFile) === ready) return;
      try {
        renameSync(temporary, readyFile);
        return;
      } catch (error) {
        if (attempt >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(error?.code)) throw error;
        Atomics.wait(delay, 0, 0, 50);
      }
    }
  } finally {
    rmSync(temporary, { force: true });
  }
}

if (process.argv.includes('--watch')) {
  const host = ts.createWatchCompilerHost(
    config,
    { noEmitOnError: true, preserveWatchOutput: true },
    ts.sys,
    ts.createEmitAndSemanticDiagnosticsBuilderProgram,
    (diagnostic) => {
      ts.sys.write(
        ts.formatDiagnostic(diagnostic, {
          getCanonicalFileName: (file) => file,
          getCurrentDirectory: ts.sys.getCurrentDirectory,
          getNewLine: () => ts.sys.newLine,
        }),
      );
    },
    (diagnostic, newLine, _options, errorCount) => {
      if (errorCount === 0) publishRuntimeReady();
      ts.sys.write(
        `${new Date().toLocaleTimeString()} - ${ts.flattenDiagnosticMessageText(diagnostic.messageText, newLine)}${newLine}`,
      );
    },
  );
  ts.createWatchProgram(host);
} else {
  const result = spawnSync(
    process.execPath,
    [require.resolve('typescript/lib/tsc.js'), '-p', config, '--noEmitOnError'],
    { stdio: 'inherit' },
  );
  if (result.error) throw result.error;
  if (result.status === 0) publishRuntimeReady();
  process.exitCode = result.status ?? 1;
}
