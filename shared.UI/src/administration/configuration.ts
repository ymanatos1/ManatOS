import { resolveMetadataText, type MetadataLanguage } from '@manatos/shared/modern';

/** API-projected, redacted Configuration setting. Raw encrypted secrets never reach UIS. */
export interface UiConfigurationSetting {
  readonly id: string;
  readonly name: string;
  readonly group: string;
  readonly description?: string | null;
  readonly value: string | null;
  readonly valueType: 'boolean' | 'enum' | 'number' | 'string' | 'secret';
  readonly allowedValues?: readonly string[] | null;
  readonly defaultValue?: string | null;
  readonly restartRequired: boolean;
  readonly editable: boolean;
  readonly enabled: boolean;
  readonly sensitive: boolean;
  readonly secretConfigured?: boolean;
}

export type UiConfigurationGroup = Readonly<{
  name: string;
  items: readonly UiConfigurationSetting[];
}>;

/** Preserves API order, with no duplication of canonical values or secret values. */
export function groupUiConfigurations(
  items: readonly UiConfigurationSetting[],
): UiConfigurationGroup[] {
  const grouped = new Map<string, UiConfigurationSetting[]>();
  for (const item of items) {
    const key = item.group || 'Other';
    const group = grouped.get(key) ?? [];
    group.push(item);
    grouped.set(key, group);
  }
  return [...grouped].map(([name, members]) => ({ name, items: members }));
}

/** Localized, disposable Configuration presentation; API identifiers and values are immutable. */
const GROUP_REFERENCE: Readonly<Record<string, string>> = {
  UI: '@SETTINGS.ConfigurationGroup_UI',
  API: '@SETTINGS.ConfigurationGroup_API',
  Mail: '@SETTINGS.ConfigurationGroup_Mail',
  Logging: '@SETTINGS.ConfigurationGroup_Logging',
  'Errors & diagnostics': '@SETTINGS.ConfigurationGroup_Errorsdiagnostics',
  Sessions: '@SETTINGS.ConfigurationGroup_Sessions',
  Donations: '@SETTINGS.ConfigurationGroup_Donations',
  Other: '@SETTINGS.ConfigurationGroup_Other',
};

export function configurationGroupLabel(name: string, language: MetadataLanguage): string {
  const reference = GROUP_REFERENCE[name];
  return reference ? resolveMetadataText(reference, language) : name;
}

export function configurationSettingLabel(
  item: UiConfigurationSetting,
  language: MetadataLanguage,
): string {
  // An unknown/administrator-created setting must retain its canonical name.
  const reference = `@SETTINGS.ConfigurationSettingLabel_${item.name}`;
  const resolved = resolveMetadataText(reference, language);
  return resolved === reference ? item.name : resolved;
}

export function configurationSettingDescription(
  item: UiConfigurationSetting,
  language: MetadataLanguage,
): string {
  const original = item.description ?? '';
  const reference = `@SETTINGS.ConfigurationSettingDescription_${item.name}`;
  // Do not replace modified/custom API descriptions just because the ID matches.
  return resolveMetadataText(reference, 'EN') === original
    ? resolveMetadataText(reference, language)
    : original;
}

/**
 * Fast input feedback returns a semantic message reference, never a localized or
 * persisted value. The API performs the authoritative validation
 * before applying any setting, including settings changed in another session.
 */
export function configurationInputError(
  item: UiConfigurationSetting,
  value: string,
): string | null {
  if (!value) {
    return null;
  }

  if (item.valueType === 'number') {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) {
      return '@SETTINGS.ConfigurationValidationPositiveNumber';
    }
  }

  if (item.valueType === 'boolean' && value !== 'true' && value !== 'false') {
    return '@SETTINGS.ConfigurationValidationBoolean';
  }

  if (item.valueType === 'enum' && item.allowedValues && !item.allowedValues.includes(value)) {
    return '@SETTINGS.ConfigurationValidationEnum';
  }

  return null;
}

/** Detect unapplied Configuration changes without exposing replacement secrets. */
export function hasDirtyConfigurationDrafts(
  items: readonly UiConfigurationSetting[],
  drafts: ReadonlyMap<string, string>,
): boolean {
  return items.some((item) => {
    const draft = drafts.get(item.id);
    return draft !== undefined && draft !== (item.sensitive ? '' : (item.value ?? ''));
  });
}
