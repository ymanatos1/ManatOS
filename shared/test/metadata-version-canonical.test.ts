import { describe, expect, it } from 'vitest';
import { normalizeMetadataFieldValues } from '../src/metadata/field-normalization.js';
import { allSysBOMetadata } from '../src/metadata/bo/index.js';

const metadata = {
  fieldDefinition: {
    release: {
      key: 'release',
      type: 'version' as const,
      order: 1,
      versionFormat: 'semver' as const,
    },
    comment: { key: 'comment', type: 'string' as const, order: 2 },
  },
};

describe('EUI-0016 preserves the existing Version storage contract', () => {
  it('uses one ordinary string without introducing new API validation or rewriting', () => {
    for (const release of ['1.2.3', '0.2', '1.2.3-beta', '', ' 1.2.3 ']) {
      expect(normalizeMetadataFieldValues(metadata, { release, comment: 'ok' })).toEqual({
        release,
        comment: 'ok',
      });
    }
    expect(normalizeMetadataFieldValues(metadata, { release: null })).toEqual({ release: null });
  });

  it('does not normalize Version values absent from a partial update', () => {
    expect(normalizeMetadataFieldValues(metadata, { comment: 'edited' })).toEqual({
      comment: 'edited',
    });
    expect(allSysBOMetadata['sys-applications'].fieldDefinition['version'].versionFormat).toBe(
      'semver',
    );
  });
});
