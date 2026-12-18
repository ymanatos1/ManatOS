import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { allSysBOMetadata } from '@manatos/shared/modern';
import { sanitize, publicUser } from '../dist/services/sysbo/public-record.js';

const source = readFileSync(
  fileURLToPath(new URL('../src/http/routes/workspace-commit-router.ts', import.meta.url)),
  'utf8',
);

test('Workspace Commit uses the same metadata-safe projection as ordinary SysBO responses', () => {
  assert.match(
    source,
    /results\[operation\.operationId\]\s*=\s*sanitize\(persisted,\s*service\.metadata\)/,
  );
  assert.doesNotMatch(source, /results\[operation\.operationId\]\s*=\s*persisted\s+as\s+unknown/);
});

test('sys-users responses never expose passwordHash or unexpected internal attributes', () => {
  const result = sanitize(
    {
      id: 'id',
      name: 'A',
      passwordHash: 'SECRET_PASSWORD_HASH',
      extraSecret: 'SECRET_INTERNAL',
      enabled: true,
    },
    allSysBOMetadata['sys-users'],
  );
  assert.equal(result.id, 'id');
  assert.equal(result.hasPassword, true);
  assert.equal('passwordHash' in result, false);
  assert.equal('extraSecret' in result, false);
  assert.doesNotMatch(JSON.stringify(result), /SECRET/);
});

test('external authentication provider and configuration records exclude sensitive metadata fields', () => {
  const provider = sanitize(
    { id: 'provider', name: 'Auth', clientSecretEncrypted: 'SECRET_PROVIDER', enabled: true },
    allSysBOMetadata['sys-ext-auth-providers'],
  );
  assert.equal('clientSecretEncrypted' in provider, false);
  assert.equal(provider.hasClientSecret, true);
  const configuration = sanitize(
    { id: 'config', name: 'Config', valueEncrypted: 'SECRET_CONFIG', value: null },
    allSysBOMetadata['sys-configurations'],
  );
  assert.equal('valueEncrypted' in configuration, false);
  assert.doesNotMatch(JSON.stringify({ provider, configuration }), /SECRET/);
});

test('normal public SysBO properties remain available after API projection', () => {
  const result = sanitize(
    {
      id: 'user',
      firstName: 'Ada',
      lastName: 'Smith',
      email: 'ada@example.test',
      passwordHash: null,
    },
    allSysBOMetadata['sys-users'],
  );
  assert.equal(result.firstName, 'Ada');
  assert.equal(result.lastName, 'Smith');
  assert.equal(result.email, 'ada@example.test');
  assert.equal(result.hasPassword, false);
});

test('authentication and command User responses use the canonical public projection', () => {
  const user = {
    id: 'public-user',
    name: 'User',
    email: 'user@example.test',
    role: 'User',
    enabled: true,
    emailVerified: true,
    principalId: 'linked',
    passwordHash: 'SECRET',
    unexpectedInternalValue: 'SECRET_INTERNAL',
  };
  const result = publicUser(user);
  assert.deepEqual(result, sanitize(user, allSysBOMetadata['sys-users']));
  assert.equal(result.principalId, 'linked');
  assert.equal(result.hasPassword, true);
  assert.equal(result.role, 'User');
  assert.doesNotMatch(JSON.stringify(result), /SECRET/);
});
