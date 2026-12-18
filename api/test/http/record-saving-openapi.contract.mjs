import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allManatOSEntityDeclarations,
  apiPathFor,
  RECORD_SAVING_PATH,
} from '@manatos/shared/modern';
import { buildOpenApiSpec } from '../../dist/openapi.js';

test('every generic Entity exposes the same ordinary Record Saving contract', () => {
  const { paths } = buildOpenApiSpec();
  let count = 0;
  for (const entity of Object.values(allManatOSEntityDeclarations)) {
    const path = `/api/v1/${apiPathFor(entity.key)}${RECORD_SAVING_PATH}`;
    // Existing dedicated configuration administration has no generic Entry router.
    if (entity.key === 'sys-configurations') {
      assert.equal(paths[path], undefined);
      continue;
    }
    const operation = paths[path]?.post;
    assert.ok(operation, path);
    assert.deepEqual(operation.security, [{ bearerAuth: [] }]);
    assert.ok(operation.responses['200']);
    assert.ok(operation.responses['409']);
    const schema = operation.requestBody.content['application/json'].schema;
    assert.deepEqual(schema.required, ['submissionId']);
    assert.deepEqual(schema.oneOf[0].required, ['recordId', 'revision', 'record']);
    assert.deepEqual(schema.oneOf[1].required, schema.oneOf[0].required);
    assert.deepEqual(schema.oneOf[2], { required: ['recover'], maxProperties: 2 });
    assert.equal(schema.additionalProperties, false);
    count++;
  }
  assert.ok(count > 0);
});

test('A3b confirmation uses the existing Save request and standard failure envelope', () => {
  const spec = buildOpenApiSpec();
  const operation = spec.paths[`/api/v1/SysPrincipals${RECORD_SAVING_PATH}`].post;
  const request = operation.requestBody.content['application/json'].schema;
  assert.equal(request.properties.deletionConfirmation.type, 'string');
  assert.equal(request.properties.deletionConfirmation.pattern, '^[a-f0-9]{64}$');
  const confirmation =
    spec.components.schemas.ApiFailure.properties.error.properties.deletionConfirmation;
  assert.deepEqual(confirmation.required, ['token', 'impacts']);
  assert.deepEqual(confirmation.properties.impacts.items.properties.action.enum, [
    'cascade',
    'set-null',
    'unlink',
    'retain',
  ]);
});

test('A3b expected Save conflicts are HTTP 409 and expose only authorized confirmation summaries', async () => {
  const { ConflictError, RecordSavingDeletionConfirmationRequired } =
    await import('@manatos/shared/modern');
  const { errorHandler } = await import('../../dist/http/middleware/error-handler.js');
  const req = { method: 'POST', originalUrl: '/api/v1/SysPrincipals/$save' };
  const deliver = (error) => {
    let status, body;
    const res = {
      headersSent: false,
      status(code) {
        status = code;
        return this;
      },
      json(value) {
        body = value;
      },
    };
    errorHandler(error, req, res, () => assert.fail('Unexpected error delegation'));
    return { status, body };
  };
  const confirmation = {
    token: 'ab'.repeat(32),
    impacts: [
      { objectKey: 'sys-principals', relationship: 'parent', action: 'set-null', count: 2 },
    ],
  };
  const result = deliver(new RecordSavingDeletionConfirmationRequired(confirmation));
  assert.equal(result.status, 409);
  assert.equal(result.body.errorCode, 'RECORD_SAVE_DELETE_CONFIRMATION_REQUIRED');
  assert.deepEqual(result.body.error.deletionConfirmation, confirmation);
  for (const code of [
    'RECORD_SAVE_REVISION_CONFLICT',
    'RECORD_SAVE_SUBMISSION_CONFLICT',
    'RECORD_SAVE_NOT_COMMITTED',
    'RECORD_SAVE_COMMITTED_UNAVAILABLE',
    'RECORD_SAVE_OUTCOME_UNRESOLVED',
    'INVERSE_REFERENCE_INELIGIBLE',
    'INVERSE_REFERENCE_CARDINALITY',
    'RECORD_LOAD_REVISION_CONFLICT',
    'PRINCIPAL_PARENT_NOT_CONTAINER',
    'DELETE_RESTRICTED_BY_RELATIONSHIP',
  ]) {
    const response = deliver(new ConflictError(code, 'Internal detail', 'Rejected'));
    assert.equal(response.status, 409);
    assert.equal(response.body.errorCode, code);
    assert.equal(response.body.error.deletionConfirmation, undefined);
  }
});
