/**
 * Round 5 disposable fixture. Copied into an isolated subsystem declaration;
 * this Entity is never registered in production.
 */
import type { SysBOMetadata } from '../../../bo/types.js';
import { commonSysBOFields } from '../../../bo/common.js';
import type { SysBOUIMetadata } from '../../../ui/types.js';
import {
  relatedCollectionSource,
  standardAddAction,
  standardEntryActions,
  systemFieldOverrides,
  tab,
} from '../../../ui/common.js';

export interface ProofItem {
  id: string;
  name: string;
  enabled: boolean;
  details?: string | null;
  applicationId?: string | null;
  parentId?: string | null;
}

export const round5ProofMetadata: SysBOMetadata<ProofItem> = {
  key: 'sys-round5-proof-items',
  name: 'sysRound5ProofItems',
  subsystem: 'applications',
  label: 'Round 5 proof item',
  pluralLabel: 'Round 5 proof items',
  primaryField: 'name',
  fieldDefinition: {
    ...commonSysBOFields,
    details: {
      key: 'details',
      label: 'Details',
      type: 'string',
      order: 20,
      nullable: true,
    },
    applicationId: {
      key: 'applicationId',
      label: 'Application',
      type: 'reference',
      order: 30,
      nullable: true,
    },
    parentId: {
      key: 'parentId',
      label: 'Parent',
      type: 'reference',
      order: 40,
      nullable: true,
    },
  },
  relationships: {
    application: {
      fields: ['applicationId'],
      references: { objectKey: 'sys-applications', fields: ['id'] },
      cardinality: 'many-to-one',
      policies: { delete: { action: 'restrict' } },
    },
    parent: {
      fields: ['parentId'],
      references: { objectKey: 'sys-round5-proof-items', fields: ['id'] },
      cardinality: 'many-to-one',
      policies: { delete: { action: 'restrict' } },
    },
  },
};

export const round5ProofUIMetadata: SysBOUIMetadata = {
  key: round5ProofMetadata.key,
  defaultUIView: 'main',
  uiViews: {
    main: { viewType: 'full', label: 'Standard' },
    quickView: {
      viewType: 'quick',
      label: 'Quick view',
      record: {
        readOnly: true,
        tabs: [
          tab('general', 'General', 10, {
            layout: 'details',
            content: [
              { kind: 'field', field: 'name' },
              { kind: 'field', field: 'details' },
            ],
          }),
        ],
      },
    },
  },
  list: {
    common: {
      visibleFields: ['name', 'details', 'applicationId', 'parentId', 'enabled'],
      filterFields: ['name', 'details'],
      sortableFields: ['name', 'enabled'],
      addAction: standardAddAction(),
    },
    views: {
      main: { label: 'Standard' },
      compact: { label: 'Compact', visibleFields: ['name', 'enabled'] },
    },
  },
  record: {
    tabs: [
      tab('general', 'General', 10, {
        icon: 'info-circle',
        layout: 'form',
        content: [
          { kind: 'field', field: 'name' },
          { kind: 'field', field: 'details' },
          { kind: 'field', field: 'applicationId' },
          { kind: 'field', field: 'parentId' },
          { kind: 'field', field: 'enabled' },
        ],
      }),
      tab('children', 'Children', 20, {
        layout: 'summary',
        content: [{ kind: 'collection', collection: 'children' }],
      }),
    ],
    fieldOverrides: systemFieldOverrides,
    entryActions: standardEntryActions,
    relatedCollections: {
      children: {
        label: 'Children',
        entityKey: round5ProofMetadata.key,
        source: {
          ...relatedCollectionSource(round5ProofMetadata, 'parent'),
          sort: 'name',
          direction: 'asc',
        },
      },
    },
  },
};
