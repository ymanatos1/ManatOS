import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  localizeKnownStorageStatus,
  localizeLegacyStorageMetadata,
  localizeMetadataPresentation,
  resolveMetadataText,
} from '../../src/index.js';
import { METADATA_TEXT } from '../../src/multilingual/metadata/index.js';
import { UIS_TEXT } from '../../src/multilingual/metadata/uis.js';
import { SETTINGS_TEXT } from '../../src/multilingual/metadata/settings.js';

const placeholders = (text: string): string[] =>
  [...new Set(Array.from(text.matchAll(/\{([A-Za-z][A-Za-z0-9]*)\}/g), (m) => m[1]!))].sort();

describe('UIS and Settings semantic catalogues', () => {
  it('preserves legacy qualified references, escaping and unresolved literals', () => {
    expect(resolveMetadataText('@CM.Save', 'EN')).toBe('Save');
    expect(resolveMetadataText('@@CM.Save', 'EL')).toBe('@CM.Save');
    expect(resolveMetadataText('@UIS.UnknownEntry', 'EL')).toBe('@UIS.UnknownEntry');
    expect(resolveMetadataText('@SETTINGS.UnknownOption', 'EL')).toBe('@SETTINGS.UnknownOption');
    expect(resolveMetadataText('arbitrary server value', 'EL')).toBe('arbitrary server value');
  });

  it('labels every Licenses presentation as Άδειες χρήσης in Greek', () => {
    for (const key of [
      '@CO.domain.companyPlatform.text.Licenses',
      '@EN.manatos.licensing.licenses.pluralLabel.Licenses',
      '@EN.common.label.Licenses',
    ]) {
      expect(resolveMetadataText(key, 'EN')).toBe('Licenses');
      expect(resolveMetadataText(key, 'EL')).toBe('Άδειες χρήσης');
    }
    expect(resolveMetadataText('@EN.manatos.licensing.licenses.label.License', 'EL')).toBe(
      'Άδεια χρήσης',
    );
    expect(resolveMetadataText('@CO.Navigation.ManageLicenses', 'EL')).toBe(
      'Διαχείριση αδειών χρήσης',
    );
  });

  it('reuses canonical terminology for equivalent subsystem, metadata and UI captions', () => {
    const { CM, CO, EN, SS, UIS, SETTINGS } = METADATA_TEXT;
    expect(SS['manatos.principals.label.Principals']).toBe(
      EN['manatos.principals.principals.pluralLabel.Principals'],
    );
    expect(SS['manatos.principals.label.PrincipalType']).toBe(
      EN['manatos.principals.principals.label.PrincipalType'],
    );
    expect(CO['domain.companyPlatform.text.Principals']).toBe(
      EN['manatos.principals.principals.pluralLabel.Principals'],
    );
    expect(CM.PermissionContacts).toBe(SS['manatos.contacts.label.Contacts']);
    expect(CM.WebsiteRole).toBe(EN['manatos.auth.users.label.WebsiteRole']);
    expect(CM.SetPassword).toBe(EN['manatos.auth.users.label.SetPassword']);
    expect(CM.ChangePassword).toBe(EN['manatos.auth.users.label.ChangePassword']);
    expect(CM.Enabled).toBe(EN['common.label.Enabled']);
    for (const [actual, canonical] of [
      [UIS.EntryEnabled, CM.Enabled],
      [UIS.EntryDisabled, CM.Disabled],
      [SETTINGS.StorageEnabled, CM.Enabled],
      [CM.ExternalProviderDisabledStatus, CM.Disabled],
      [CM.ExternalProviderNotConfiguredStatus, CM.NotConfigured],
      [UIS.ListRows, CM.Rows],
      [UIS.ListAddNew, CM.AddNew],
      [UIS.ListSearchEntity, CM.SearchEntries],
      [UIS.PictureChoosePhoto, CM.ChoosePhoto],
      [UIS.PictureDeletePicture, CM.DeletePicture],
      [UIS.PictureDeletePictureItem, CM.DeletePicture],
      [UIS.EntryCancel, CM.Cancel],
      [UIS.EntryCancelAction, CM.Cancel],
      [UIS.PopupCancel, CM.Cancel],
      [UIS.PictureCancel, CM.Cancel],
      [SETTINGS.StorageCancel, CM.Cancel],
      [UIS.ReferenceChoiceRequired, CM.ReferenceChooseOption],
      [UIS.ReferenceNoSelection, CM.NoneOption],
    ]) {
      expect(actual).toBe(canonical);
    }
    expect(CM.PermissionPrincipalsLicenses.EL).toBe('Οντότητες και άδειες χρήσης');
    expect(CM['PermissionExplanation.principalLicenseSummary'].EL).toBe(
      'Πεδίο ανάγνωσης — Οντότητες: {principal}· Άδειες χρήσης: {license}.',
    );
  });

  it('resolves the new qualified namespaces in EN/EL through the same engine', () => {
    expect(resolveMetadataText('@UIS.PictureDeletePicture', 'EL')).toBe('Διαγραφή εικόνας');
    expect(resolveMetadataText('@UIS.PictureDeletePicture', 'EN')).toBe('Delete picture');
    expect(resolveMetadataText('@SETTINGS.StorageConnectionVerification', 'EL')).toBe(
      'Έλεγχος σύνδεσης',
    );
    expect(resolveMetadataText('@SETTINGS.StorageConnectionVerification', 'EN')).toBe(
      'Connection verification',
    );
    expect(resolveMetadataText('@UIS.ReferenceClearValue', 'EL')).toBe('Κενό');
    expect(resolveMetadataText('@SETTINGS.StoragePopupSaveConfiguration', 'EL')).toBe(
      'Αποθήκευση ρύθμισης',
    );
  });

  it('provides canonical Contextual Help captions in both languages', () => {
    expect(resolveMetadataText('@UIS.EntryHelpLoading', 'EN')).toBe('Loading guidance…');
    expect(resolveMetadataText('@UIS.EntryHelpLoading', 'EL')).toBe('Φόρτωση οδηγιών…');
    expect(resolveMetadataText('@UIS.EntryHelpUnavailable', 'EN')).toBe('Help is unavailable.');
    expect(resolveMetadataText('@UIS.EntryHelpUnavailable', 'EL')).toBe(
      'Δεν υπάρχουν διαθέσιμες οδηγίες.',
    );
    expect(resolveMetadataText('@UIS.EntryHelpImportant', 'EN')).toBe('Important:');
    expect(resolveMetadataText('@UIS.EntryHelpImportant', 'EL')).toBe('Σημαντικό:');
  });

  it('requires both languages and identical named placeholders for every new entry', () => {
    for (const catalogue of [UIS_TEXT, SETTINGS_TEXT]) {
      for (const entry of Object.values(catalogue)) {
        expect(entry.EN.length).toBeGreaterThan(0);
        expect(entry.EL.length).toBeGreaterThan(0);
        expect(placeholders(entry.EN)).toEqual(placeholders(entry.EL));
      }
    }
  });

  it('preserves every legacy Storage descriptive translation in one shared owner', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../../src/multilingual/metadata/settings-legacy.ts', import.meta.url)),
      'utf8',
    );
    const legacyBlock = source.split('const LEGACY_STORAGE_METADATA_KEYS')[1]?.split('};')[0] ?? '';
    expect((legacyBlock.match(/'@SETTINGS\.StorageMetadata[^'\n]*'/g) ?? []).length).toBe(127);
    expect(localizeLegacyStorageMetadata('Connection', 'EL')).toBe('Σύνδεση');
    expect(localizeLegacyStorageMetadata('incomplete', 'EL')).toBe('μη ολοκληρωμένο');
    expect(localizeLegacyStorageMetadata('SQL Server', 'EL')).toBe('SQL Server');
    expect(localizeLegacyStorageMetadata('custom value', 'EL')).toBe('custom value');
    expect(localizeKnownStorageStatus('ready', 'EL')).toBe('έτοιμο');
    expect(localizeKnownStorageStatus('raw service failure', 'EL')).toBe('raw service failure');
  });

  it('translates derived presentation without mutating canonical metadata', () => {
    const canonical = {
      name: '@UIS.PictureDeletePicture',
      id: 'picture-option',
      nested: ['@SETTINGS.StorageConnectionVerification'],
    };
    const el = localizeMetadataPresentation(canonical, 'EL');
    expect(el.name).toBe('Διαγραφή εικόνας');
    expect(el.nested).toEqual(['Έλεγχος σύνδεσης']);
    expect(el.id).toBe('picture-option');
    expect(canonical.name).toBe('@UIS.PictureDeletePicture');
  });
});
