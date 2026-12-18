/** Historical UI dirty-close tree traversal only. */
import type { ContextTreeRuntime, ManatOSRuntimeRootContext } from '@manatos/shared';
import type { UiEntryLevel } from '../../components/entry/EntryRuntime.js';

type LegacyUiContext = Pick<ContextTreeRuntime<ManatOSRuntimeRootContext>, 'get'>;

export function legacyDirtyEntryInUiChain(tree: LegacyUiContext): UiEntryLevel | null {
  let path = 'ctx.ui.level';
  let dirty: UiEntryLevel | null = null;
  for (let depth = 0; depth < 64; depth++) {
    const node = tree.get(path);
    if (!node || typeof node !== 'object') break;
    const surface = node as Partial<UiEntryLevel>;
    if (surface.control?.kind === 'entry' && surface.state?.entry?.dirty === true)
      dirty = surface as UiEntryLevel;
    path += '.level';
  }
  return dirty;
}
