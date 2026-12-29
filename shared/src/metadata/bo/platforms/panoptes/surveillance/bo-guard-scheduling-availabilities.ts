import type { SysBOEntity } from '../../../../../domain/entities.js';
import type { SysBOMetadata } from '../../../types.js';
import { commonSysBOFields } from '../../../common.js';
import {
  availabilityOwnerField,
  availabilityOwnerRelationship,
} from '../../../manatos/availability/bo-availabilities.js';

/** Panoptes business record; generic runtime/API/storage interpret this metadata. */
export const sysBOGuardSchedulingAvailabilitiesMetadata: SysBOMetadata<SysBOEntity> = {
  key: 'sys-guard-scheduling-availabilities',
  name: 'sysGuardSchedulingAvailabilities',
  subsystem: 'surveillance',
  label: '@EN.platforms.panoptes.guardSchedulingAvailabilities.label.GuardSchedulingAvailability',
  pluralLabel:
    '@EN.platforms.panoptes.guardSchedulingAvailabilities.pluralLabel.GuardSchedulingAvailabilities',
  primaryField: 'name',
  relationships: {
    availability: availabilityOwnerRelationship,
    guard: {
      fields: ['guardId'],
      references: { objectKey: 'sys-guards', fields: ['id'] },
      cardinality: 'many-to-one',
      policies: { delete: { action: 'restrict', confirmation: 'inherit' } },
    },
    scheduler: {
      fields: ['schedulerCompanyId'],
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
    guardId: {
      key: 'guardId',
      label: '@EN.platforms.panoptes.guardSchedulingAvailabilities.label.Guard',
      type: 'reference',
      order: 20,
      required: true,
    },
    schedulerCompanyId: {
      key: 'schedulerCompanyId',
      label: '@EN.platforms.panoptes.guardSchedulingAvailabilities.label.SchedulerCompany',
      type: 'reference',
      order: 30,
      required: true,
    },
    validFrom: {
      key: 'validFrom',
      label: '@EN.platforms.panoptes.guardSchedulingAvailabilities.label.ValidFrom',
      type: 'datetime',
      order: 40,
      required: true,
    },
    validUntil: {
      key: 'validUntil',
      label: '@EN.platforms.panoptes.guardSchedulingAvailabilities.label.ValidUntil',
      type: 'datetime',
      order: 50,
      nullable: true,
    },
    status: {
      key: 'status',
      label: '@EN.platforms.panoptes.guardSchedulingAvailabilities.label.Status',
      type: 'enum',
      order: 60,
      required: true,
      createDefaultValue: 'Granted',
      enum: 'GuardSchedulingGrantStatus',
    },
    description: {
      key: 'description',
      label: '@EN.platforms.panoptes.guardSchedulingAvailabilities.label.Description',
      type: 'string',
      order: 70,
      nullable: true,
      maxLength: 2000,
    },
  },
};
