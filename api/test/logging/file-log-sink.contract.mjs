import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { config } from '../../dist/config.js';
import { FileLogSink } from '../../dist/logging/file-log-sink.js';

function withFiles(run) {
  const directory = fs.mkdtempSync(join(tmpdir(), 'manatos-file-log-'));
  const normal = join(directory, 'normal.log');
  const error = join(directory, 'error.log');
  const saved = {
    LOG_FILE_PATH: config.LOG_FILE_PATH,
    LOG_ERROR_FILE_PATH: config.LOG_ERROR_FILE_PATH,
    LOG_FILE_MIN_LEVEL: config.LOG_FILE_MIN_LEVEL,
    LOG_ERROR_FILE_MIN_LEVEL: config.LOG_ERROR_FILE_MIN_LEVEL,
    LOG_FILE_MAX_BYTES: config.LOG_FILE_MAX_BYTES,
  };
  const append = fs.appendFileSync;
  const report = console.error;
  Object.assign(config, {
    LOG_FILE_PATH: normal,
    LOG_ERROR_FILE_PATH: error,
    LOG_FILE_MIN_LEVEL: 'info',
    LOG_ERROR_FILE_MIN_LEVEL: 'error',
    LOG_FILE_MAX_BYTES: 1024,
  });
  try {
    return run({ normal, error, append });
  } finally {
    fs.appendFileSync = append;
    syncBuiltinESMExports();
    console.error = report;
    Object.assign(config, saved);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

const entry = (message, level = 'error') => ({
  timestamp: '2026-12-16T00:00:00.000Z',
  level,
  requestId: 'com07',
  message,
});
const messages = (file) =>
  fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line).message);

test('locked destinations fail once per event without retry sleeps, and recover independently', () => {
  withFiles(({ normal, error, append }) => {
    const sink = new FileLogSink();
    let locked = true;
    let attempts = 0;
    let warnings = 0;
    console.error = () => {
      warnings++;
      throw new Error('console unavailable');
    };
    fs.appendFileSync = (file, ...args) => {
      if (file === normal && locked) {
        attempts++;
        throw Object.assign(new Error('simulated file lock'), { code: 'EBUSY' });
      }
      return append(file, ...args);
    };
    syncBuiltinESMExports();
    assert.deepEqual(sink.write(entry('first')), ['error.log']);
    assert.deepEqual(sink.write(entry('second')), ['error.log']);
    assert.equal(attempts, 2);
    assert.equal(warnings, 1);
    assert.equal(fs.existsSync(normal), false);
    locked = false;
    assert.deepEqual(sink.write(entry('recovered')), ['normal.log', 'error.log']);
    assert.deepEqual(messages(normal), ['recovered']);
    assert.deepEqual(messages(error), ['first', 'second', 'recovered']);
  });
});

test('severity, deduplicated configured destinations and rotation preserve actual write evidence', () => {
  withFiles(({ normal, error }) => {
    const sink = new FileLogSink();
    assert.deepEqual(sink.write(entry('debug', 'debug')), []);
    assert.deepEqual(sink.write(entry('info', 'info')), ['normal.log']);
    assert.equal(fs.existsSync(error), false);
    assert.deepEqual(sink.write(entry('error')), ['normal.log', 'error.log']);
    assert.deepEqual(messages(normal), ['info', 'error']);
    assert.deepEqual(messages(error), ['error']);
    config.LOG_ERROR_FILE_PATH = normal;
    const sameDestination = new FileLogSink();
    assert.deepEqual(sameDestination.write(entry('once')), ['normal.log']);
    assert.deepEqual(messages(normal), ['info', 'error', 'once']);
    config.LOG_FILE_MAX_BYTES = Buffer.byteLength(`${JSON.stringify(entry('rotated'))}\n`);
    assert.deepEqual(sameDestination.write(entry('rotated')), ['normal.log']);
    assert.deepEqual(messages(normal), ['rotated']);
    assert.deepEqual(messages(`${normal}.1`), ['info', 'error', 'once']);
  });
});
