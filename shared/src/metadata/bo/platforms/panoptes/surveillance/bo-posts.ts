import type { SysBOPost } from '../../../../../domain/entities.js';
import type { SysBOMetadata } from '../../../types.js';
import { commonSysBOFields } from '../../../common.js';

/** Panoptes business record; generic runtime/API/storage interpret this metadata. */
export const sysBOPostsMetadata: SysBOMetadata<SysBOPost> = {
  key: 'sys-posts',
  name: 'sysPosts',
  subsystem: 'surveillance',
  label: '@EN.platforms.panoptes.posts.label.Post',
  pluralLabel: '@EN.platforms.panoptes.posts.pluralLabel.Posts',
  primaryField: 'name',
  relationships: {
    project: {
      fields: ['projectId'],
      references: { objectKey: 'sys-projects', fields: ['id'] },
      cardinality: 'many-to-one',
      policies: { delete: { action: 'restrict', confirmation: 'inherit' } },
    },
    location: {
      fields: ['locationId'],
      references: { objectKey: 'sys-project-locations', fields: ['id'] },
      cardinality: 'many-to-one',
      policies: { delete: { action: 'restrict', confirmation: 'inherit' } },
    },
  },
  fieldDefinition: {
    ...commonSysBOFields,
    projectId: {
      key: 'projectId',
      label: '@EN.platforms.panoptes.posts.label.Project',
      type: 'reference',
      order: 20,
      required: true,
      readOnly: true,
      calculation: {
        expression: 'locationId?->projectId',
        persisted: true,
      },
    },
    locationId: {
      key: 'locationId',
      label: '@EN.platforms.panoptes.posts.label.Location',
      type: 'reference',
      order: 30,
      required: true,
    },
    minimumGuards: {
      key: 'minimumGuards',
      label: '@EN.platforms.panoptes.posts.label.MinimumGuards',
      type: 'number',
      order: 40,
      required: true,
      createDefaultValue: 1,
    },
    maximumGuards: {
      key: 'maximumGuards',
      label: '@EN.platforms.panoptes.posts.label.MaximumGuards',
      type: 'number',
      order: 50,
      nullable: true,
    },
    coverageStartTime: {
      key: 'coverageStartTime',
      label: '@EN.platforms.panoptes.posts.label.CoverageStartTime',
      type: 'string',
      order: 60,
      nullable: true,
      maxLength: 5,
    },
    coverageEndTime: {
      key: 'coverageEndTime',
      label: '@EN.platforms.panoptes.posts.label.CoverageEndTime',
      type: 'string',
      order: 70,
      nullable: true,
      maxLength: 5,
    },
    validFrom: {
      key: 'validFrom',
      label: '@EN.platforms.panoptes.posts.label.ValidFrom',
      type: 'date',
      order: 80,
      nullable: true,
    },
    validUntil: {
      key: 'validUntil',
      label: '@EN.platforms.panoptes.posts.label.ValidUntil',
      type: 'date',
      order: 90,
      nullable: true,
    },
    description: {
      key: 'description',
      label: '@EN.platforms.panoptes.posts.label.Description',
      type: 'string',
      order: 100,
      nullable: true,
      maxLength: 2000,
    },

    // Calculated/derived fields
    requiredGuards: {
      key: 'requiredGuards',
      label: '@EN.platforms.panoptes.posts.label.RequiredGuards',
      type: 'string',
      order: 55,
      readOnly: true,
      persistent: false,
      calculation: {
        expression:
          "maximumGuards == null ? minimumGuards + '+' : minimumGuards + ' - ' + maximumGuards",
        scope: 'record',
      },
    },
  },
};
