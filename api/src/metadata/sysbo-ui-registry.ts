import {
  allManatOSEntityDeclarations,
  type SysBOMetadata,
  type SysBOUIMetadata,
} from '@manatos/shared/modern';

/** Legacy/bootstrap API presentation lookup, derived from canonical public entity declarations. */
export const allSysBOUIMetadata: Readonly<Record<string, SysBOUIMetadata>> = Object.freeze(
  Object.fromEntries(
    Object.values(allManatOSEntityDeclarations)
      .filter((entry) => entry.metadata.exposure !== 'internal' && entry.uiMetadata)
      .map((entry) => [entry.key, entry.uiMetadata!]),
  ),
);

export function getSysBOUIMetadata(key: string): SysBOUIMetadata | undefined {
  return allSysBOUIMetadata[key];
}

/** Compatibility for bootstrap-time reader validation; HTTP requests use their effective CTX2 runtime. */
export function getEffectiveSysBOUIMetadata<T>(
  metadata: SysBOMetadata<T>,
): SysBOUIMetadata | undefined {
  return getSysBOUIMetadata(metadata.key);
}
