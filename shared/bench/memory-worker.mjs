/** Isolated retained-heap worker, invoked only by the opt-in benchmark. */
import assert from 'node:assert/strict';
import { ContextTreeRuntime } from '../dist/context/context-tree-runtime.js';
import { Ctx2 } from '../dist/context2/ctx2.js';

const kind = process.argv[2];
const rows = Number(process.argv[3]);
assert.ok(kind === 'legacy' || kind === 'ctx2');
assert.ok(Number.isSafeInteger(rows) && rows > 0 && rows <= 100000);
assert.equal(typeof global.gc, 'function', 'memory worker requires --expose-gc');

// Retain labels before measuring so both structures share the same strings.
const labels = Array.from({ length: rows }, (_, i) => `customer-${i}`);
global.gc();
const before = process.memoryUsage().heapUsed;
let retained;
if (kind === 'legacy') {
  const values = Array.from({ length: rows }, (_, id) => ({ id, name: labels[id] }));
  retained = new ContextTreeRuntime({ rows: values });
  assert.equal(retained.get(`ctx.rows[${rows - 1}].id`), rows - 1);
} else {
  retained = new Ctx2();
  const collection = retained.getRoot().addChild('rows');
  for (let id = 0; id < rows; id++) {
    const row = collection.addChild(id);
    row.addChild('id', id);
    row.addChild('name', labels[id]);
  }
  assert.equal(
    collection
      .getChild(rows - 1)
      .getChild('id')
      .getValue(),
    rows - 1,
  );
}
globalThis.__benchmarkRetained = retained;
global.gc();
const heapDeltaBytes = process.memoryUsage().heapUsed - before;
console.log(JSON.stringify({ kind, rows, heapDeltaBytes }));
