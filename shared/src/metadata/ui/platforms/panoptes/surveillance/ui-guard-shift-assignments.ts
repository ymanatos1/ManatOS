import type { SysBOUIMetadata } from '../../../types.js';
import {
  generalTab,
  relatedCollectionSource,
  standardAddAction,
  standardEntryActions,
  standardQuickViewAction,
  systemFieldOverrides,
  systemTab,
  tab,
} from '../../../common.js';
import { sysBOGuardShiftExceptionsMetadata } from '../../../../bo/platforms/panoptes/surveillance/bo-guard-shift-exceptions.js';

/** Standard metadata-driven List, Entry, Quick View and inverse relationships. */
export const sysBOGuardShiftAssignmentsUIMetadata: SysBOUIMetadata = {
  key: 'sys-guard-shift-assignments',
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
            { kind: 'field', field: 'postId' },
            { kind: 'field', field: 'startsAt' },
            { kind: 'field', field: 'enabled' },
          ]),
        ],
      },
    },
  },
  list: {
    common: {
      visibleFields: ['name', 'guardId', 'postId', 'startsAt', 'status', 'enabled'],
      filterFields: ['name'],
      sortableFields: ['name', 'guardId', 'postId', 'startsAt', 'status'],
      addAction: standardAddAction(),
      rowActions: { quickView: standardQuickViewAction('sys-guard-shift-assignments') },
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
        { kind: 'field', field: 'postId' },
        { kind: 'field', field: 'schedulerCompanyId' },
        { kind: 'field', field: 'startsAt' },
        { kind: 'field', field: 'endsAt' },
        { kind: 'field', field: 'recurrenceRule', span: 12 },
        { kind: 'field', field: 'status' },
        { kind: 'field', field: 'description', span: 12 },
      ]),
      tab(
        'exceptions',
        '@EN.platforms.panoptes.guardShiftExceptions.pluralLabel.GuardShiftExceptions',
        100,
        {
          icon: 'list',
          layout: 'summary',
          visible: { expression: "mode !== 'create'" },
          content: [{ kind: 'collection', collection: 'exceptions' }],
        },
      ),
      systemTab(),
    ],
    entryActions: standardEntryActions,
    relatedCollections: {
      exceptions: {
        label: '@EN.platforms.panoptes.guardShiftExceptions.pluralLabel.GuardShiftExceptions',
        icon: 'exclamation-circle',
        entityKey: 'sys-guard-shift-exceptions',
        source: {
          ...relatedCollectionSource(sysBOGuardShiftExceptionsMetadata, 'assignment'),
          sort: 'name',
          direction: 'asc',
        },
        layout: 'table-list',
        rowHref: '/bo/sys-guard-shift-exceptions/{id}',
        fields: { name: {}, exceptionType: {} },
      },
    },
  },
};
