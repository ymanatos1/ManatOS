import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  appendContextPathMember as appendNeutral,
  tokenizeContextPath as tokenizeNeutral,
} from '../dist/context/context-path.js';
import {
  ContextTreeRuntime,
  appendContextPathMember as appendLegacy,
  tokenizeContextPath as tokenizeLegacy,
} from '../dist/context/context-tree-runtime.js';
import {
  appendContextPathMember as appendPublic,
  tokenizeContextPath as tokenizePublic,
} from '../dist/index.js';
import { Ctx2 } from '../dist/context2/ctx2.js';
import { analyzeCtx2ExpressionDependencies } from '../dist/context2/ctx2-dependencies.js';

// Independent known-answer fingerprint captured BEFORE extracting the old implementation.
// Covers 284 accepted paths, 10 malformed inputs and 8 append operations.
const ORIGINAL_ORACLE_SHA256 = 'a87cde7d2c0555eedcd48d423e1b674a851edc42ebc749f7f60d6887e107f46b';

const members = [
  'id',
  'user_id',
  '$alias',
  '',
  '0',
  '01',
  '1.2',
  'a-b',
  'a b',
  'a.b',
  'a[b]',
  'x]y',
  'quote"x',
  "quote'x",
  'a\\b',
  '\n',
  '\t',
  '\r',
  '\0',
  '\u0007',
  'Ångström',
  '名',
  '😀',
  'emoji💠',
  '01a',
  'a\u2028b',
  'x/y',
  'x\\"y',
  'ctx',
  '$',
  '.',
  '...',
  '#flow',
  'dash—x',
  'a\u0000b',
  '0x1',
  '007',
  'line\nnext',
];
const seeds = [
  'ctx',
  '$',
  'ctx.alpha',
  'ctx.rows[3]',
  'ctx.rows["03"]',
  'ctx.rows["a.b"]',
  'ctx.rows["a\\\\b"]',
];
const specials = [
  'ctx',
  '',
  '$',
  '$.ctx.a',
  '$[0]',
  '$.a[0]["0"]',
  'ctx.a[0]["0"]',
  "ctx['line\\nnext']",
  "ctx['quote\\'here']",
  'ctx["a]b"]',
  'ctx["a\\\\b"]',
  'ctx[ 11 ]',
  'ctx["11"]',
  'ctx["\u00e9"]',
  'ctx["\\u00e9"]',
  'ctx.user..name',
  'ctx...dots',
  'ctx.a.',
];
const invalid = [
  'ctx[',
  'ctx[abc]',
  'ctx[1a]',
  'ctx[true]',
  'ctx["unterminated]',
  "ctx['unterminated]",
  'ctx.$.a!',
  'ctx.##',
  'ctx["a"',
  'ctx["a"b]',
];
const appendMembers = [0, '0', 'alpha', 'a.b', '', 'has"q', 'x\\y', -1];

function oracle(add, tok) {
  const valid = [];
  for (const seed of seeds)
    for (const member of members) {
      const path = add(seed, member);
      valid.push([path, tok(path)]);
    }
  for (const path of specials) {
    try {
      valid.push([path, tok(path)]);
    } catch {
      /* Legacy accepts only well-formed paths. */
    }
  }
  const errors = invalid.map((path) => {
    try {
      return [path, { unexpected: tok(path) }];
    } catch (e) {
      return [path, { name: e.name, message: e.message }];
    }
  });
  const fmt = appendMembers.map((member) => [member, add('ctx', member)]);
  return { valid, errors, fmt };
}

function digest(data) {
  return createHash('sha256')
    .update(JSON.stringify(data, null, 2) + '\n')
    .digest('hex');
}

test('neutral path exports are the original public/legacy function bindings', () => {
  assert.strictEqual(appendNeutral, appendLegacy);
  assert.strictEqual(tokenizeNeutral, tokenizeLegacy);
  assert.strictEqual(appendNeutral, appendPublic);
  assert.strictEqual(tokenizeNeutral, tokenizePublic);
});

test('path handling is byte-for-byte equivalent to pre-extraction legacy known answers', () => {
  const result = oracle(appendNeutral, tokenizeNeutral);
  assert.equal(result.valid.length, 284);
  assert.equal(result.errors.length, 10);
  assert.equal(digest(result), ORIGINAL_ORACLE_SHA256);
  assert.deepEqual(result, oracle(appendLegacy, tokenizeLegacy));
});

test('numeric child keys stay different from quoted numeric names', () => {
  assert.equal(appendNeutral('ctx.rows', 0), 'ctx.rows[0]');
  assert.equal(appendNeutral('ctx.rows', '0'), 'ctx.rows["0"]');
  assert.deepEqual(tokenizeNeutral('ctx.rows[0]'), ['rows', 0]);
  assert.deepEqual(tokenizeNeutral('ctx.rows["0"]'), ['rows', '0']);
});

test('real legacy CTX and CTX2 dependency paths retain equivalent addressing', () => {
  const legacy = new ContextTreeRuntime({ rows: [{ name: 'John' }] });
  assert.equal(legacy.canonicalPath('$.rows[0]["name"]'), 'ctx.rows[0].name');
  const ctx2 = new Ctx2();
  const rows = ctx2.getRoot().addChild('rows');
  const row = rows.addChild(0);
  row.addChild('name', 'John');
  const p = analyzeCtx2ExpressionDependencies(ctx2, row, 'ctx.rows[0].name');
  assert.deepEqual(p.dependencies, ['ctx.rows[0].name']);
  assert.equal(p.diagnostics.length, 0);
  assert.ok(p.watches.some((x) => x.path === 'ctx.rows[0].name' && x.eventType === 'change'));
});
