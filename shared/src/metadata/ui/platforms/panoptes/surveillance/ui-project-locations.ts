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
import { sysBOPostsMetadata } from '../../../../bo/platforms/panoptes/surveillance/bo-posts.js';

/** Standard metadata-driven List, Entry, Quick View and inverse relationships. */
export const sysBOProjectLocationsUIMetadata: SysBOUIMetadata = {
  key: 'sys-project-locations',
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
            { kind: 'field', field: 'city' },
            { kind: 'field', field: 'enabled' },
          ]),
        ],
      },
    },
  },
  list: {
    common: {
      visibleFields: ['name', 'projectId', 'city', 'enabled'],
      filterFields: ['name', 'description', 'projectId', 'city'],
      sortableFields: ['name', 'projectId', 'city'],
      addAction: standardAddAction(),
      rowActions: { quickView: standardQuickViewAction('sys-project-locations') },
    },
    views: { main: { label: '@EN.manatos.auth.extAuthProviders.label.Standard' } },
  },
  record: {
    fieldOverrides: { ...systemFieldOverrides },
    tabs: [
      generalTab([
        { kind: 'field', field: 'name', span: 8 },
        { kind: 'field', field: 'enabled', span: 4 },
        { kind: 'field', field: 'projectId', span: 6 },
        { kind: 'break' },
        { kind: 'field', field: 'description', span: 12 },
      ]),
      tab('address', '@EN.manatos.contacts.addresses.label.Address', 20, {
        icon: 'geo-alt',
        layout: 'form',
        content: [
          { kind: 'field', field: 'addressLine', span: 12 },
          { kind: 'field', field: 'city' },
          { kind: 'field', field: 'postalCode' },
          { kind: 'field', field: 'country' },
          { kind: 'field', field: 'timeZone' },
        ],
      }),
      tab('posts', '@EN.platforms.panoptes.posts.pluralLabel.Posts', 100, {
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
      posts: {
        label: '@EN.platforms.panoptes.posts.pluralLabel.Posts',
        icon: 'pin-map-fill',
        entityKey: 'sys-posts',
        source: {
          ...relatedCollectionSource(sysBOPostsMetadata, 'location'),
          sort: 'name',
          direction: 'asc',
        },
        layout: 'table-list',
        rowHref: '/bo/sys-posts/{id}',
        fields: { name: {}, projectId: {} },
      },
    },
  },
};
