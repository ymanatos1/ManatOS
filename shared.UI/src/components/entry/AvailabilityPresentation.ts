import {
  allSysBOMetadata,
  allSysBOUIMetadata,
  resolveMetadataText,
  resolveOwnedRecordBinding,
  type MetadataLanguage,
  type SysBOMetadata,
  type SysBOEntity,
} from '@manatos/shared/modern';
import type { UiRuntimeCatalogue } from '../../runtime/ctx2-ui-root.js';
import {
  uiEntryResolveLayout,
  uiEntryFieldPresentation,
  type UiEntryFieldPresentation,
  type UiEntryLayoutItem,
} from './EntryMetadata.js';
import type { UiEntryFieldsState } from './EntryEditState.js';
import { confirmEntryAction } from './EntryActionConfirmation.js';
import type { UiSurfaceManager } from '../../runtime/surface/uiSurfaceManager.js';
import type { UiOwnedRecordResource } from './OwnedRecordEditor.js';

type ComponentItem = Extract<UiEntryLayoutItem, { kind: 'component' }>;

/** The schedule is a canonical owned record, not another Entry or a composite
 * scalar Field. Scope identity comes from the owner's relationship declaration.
 * Never infer a writable relationship from a returned record ID or entity key. */
export function resolveAvailabilityLayout(
  item: ComponentItem,
  ownerEntityKey: string,
  runtime?: UiRuntimeCatalogue,
  language: MetadataLanguage = 'EN',
) {
  const relationship = item.component.options?.['relationship'];
  if (
    item.component.key !== 'availability' ||
    typeof relationship !== 'string' ||
    !/^[A-Za-z][A-Za-z0-9]*$/.test(relationship)
  )
    return null;
  const metadataFor = (key: string) =>
    (runtime
      ? runtime.entityMetadata(key)
      : allSysBOMetadata[
          key as keyof typeof allSysBOMetadata
        ]) as SysBOMetadata<SysBOEntity> | null;
  const binding = resolveOwnedRecordBinding(ownerEntityKey, relationship, metadataFor);
  if (!binding || binding.target.key !== 'sys-availabilities') return null;
  const ui = runtime
    ? runtime.entityUIMetadata(binding.target.key)
    : allSysBOUIMetadata[binding.target.key];
  const record = ui?.record;
  const tab = record?.tabs?.find((tab) => tab.id === 'general');
  if (!tab) return null;
  const layout = uiEntryResolveLayout(
    tab.content,
    binding.target,
    {
      path: binding.target.key + '.record.tabs.general',
      collections: record?.relatedCollections,
      language,
    },
    item.layoutId + '-owned-',
  );
  // This deliberately small embedded editor renders ordinary scalar Fields
  // and a generic editable collection. Other Entry layout kinds are not an
  // implicit permission to open a private standalone Entry.
  if (
    layout.some(
      (child) =>
        child.kind !== 'field' &&
        !(child.kind === 'component' && child.component.key === 'collection-editor'),
    )
  )
    throw new Error('Unsupported availability layout item.');
  return { relationship, binding, layout };
}

export interface UiAvailabilityPresentation {
  readonly relationship: string;
  /** null means the projection was not admitted, not "Unavailable". */
  readonly present: boolean | null;
  readonly canToggle: boolean;
  readonly removalPending: boolean;
  readonly fields: readonly { readonly span: number; readonly field: UiEntryFieldPresentation }[];
  readonly collections: readonly ComponentItem[];
  readonly labels: {
    readonly available: string;
    readonly unavailable: string;
    readonly inaccessible: string;
    readonly removal: string;
  };
}

export function uiAvailabilityPresentation(
  item: ComponentItem,
  ownerEntityKey: string,
  resource: UiOwnedRecordResource | undefined,
  fields: UiEntryFieldsState,
  canToggle: boolean,
  language: MetadataLanguage,
  runtime?: UiRuntimeCatalogue,
): UiAvailabilityPresentation | null {
  const scope = resolveAvailabilityLayout(item, ownerEntityKey, runtime, language);
  if (!scope) return null;
  const ready = resource?.status === 'ready' && resource.entityKey === scope.binding.target.key;
  const current = ready ? resource.current : null;
  const label = (name: string) =>
    resolveMetadataText('@EN.manatos.availability.label.' + name, language);
  return {
    relationship: scope.relationship,
    present: ready ? current !== null : null,
    canToggle: ready && canToggle,
    removalPending: ready && !!resource.original && current === null,
    fields: current
      ? scope.layout.flatMap((child) => {
          if (child.kind !== 'field') return [];
          const state = fields[child.field];
          if (!state?.visible) return [];
          const field = uiEntryFieldPresentation(
            scope.binding.target.key,
            child.field,
            current[child.field],
            language,
            child.label,
            undefined,
            undefined,
            { ...state, editable: canToggle && state.editable },
            undefined,
            undefined,
            undefined,
            runtime,
            false,
          );
          return field ? [{ span: child.span, field: { ...field, layoutId: child.layoutId } }] : [];
        })
      : [],
    collections: current
      ? scope.layout.filter((child): child is ComponentItem => child.kind === 'component')
      : [],
    labels: {
      available: label('Available'),
      unavailable: label('Unavailable'),
      inaccessible: label('ScheduleInaccessible'),
      removal: label('ScheduleRemoval'),
    },
  };
}

/** This is a staged aggregate removal, not a standalone database Delete. */
export function confirmAvailabilityRemoval(
  surfaces: Pick<UiSurfaceManager, 'open'>,
): Promise<boolean> {
  const label = (name: string) => ({
    EN: resolveMetadataText('@EN.manatos.availability.label.' + name, 'EN'),
    EL: resolveMetadataText('@EN.manatos.availability.label.' + name, 'EL'),
  });
  return confirmEntryAction(surfaces, label('Unavailable'), label('ConfirmScheduleRemoval'));
}
