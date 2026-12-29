import { uiInvocationEntityKey } from './invocation.js';
/** Locate an Entry blocking exit, otherwise the deepest dirty Entry in the actual
 * #level chain. CTX2 reads physical nodes; only the selected Entry gets an
 * ephemeral, read-only presentation, never a raw CTX shadow or write-back.
 */
import { Ctx2, type Ctx2Node } from '@manatos/shared/context2';
import { equivalentCalculatedValue, type MetadataLanguage } from '@manatos/shared/modern';
import type { UiEntryLevel } from '../../components/entry/EntryContentRuntime.js';
import { collectionItemDraftModified } from '../../components/entry/CollectionItemEditor.js';
import type { Ctx2UiEntryPageRuntime } from '../../components/entry/Ctx2EntryPageRuntime.js';
import {
  entryDirtyClosePresentation,
  entrySaveBlocksClose,
} from '../../components/entry/EntryDirtyClosePresentation.js';
import { entryRestoredCreate, uiEntryFooterActions } from '../../components/entry/EntryMetadata.js';
import type { Ctx2UiRoot } from '../ctx2-ui-root.js';
import type { UiDirtyClosePresentation, UiDiscardApproval } from './dirty-close-coordinator.js';

/** Read physical Fields and reconciled values without a raw CTX mirror. */
function readNativeNode(node: Ctx2Node | null | undefined): unknown {
  if (!node) return undefined;
  if (node.getStructuralShape() !== undefined) return node.snapshotValue();
  const children = node.getChildren();
  if (children.length) {
    const result: Record<string, unknown> = Object.create(null);
    for (const child of children) result[String(child.getName())] = readNativeNode(child);
    return result;
  }
  return structuredClone(node.getValue());
}

/** A single display-only snapshot of the selected native Entry. */
function nativeEntryPresentation(level: Ctx2Node): UiEntryLevel | null {
  const parts = ['control', 'state', 'layout', 'data'] as const;
  if (parts.some((name) => level.getChild(name) === null)) return null;
  const result: Record<string, unknown> = Object.create(null);
  for (const part of parts) result[part] = readNativeNode(level.getChild(part));
  return result as unknown as UiEntryLevel;
}

function* entryNodesInUiChain(tree: Ctx2, levelPath = 'ctx.ui.level') {
  let level = tree.getNode(levelPath);
  // Real structural parent links; no enumeration of an entire JS object tree.
  for (let depth = 0; depth < 64 && level; depth++) {
    if (level.getKind() !== 'ui-level') break;
    if (level.getChild('control')?.getChild('kind')?.getValue() === 'entry') yield level;
    level = level.getChild('level');
  }
}

function dirtyEntryNodeInUiChain(tree: Ctx2, levelPath = 'ctx.ui.level'): Ctx2Node | null {
  let dirty: Ctx2Node | null = null;
  for (const level of entryNodesInUiChain(tree, levelPath)) {
    const state = level.getChild('state')?.getChild('entry');
    if (
      entrySaveBlocksClose({
        saving: state?.getChild('saving')?.getValue(),
        saveRecoveryAction: state?.getChild('saveRecoveryAction')?.getValue(),
      })
    )
      return level;
    if (state?.getChild('dirty')?.getValue() === true) dirty = level;
  }
  return dirty;
}

/** Capture all dirty Entries, including ancestors of the displayed decision.
 * Compare only business drafts, not session, validation or presentation state.
 * Protected operation inputs remain private; their revision detects replacement
 * of an intent even when the number of pending operations stays unchanged. */
export function captureEntryDiscardApproval(tree: Ctx2): UiDiscardApproval {
  const capture = () => {
    const drafts = [];
    for (const owner of entryNodesInUiChain(tree)) {
      const entry = owner.getChild('state')?.getChild('entry');
      const blocked = entrySaveBlocksClose({
        saving: entry?.getChild('saving')?.getValue(),
        saveRecoveryAction: entry?.getChild('saveRecoveryAction')?.getValue(),
      });
      if (entry?.getChild('dirty')?.getValue() !== true && !blocked) continue;
      const data = owner.getChild('data');
      if (!data || !entry) return null;
      const item = data.getChild('collectionItemDraft');
      const itemDraft = item
        ? {
            collectionKey: readNativeNode(item.getChild('collectionKey')),
            entityKey: readNativeNode(item.getChild('entityKey')),
            itemKey: readNativeNode(item.getChild('itemKey')),
            original: readNativeNode(item.getChild('original')),
            current: readNativeNode(item.getChild('current')),
          }
        : undefined;
      const draft = structuredClone({
        mode: entry.getChild('mode')?.getValue(),
        original: readNativeNode(data.getChild('original')),
        current: readNativeNode(data.getChild('current')),
        history: readNativeNode(data.getChild('history')),
        related: Object.fromEntries(
          (data.getChild('relatedCollections')?.getChildren() ?? [])
            .filter((collection) => collection.getChild('pendingRows') !== null)
            .map((collection) => [
              String(collection.getName()),
              {
                rows: readNativeNode(collection.getChild('pendingRows')),
                keys: readNativeNode(collection.getChild('pendingRowKeys')),
              },
            ]),
        ),
        collectionItem: collectionItemDraftModified(itemDraft) ? itemDraft : undefined,
        // Owned records are part of the same draft. Include their business
        // values (not changing validation or presentation) in discard approval.
        owned: (data.getChild('ownedRecords')?.getChildren() ?? []).map((scope) => [
          String(scope.getName()),
          readNativeNode(scope.getChild('original')),
          readNativeNode(scope.getChild('current')),
          (scope.getChild('relatedCollections')?.getChildren() ?? []).map((collection) => [
            String(collection.getName()),
            readNativeNode(collection.getChild('pendingRows')),
            readNativeNode(collection.getChild('pendingRowKeys')),
          ]),
          readNativeNode(scope.getChild('collectionItemDraft')?.getChild('collectionKey')),
          readNativeNode(scope.getChild('collectionItemDraft')?.getChild('itemKey')),
          readNativeNode(scope.getChild('collectionItemDraft')?.getChild('current')),
        ]),
        protectedOperationCount: entry.getChild('pendingProtectedOperationCount')?.getValue() ?? 0,
        protectedOperationRevision: entry.getChild('protectedOperationRevision')?.getValue() ?? 0,
        blocked,
      });
      drafts.push({ owner, draft });
    }
    return drafts;
  };
  const approved = capture();
  return () => {
    const current = capture();
    return (
      approved !== null &&
      current !== null &&
      current.length === approved.length &&
      current.every(
        ({ owner, draft }, index) =>
          owner === approved[index]?.owner &&
          !draft.blocked &&
          equivalentCalculatedValue(draft, approved[index]?.draft),
      )
    );
  };
}

export function dirtyEntryInUiChain(tree: Ctx2, levelPath = 'ctx.ui.level'): UiEntryLevel | null {
  const node = dirtyEntryNodeInUiChain(tree, levelPath);
  return node ? nativeEntryPresentation(node) : null;
}

/** Bind page-exit persistence to the exact existing business owner, not to the
 * route or a replacement at the same CTX2 address. Nested Entries retain their
 * own manager-owned close and selection contracts. */
export function entryPageDirtyClosePresentation(
  root: Ctx2UiRoot,
  language: MetadataLanguage,
  page: Ctx2UiEntryPageRuntime | null,
  onRestoredCreate?: (record: Readonly<Record<string, unknown>>, notice?: string) => void,
): UiDirtyClosePresentation | null {
  const selected = dirtyEntryNodeInUiChain(root.context);
  if (!selected) return null;
  const level = nativeEntryPresentation(selected);
  if (!level) return null;
  const path = selected.getPath();
  const owns = () => root.isReady && root.context.getNode(path) === selected;
  const current = () => (owns() ? nativeEntryPresentation(selected) : null);
  const presentation = {
    ...entryDirtyClosePresentation(level, language, root, current),
    reviewChanges: () =>
      entryDirtyClosePresentation(current(), language, root).reviewChanges?.() ?? null,
  };
  const canExit = () => {
    if (!owns()) return false;
    const pending = dirtyEntryNodeInUiChain(root.context);
    return (!pending || pending === selected) && presentation.canExit?.() !== false;
  };
  if (!page?.isActive || page.surface.level !== selected) return { ...presentation, canExit };
  const canSave = () => {
    if (!page.isActive || !canExit() || dirtyEntryNodeInUiChain(root.context) !== selected)
      return false;
    const { state, data, control } = page.level;
    const key = uiInvocationEntityKey(control.invocation.entityName);
    return (
      state.entry.saveReady &&
      !state.entry.calcsPending &&
      typeof key === 'string' &&
      uiEntryFooterActions(key, language, {
        mode: state.entry.mode,
        permissions: state.entry.permissions,
        record: data.current,
        viewKey: state.entry.uiViewKey,
        expressionContext: page.presentationExpressionContext,
        runtime: root,
      }).find((action) => action.kind === 'save')?.enabled === true
    );
  };
  return {
    ...presentation,
    canExit: () => page.isActive && canExit(),
    allowSaving: canSave(),
    canSave,
    save: async (handoff) => {
      if (!canSave()) return false;
      let completed = false;
      await page.save((saved) => {
        completed = !!saved && page.isActive && dirtyEntryNodeInUiChain(root.context) === null;
        handoff?.(completed);
      });
      return completed;
    },
    onSaveSettled: (saved) => {
      if (!onRestoredCreate || !page.isActive || !owns() || dirtyEntryNodeInUiChain(root.context))
        return;
      const restored = entryRestoredCreate(page.level, saved);
      if (restored) onRestoredCreate(restored.record, restored.notice);
    },
  };
}
