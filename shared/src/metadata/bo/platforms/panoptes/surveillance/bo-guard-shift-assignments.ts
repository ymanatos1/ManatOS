import type { SysBOEntity } from '../../../../../domain/entities.js';
import type { SysBOMetadata } from '../../../types.js';
import { commonSysBOFields } from '../../../common.js';

/** Panoptes business record; generic runtime/API/storage interpret this metadata. */
export const sysBOGuardShiftAssignmentsMetadata: SysBOMetadata<SysBOEntity> = {
  key: 'sys-guard-shift-assignments',
  name: 'sysGuardShiftAssignments',
  subsystem: 'surveillance',
  label: '@EN.platforms.panoptes.guardShiftAssignments.label.GuardShiftAssignment',
  pluralLabel: '@EN.platforms.panoptes.guardShiftAssignments.pluralLabel.GuardShiftAssignments',
  primaryField: 'name',
  relationships: {
    guard: {
      fields: ['guardId'],
      references: { objectKey: 'sys-guards', fields: ['id'] },
      cardinality: 'many-to-one',
      policies: { delete: { action: 'restrict', confirmation: 'inherit' } },
    },
    post: {
      fields: ['postId'],
      references: { objectKey: 'sys-posts', fields: ['id'] },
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
    guardId: {
      key: 'guardId',
      label: '@EN.platforms.panoptes.guardShiftAssignments.label.Guard',
      type: 'reference',
      order: 20,
      required: true,
    },
    postId: {
      key: 'postId',
      label: '@EN.platforms.panoptes.guardShiftAssignments.label.Post',
      type: 'reference',
      order: 30,
      required: true,
    },
    schedulerCompanyId: {
      key: 'schedulerCompanyId',
      label: '@EN.platforms.panoptes.guardShiftAssignments.label.SchedulerCompany',
      type: 'reference',
      order: 40,
      required: true,
    },
    startsAt: {
      key: 'startsAt',
      label: '@EN.platforms.panoptes.guardShiftAssignments.label.StartsAt',
      type: 'datetime',
      order: 50,
      required: true,
    },
    endsAt: {
      key: 'endsAt',
      label: '@EN.platforms.panoptes.guardShiftAssignments.label.EndsAt',
      type: 'datetime',
      order: 60,
      required: true,
    },
    recurrenceRule: {
      key: 'recurrenceRule',
      label: '@EN.platforms.panoptes.guardShiftAssignments.label.RecurrenceRule',
      type: 'string',
      order: 70,
      nullable: true,
      maxLength: 500,
    },
    status: {
      key: 'status',
      label: '@EN.platforms.panoptes.guardShiftAssignments.label.Status',
      type: 'enum',
      order: 80,
      required: true,
      createDefaultValue: 'Planned',
      enum: 'GuardShiftAssignmentStatus',
    },
    description: {
      key: 'description',
      label: '@EN.platforms.panoptes.guardShiftAssignments.label.Description',
      type: 'string',
      order: 90,
      nullable: true,
      maxLength: 2000,
    },
  },
};
