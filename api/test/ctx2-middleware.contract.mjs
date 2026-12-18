/** Native HTTP middleware ownership checks; no external Express test dependencies. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { requestContextMiddleware } from '../dist/http/middleware/request-context.js';
import { apiContextRuntime } from '../dist/context/api-context-runtime.js';
import { API_RUN_ID } from '../dist/context/api-run-id.js';
import { config } from '../dist/config.js';

class Response extends EventEmitter {
  headers = {};
  setHeader(name, value) {
    this.headers[name.toLowerCase()] = value;
  }
}
const start = (correlation, method = 'GET', path = '/test') => {
  const request = {
    header(name) {
      return name === 'x-request-id' ? correlation : undefined;
    },
    method,
    path,
  };
  const response = new Response();
  let owner;
  requestContextMiddleware(request, response, () => {
    owner = apiContextRuntime.currentOwnership();
    assert(owner, 'request middleware must bind native request ALS before next()');
    assert.equal(owner.callId, response.headers['x-request-id']);
    if (config.NODE_ENV !== 'production') {
      assert.equal(response.headers['x-manatos-api-run-id'], API_RUN_ID);
      assert.equal(response.headers['x-manatos-api-internal-id'], owner.internalId);
    } else {
      assert.equal(response.headers['x-manatos-api-run-id'], undefined);
      assert.equal(response.headers['x-manatos-api-internal-id'], undefined);
    }
  });
  return { response, owner };
};

test('same untrusted external request ID starts two independent native request roots', () => {
  const a = start('reused-header');
  const b = start('reused-header');
  assert.notEqual(a.owner.internalId, b.owner.internalId);
  if (config.NODE_ENV !== 'production') {
    assert.equal(
      a.response.headers['x-manatos-api-run-id'],
      b.response.headers['x-manatos-api-run-id'],
    );
    assert.notEqual(
      a.response.headers['x-manatos-api-internal-id'],
      b.response.headers['x-manatos-api-internal-id'],
    );
  }
  assert.notEqual(a.owner.requestNode, b.owner.requestNode);
  const root = apiContextRuntime.tree().getChild('api');
  assert.equal(root.getChildren().length, 2);
  assert.equal(root.getChild(`level-${a.owner.internalId}`), a.owner.requestNode);
  assert.equal(root.getChild(`level-${b.owner.internalId}`), b.owner.requestNode);
  a.response.emit('finish');
  assert.equal(root.getChildren().length, 1);
  assert.equal(root.getChild(`level-${b.owner.internalId}`), b.owner.requestNode);
  a.response.emit('close');
  assert.equal(root.getChildren().length, 1, 'duplicate close cannot affect request B');
  b.response.emit('close');
  assert.equal(root.getChildren().length, 0);
  b.response.emit('finish');
  assert.equal(root.getChildren().length, 0);
});

test('middleware creates a UUID correlation value if caller supplies none', () => {
  const result = start(undefined);
  assert.match(result.response.headers['x-request-id'], /^[\da-f-]{36}$/i);
  assert.notEqual(result.response.headers['x-request-id'], result.owner.internalId);
  result.response.emit('finish');
  assert.equal(apiContextRuntime.tree().getChild('api').getChildren().length, 0);
});

test('close-before-finish and repeated completion events retire only the captured owner', () => {
  const a = start('same-client-id', 'POST', '/aborted');
  const b = start('same-client-id', 'GET', '/active');
  const root = apiContextRuntime.tree().getChild('api');
  try {
    assert.equal(root.getChildren().length, 2);
    a.response.emit('close');
    assert.equal(root.getChildren().length, 1);
    assert.strictEqual(root.getChild(`level-${b.owner.internalId}`), b.owner.requestNode);
    a.response.emit('finish');
    a.response.emit('close');
    assert.equal(root.getChildren().length, 1);
    b.response.emit('finish');
    b.response.emit('close');
    assert.equal(root.getChildren().length, 0);
  } finally {
    a.response.emit('close');
    b.response.emit('close');
  }
});

test('a route throwing synchronously does not leave an API request owned by middleware', () => {
  const root = apiContextRuntime.tree().getChild('api');
  const before = root.getChildren().length;
  const req = {
    method: 'GET',
    path: '/throws',
    header(name) {
      return name === 'x-request-id' ? 'error-correlation' : undefined;
    },
  };
  const response = new Response();
  assert.throws(
    () =>
      requestContextMiddleware(req, response, () => {
        assert(apiContextRuntime.currentOwnership());
        throw Error('expected-middleware-error');
      }),
    /expected-middleware-error/,
  );
  assert.equal(root.getChildren().length, before);
  response.emit('finish');
  response.emit('close');
  assert.equal(root.getChildren().length, before);
});
