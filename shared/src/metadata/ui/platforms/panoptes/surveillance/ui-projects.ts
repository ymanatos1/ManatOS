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
import { sysBOProjectLocationsMetadata } from '../../../../bo/platforms/panoptes/surveillance/bo-project-locations.js';
import { sysBOPostsMetadata } from '../../../../bo/platforms/panoptes/surveillance/bo-posts.js';

/** Standard metadata-driven List, Entry, Quick View and inverse relationships. */
export const sysBOProjectsUIMetadata: SysBOUIMetadata = {
  key: 'sys-projects',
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
            { kind: 'field', field: 'contractorCompanyId' },
            { kind: 'field', field: 'customerCompanyId' },
            { kind: 'field', field: 'assignedToCompanyId' },
            { kind: 'field', field: 'enabled' },
          ]),
        ],
      },
    },
  },
  list: {
    common: {
      visibleFields: [
        'name',
        'customerCompanyId',
        'contractorCompanyId',
        'assignedToCompanyId',
        'enabled',
      ],
      filterFields: [
        'name',
        'description',
        'customerCompanyId',
        'contractorCompanyId',
        'assignedToCompanyId',
      ],
      sortableFields: ['name', 'customerCompanyId', 'contractorCompanyId', 'assignedToCompanyId'],
      addAction: standardAddAction(),
      rowActions: { quickView: standardQuickViewAction('sys-projects') },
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
        { kind: 'field', field: 'instructions', span: 12 },
        { kind: 'field', field: 'customerCompanyId' },
        { kind: 'field', field: 'contractorCompanyId' },
        { kind: 'field', field: 'assignedToCompanyId', span: 6 },
        { kind: 'break' },
        { kind: 'field', field: 'validFrom' },
        { kind: 'field', field: 'validUntil' },
      ]),
      tab(
        'locations',
        '@EN.platforms.panoptes.projectLocations.pluralLabel.ProjectLocations',
        100,
        {
          icon: 'list',
          layout: 'summary',
          visible: { expression: "mode !== 'create'" },
          content: [{ kind: 'collection', collection: 'locations' }],
        },
      ),
      tab('posts', '@EN.platforms.panoptes.posts.pluralLabel.Posts', 110, {
        icon: 'list',
        layout: 'summary',
        visible: { expression: "mode !== 'create'" },
        content: [{ kind: 'collection', collection: 'posts' }],
      }),
      panoptesOrganizationTab(),
      systemTab(),
    ],
    entryActions: standardEntryActions,
    relatedCollections: {
      locations: {
        label: '@EN.platforms.panoptes.projectLocations.pluralLabel.ProjectLocations',
        icon: 'geo-alt-fill',
        entityKey: 'sys-project-locations',
        source: {
          ...relatedCollectionSource(sysBOProjectLocationsMetadata, 'project'),
          sort: 'name',
          direction: 'asc',
        },
        layout: 'table-list',
        rowHref: '/bo/sys-project-locations/{id}',
        fields: { name: {}, city: {} },
      },
      posts: {
        label: '@EN.platforms.panoptes.posts.pluralLabel.Posts',
        icon: 'pin-map-fill',
        entityKey: 'sys-posts',
        source: {
          ...relatedCollectionSource(sysBOPostsMetadata, 'project'),
          sort: 'name',
          direction: 'asc',
        },
        layout: 'table-list',
        rowHref: '/bo/sys-posts/{id}',
        fields: { name: {}, locationId: {} },
      },
    },
  },
};
