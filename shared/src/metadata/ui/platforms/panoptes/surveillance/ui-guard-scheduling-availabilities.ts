import type { SysBOUIMetadata } from '../../../types.js';
import { availabilityTab } from '../../../manatos/availability/ui-availabilities.js';
import {
  generalTab,
  standardAddAction,
  standardEntryActions,
  standardQuickViewAction,
  systemFieldOverrides,
  systemTab,
} from '../../../common.js';

/** Standard metadata-driven List, Entry, Quick View and inverse relationships. */
export const sysBOGuardSchedulingAvailabilitiesUIMetadata: SysBOUIMetadata = {
  key: 'sys-guard-scheduling-availabilities',
  superFilters: ['status'],
  defaultUIView: 'main',
  uiViews: {
    main: { viewType: 'full', label: '@EN.manatos.auth.extAuthProviders.label.Standard' },
    quickView: {
      viewType: 'quick',
      label: '@EN.common.label.QuickView',
      record: {
        readOnly: true,
        tabs: [
          generalTab([
            { kind: 'field', field: 'name' },
            { kind: 'field', field: 'guardId' },
            { kind: 'field', field: 'schedulerCompanyId' },
            { kind: 'field', field: 'status' },
            { kind: 'field', field: 'enabled' },
          ]),
        ],
      },
    },
  },
  list: {
    common: {
      visibleFields: ['name', 'guardId', 'schedulerCompanyId', 'status', 'enabled'],
      filterFields: ['name'],
      sortableFields: ['name', 'guardId', 'schedulerCompanyId', 'status'],
      addAction: standardAddAction(),
      rowActions: { quickView: standardQuickViewAction('sys-guard-scheduling-availabilities') },
    },
    views: { main: { label: '@EN.manatos.auth.extAuthProviders.label.Standard' } },
  },
  record: {
    fieldOverrides: { ...systemFieldOverrides },
    tabs: [
      generalTab([
        { kind: 'field', field: 'name', span: 8 },
        { kind: 'field', field: 'enabled', span: 4 },
        { kind: 'field', field: 'guardId' },
        { kind: 'field', field: 'schedulerCompanyId' },
        { kind: 'field', field: 'validFrom' },
        { kind: 'field', field: 'validUntil' },
        { kind: 'field', field: 'status' },
        { kind: 'field', field: 'description', span: 12 },
      ]),
      availabilityTab(),
      systemTab(),
    ],
    entryActions: standardEntryActions,
  },
};
