import type { SysBOProject } from '../../../../../domain/entities.js';
import type { SysBOMetadata } from '../../../types.js';
import { commonSysBOFields } from '../../../common.js';

/** Panoptes business record; generic runtime/API/storage interpret this metadata. */
export const sysBOProjectsMetadata: SysBOMetadata<SysBOProject> = {
  key: 'sys-projects',
  name: 'sysProjects',
  subsystem: 'surveillance',
  label: '@EN.platforms.panoptes.projects.label.Project',
  pluralLabel: '@EN.platforms.panoptes.projects.pluralLabel.Projects',
  primaryField: 'name',
  relationships: {
    contractor: {
      fields: ['contractorCompanyId'],
      references: { objectKey: 'sys-principals', fields: ['id'] },
      cardinality: 'many-to-one',
      selection: {
        filterExpression: "principalType === 'Company'",
      },
      policies: { delete: { action: 'restrict', confirmation: 'inherit' } },
    },
    customer: {
      fields: ['customerCompanyId'],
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
    contractorCompanyId: {
      key: 'contractorCompanyId',
      label: '@EN.platforms.panoptes.projects.label.ContractorCompany',
      type: 'reference',
      order: 20,
      required: true,
    },
    customerCompanyId: {
      key: 'customerCompanyId',
      label: '@EN.platforms.panoptes.projects.label.CustomerCompany',
      type: 'reference',
      order: 30,
      nullable: true,
    },
    validFrom: {
      key: 'validFrom',
      label: '@EN.platforms.panoptes.projects.label.ValidFrom',
      type: 'date',
      order: 40,
      nullable: true,
    },
    validUntil: {
      key: 'validUntil',
      label: '@EN.platforms.panoptes.projects.label.ValidUntil',
      type: 'date',
      order: 50,
      nullable: true,
    },
    description: {
      key: 'description',
      label: '@EN.platforms.panoptes.projects.label.Description',
      type: 'string',
      order: 60,
      nullable: true,
      maxLength: 2000,
    },
  },
};
