import { describe, expect, it } from 'vitest';
import {
  configurationGroupLabel,
  configurationSettingDescription,
  configurationSettingLabel,
  storageDeleteConfirmation,
  type UiConfigurationSetting,
} from '../src/index.js';

function setting(patch: Partial<UiConfigurationSetting> = {}): UiConfigurationSetting {
  return {
    id: 'known',
    name: 'MAIL_ENABLED',
    group: 'Mail',
    description: 'Enable SMTP email delivery.',
    value: 'false',
    valueType: 'boolean',
    editable: true,
    enabled: true,
    sensitive: false,
    restartRequired: false,
    ...patch,
  };
}

describe('Configuration and Storage presentation boundaries', () => {
  it('translates only known built-in setting text without changing the API object', () => {
    const original = setting();
    expect(configurationGroupLabel('Mail', 'EL')).toBe('Ηλεκτρονικό ταχυδρομείο');
    expect(configurationSettingLabel(original, 'EL')).toBe('Ενεργοποίηση email');
    expect(configurationSettingDescription(original, 'EL')).toBe(
      'Ενεργοποιεί την αποστολή email μέσω SMTP.',
    );
    expect(configurationSettingDescription(original, 'EN')).toBe(original.description);
    expect(original.name).toBe('MAIL_ENABLED');
    expect(original.value).toBe('false');
  });

  it('does not translate administrator-supplied or altered metadata', () => {
    const updated = setting({ description: 'Custom description from server.' });
    expect(configurationSettingDescription(updated, 'EL')).toBe('Custom description from server.');
    expect(configurationSettingLabel(setting({ name: 'CUSTOM_SETTING' }), 'EL')).toBe(
      'CUSTOM_SETTING',
    );
    expect(configurationGroupLabel('Custom group', 'EL')).toBe('Custom group');
  });

  it('has one parameterized delete prompt for both language projections', () => {
    const name = 'DB <production> & backup';
    const confirmation = storageDeleteConfirmation(name);
    expect(confirmation.caption.EL).toBe('Διαγραφή ρύθμισης αποθήκευσης');
    expect(confirmation.text.EN).toContain(name);
    expect(confirmation.text.EL).toContain(name);
    expect(confirmation.buttons.map((button) => button.id)).toEqual(['dismiss', 'delete']);
    expect(confirmation.buttons[1]?.tone).toBe('danger');
    // Escaping belongs to the consuming popup renderer, not the catalogue.
  });
});
