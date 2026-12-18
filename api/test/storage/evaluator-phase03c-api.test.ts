import { describe, expect, it } from 'vitest';
import {
  compileExpression,
  allSysBOUIMetadata,
  sysBOAddressesMetadata,
  SysBOUserRole,
  sysBOPrincipalsMetadata,
  sysBOTelephoneNumbersMetadata,
  type EntityResolver,
} from '@manatos/shared';
import { apiContextRuntime } from '../../src/context/api-context-runtime.js';
import { InMemoryRepository } from '../../src/storage/in-memory-repository.js';
import { materializePersistedCalculations } from '../../src/storage/persisted-calculation.js';
import { referenceSourceApplies } from '../../src/services/sysbo/reference-policy.js';
import { resolveRelatedCollections } from '../../src/services/sysbo/related-collection-resolution.js';

const entities: Record<string, Readonly<Record<string, unknown>>> = {
  parent: { id: 'parent', parentId: 'root' },
  root: { id: 'root', parentId: null },
};
const entityResolver: EntityResolver = {
  async getById(entityKey, id) {
    expect(entityKey).toBe('sys-principals');
    return entities[String(id)] ?? null;
  },
};

/** Related presentation requires the effective metadata of an active API request. */
async function withRelatedPlatform<T>(run: () => Promise<T>): Promise<T> {
  return apiContextRuntime.runRequest(
    'phase03c-related',
    { method: 'GET', path: '/synthetic-related' },
    async () => {
      try {
        apiContextRuntime.setPlatform('protocrm');
        return await run();
      } finally {
        apiContextRuntime.endRequest();
      }
    },
  );
}

const persistedCases = [
  {
    metadata: sysBOPrincipalsMetadata,
    record: {
      principalType: 'Person',
      firstName: 'Ada',
      lastName: 'Lovelace',
      name: '',
      parentId: 'parent',
      rootId: null,
    },
    check: (record: Record<string, unknown>) => {
      expect(record['name']).toBe('Ada Lovelace');
      expect(record['rootId']).toBe('root');
    },
  },
  {
    metadata: sysBOTelephoneNumbersMetadata,
    record: { countryCode: '+30', number: '2101234567', fullNumber: '' },
    check: (record: Record<string, unknown>) => {
      expect(String(record['fullNumber']).includes('2101234567')).toBe(true);
    },
  },
  {
    metadata: sysBOAddressesMetadata,
    record: {
      recipientOrAttention: '',
      organization: '',
      addressLine1: '1 Example Street',
      addressLine2: '',
      addressLine3: '',
      poBox: '',
      postalCode: '12345',
      city: 'Athens',
      stateOrProvince: '',
      country: 'Greece',
      formattedAddress: '',
    },
    check: (record: Record<string, unknown>) => {
      expect(String(record['formattedAddress']).includes('Athens')).toBe(true);
    },
  },
] as const;

// Only the inputs read by the persisted Field calculations are needed here.
// Cast to the canonical BO type at this specific synthetic fixture boundary.
async function evaluateFixture(
  meta: (typeof persistedCases)[number]['metadata'],
  source: Record<string, unknown>,
) {
  return materializePersistedCalculations(meta as never, source as never, entityResolver);
}

describe('Phase 03C — API evaluation ownership and record isolation', () => {
  it('evaluates all four real persisted BO Fields identically with and without a request', async () => {
    for (const [index, testCase] of persistedCases.entries()) {
      const background = await evaluateFixture(testCase.metadata, testCase.record);
      testCase.check(background);
      const requestId = `03c-persisted-${index}`;
      await apiContextRuntime.runRequest(
        requestId,
        { method: 'POST', path: '/synthetic' },
        async () => {
          try {
            const originalPath = apiContextRuntime.currentPath();
            const inRequest = await evaluateFixture(testCase.metadata, testCase.record);
            testCase.check(inRequest);
            expect(inRequest).toEqual(background);
            expect(apiContextRuntime.currentPath()).toBe(originalPath);
          } finally {
            apiContextRuntime.endRequest();
          }
        },
      );
    }
  });

  it('applies list exclusions and relationship filters only to the supplied record', async () => {
    const row = (id: string, amount: number) => ({
      id,
      name: id,
      createdAt: '2026-01-01',
      createdBy: 'test',
      updatedAt: '2026-01-01',
      updatedBy: 'test',
      enabled: true,
      amount,
    });
    const rows = new Map([
      ['A', row('A', 2)],
      ['B', row('B', 4)],
    ]);
    const repository = new InMemoryRepository(rows, {
      key: 'synthetic',
      fieldDefinition: { amount: { key: 'amount', type: 'number' } },
    } as never);
    const result = await repository.list({
      page: 1,
      pageSize: 10,
      sort: 'amount',
      direction: 'asc',
      filters: {},
      listExceptions: compileExpression('amount > 3'),
    });
    expect(result.items.map((item) => item.id)).toEqual(['A']);
    expect(
      referenceSourceApplies(
        { sourceFilterExpression: 'amount === 2' },
        rows.get('A')!,
        'synthetic',
      ),
    ).toBe(true);
    expect(
      referenceSourceApplies(
        { sourceFilterExpression: '$.api.someOtherRequest' },
        rows.get('A')!,
        'synthetic',
      ),
    ).toBe(false);
  });

  it('retains independent API request ancestry across concurrent requests', async () => {
    const evaluateRequest = (id: string, role: SysBOUserRole) =>
      apiContextRuntime.runRequest(
        `03c-parallel-${id}`,
        { method: 'GET', path: '/synthetic' },
        async () => {
          try {
            apiContextRuntime.setUser({ userId: id, userName: id, role });
            await Promise.resolve();
            return await apiContextRuntime.runLevel(
              { name: 'STORAGE', data: { marker: id } },
              async (level) => {
                await Promise.resolve();
                return apiContextRuntime.evaluateExpression(
                  `$user.fields.id.value === '${id}' && data.marker === '${id}'`,
                  level,
                  { source: 'test', purpose: 'verify request-local lexical ownership' },
                );
              },
            );
          } finally {
            apiContextRuntime.endRequest(`03c-parallel-${id}`);
          }
        },
      );
    expect(
      await Promise.all([
        evaluateRequest('A', SysBOUserRole.Admin),
        evaluateRequest('B', SysBOUserRole.User),
      ]),
    ).toEqual([true, true]);
  });
  it('keeps record predicates strict, isolated, and fail-closed on invalid expressions', () => {
    const owner = { amount: 2, enabled: true, nested: { code: 'A' } };
    const ownerBefore = JSON.stringify(owner);
    const ctxBefore = JSON.stringify(apiContextRuntime.getContext().statistics());
    const applies = (expression: string) =>
      referenceSourceApplies({ sourceFilterExpression: expression }, owner, 'synthetic.owner');
    expect(referenceSourceApplies({}, owner, 'synthetic.owner')).toBe(true);
    expect(applies("amount === 2 && nested.code === 'A'")).toBe(true);
    expect(applies('amount')).toBe(false); // Truthy is not the strict true contract.
    expect(applies('amount === 3')).toBe(false);
    expect(applies('doesNotExist === 1')).toBe(false);
    expect(applies('$.api.somethingElse === true')).toBe(false);
    expect(JSON.stringify(owner)).toBe(ownerBefore);
    expect(JSON.stringify(apiContextRuntime.getContext().statistics())).toBe(ctxBefore);
  });

  it('evaluates compiled list exceptions against each row only, with strict true and deterministic errors', async () => {
    const row = (id: string, score: number) => ({
      id,
      name: id,
      score,
      createdAt: '2026-01-01',
      createdBy: 'test',
      updatedAt: '2026-01-01',
      updatedBy: 'test',
      enabled: true,
    });
    const rows = new Map([
      ['A', row('A', 1)],
      ['B', row('B', 4)],
    ]);
    const repo = new InMemoryRepository(rows, {
      key: 'synthetic-scores',
      fieldDefinition: { score: { key: 'score', type: 'number' } },
    } as never);
    const query = (expression: string) =>
      repo.list({
        page: 1,
        pageSize: 10,
        sort: 'score',
        direction: 'asc',
        filters: {},
        listExceptions: compileExpression(expression),
      });
    const beforeRows = JSON.stringify([...rows]);
    const beforeCtx = JSON.stringify(apiContextRuntime.getContext().statistics());
    expect((await query('$.score >= 4')).items.map((item) => item.id)).toEqual(['A']);
    expect((await query('score')).items.map((item) => item.id)).toEqual(['A', 'B']);
    let thrown = false;
    try {
      await query('missingScore > 0');
    } catch {
      thrown = true;
    }
    expect(thrown).toBe(true);
    expect(JSON.stringify([...rows])).toBe(beforeRows);
    expect(JSON.stringify(apiContextRuntime.getContext().statistics())).toBe(beforeCtx);
  });

  it('does not partially materialize a failed persisted record or leak its temporary CTX level', async () => {
    const metadata = {
      key: 'synthetic-calculations',
      fieldDefinition: {
        value: { key: 'value', type: 'number' },
        first: {
          key: 'first',
          type: 'number',
          calculation: { expression: 'value + 1', persisted: true },
        },
        broken: {
          key: 'broken',
          type: 'number',
          calculation: { expression: 'UnknownFunction(value)', persisted: true },
        },
      },
    } as never;
    const record = { value: 3, first: 0, broken: 0 };
    const before = JSON.stringify(record);
    const run = async () => {
      let thrown = false;
      try {
        await materializePersistedCalculations(metadata, record as never, entityResolver);
      } catch {
        thrown = true;
      }
      expect(thrown).toBe(true);
      expect(JSON.stringify(record)).toBe(before);
    };
    await run();
    const requestId = 'r5-failed-calculation';
    await apiContextRuntime.runRequest(
      requestId,
      { method: 'POST', path: '/synthetic' },
      async () => {
        try {
          const path = apiContextRuntime.currentPath();
          await run();
          expect(apiContextRuntime.currentPath()).toBe(path);
        } finally {
          apiContextRuntime.endRequest();
        }
      },
    );
    expect(apiContextRuntime.currentPath()).toBeNull();
  });

  it('does not use static related metadata without a selected runtime catalogue', async () => {
    await expect(
      resolveRelatedCollections(
        'sys-principals',
        { id: 'owner-1' },
        allSysBOUIMetadata['sys-principals'],
        'licenses',
        new Map() as never,
        {} as never,
      ),
    ).rejects.toThrow('Selected API runtime catalogue is missing');
  });

  it('projects authorized related rows without exposing private record inputs or CTX scope', async () => {
    const record = {
      id: 'license-1',
      name: 'Test License',
      principalId: 'owner-1',
      platformId: 'Test',
      applicationId: null,
      status: 'Active',
      enabled: true,
      validFrom: null,
      validityDuration: null,
      validUntil: null,
      licenseKey: 'private-license-key',
    };
    const before = JSON.stringify(record);
    const readers = new Map([['sys-licenses', async () => ({ rows: [{ record }], total: 1 })]]);
    await withRelatedPlatform(async () => {
      const beforeCtx = JSON.stringify(apiContextRuntime.getContext().statistics());
      const result = await resolveRelatedCollections(
        'sys-principals',
        { id: 'owner-1' },
        allSysBOUIMetadata['sys-principals'],
        'licenses',
        readers as never,
        {} as never,
      );
      const licenses = result['licenses'];
      expect(licenses?.error).toBeNull();
      expect(licenses?.complete).toBe(true);
      expect(licenses?.rows[0]?.['name']).toBe('Test License');
      expect(licenses?.rows[0]?.['licenseKey']).toBeUndefined();
      expect(JSON.stringify(record)).toBe(before);
      expect(JSON.stringify(apiContextRuntime.getContext().statistics())).toBe(beforeCtx);
    });
    expect(apiContextRuntime.currentPath()).toBeNull();
  });

  it('evaluates related-row presentation tones privately from the authorized record', async () => {
    const record = {
      id: 'external-1',
      userId: 'user-1',
      provider: 'google',
      email: 'e@example.test',
      displayName: 'Example',
      emailVerified: true,
    };
    const readers = new Map([
      ['external-identities', async () => ({ rows: [{ record }], total: 1 })],
    ]);
    await withRelatedPlatform(async () => {
      const beforeCtx = JSON.stringify(apiContextRuntime.getContext().statistics());
      const result = await resolveRelatedCollections(
        'sys-users',
        { id: 'user-1' },
        allSysBOUIMetadata['sys-users'],
        'externalIdentities',
        readers as never,
        {} as never,
      );
      const collection = result['externalIdentities'];
      expect(collection?.error).toBeNull();
      expect(collection?.complete).toBe(true);
      expect(collection?.rows[0]?.['emailVerified']).toBeUndefined();
      expect(collection?.rows[0]?.['providerEmailVerificationStatus']).toBe(
        '@CM.ProviderEmailVerified',
      );
      expect(
        (collection?.rows[0]?.['__fieldTones'] as Record<string, string>)?.[
          'providerEmailVerificationStatus'
        ],
      ).toBe('success');
      expect(JSON.stringify(apiContextRuntime.getContext().statistics())).toBe(beforeCtx);
    });
    expect(apiContextRuntime.currentPath()).toBeNull();
  });
});
