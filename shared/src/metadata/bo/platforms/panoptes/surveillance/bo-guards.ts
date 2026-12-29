import type { SysBOGuard } from '../../../../../domain/entities.js';
import type { SysBOMetadata } from '../../../types.js';
import { commonSysBOFields } from '../../../common.js';
import {
  availabilityOwnerField,
  availabilityOwnerRelationship,
} from '../../../manatos/availability/bo-availabilities.js';

/** Panoptes business record; generic runtime/API/storage interpret this metadata. */
export const sysBOGuardsMetadata: SysBOMetadata<SysBOGuard> = {
  key: 'sys-guards',
  name: 'sysGuards',
  subsystem: 'surveillance',
  label: '@EN.platforms.panoptes.guards.label.Guard',
  pluralLabel: '@EN.platforms.panoptes.guards.pluralLabel.Guards',
  primaryField: 'name',
  relationships: {
    availability: availabilityOwnerRelationship,
    principal: {
      fields: ['principalId'],
      references: { objectKey: 'sys-principals', fields: ['id'] },
      cardinality: 'many-to-one',
      selection: {
        filterExpression: "principalType === 'Person'",
      },
      policies: { delete: { action: 'restrict', confirmation: 'inherit' } },
    },
    employer: {
      fields: ['employerCompanyId'],
      references: { objectKey: 'sys-principals', fields: ['id'] },
      cardinality: 'many-to-one',
      selection: {
        filterExpression: "principalType === 'Company'",
      },
      policies: { delete: { action: 'restrict', confirmation: 'inherit' } },
    },
  },
  fieldDefinition: {
    ...commonSysBOFields,
    availabilityId: availabilityOwnerField,
    principalId: {
      key: 'principalId',
      label: '@EN.platforms.panoptes.guards.label.Principal',
      type: 'reference',
      order: 20,
      nullable: true,
    },
    employerCompanyId: {
      key: 'employerCompanyId',
      label: '@EN.platforms.panoptes.guards.label.EmployerCompany',
      type: 'reference',
      order: 30,
      required: true,
    },
    personnelCode: {
      key: 'personnelCode',
      label: '@EN.platforms.panoptes.guards.label.PersonnelCode',
      type: 'string',
      order: 40,
      nullable: true,
      maxLength: 80,
    },
    description: {
      key: 'description',
      label: '@EN.platforms.panoptes.guards.label.Description',
      type: 'string',
      order: 50,
      nullable: true,
      maxLength: 2000,
    },
  },
};
