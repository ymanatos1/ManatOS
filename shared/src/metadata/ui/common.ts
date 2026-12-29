import { sysBOLicensesMetadata } from '../bo/manatos/licensing/bo-licenses.js';
import type { ManatOSObjectMetadata } from '../bo/types.js';
import type { SysBOUIRecordTabMetadata, SysBOUITabContentMetadata } from './types.js';
/**
 * Framework-neutral SysBO UI metadata registry used by the metadata-driven
 * administration renderer.
 *
 * This registry is the authoritative presentation contract for generic SysBO
 * administration pages. Concrete renderers consume these semantic declarations;
 * EJS partial names, Bootstrap classes and browser-only details do not belong here.
 *
 * Specialized workflows are expressed through reusable component keys/options/
 * bindings rather than entity-specific branches in the generic page renderer.
 */
type TabOptions = Partial<
  Pick<
    SysBOUIRecordTabMetadata,
    | 'icon'
    | 'layout'
    | 'representation'
    | 'visible'
    | 'component'
    | 'content'
    | 'readOnly'
    | 'navigationTrack'
  >
>;

/** Flatten canonical field/collection dependencies declared by ordered tab content. */
export const tabContentKeys = (
  content: readonly import('./types.js').SysBOUITabContentMetadata[] | undefined,
): string[] =>
  (content ?? []).flatMap((item) => {
    if (item.kind === 'field') return [item.field, ...(item.relatedFields ?? [])];
    if (item.kind === 'collection') return [item.collection];
    if (item.kind === 'column' || item.kind === 'inline') return tabContentKeys(item.content);
    if (item.kind === 'component') {
      return Object.entries(item.component.options ?? {}).flatMap(([key, value]) =>
        key.endsWith('Field') && typeof value === 'string' ? [value] : [],
      );
    }
    return [];
  });

/**
 * Declare one metadata-driven tab. Ordered `content` is the sole declaration of
 * tab membership/order.
 */
export const tab = (
  id: string,
  label: string,
  order: number,
  options: TabOptions = {},
): SysBOUIRecordTabMetadata => ({
  id,
  label,
  order,
  navigationTrack: { statePath: 'activeTabId' },
  ...options,
});

/**
 * Developer-only debugging surface contributed to effective entry UI metadata.
 *
 * The canonical business/entity metadata stays free of development tooling.
 * When developer mode is active the UI composition layer appends this ordinary
 * metadata tab. From that point onward renderers/navigation treat Debugging like
 * any other metadata-declared tab; no template may synthesize a parallel tab.
 */
export const debuggingTab = (): SysBOUIRecordTabMetadata =>
  tab('debugging', '@CM.Debugging', Number.MAX_SAFE_INTEGER, {
    icon: 'bug',
    layout: 'debug-calculations',
    readOnly: true,
    component: {
      key: 'debugging-panel',
      readOnly: true,
      options: {
        sections: [
          {
            id: 'cli',
            label: '@EN.common.label.CLI' /* CLI */,
            navigationTrack: {
              statePath: 'activeInternalTabIds.debugging',
            },
          },
          {
            id: 'entity',
            label: '@EN.common.label.Entity' /* Entity */,
            navigationTrack: {
              statePath: 'activeInternalTabIds.debugging',
            },
          },
          {
            id: 'ui',
            label: '@EN.common.label.UI' /* UI */,
            navigationTrack: {
              statePath: 'activeInternalTabIds.debugging',
            },
          },
        ],
      },
    },
  });

/**
 * Build effective record tabs for the current runtime mode.
 *
 * This is augmentation, not business metadata mutation: developer-only UI is
 * injected only into the effective presentation contract consumed by the page
 * or popup. The returned array is safe for every metadata-driven entry host.
 */
export const effectiveRecordTabs = (
  tabs: readonly SysBOUIRecordTabMetadata[],
  developerMode: boolean,
): readonly SysBOUIRecordTabMetadata[] =>
  developerMode && !tabs.some((candidate) => candidate.id === 'debugging')
    ? [...tabs, debuggingTab()]
    : [...tabs];

export const generalTab = (content: readonly import('./types.js').SysBOUITabContentMetadata[]) =>
  tab('general', '@CM.AccountGeneral', 10, {
    icon: 'info-circle',
    layout: 'form',
    content,
  });

/** Compose two ordinary Time Fields horizontally without introducing another data value. */
export function timeRange(startField: string, endField: string): SysBOUITabContentMetadata {
  return {
    kind: 'inline',
    content: [
      { kind: 'field', field: startField, span: 6 },
      { kind: 'field', field: endField, span: 6 },
    ],
  };
}

/** Canonical UIS loaded-empty visibility rule for ordinary List View selectors.
 * As in Related Entries, Refresh remains in the header across all states.
 * The expression reads only the existing CTX List state and data.
 */
export const standardListRefreshViewVisible = {
  expression:
    '!(state.list.loadSucceeded === true && state.list.loading === false && ' +
    'state.list.error === null && state.list.total === 0 && data.list.length === 0)',
} as const;

/** Related/embedded List empty-result expression now controls only the View
 * selector. The same header Refresh remains visible in all collection states.
 * The collection is the existing CTX-backed value, never a second state owner. */
export const standardRelatedListRefreshViewVisible = {
  expression: '!(complete === true && loading === false && !error && rows.length === 0)',
} as const;

export const standardAddAction = (label = '@CM.AddNew') =>
  ({
    visible: { expression: 'permissions.create === true' },
    enabled: true,
    label,
  }) as const;

/** Standard icon-only row action for opening an entity's declared read-only quickView. */
export const standardQuickViewAction = (entityKey: string) => ({
  kind: 'open-entry' as const,
  order: 10,
  visible: true,
  placement: 'start' as const,
  label: '@EN.common.label.QuickView' /* Quick view */,
  icon: 'eye',
  iconOnly: true,
  tone: 'secondary' as const,
  emphasis: 'outline' as const,
  title: '@EN.common.label.QuickView' /* Quick view */,
  href: '/bo/' + entityKey + '/{id}',
  mode: 'view' as const,
  uiView: 'quickView',
});

export const standardEntryActions = {
  delete: {
    kind: 'delete' as const,
    order: 20,
    visible: { expression: "mode !== 'create' && permissions.delete === true" },
    placement: 'footer-leading' as const,
    label: '@EN.common.label.DeleteEntry' /* Delete entry */,
    icon: 'trash',
    tone: 'danger' as const,
  },
  save: {
    kind: 'save' as const,
    order: 100,
    visible: {
      expression: "mode !== 'view' && (permissions.create === true || permissions.update === true)",
    },
    placement: 'footer-trailing' as const,
    label: '@EN.common.label.Save' /* Save */,
    icon: 'check-circle',
    tone: 'primary' as const,
  },
} as const;

export const systemTab = (): SysBOUIRecordTabMetadata =>
  tab('system', '@CM.SystemDetails', 900, {
    icon: 'clock-history',
    layout: 'summary',
    content: ['id', 'platformId', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy'].map(
      (field) => ({ kind: 'field' as const, field }),
    ),
  });

export const systemFieldOverrides = {
  id: { presentation: { mode: 'summary' as const, icon: 'fingerprint' as const } },
  platformId: {
    presentation: { mode: 'summary' as const, emptyText: '—', emptyTextKey: '@CM.AllPlatforms' },
  },
  createdAt: {
    presentation: { mode: 'summary' as const, format: 'datetime-elapsed' as const, emptyText: '—' },
  },
  createdBy: {
    // Actor/user names are presentation semantics, not entity-specific logic.
    // Every metadata-driven System details summary therefore gets the same
    // compact read-only name treatment through the shared summary renderer.
    presentation: {
      mode: 'summary' as const,
      format: 'name' as const,
      nameEntityKey: 'sys-users',
      icon: 'person-circle' as const,
      emptyText: '—',
    },
  },
  updatedAt: {
    presentation: { mode: 'summary' as const, format: 'datetime-elapsed' as const, emptyText: '—' },
  },
  updatedBy: {
    presentation: {
      mode: 'summary' as const,
      format: 'name' as const,
      nameEntityKey: 'sys-users',
      icon: 'person-circle' as const,
      emptyText: '—',
    },
  },
} as const;

/** Canonical inverse relationship source shared by every UI collection. */
export function relatedCollectionSource<T>(
  target: ManatOSObjectMetadata<T>,
  relationshipKey: string,
  pageSize = 100,
  kind: 'entity-query' | 'value-object-query' = 'entity-query',
) {
  const relationship = target.relationships?.[relationshipKey];
  if (
    !relationship ||
    !relationship.fields.length ||
    relationship.fields.length !== relationship.references.fields.length
  )
    throw new Error(`Invalid related relationship: ${target.key}.${relationshipKey}`);
  return {
    kind,
    // Full canonical binding is authoritative. The legacy field pair remains
    // available to EJS0's existing single-field collection loader.
    relationshipKey,
    filterField: relationship.fields[0]!,
    currentField: relationship.references.fields[0]!,
    pageSize,
  };
}

export const relatedLicensesCollection = (
  relationship: 'principal' | 'application' | 'principalId' | 'applicationId',
) => {
  const relationshipKey =
    relationship === 'principalId'
      ? 'principal'
      : relationship === 'applicationId'
        ? 'application'
        : relationship;
  return {
    label: '@EN.manatos.licensing.licenses.pluralLabel.Licenses' /* Licenses */,
    icon: 'key',
    rowIcon: 'key',
    entityKey: 'sys-licenses',
    source: {
      ...relatedCollectionSource(sysBOLicensesMetadata, relationshipKey),
      sort: 'name',
      direction: 'asc' as const,
    },
    relatedListView: 'default',
    relatedListViews: {
      default: {
        layout: 'table-list' as const,
        rowIcon: 'key',
        rowHref: '/bo/sys-licenses/{id}',
        emptyText: 'No related licenses.',
        fields: {
          name: {},
          ...(relationshipKey === 'principal'
            ? {
                applicationId: {
                  label: '@EN.manatos.licensing.licenses.label.Application' /* Application */,
                },
              }
            : {
                principalId: {
                  label: '@EN.manatos.licensing.licenses.label.Customer' /* Customer */,
                },
              }),
          licensedPlatformId: {},
          status: {},
          validUntil: {},
          enabled: {},
        },
      },
    },
  };
};
