import { isExternalProviderKey, type EmailVerificationSource } from '@manatos/shared/modern';

/**
 * Restrict persisted verification provenance to the supported stable keys.
 */
export function parseEmailVerificationSource(value: unknown): EmailVerificationSource {
  const source = String(value ?? 'internal').toLowerCase();

  if (isExternalProviderKey(source)) {
    return source;
  }

  return 'internal';
}
