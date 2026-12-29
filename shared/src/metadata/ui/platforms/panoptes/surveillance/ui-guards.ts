import type { SysBOUIMetadata } from '../../../types.js';
import { availabilityTab } from '../../../manatos/availability/ui-availabilities.js';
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
import { sysBOGuardSchedulingAvailabilitiesMetadata } from '../../../../bo/platforms/panoptes/surveillance/bo-guard-scheduling-availabilities.js';
import { sysBOGuardShiftAssignmentsMetadata } from '../../../../bo/platforms/panoptes/surveillance/bo-guard-shift-assignments.js';

/** Standard metadata-driven List, Entry, Quick View and inverse relationships. */
export const sysBOGuardsUIMetadata: SysBOUIMetadata = {
  key: 'sys-guards',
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
            { kind: 'field', field: 'principalId' },
            { kind: 'field', field: 'employerCompanyId' },
            { kind: 'field', field: 'enabled' },
          ]),
        ],
      },
    },
  },
  list: {
    common: {
      visibleFields: ['name', 'principalId', 'employerCompanyId', 'enabled'],
      filterFields: ['name', 'description', 'personnelCode', 'employerCompanyId'],
      sortableFields: ['name', 'principalId', 'employerCompanyId'],
      addAction: standardAddAction(),
      rowActions: { quickView: standardQuickViewAction('sys-guards') },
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
        { kind: 'field', field: 'personnelCode', span: 6 },
        { kind: 'break' },
        { kind: 'field', field: 'employerCompanyId' },
        { kind: 'field', field: 'principalId' },
      ]),
      availabilityTab(),
      tab(
        'availabilities',
        '@EN.platforms.panoptes.guardSchedulingAvailabilities.pluralLabel.GuardSchedulingAvailabilities',
        100,
        {
          icon: 'list',
          layout: 'summary',
          visible: { expression: "mode !== 'create'" },
          content: [{ kind: 'collection', collection: 'availabilities' }],
        },
      ),
      tab(
        'assignments',
        '@EN.platforms.panoptes.guardShiftAssignments.pluralLabel.GuardShiftAssignments',
        110,
        {
          icon: 'list',
          layout: 'summary',
          visible: { expression: "mode !== 'create'" },
          content: [{ kind: 'collection', collection: 'assignments' }],
        },
      ),
      systemTab(),
    ],
    entryActions: standardEntryActions,
    relatedCollections: {
      availabilities: {
        label:
          '@EN.platforms.panoptes.guardSchedulingAvailabilities.pluralLabel.GuardSchedulingAvailabilities',
        icon: 'shield-check',
        entityKey: 'sys-guard-scheduling-availabilities',
        source: {
          ...relatedCollectionSource(sysBOGuardSchedulingAvailabilitiesMetadata, 'guard'),
          sort: 'name',
          direction: 'asc',
        },
        layout: 'table-list',
        rowHref: '/bo/sys-guard-scheduling-availabilities/{id}',
        fields: { name: {}, schedulerCompanyId: {} },
      },
      assignments: {
        label: '@EN.platforms.panoptes.guardShiftAssignments.pluralLabel.GuardShiftAssignments',
        icon: 'calendar-week',
        entityKey: 'sys-guard-shift-assignments',
        source: {
          ...relatedCollectionSource(sysBOGuardShiftAssignmentsMetadata, 'guard'),
          sort: 'name',
          direction: 'asc',
        },
        layout: 'table-list',
        rowHref: '/bo/sys-guard-shift-assignments/{id}',
        fields: { name: {}, postId: {} },
      },
    },
  },
};
