import type { MetadataLanguage, SysBOUIRelatedMultiViewModeMetadata } from '@manatos/shared/modern';
import { projectPermissions } from './PermissionsProjection.js';
import type { UiRuntimeCatalogue } from '../../runtime/ctx2-ui-root.js';

export type UiRelatedProjectionRows = readonly Readonly<Record<string, unknown>>[];
export type UiRelatedMultiViewProjector = (
  rows: UiRelatedProjectionRows,
  mode: Readonly<SysBOUIRelatedMultiViewModeMetadata>,
  language: MetadataLanguage,
  runtime?: UiRuntimeCatalogue,
) => UiRelatedProjectionRows;

/** Compile-time catalogue of pure projections. Additional domain-specific projectors
 * register here, not in the generic Multi-view component or its native adapters. */
const projections: Readonly<Record<string, UiRelatedMultiViewProjector>> = Object.freeze({
  source: (rows) => rows,
  'permissions-context': (rows, _mode, language) => projectPermissions(rows, false, language),
  'permissions-ownership': (rows, _mode, language) => projectPermissions(rows, true, language),
  children: (rows, mode) => {
    const key = mode.sourceKey;
    if (!key) throw new Error('Missing prepared child projection key.');
    return rows.flatMap((row) => {
      const children = Object.hasOwn(row, key) ? row[key] : undefined;
      if (children === undefined || children === null) return [];
      if (!Array.isArray(children)) throw new Error('Invalid prepared child projection.');
      return children;
    });
  },
});

export function uiRelatedMultiViewProjector(key: string): UiRelatedMultiViewProjector | undefined {
  return Object.hasOwn(projections, key) ? projections[key] : undefined;
}
