/** Real native Date Field and Entry validation; no entity-specific validator. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DateFieldBehavior,
  uiDateInputValue,
} from '../../dist/components/fields/types/DateFieldBehavior.js';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';

const ID = '123e4567-e89b-42d3-a456-426614174000';

test('generic Date Field validates and renders only canonical real dates', () => {
  const behavior = new DateFieldBehavior();
  for (const value of ['2024-02-29', '2026-12-31', '0001-01-01']) {
    assert.deepEqual(behavior.validate(value, false, []), [], value);
    assert.equal(uiDateInputValue(value), value);
    assert.equal(behavior.formatHtml(value, 'EN').includes('2026-02-30'), false);
  }
  for (const value of ['2026-02-30', '2026-02-28T00:00', '2024-04-31', '', 3]) {
    assert.ok(behavior.validate(value, false, []).includes('Invalid date'), String(value));
    if (typeof value === 'string') assert.equal(uiDateInputValue(value), '');
  }
  assert.deepEqual(behavior.validate(null, false, []), []);
  assert.deepEqual(behavior.validate(undefined, false, []), []);
  assert.ok(behavior.validate(null, true, []).includes('Required value'));
  assert.equal(behavior.decodeControl({ type: 'control-input', control: 'text', value: '' }), null);
  assert.match(behavior.formatHtml('2026-02-30', 'EN'), /2026-02-30/);
  assert.doesNotMatch(behavior.formatHtml('2026-02-30', 'EN'), /Mar/);
});

test('real CTX2 Entry rejects impossible Date before API Save', async () => {
  const root = new Ctx2UiRoot({
    clientKind: 'canonical-date-audit',
    clientVersion: '1',
    runtimeMode: 'test',
  });
  const baseline = {
    id: ID,
    name: 'License',
    enabled: true,
    principalId: ID,
    platformId: 'protocrm',
    validFrom: '2026-01-01',
    validUntil: '2026-04-01',
    validityDuration: { years: 0, months: 3, days: 0 },
    status: 'Active',
    quantity: 1,
    __surfaceCapabilities: { update: true },
  };
  const calls = [];
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(root, 'sys-licenses', undefined, {
      host: 'popup',
      invocation: { purpose: 'edit', recordId: ID },
      enableUpdate: true,
      resourcePort: {
        async request(query) {
          calls.push(query);
          if (query.kind === 'sysbo.entry') return structuredClone(baseline);
          if (query.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          if (query.kind === 'sysbo.entry-save') return { ...baseline, ...query.payload.record };
          throw new Error(`Unexpected query ${query.kind}`);
        },
      },
    });
    const tick = () => new Promise((resolve) => setImmediate(resolve));
    for (let i = 0; i < 100 && page.content.level.state.entry.loading; i++) await tick();
    assert.equal(page.content.level.state.entry.loading, false);
    await page.content.setField('validUntil', '2026-02-30');
    for (let i = 0; i < 12; i++) await tick();
    assert.equal(page.content.level.state.fields.validUntil.valid, false);
    assert.equal(page.content.level.state.entry.valid, false);
    assert.equal(page.content.level.state.entry.saveReady, false);
    assert.equal(await page.content.save(), null);
    assert.equal(calls.filter((query) => query.kind === 'sysbo.entry-save').length, 0);
  } finally {
    page?.dispose();
    root.dispose();
  }
});

test('DateTime controls preserve instant precision and reject ambiguous or missing local times', async () => {
  const { DatetimeFieldBehavior, uiDatetimeInputValue } =
    await import('../../dist/components/fields/types/DatetimeFieldBehavior.js');
  const previous = process.env.TZ;
  try {
    process.env.TZ = 'Europe/Athens';
    const behavior = new DatetimeFieldBehavior();
    const instant = '2026-12-05T12:34:56.789Z';
    const wall = uiDatetimeInputValue(instant);
    assert.equal(wall, '2026-12-05T14:34:56.789');
    assert.equal(behavior.decodeControl({ control: 'text', value: wall }), instant);
    assert.deepEqual(behavior.validate(instant, true, []), []);
    for (const local of ['2026-03-29T03:30', '2026-10-25T03:30']) {
      const value = behavior.decodeControl({ control: 'text', value: local });
      assert.equal(value, local);
      assert.ok(behavior.validate(value, true, []).length);
    }
    assert.equal(behavior.decodeControl({ control: 'text', value: '' }), null);
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});
