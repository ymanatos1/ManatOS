import { resolveMetadataText, type MetadataLanguage } from '@manatos/shared/modern';

/** Shared NG1/EJS1 confirmation presentation; identifiers and actions stay unchanged. */
export function storageDeleteConfirmation(name: string) {
  const translate = (reference: string) => ({
    EN: resolveMetadataText(reference, 'EN'),
    EL: resolveMetadataText(reference, 'EL'),
  });
  const detail = (language: MetadataLanguage) =>
    resolveMetadataText('@SETTINGS.StorageDeleteConfigurationPrompt', language).replace(
      '{name}',
      name,
    );
  return {
    caption: translate('@SETTINGS.StorageDeleteConfigurationTitle'),
    text: { EN: detail('EN'), EL: detail('EL') },
    buttons: [
      { id: 'dismiss', label: translate('@SETTINGS.StorageCancel') },
      { id: 'delete', label: translate('@SETTINGS.StorageDelete'), tone: 'danger' as const },
    ],
  };
}
