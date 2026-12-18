import test from 'node:test';
import assert from 'node:assert/strict';
import { allManatOSEntityDeclarations, apiPathFor } from '@manatos/shared/modern';
import { emptyDatabaseState } from '../../dist/storage/types.js';
import { buildOpenApiSpec } from '../../dist/openapi.js';

const entityKeys = [
  'sys-guards',
  'sys-projects',
  'sys-project-locations',
  'sys-posts',
  'sys-guard-scheduling-availabilities',
  'sys-guard-shift-assignments',
  'sys-guard-shift-exceptions',
];

test('seven Panoptes metadata Entities register ordinary generic storage and OpenAPI endpoints', () => {
  const storage = emptyDatabaseState();
  const paths = buildOpenApiSpec().paths;
  for (const key of entityKeys) {
    const declaration = allManatOSEntityDeclarations[key];
    assert.ok(declaration, key);
    assert.ok(storage[declaration.name] instanceof Map, `${key} storage`);
    const resource = `/api/v1/${apiPathFor(key)}`;
    assert.ok(paths[resource]?.get, `${key} collection GET`);
    assert.ok(paths[resource]?.post, `${key} collection POST`);
    assert.ok(paths[`${resource}/{id}`]?.get, `${key} record GET`);
  }
});
