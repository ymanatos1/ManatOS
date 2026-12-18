import type { SysBOEntity } from '../../../../../domain/entities.js';
import type { SysBOMetadata } from '../../../types.js';
import { commonSysBOFields } from '../../../common.js';

/** Panoptes business record; generic runtime/API/storage interpret this metadata. */
export const sysBOProjectLocationsMetadata: SysBOMetadata<SysBOEntity> = {
  key: 'sys-project-locations',
  name: 'sysProjectLocations',
  subsystem: 'surveillance',
  label: '@EN.platforms.panoptes.projectLocations.label.ProjectLocation',
  pluralLabel: '@EN.platforms.panoptes.projectLocations.pluralLabel.ProjectLocations',
  primaryField: 'name',
  relationships: {
    project: {
      fields: ['projectId'],
      references: { objectKey: 'sys-projects', fields: ['id'] },
      cardinality: 'many-to-one',
      policies: { delete: { action: 'restrict', confirmation: 'inherit' } },
    },
  },
  fieldDefinition: {
    ...commonSysBOFields,
    projectId: {
      key: 'projectId',
      label: '@EN.platforms.panoptes.projectLocations.label.Project',
      type: 'reference',
      order: 20,
      required: true,
    },
    addressLine: {
      key: 'addressLine',
      label: '@EN.platforms.panoptes.projectLocations.label.Address',
      type: 'string',
      order: 30,
      nullable: true,
      maxLength: 250,
    },
    city: {
      key: 'city',
      label: '@EN.platforms.panoptes.projectLocations.label.City',
      type: 'string',
      order: 40,
      nullable: true,
      maxLength: 120,
    },
    postalCode: {
      key: 'postalCode',
      label: '@EN.platforms.panoptes.projectLocations.label.PostalCode',
      type: 'string',
      order: 50,
      nullable: true,
      maxLength: 30,
    },
    country: {
      key: 'country',
      label: '@EN.platforms.panoptes.projectLocations.label.Country',
      type: 'string',
      order: 60,
      nullable: true,
      maxLength: 100,
    },
    timeZone: {
      key: 'timeZone',
      label: '@EN.platforms.panoptes.projectLocations.label.TimeZone',
      type: 'string',
      order: 70,
      nullable: true,
      maxLength: 80,
    },
    description: {
      key: 'description',
      label: '@EN.platforms.panoptes.projectLocations.label.Description',
      type: 'string',
      order: 80,
      nullable: true,
      maxLength: 2000,
    },
  },
};
