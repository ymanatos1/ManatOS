import type { MetadataLanguage } from '@manatos/shared/modern';
import { entryChangeReportForLevel } from '../common/change-report/change-report.js';
import type { UiEntryLevel } from './EntryContentRuntime.js';
import type { UiDirtyClosePresentation } from '../../runtime/surface/dirty-close-coordinator.js';
import type { UiRuntimeCatalogue } from '../../runtime/ctx2-ui-root.js';

/** An in-flight or uncertain write cannot be discarded as an ordinary draft. */
export function entrySaveBlocksClose(state?: {
  readonly saving?: unknown;
  readonly saveRecoveryAction?: unknown;
}): boolean {
  return state?.saving === true || state?.saveRecoveryAction === 'recover';
}

/**
 * Derive decision presentation from the owning Entry Surface. The caller owns
 * the level; this helper neither copies edits nor persists any business data.
 */
export function entryDirtyClosePresentation(
  level: UiEntryLevel | null | undefined,
  language: MetadataLanguage,
  runtime: UiRuntimeCatalogue,
  currentLevel: () => UiEntryLevel | null | undefined = () => level,
): UiDirtyClosePresentation {
  if (!level || level.control.kind !== 'entry') return {};
  return {
    ownerLabel: level.control.entityName,
    canExit: () => !entrySaveBlocksClose(currentLevel()?.state.entry),
    allowSaving: level.state.entry.saveReady && !level.state.entry.calcsPending,
    reviewChanges: () => entryChangeReportForLevel(currentLevel(), language, runtime),
  };
}
