import { panoptesOrganizationTab } from './organization.js';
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
import { sysBOGuardShiftAssignmentsMetadata } from '../../../../bo/platforms/panoptes/surveillance/bo-guard-shift-assignments.js';

/** Standard metadata-driven List, Entry, Quick View and inverse relationships. */
export const sysBOPostsUIMetadata: SysBOUIMetadata = {
  key: 'sys-posts',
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
            { kind: 'field', field: 'projectId' },
            { kind: 'field', field: 'locationId' },
            { kind: 'field', field: 'minimumGuards' },
            { kind: 'field', field: 'enabled' },
          ]),
        ],
      },
    },
  },
  list: {
    common: {
      visibleFields: ['name', 'projectId', 'locationId', 'requiredGuards', 'enabled'],
      filterFields: ['name', 'description', 'projectId', 'locationId'],
      sortableFields: ['name', 'projectId', 'locationId'],
      addAction: standardAddAction(),
      rowActions: { quickView: standardQuickViewAction('sys-posts') },
    },
    views: { main: { label: '@EN.manatos.auth.extAuthProviders.label.Standard' } },
  },
  record: {
    fieldOverrides: { ...systemFieldOverrides },
    tabs: [
      generalTab([
        { kind: 'field', field: 'name', span: 8 },
        { kind: 'field', field: 'enabled', span: 4 },
        { kind: 'field', field: 'description', span: 12 },
        { kind: 'field', field: 'projectId' },
        { kind: 'field', field: 'locationId' },
        { kind: 'field', field: 'minimumGuards' },
        { kind: 'field', field: 'maximumGuards' },
        { kind: 'field', field: 'coverageStartTime' },
        { kind: 'field', field: 'coverageEndTime' },
        { kind: 'field', field: 'validFrom' },
        { kind: 'field', field: 'validUntil' },
      ]),
      tab(
        'assignments',
        '@EN.platforms.panoptes.guardShiftAssignments.pluralLabel.GuardShiftAssignments',
        100,
        {
          icon: 'list',
          layout: 'summary',
          visible: { expression: "mode !== 'create'" },
          content: [{ kind: 'collection', collection: 'assignments' }],
        },
      ),
      panoptesOrganizationTab(),
      systemTab(),
    ],
    entryActions: standardEntryActions,
    relatedCollections: {
      assignments: {
        label: '@EN.platforms.panoptes.guardShiftAssignments.pluralLabel.GuardShiftAssignments',
        icon: 'calendar-week',
        entityKey: 'sys-guard-shift-assignments',
        source: {
          ...relatedCollectionSource(sysBOGuardShiftAssignmentsMetadata, 'post'),
          sort: 'name',
          direction: 'asc',
        },
        layout: 'table-list',
        rowHref: '/bo/sys-guard-shift-assignments/{id}',
        fields: { name: {}, guardId: {} },
      },
    },
  },
};
