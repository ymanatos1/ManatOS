import { describe, expect, it } from 'vitest';
import {
  uiEntryTabs,
  uiEntryFieldPresentation,
  uiEntryReadOnlyRepresentation,
} from '../src/components/entry/EntryMetadata.js';
import { createEntryEmbeddedRegistry } from '../src/components/entry/embedded/registry.js';
import { uiReadonlyObjectRows } from '../src/components/entry/ReadonlyObject.js';

const guid = '11111111-1111-4111-8111-111111111111';

describe('Step 1.4: ordinary Field representation in summary layouts', () => {
  it('keeps System Details as six independent Field occurrences in both views', () => {
    for (const entityKey of [
      'sys-users',
      'sys-principals',
      'sys-licenses',
      'sys-applications',
      'sys-ext-auth-providers',
    ]) {
      for (const viewKey of [undefined, 'quickView']) {
        const system = uiEntryTabs(entityKey, 'EN', {
          mode: 'view',
          permissions: {},
          viewKey,
        }).find((tab) => tab.id === 'system');
        expect(system?.layoutMode).toBe('summary');
        expect(system?.layout.map((item) => item.kind)).toEqual(Array(6).fill('field'));
      }
    }
  });

  it('formats canonical DateTime as a local timestamp, not an ISO input string', () => {
    const value = '2026-08-30T12:10:00.000Z';
    const model = uiEntryFieldPresentation('sys-principals', 'createdAt', value, 'EN');
    expect(model).not.toBeNull();
    const display = uiEntryReadOnlyRepresentation(model!, 'summary', { createdAt: value });
    expect(display.kind).toBe('summary');
    expect(display.text).toContain(
      new Intl.DateTimeFormat('en-US', {
        dateStyle: 'short',
        timeStyle: 'short',
      }).format(new Date(value)),
    );
    expect(display.text).not.toBe(value);
  });

  it('preserves the typed GUID presentation as an elementary Field', () => {
    const model = uiEntryFieldPresentation('sys-principals', 'id', guid, 'EN');
    expect(uiEntryReadOnlyRepresentation(model!, 'summary', { id: guid })).toMatchObject({
      kind: 'summary',
      text: guid,
      icon: 'fingerprint',
      auditKind: 'id',
    });
  });

  it('does not synthesize navigation without authoritative read permission', () => {
    const model = uiEntryFieldPresentation('sys-users', 'principalId', guid, 'EN');
    expect(model?.relatedEntityKey).toBeTruthy();
    const blocked = uiEntryReadOnlyRepresentation(model!, 'summary', { principalId: guid });
    expect(blocked.navigation).toBeUndefined();
    const permitted = uiEntryReadOnlyRepresentation(
      { ...model!, canViewRelated: true },
      'summary',
      { principalId: guid },
    );
    expect(permitted.navigation).toEqual({ entityKey: model!.relatedEntityKey, id: guid });
  });

  it('retains status tone, localized label, and icon on ordinary summary Fields', () => {
    const model = uiEntryFieldPresentation(
      'sys-users',
      'emailVerificationStatus',
      'Verified',
      'EN',
    );
    const display = uiEntryReadOnlyRepresentation(model!, 'summary', {
      emailVerificationStatus: 'Verified',
      emailVerified: true,
    });
    expect(display).toMatchObject({ kind: 'badge', tone: 'success', icon: 'check-circle-fill' });
  });
});

describe('Step 1.4 correction: navigation and authorized identity formatting', () => {
  it('links an owning record only with its independent host read authority', () => {
    const field = uiEntryFieldPresentation('sys-users', 'name', 'example', 'EN')!;
    const record = { id: guid, name: 'example' };
    expect(uiEntryReadOnlyRepresentation(field, 'entry-link', record).navigation).toBeUndefined();
    expect(
      uiEntryReadOnlyRepresentation({ ...field, canViewRelated: true }, 'entry-link', record)
        .navigation,
    ).toBeUndefined();
    expect(
      uiEntryReadOnlyRepresentation({ ...field, canViewOwning: true }, 'entry-link', record)
        .navigation,
    ).toEqual({ entityKey: 'sys-users', id: guid });
    expect(
      uiEntryReadOnlyRepresentation({ ...field, canViewOwning: true }, 'entry-link', {
        name: 'new unsaved record',
      }).navigation,
    ).toBeUndefined();
  });

  it('never grants related-record navigation from owning-record permission', () => {
    const field = uiEntryFieldPresentation('sys-users', 'principalId', guid, 'EN')!;
    expect(
      uiEntryReadOnlyRepresentation({ ...field, canViewOwning: true }, 'entry-link', {
        id: guid,
        principalId: guid,
      }).navigation,
    ).toBeUndefined();
  });

  it('resolves actor GUIDs only from the explicitly authorized user catalogue', () => {
    const field = uiEntryFieldPresentation('sys-principals', 'createdBy', guid, 'EN')!;
    // Actor values are string-typed Fields; presentation metadata owns the formatting.
    expect(field.type).toBe('string');
    const record = { createdBy: guid };
    const authorized = { 'sys-users': [{ id: guid, name: 'Known user' }] };
    const wrongEntity = { 'sys-principals': [{ id: guid, name: 'Wrong entity name' }] };
    expect(
      uiEntryReadOnlyRepresentation(field, 'summary', record, [], undefined, authorized),
    ).toMatchObject({ text: 'Known user', icon: 'person-circle', auditKind: 'actor' });
    expect(
      uiEntryReadOnlyRepresentation(field, 'summary', record, [], undefined, wrongEntity).text,
    ).not.toBe('Wrong entity name');
    expect(uiEntryReadOnlyRepresentation(field, 'summary', record).text).not.toBe('Known user');
    const nonGuid = uiEntryFieldPresentation('sys-principals', 'createdBy', 'Admin', 'EN')!;
    expect(
      uiEntryReadOnlyRepresentation(nonGuid, 'summary', { createdBy: 'Admin' }).auditKind,
    ).toBeUndefined();
  });

  it('takes System Details icons from metadata, not hardcoded field names', () => {
    const id = uiEntryFieldPresentation('sys-principals', 'id', guid, 'EN')!;
    expect(uiEntryReadOnlyRepresentation(id, 'summary', { id: guid }).icon).toBe('fingerprint');
    const changed = uiEntryFieldPresentation('sys-principals', 'updatedBy', guid, 'EN')!;
    expect(uiEntryReadOnlyRepresentation(changed, 'summary', { updatedBy: guid }).icon).toBe(
      'person-circle',
    );
  });
});

describe('Step 1.5: no aggregate EntrySummary owner', () => {
  it('does not register a synthetic summary component in the Entry lifecycle', () => {
    const registry = createEntryEmbeddedRegistry();
    expect(registry.get('entry-summary')).toBeUndefined();
    expect(registry.get('entry-related-collection')).toBeDefined();
    expect(registry.get('field-datetime')).toBeDefined();
  });

  it('preserves independently owned readonly value-object rows', () => {
    const rows = uiReadonlyObjectRows(
      'external-identities',
      {
        provider: 'google',
        email: 'sample@example.org',
        displayName: 'Sample',
      },
      'EN',
    );
    expect(rows).toContainEqual(
      expect.objectContaining({
        field: 'email',
        text: 'sample@example.org',
      }),
    );
    expect(uiReadonlyObjectRows('sys-users', { name: 'Sample' }, 'EN')).toEqual([]);
  });
});

describe('readonly value-object popup — shared typed projection', () => {
  it('uses the same localized value, validated tone and icon as an ordinary Field', () => {
    const record = {
      provider: 'google',
      email: 'sample@example.org',
      displayName: 'Sample',
      providerEmailVerificationStatus: '@CM.ProviderEmailVerified',
      emailVerified: true,
      __fieldTones: { providerEmailVerificationStatus: 'success' },
    };
    const en = uiReadonlyObjectRows('external-identities', record, 'EN');
    const el = uiReadonlyObjectRows('external-identities', record, 'EL');
    expect(en.find((row) => row.field === 'providerEmailVerificationStatus')).toMatchObject({
      text: 'Provider email verified',
      tone: 'success',
      icon: 'check-circle-fill',
    });
    expect(el.find((row) => row.field === 'providerEmailVerificationStatus')).toMatchObject({
      text: 'Επαληθευμένο email παρόχου',
      tone: 'success',
    });
    expect(
      uiReadonlyObjectRows(
        'external-identities',
        {
          ...record,
          __fieldTones: { providerEmailVerificationStatus: '<img>' },
        },
        'EN',
      ).find((row) => row.field === 'providerEmailVerificationStatus')?.tone,
    ).toBe('success');
  });
});
