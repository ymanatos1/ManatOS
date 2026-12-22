import type { UiPageRecoveryContent } from '../pages/page-recovery.js';
import type { UiConfigurationSetting } from './configuration.js';
import type { UiStorageConfiguration, UiStorageSnapshot } from './storage.js';

interface AdministrationOwner {
  ready(): boolean;
  busy(): boolean;
  readOnly(): boolean;
}

function unavailable(owner: AdministrationOwner) {
  if (!owner.ready()) return { status: 'blocked', reason: 'not-ready' } as const;
  if (owner.busy()) return { status: 'blocked', reason: 'operation-in-progress' } as const;
  return null;
}

/** Preserve only edited nonsecret rows. Invalid text remains a draft.
 * Validate the entire set against fresh settings before changing any row. */
export function uiConfigurationPageRecovery(
  owner: AdministrationOwner & {
    element(): HTMLElement;
    items(): readonly UiConfigurationSetting[];
    drafts(): ReadonlyMap<string, string>;
    replace(drafts: Map<string, string>): void;
  },
): UiPageRecoveryContent {
  const available = (item: UiConfigurationSetting) =>
    !owner.readOnly() && item.editable && item.enabled;
  const secret = (item: UiConfigurationSetting) => item.sensitive || item.valueType === 'secret';
  return {
    path: '/configuration',
    read() {
      const blocked = unavailable(owner);
      if (blocked) return blocked;
      // A segmented native control may expose an empty value for a partial edit.
      if (
        Array.from(owner.element().querySelectorAll('input[type="number"]')).some(
          (input) => (input as HTMLInputElement).validity.badInput,
        )
      )
        return { status: 'blocked', reason: 'incomplete-state' };
      const changes = [];
      const items = new Map(owner.items().map((item) => [item.id, item]));
      for (const [id, value] of owner.drafts()) {
        const item = items.get(id);
        if (!item) return { status: 'blocked', reason: 'incomplete-state' };
        if (secret(item)) {
          if (value) return { status: 'blocked', reason: 'sensitive-input' };
          continue;
        }
        if (value === (item.value ?? '')) continue;
        if (!available(item)) return { status: 'blocked', reason: 'incomplete-state' };
        changes.push({ id, type: item.valueType, before: item.value, value });
      }
      return { state: { changes }, hasChanges: changes.length > 0 };
    },
    restore({ changes }) {
      if (!Array.isArray(changes)) throw new Error('Invalid Configuration recovery');
      const drafts = new Map<string, string>();
      for (const change of changes) {
        const item = owner.items().find((setting) => setting.id === change?.id);
        if (
          !item ||
          drafts.has(item.id) ||
          !available(item) ||
          secret(item) ||
          item.valueType !== change.type ||
          item.value !== change.before ||
          typeof change.value !== 'string' ||
          (item.allowedValues?.length && !item.allowedValues.includes(change.value))
        )
          throw new Error('Configuration recovery setting changed');
        drafts.set(item.id, change.value);
      }
      if (drafts.size) owner.replace(drafts);
    },
  };
}

export function uiStorageSelectable(
  snapshot: UiStorageSnapshot | null,
  item: UiStorageConfiguration,
): boolean {
  return (
    !!snapshot &&
    snapshot.adapters.find((adapter) => adapter.id === item.adapterId)?.runtimeAvailable === true &&
    (item.status === 'ready' ||
      item.id === snapshot.runningConfigurationId ||
      item.id === snapshot.selectedConfigurationId)
  );
}

type StorageDraft = { selected: string; debugEnabled: boolean; debugDirectory: string };

/** The Page's unapplied choices are independent of its child wizard. */
export function uiStoragePageRecovery(
  owner: AdministrationOwner & {
    snapshot(): UiStorageSnapshot | null;
    draft(): StorageDraft;
    replace(draft: StorageDraft): void;
  },
): UiPageRecoveryContent {
  const baseline = (snapshot: UiStorageSnapshot): StorageDraft => ({
    selected: snapshot.selectedConfigurationId,
    debugEnabled: snapshot.debugging.apiStorageContextEnabled,
    debugDirectory: snapshot.debugging.outputDirectory,
  });
  const keys = ['selected', 'debugEnabled', 'debugDirectory'] as const;
  return {
    path: '/system-settings',
    read() {
      const blocked = unavailable(owner);
      if (blocked) return blocked;
      const snapshot = owner.snapshot();
      if (!snapshot) return { status: 'blocked', reason: 'not-ready' };
      const original = baseline(snapshot),
        draft = owner.draft();
      const changes = keys
        .filter((key) => original[key] !== draft[key])
        .map((key) => ({ key, before: original[key], value: draft[key] }));
      if (changes.length && owner.readOnly())
        return { status: 'blocked', reason: 'incomplete-state' };
      return { state: { changes }, hasChanges: changes.length > 0 };
    },
    restore({ changes }) {
      const snapshot = owner.snapshot();
      if (!snapshot || !Array.isArray(changes) || (changes.length && owner.readOnly()))
        throw new Error('Invalid Storage Page recovery');
      const draft = baseline(snapshot);
      const seen = new Set<string>();
      for (const change of changes) {
        const key = keys.find((key) => key === change?.key);
        if (
          !key ||
          seen.has(key) ||
          draft[key] !== change.before ||
          typeof draft[key] !== typeof change.value
        )
          throw new Error('Storage Page recovery baseline changed');
        if (
          key === 'selected' &&
          !snapshot.configurations.some(
            (item) => item.id === change.value && uiStorageSelectable(snapshot, item),
          )
        )
          throw new Error('Storage Page selection unavailable');
        seen.add(key);
        Object.assign(draft, { [key]: change.value });
      }
      if (seen.size) owner.replace(draft);
    },
  };
}
