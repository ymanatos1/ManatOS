import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ProviderCredentialTests,
  createProtectedRecordSavingAuthority,
} from '../../dist/node/auth/credential-tests.js';
import { authorizeProtectedRecordSavingPayload } from '../../dist/node/resources/sysbo-list.js';
import {
  PROVIDER_CREDENTIAL_SAVING_OPERATION as capability,
  RECORD_SAVING_CHILD_OPERATIONS as childOperations,
  allSysBOMetadata,
} from '@manatos/shared/modern';

const recordId = '93b1f382-24a4-4c14-887a-5977ce28e440';
const submissionId = '56804a9c-0f47-4e84-b0ee-8c76e30327be';
const pair = {
  sessionId: 'session',
  recordId,
  provider: 'google',
  clientId: 'client',
  clientSecret: ' opaque secret ',
  scope: ['openid'],
};
const entity = 'sys-ext-auth-providers';
const runtime = {
  entityMetadata: (key) => allSysBOMetadata[key],
  entityUIMetadata: () => ({ record: { relatedCollections: { children: { entityKey: entity } } } }),
};
const payload = (input) => ({
  recordId,
  revision: 'revision',
  submissionId,
  record: {},
  operations: { [capability]: input },
});
const proposed = {
  action: 'replace',
  provider: pair.provider,
  clientId: pair.clientId,
  clientSecret: pair.clientSecret,
};
const authority = (tests, session = pair.sessionId) =>
  createProtectedRecordSavingAuthority(tests, session, 'server-only-key');

test('protected Save verifies exact session, identity, provider and opaque pair; invalid proofs never downgrade', () => {
  let now = 1000;
  const tests = new ProviderCredentialTests(() => now);
  const proof = tests.begin(pair);
  const verified = payload({ ...proposed, proofId: proof.testId });
  const prepare = (command, auth = authority(tests)) =>
    authorizeProtectedRecordSavingPayload(entity, command, runtime, auth);
  assert.throws(() => prepare(verified), { status: 403 });
  tests.finish(pair.sessionId, proof.testId, true);
  assert.equal(proof.clientSecret, '');
  assert.equal(prepare(verified).payload.operations[capability].clientSecret, pair.clientSecret);
  assert.equal(prepare(verified).internalApiKey, 'server-only-key');
  assert.throws(() => prepare(verified, authority(tests, 'other-session')), { status: 403 });
  assert.throws(
    () =>
      prepare(
        payload({ ...proposed, clientSecret: pair.clientSecret.trim(), proofId: proof.testId }),
      ),
    { status: 403 },
  );
  assert.throws(() => prepare({ ...verified, recordId: null, revision: null }), { status: 403 });
  assert.throws(() => prepare(payload({ ...proposed, proofId: proof.testId, verified: true })), {
    status: 403,
  });
  now += 10 * 60_000;
  assert.throws(() => prepare(verified), { status: 403 });
  assert.equal(
    prepare(payload({ ...proposed, proofId: null })).payload.operations[capability].action,
    'store',
  );
  assert.throws(() => authorizeProtectedRecordSavingPayload(entity, verified, runtime), {
    status: 403,
  });
  assert.throws(
    () =>
      authorizeProtectedRecordSavingPayload(
        'sys-applications',
        payload(proposed),
        runtime,
        authority(tests),
      ),
    { status: 403 },
  );
});

test('stored re-verification binds exact stored version; child intents select effective metadata and trusted authority', () => {
  const tests = new ProviderCredentialTests();
  const proof = tests.begin({ ...pair, storedSecretUpdatedAt: '2026-12-05T00:00:00.000Z' });
  tests.finish(pair.sessionId, proof.testId, true);
  const command = payload({ action: 'verify', proofId: proof.testId });
  const trusted = authorizeProtectedRecordSavingPayload(entity, command, runtime, authority(tests));
  assert.equal(trusted.payload.operations[capability].secretUpdatedAt, proof.storedSecretUpdatedAt);
  assert.equal(Object.hasOwn(trusted.payload.operations[capability], 'clientSecret'), false);
  assert.throws(
    () =>
      authorizeProtectedRecordSavingPayload(
        entity,
        payload({ ...proposed, proofId: proof.testId }),
        runtime,
        authority(tests),
      ),
    { status: 403 },
  );
  const nested = {
    ...command,
    operations: {},
    relatedCollections: {
      children: { rows: [{ id: recordId, [childOperations]: command.operations }] },
    },
  };
  const result = authorizeProtectedRecordSavingPayload(
    'sys-principals',
    nested,
    runtime,
    authority(tests),
  );
  assert.equal(
    result.payload.relatedCollections.children.rows[0][childOperations][capability].secretUpdatedAt,
    proof.storedSecretUpdatedAt,
  );
  assert.equal(result.internalApiKey, 'server-only-key');
  assert.throws(
    () =>
      authorizeProtectedRecordSavingPayload(
        'sys-principals',
        { ...nested, relatedCollections: { missing: nested.relatedCollections.children } },
        runtime,
        authority(tests),
      ),
    { status: 400 },
  );
});

test('shared host authority omits unavailable internal key and rejects undeclared handlers', () => {
  const tests = new ProviderCredentialTests();
  const missing = createProtectedRecordSavingAuthority(tests, pair.sessionId, undefined);
  assert.equal(Object.hasOwn(missing, 'internalApiKey'), false);
  assert.throws(
    () => authorizeProtectedRecordSavingPayload(entity, payload(proposed), runtime, missing),
    { status: 403 },
  );
  for (const name of ['unknown', 'constructor', '__proto__'])
    assert.throws(() => authority(tests).authorize(name, recordId, proposed));
});

test('A5b receipt recovery for a protected Entity forwards only the identity, with no protected proof or internal authority', async () => {
  const { requestAuthenticatedSysBOEntrySave } =
    await import('../../dist/node/resources/sysbo-list.js');
  const previous = globalThis.fetch;
  const calls = [];
  try {
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith('/$capabilities'))
        return Response.json({
          success: true,
          data: { capabilities: { read: true, update: true } },
        });
      return Response.json({
        success: true,
        data: { id: recordId, __recordRevision: 'committed' },
      });
    };
    const request = { submissionId, recover: true };
    const saved = await requestAuthenticatedSysBOEntrySave(
      'https://api.example',
      'user-token',
      entity,
      request,
    );
    assert.equal(saved.id, recordId);
    assert.equal(saved.__saveRefreshRequired, undefined);
    assert.ok(
      calls.slice(1).every(({ init }) => !init.body && (!init.method || init.method === 'GET')),
    );
    assert.equal(calls.length, 3);
    assert.deepEqual(JSON.parse(calls[0].init.body), request);
    const headers = new Headers(calls[0].init.headers);
    assert.equal(headers.get('authorization'), 'Bearer user-token');
    assert.equal(headers.has('x-internal-api-key'), false);
    await assert.rejects(
      requestAuthenticatedSysBOEntrySave('https://api.example', 'user-token', entity, {
        ...request,
        operations: { [capability]: proposed },
      }),
    );
    assert.equal(calls.length, 3);
  } finally {
    globalThis.fetch = previous;
  }
});

test('R5 protected Save diagnostic captures the actual intent without proof, credential or host authority', async () => {
  const {
    requestAuthenticatedSysBOEntrySave,
    createUiSurfaceResponseTrace,
    uiSurfaceResponseEnvelope,
  } = await import('../../dist/node/resources/sysbo-list.js');
  const { UI_SURFACE_UPSTREAM_TRACE } = await import('../../dist/debugger/api-traffic-history.js');
  const previous = globalThis.fetch;
  const tests = new ProviderCredentialTests();
  const proof = tests.begin(pair);
  tests.finish(pair.sessionId, proof.testId, true);
  const input = {
    ...payload({ ...proposed, proofId: proof.testId }),
    record: { name: 'Provider' },
  };
  const calls = [];
  const locals = {};
  try {
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith('/$capabilities'))
        return Response.json({
          success: true,
          data: { capabilities: { read: true, update: true } },
        });
      return Response.json({
        success: true,
        data: { id: recordId, name: 'Provider', __recordRevision: 'committed' },
      });
    };
    const result = await requestAuthenticatedSysBOEntrySave(
      'https://api.example',
      'user-token',
      entity,
      input,
      createUiSurfaceResponseTrace(locals),
      'protocrm',
      authority(tests),
    );
    assert.equal(
      JSON.parse(calls[0].init.body).operations[capability].clientSecret,
      pair.clientSecret,
    );
    assert.equal(new Headers(calls[0].init.headers).get('x-internal-api-key'), 'server-only-key');
    const response = uiSurfaceResponseEnvelope(locals, { success: true, data: result });
    const post = response[UI_SURFACE_UPSTREAM_TRACE].find((item) => item.method === 'POST');
    assert.equal(post.requestBody.record.name, 'Provider');
    assert.equal(post.requestBody.operations, '[REDACTED]');
    assert.equal(post.requestHeaders['x-internal-api-key'], '[REDACTED]');
    for (const secret of [pair.clientSecret, proof.testId, 'server-only-key', 'user-token'])
      assert.ok(!JSON.stringify(response).includes(secret));
  } finally {
    globalThis.fetch = previous;
  }
});
