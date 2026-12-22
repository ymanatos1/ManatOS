import type { SysBOProject } from '../../../../../domain/entities.js';
import type { SysBOMetadata } from '../../../types.js';
import { commonSysBOFields } from '../../../common.js';
import { panoptesProjectCompanyRoles } from '../../../../../platforms/panoptes/identity-policy.js';
import type { ManatOSRelationshipSelectionMetadata } from '../../../types.js';

function companySelection(
  field: keyof typeof panoptesProjectCompanyRoles,
): ManatOSRelationshipSelectionMetadata {
  const role = panoptesProjectCompanyRoles[field];
  return {
    filterExpression: `principalType === 'Company' && companyRole === '${role}'`,
    createRelated: {
      fixedValues: {
        principalType: { value: 'Company' },
        companyRole: { value: role },
        ...(role === 'EndCustomer' ? { parentId: { value: null } } : {}),
      },
    },
  };
}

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
      selection: companySelection('contractorCompanyId'),
      policies: { delete: { action: 'restrict', confirmation: 'inherit' } },
    },
    customer: {
      fields: ['customerCompanyId'],
      references: { objectKey: 'sys-principals', fields: ['id'] },
      cardinality: 'many-to-one',
      selection: companySelection('customerCompanyId'),
      policies: { delete: { action: 'restrict', confirmation: 'inherit' } },
    },
    assignedTo: {
      fields: ['assignedToCompanyId'],
      references: { objectKey: 'sys-principals', fields: ['id'] },
      cardinality: 'many-to-one',
      selection: companySelection('assignedToCompanyId'),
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
    assignedToCompanyId: {
      key: 'assignedToCompanyId',
      label: '@EN.platforms.panoptes.projects.label.AssignedTo',
      type: 'reference',
      order: 35,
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
    instructions: {
      key: 'instructions',
      label: '@EN.platforms.panoptes.projects.label.Instructions',
      type: 'string',
      order: 70,
      nullable: true,
      maxLength: 2000,
    },
  },
};
