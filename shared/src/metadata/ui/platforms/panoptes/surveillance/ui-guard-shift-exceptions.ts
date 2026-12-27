import type { SysBOUIMetadata } from '../../../types.js';
import {
  generalTab,
  standardAddAction,
  standardEntryActions,
  standardQuickViewAction,
  systemFieldOverrides,
  systemTab,
} from '../../../common.js';

/** Standard metadata-driven List, Entry, Quick View and inverse relationships. */
export const sysBOGuardShiftExceptionsUIMetadata: SysBOUIMetadata = {
  key: 'sys-guard-shift-exceptions',
  superFilters: ['exceptionType'],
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
            { kind: 'field', field: 'assignmentId' },
            { kind: 'field', field: 'occurrenceAt' },
            { kind: 'field', field: 'exceptionType' },
            { kind: 'field', field: 'enabled' },
          ]),
        ],
      },
    },
  },
  list: {
    common: {
      visibleFields: ['name', 'assignmentId', 'occurrenceAt', 'exceptionType', 'enabled'],
      filterFields: ['name'],
      sortableFields: ['name', 'assignmentId', 'occurrenceAt', 'exceptionType'],
      addAction: standardAddAction(),
      rowActions: { quickView: standardQuickViewAction('sys-guard-shift-exceptions') },
    },
    views: { main: { label: '@EN.manatos.auth.extAuthProviders.label.Standard' } },
  },
  record: {
    fieldOverrides: { ...systemFieldOverrides },
    tabs: [
      generalTab([
        { kind: 'field', field: 'name', span: 8 },
        { kind: 'field', field: 'enabled', span: 4 },
        { kind: 'field', field: 'assignmentId' },
        { kind: 'field', field: 'occurrenceAt' },
        { kind: 'field', field: 'exceptionType' },
        { kind: 'field', field: 'replacementGuardId' },
        { kind: 'field', field: 'revisedStartsAt' },
        { kind: 'field', field: 'revisedEndsAt' },
        { kind: 'field', field: 'reason' },
      ]),
      systemTab(),
    ],
    entryActions: standardEntryActions,
  },
};
