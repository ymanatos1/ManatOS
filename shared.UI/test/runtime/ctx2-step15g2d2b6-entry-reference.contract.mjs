/** Native/legacy Entry reference verification must share the same server-authorized path. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import { Ctx2UiEntryPageRuntime } from '../../dist/components/entry/Ctx2EntryPageRuntime.js';
import { uiEntryFieldPresentation } from '../../dist/components/entry/EntryMetadata.js';
import {
  requestAuthenticatedSysBOEntryDraft,
  requestAuthenticatedSysBOReferenceChoice,
} from '../../dist/node/resources/sysbo-list.js';
import {
  MANATOS_COMPANY,
  evaluateExpressionScoped,
  recordEvalEnvironment,
} from '@manatos/shared/modern';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const CANDIDATE = '123e4567-e89b-42d3-a456-426614174001';
const root = () =>
  new Ctx2UiRoot({ clientKind: 'native-entry-reference', clientVersion: '1', runtimeMode: 'test' });
const license = () => ({
  id: ID,
  name: 'License',
  principalId: null,
  applicationId: null,
  validFrom: '2026-01-01',
  validUntil: '2027-01-01',
  validityDuration: { years: 1, months: 0, days: 0 },
  status: 'Active',
  quantity: 1,
  __surfaceCapabilities: { update: true },
});
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function mounted(api, platformId) {
  const ctx = root();
  if (platformId !== undefined)
    ctx.selectPlatform(MANATOS_COMPANY.platforms.find((p) => p.id === platformId) ?? null);
  let page;
  try {
    page = new Ctx2UiEntryPageRuntime(ctx, 'sys-licenses', undefined, {
      invocation: { purpose: 'edit', recordId: ID },
      resourcePort: {
        async request(query) {
          if (query.kind === 'sysbo.entry') return license();
          if (query.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          return api(query);
        },
      },
    });
    for (let i = 0; i < 120 && page.level.state.entry.loading; i++) await tick();
    assert.equal(page.level.state.entry.loading, false, String(page.level.state.entry.error));
    for (let i = 0; i < 25 && !page.level.state.fields.principalId?.editable; i++) await tick();
    assert.equal(page.level.state.fields.principalId.editable, true);
    return {
      ctx,
      page,
      dispose() {
        page.dispose();
        ctx.dispose();
      },
    };
  } catch (error) {
    page?.dispose();
    ctx.dispose();
    throw error;
  }
}

test('native reference candidate reaches server, only verified Field availability can commit', async () => {
  let requests = 0;
  const t = await mounted(async (q) => {
    assert.equal(q.kind, 'sysbo.reference-choice');
    requests++;
    assert.equal(q.sourceEntity, 'sys-licenses');
    assert.equal(q.sourceId, ID);
    assert.equal(q.field, 'principalId');
    assert.equal(q.candidateId, CANDIDATE);
    return { id: CANDIDATE, name: 'Eligible', __referenceFieldAvailability: { principalId: true } };
  });
  try {
    assert.equal(
      await t.page.selectAuthorizedReference('principalId', 'sys-principals', CANDIDATE),
      true,
    );
    assert.equal(t.page.level.data.current.principalId, CANDIDATE);
    assert.equal(requests, 1);
  } finally {
    t.dispose();
  }
});

test('native selection rejects GUID/target spoofing and denied server availability without edits', async () => {
  let requests = 0;
  const t = await mounted(async () => {
    requests++;
    return { id: CANDIDATE, __referenceFieldAvailability: { principalId: false } };
  });
  try {
    assert.equal(
      await t.page.selectAuthorizedReference('principalId', 'sys-principals', 'bad-id'),
      false,
    );
    assert.equal(
      await t.page.selectAuthorizedReference('principalId', 'sys-users', CANDIDATE),
      false,
    );
    assert.equal(
      await t.page.selectAuthorizedReference('name', 'sys-principals', CANDIDATE),
      false,
    );
    assert.equal(requests, 0);
    assert.equal(
      await t.page.selectAuthorizedReference('principalId', 'sys-principals', CANDIDATE),
      false,
    );
    assert.equal(requests, 1);
    assert.equal(t.page.level.data.current.principalId, null);
    assert.deepEqual(t.page.level.data.references, {});
    assert.throws(
      () =>
        t.page.dispatchFieldInteraction('principalId', {
          type: 'control-input',
          control: 'text',
          value: CANDIDATE,
        }),
      /authorized verification/i,
    );
    assert.equal(requests, 1);
  } finally {
    t.dispose();
  }
});

test('native selection sends only changed safe draft Fields and rejects mismatched server identity', async () => {
  const queries = [];
  const t = await mounted(async (q) => {
    queries.push(q);
    return { id: ID, __referenceFieldAvailability: { principalId: true } };
  });
  try {
    await t.page.setField('name', 'Changed');
    assert.equal(
      await t.page.selectAuthorizedReference('principalId', 'sys-principals', CANDIDATE),
      false,
    );
    assert.equal(queries.length, 1);
    assert.equal(queries[0].sourceDraft.name, 'Changed');
    assert.equal(queries[0].sourceDraft.id, undefined);
    assert.equal(t.page.level.data.current.principalId, null);
  } finally {
    t.dispose();
  }
});

test('server list browse checks user-accessible results, not local candidate catalogue', async () => {
  let found = true;
  const t = await mounted(async (q) => {
    assert.equal(q.kind, 'sysbo.list');
    assert.equal(q.entityKey, 'sys-principals');
    return { items: found ? [{ id: CANDIDATE }] : [], paging: { total: found ? 1 : 0 } };
  });
  try {
    assert.equal(await t.page.hasBrowsableRelatedEntries('principalId', 'sys-principals'), true);
    found = false;
    assert.equal(await t.page.hasBrowsableRelatedEntries('principalId', 'sys-principals'), false);
    assert.equal(await t.page.hasBrowsableRelatedEntries('principalId', 'sys-users'), false);
  } finally {
    t.dispose();
  }
});

test('native reference authorization rejects dismissed selector and accepts creator only after server verification', async () => {
  let requests = 0;
  const t = await mounted(async () => {
    requests++;
    return { id: CANDIDATE, __referenceFieldAvailability: { principalId: true } };
  });
  try {
    assert.equal(
      await t.page.selectAuthorizedReference(
        'principalId',
        'sys-principals',
        CANDIDATE,
        () => false,
      ),
      false,
    );
    assert.equal(t.page.level.data.current.principalId, null);
    assert.equal(await t.page.acceptCreatedReference('principalId', 'sys-principals', {}), false);
    assert.equal(
      await t.page.acceptCreatedReference('principalId', 'sys-principals', { id: CANDIDATE }),
      true,
    );
    assert.equal(t.page.level.data.current.principalId, CANDIDATE);
    assert.equal(requests, 2);
  } finally {
    t.dispose();
  }
});

test('overlapping native reference verifications only allow latest field request', async () => {
  const pending = [];
  const t = await mounted(async () => new Promise((resolve) => pending.push(resolve)));
  try {
    const first = t.page.selectAuthorizedReference('principalId', 'sys-principals', CANDIDATE);
    const other = '123e4567-e89b-42d3-a456-426614174002';
    const second = t.page.selectAuthorizedReference('principalId', 'sys-principals', other);
    assert.equal(pending.length, 2);
    pending[1]({ id: other, __referenceFieldAvailability: { principalId: true } });
    assert.equal(await second, true);
    pending[0]({ id: CANDIDATE, __referenceFieldAvailability: { principalId: true } });
    assert.equal(await first, false);
    assert.equal(t.page.level.data.current.principalId, other);
  } finally {
    t.dispose();
  }
});

test('editing the same Field during an in-flight verification invalidates the response', async () => {
  let release;
  const t = await mounted(async () => new Promise((resolve) => (release = resolve)));
  try {
    const promise = t.page.selectAuthorizedReference('principalId', 'sys-principals', CANDIDATE);
    // Existing business authorizes direct Field editing independently of selector verification.
    await t.page.setField('principalId', '123e4567-e89b-42d3-a456-426614174003');
    release({ id: CANDIDATE, __referenceFieldAvailability: { principalId: true } });
    assert.equal(await promise, false);
    assert.notEqual(t.page.level.data.current.principalId, CANDIDATE);
  } finally {
    t.dispose();
  }
});

test('retired native physical Entry cannot publish late server verification into the replacement', async () => {
  let release;
  const t = await mounted(async () => new Promise((resolve) => (release = resolve)));
  const old = t.page;
  try {
    const pending = old.selectAuthorizedReference('principalId', 'sys-principals', CANDIDATE);
    old.dispose();
    // A replacement at the same physical pathname must not inherit the previous callback.
    const replacement = new Ctx2UiEntryPageRuntime(t.ctx, 'sys-licenses', undefined, {
      invocation: { purpose: 'view', recordId: ID },
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.entry') return license();
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          throw Error('unexpected');
        },
      },
    });
    try {
      release({ id: CANDIDATE, __referenceFieldAvailability: { principalId: true } });
      assert.equal(await pending, false);
      for (let i = 0; i < 80 && replacement.level.state.entry.loading; i++) await tick();
      assert.equal(replacement.level.data.current.principalId, null);
      assert.strictEqual(t.ctx.context.getNode(replacement.levelPath), replacement.surface.level);
    } finally {
      replacement.dispose();
    }
  } finally {
    t.dispose();
  }
});

test('native read-only Entry cannot verify reference choices or browse', async () => {
  const r = root();
  let p,
    queries = 0;
  try {
    p = new Ctx2UiEntryPageRuntime(r, 'sys-licenses', undefined, {
      invocation: { purpose: 'view', recordId: ID },
      resourcePort: {
        async request(q) {
          if (q.kind === 'sysbo.entry') return license();
          if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
          queries++;
          throw Error('forbidden');
        },
      },
    });
    for (let i = 0; i < 90 && p.level.state.entry.loading; i++) await tick();
    assert.equal(
      await p.selectAuthorizedReference('principalId', 'sys-principals', CANDIDATE),
      false,
    );
    assert.equal(await p.hasBrowsableRelatedEntries('principalId', 'sys-principals'), false);
    assert.equal(queries, 0);
  } finally {
    p?.dispose();
    r.dispose();
  }
});

test('legacy and native Entry use the same server choice, draft and selected Field semantics', async () => {
  const { ContextTreeRuntime } = await import('@manatos/shared');
  const { UiEntryPageRuntime } = await import('../../dist/components/entry/EntryRuntime.js');
  const context = new ContextTreeRuntime({ ui: {} });
  const seen = [];
  const api = {
    async request(q) {
      if (q.kind === 'sysbo.entry') return license();
      if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
      if (q.kind === 'sysbo.reference-choice') {
        seen.push(q);
        return {
          id: CANDIDATE,
          name: 'Selected',
          __referenceFieldAvailability: { principalId: true },
        };
      }
      throw Error('Unexpected ' + q.kind);
    },
  };
  let legacy;
  const t = await mounted(async (q) => api.request(q));
  try {
    legacy = new UiEntryPageRuntime(context, 'sys-licenses', ID, api, { mode: 'edit' });
    for (let i = 0; i < 100 && legacy.level.state.entry.loading; i++) await tick();
    assert.equal(legacy.level.state.entry.loading, false, String(legacy.level.state.entry.error));
    assert.equal(legacy.level.state.fields.principalId.editable, true);
    assert.equal(
      await legacy.selectAuthorizedReference('principalId', 'sys-principals', CANDIDATE),
      true,
    );
    assert.equal(
      await t.page.selectAuthorizedReference('principalId', 'sys-principals', CANDIDATE),
      true,
    );
    assert.equal(legacy.level.data.current.principalId, CANDIDATE);
    assert.equal(t.page.level.data.current.principalId, CANDIDATE);
    assert.deepEqual(seen[0], seen[1]);
    assert.equal(legacy.level.data.references['sys-principals'][0].id, CANDIDATE);
    assert.equal(t.page.level.data.references['sys-principals'][0].id, CANDIDATE);
  } finally {
    legacy?.dispose();
    t.dispose();
  }
});

test('native Field revisions advance on physical events, not unrelated status notifications', async () => {
  const t = await mounted(async (q) => {
    throw Error('Unexpected ' + q.kind);
  });
  try {
    const initial = t.page.content.referenceRevision('principalId');
    const node = t.page.records.field('current', 'principalId');
    await t.page.setField('principalId', CANDIDATE);
    assert.equal(t.page.content.referenceRevision('principalId'), initial + 1);
    t.page.content.notifyNativeCurrentFieldChanged();
    assert.equal(t.page.content.referenceRevision('principalId'), initial + 1);
    assert.strictEqual(t.page.records.field('current', 'principalId'), node);
  } finally {
    t.dispose();
  }
});

test('native reference selection does not mutate a successor after reentrant physical retirement', async () => {
  const t = await mounted(async () => ({
    id: CANDIDATE,
    __referenceFieldAvailability: { principalId: true },
  }));
  let replacement;
  try {
    const refs = t.page.surface.nodes.data.getChild('references');
    const stop = t.ctx.context.subscribe(
      `${refs.getPath()}["sys-principals"]`,
      'add',
      () => {
        stop();
        t.page.dispose();
        replacement = new Ctx2UiEntryPageRuntime(t.ctx, 'sys-licenses', undefined, {
          invocation: { purpose: 'view', recordId: ID },
          resourcePort: {
            async request(q) {
              if (q.kind === 'sysbo.entry') return license();
              if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true };
              throw Error('Unexpected ' + q.kind);
            },
          },
        });
      },
      { includeDescendants: false },
    );
    assert.equal(
      await t.page.selectAuthorizedReference('principalId', 'sys-principals', CANDIDATE),
      false,
    );
    for (let i = 0; i < 80 && replacement?.level.state.entry.loading; i++) await tick();
    assert.ok(replacement);
    assert.strictEqual(t.ctx.context.getNode(replacement.levelPath), replacement.surface.level);
    assert.equal(replacement.level.data.current.principalId, null);
  } finally {
    replacement?.dispose();
    t.dispose();
  }
});

test('explicit consolidated CTX2 Field mutation invalidates an in-flight reference authorization', async () => {
  let release;
  const t = await mounted(async () => new Promise((resolve) => (release = resolve)));
  try {
    const initial = t.page.content.referenceRevision('principalId');
    const pending = t.page.selectAuthorizedReference('principalId', 'sys-principals', CANDIDATE);
    t.ctx.context.mutate('consolidated', () =>
      t.page.records
        .field('current', 'principalId')
        .setValue('123e4567-e89b-42d3-a456-426614174003'),
    );
    assert.equal(t.page.content.referenceRevision('principalId'), initial + 1);
    release({ id: CANDIDATE, __referenceFieldAvailability: { principalId: true } });
    assert.equal(await pending, false);
  } finally {
    t.dispose();
  }
});

test('multi-Field consolidated changes advance each actual Field exactly once', async () => {
  const t = await mounted(async () => {
    throw Error('No reference requests expected');
  });
  try {
    const a = t.page.content.referenceRevision('principalId');
    const b = t.page.content.referenceRevision('applicationId');
    t.ctx.context.mutate('consolidated', () => {
      t.page.records.field('current', 'principalId').setValue(CANDIDATE);
      t.page.records.field('current', 'applicationId').setValue(ID);
    });
    assert.equal(t.page.content.referenceRevision('principalId'), a + 1);
    assert.equal(t.page.content.referenceRevision('applicationId'), b + 1);
    assert.equal(t.page.records.field('current', 'principalId').getValue(), CANDIDATE);
    assert.equal(t.page.records.field('current', 'applicationId').getValue(), ID);
  } finally {
    t.dispose();
  }
});

test('native Reference checks scope both Browse availability and verified selections', async () => {
  let platformId = 'protocrm';
  const t = await mounted(async (q) => {
    if (q.kind === 'sysbo.list') {
      assert.ok(q.query.listExceptions);
      return { items: [{ id: CANDIDATE, platformId }], paging: { total: 1 } };
    }
    assert.equal(q.kind, 'sysbo.reference-choice');
    return { id: CANDIDATE, platformId, __referenceFieldAvailability: { principalId: true } };
  }, 'panoptes');
  try {
    assert.equal(await t.page.hasBrowsableRelatedEntries('principalId', 'sys-principals'), false);
    assert.equal(
      await t.page.selectAuthorizedReference('principalId', 'sys-principals', CANDIDATE),
      false,
    );
    assert.equal(t.page.level.data.current.principalId, null);
    platformId = null;
    assert.equal(await t.page.hasBrowsableRelatedEntries('principalId', 'sys-principals'), true);
    assert.equal(
      await t.page.selectAuthorizedReference('principalId', 'sys-principals', CANDIDATE),
      true,
    );
    assert.equal(t.page.level.data.current.principalId, CANDIDATE);
  } finally {
    t.dispose();
  }
});

test('Reference presentation preserves an existing foreign value without offering it as a choice', () => {
  const ctx = root();
  const rows = [
    { id: ID, name: 'Panoptes principal', platformId: 'panoptes' },
    { id: CANDIDATE, name: 'Other principal', platformId: 'protocrm' },
    { id: '123e4567-e89b-42d3-a456-426614174002', name: 'Shared principal', platformId: null },
  ].map((row) => ({
    ...row,
    principalType: 'Company',
    __referenceFieldAvailability: { principalId: true },
  }));
  try {
    ctx.selectPlatform(MANATOS_COMPANY.platforms.find((p) => p.id === 'panoptes'));
    const presentation = () =>
      uiEntryFieldPresentation(
        'sys-licenses',
        'principalId',
        CANDIDATE,
        'EN',
        undefined,
        ID,
        { 'sys-principals': rows },
        { visible: true, editable: true, dirty: false, valid: true, issues: [] },
        undefined,
        undefined,
        undefined,
        ctx,
      );
    const scoped = presentation();
    assert.equal(scoped.relatedName, 'Other principal');
    assert.deepEqual(scoped.relatedCandidates.map(({ id }) => id).sort(), [rows[0].id, rows[2].id]);
    ctx.selectPlatform(null);
    assert.deepEqual(
      presentation()
        .relatedCandidates.map(({ id }) => id)
        .sort(),
      rows.map(({ id }) => id).sort(),
    );
  } finally {
    ctx.dispose();
  }
});

test('authenticated UI resource filters Reference catalogue before paging and rejects foreign selection', async () => {
  const before = globalThis.fetch;
  const rows = [
    { id: ID, name: 'Panoptes', platformId: 'panoptes' },
    { id: CANDIDATE, name: 'protoCRM', platformId: 'protocrm' },
    { id: '123e4567-e89b-42d3-a456-426614174002', name: 'Shared', platformId: null },
  ];
  let candidate = rows[1];
  let candidateList;
  try {
    globalThis.fetch = async (input) => {
      const url = new URL(input);
      let data;
      if (url.pathname.endsWith('/$capabilities')) data = { capabilities: { create: true } };
      else if (url.pathname.endsWith('/$draft'))
        data = {
          record: {
            principalType: 'Person',
            enabled: true,
            name: null,
            firstName: null,
            lastName: null,
            parentId: null,
            rootId: null,
            userId: null,
            companyRole: null,
          },
        };
      else if (url.pathname.endsWith('/$reference-choice'))
        data = { ...candidate, __referenceFieldAvailability: { userId: true } };
      else if (url.pathname.endsWith('/SysUsers')) {
        candidateList = url.searchParams.get('listExceptions');
        // Deliberately return an unfiltered response to exercise the defensive candidate check too.
        data = { items: rows, paging: { total: rows.length } };
      } else data = { items: [], paging: { total: 0 } };
      return Response.json({ data });
    };
    const draft = await requestAuthenticatedSysBOEntryDraft(
      'http://example.test',
      'token',
      'sys-principals',
      undefined,
      'panoptes',
    );
    assert.ok(candidateList);
    for (const record of rows) {
      assert.equal(
        evaluateExpressionScoped(
          candidateList,
          record,
          record,
          { source: 'other', purpose: 'platform scope test' },
          { environment: recordEvalEnvironment },
        ),
        record.platformId === 'protocrm',
      );
    }
    assert.deepEqual(
      draft.references['sys-users'].map(({ id }) => id),
      [rows[0].id, rows[2].id],
    );
    assert.deepEqual(
      draft.references['sys-users'].map(({ platformId }) => platformId),
      ['panoptes', null],
    );
    const choice = {
      sourceEntity: 'sys-principals',
      sourceId: 'new',
      field: 'userId',
      candidateId: candidate.id,
    };
    await assert.rejects(
      requestAuthenticatedSysBOReferenceChoice(
        'http://example.test',
        'token',
        choice,
        undefined,
        'panoptes',
      ),
      { status: 403 },
    );
    assert.equal(
      (
        await requestAuthenticatedSysBOReferenceChoice(
          'http://example.test',
          'token',
          choice,
          undefined,
          'common',
        )
      ).id,
      candidate.id,
    );
    candidate = rows[2];
    const verified = await requestAuthenticatedSysBOReferenceChoice(
      'http://example.test',
      'token',
      { ...choice, candidateId: candidate.id },
      undefined,
      'panoptes',
    );
    assert.equal(verified.id, candidate.id);
    assert.equal(verified.platformId, null);
  } finally {
    globalThis.fetch = before;
  }
});
