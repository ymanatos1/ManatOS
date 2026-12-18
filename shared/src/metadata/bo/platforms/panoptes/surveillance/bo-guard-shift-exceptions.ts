import type { SysBOEntity } from '../../../../../domain/entities.js';
import type { SysBOMetadata } from '../../../types.js';
import { commonSysBOFields } from '../../../common.js';

/** Panoptes business record; generic runtime/API/storage interpret this metadata. */
export const sysBOGuardShiftExceptionsMetadata: SysBOMetadata<SysBOEntity> = {
  key: 'sys-guard-shift-exceptions',
  name: 'sysGuardShiftExceptions',
  subsystem: 'surveillance',
  label: '@EN.platforms.panoptes.guardShiftExceptions.label.GuardShiftException',
  pluralLabel: '@EN.platforms.panoptes.guardShiftExceptions.pluralLabel.GuardShiftExceptions',
  primaryField: 'name',
  relationships: {
    assignment: {
      fields: ['assignmentId'],
      references: { objectKey: 'sys-guard-shift-assignments', fields: ['id'] },
      cardinality: 'many-to-one',
      policies: { delete: { action: 'restrict', confirmation: 'inherit' } },
    },
    replacementGuard: {
      fields: ['replacementGuardId'],
      references: { objectKey: 'sys-guards', fields: ['id'] },
      cardinality: 'many-to-one',
      policies: { delete: { action: 'restrict', confirmation: 'inherit' } },
    },
  },
  fieldDefinition: {
    ...commonSysBOFields,
    assignmentId: {
      key: 'assignmentId',
      label: '@EN.platforms.panoptes.guardShiftExceptions.label.Assignment',
      type: 'reference',
      order: 20,
      required: true,
    },
    occurrenceAt: {
      key: 'occurrenceAt',
      label: '@EN.platforms.panoptes.guardShiftExceptions.label.OccurrenceAt',
      type: 'datetime',
      order: 30,
      required: true,
    },
    exceptionType: {
      key: 'exceptionType',
      label: '@EN.platforms.panoptes.guardShiftExceptions.label.ExceptionType',
      type: 'enum',
      order: 40,
      required: true,
      enum: 'GuardShiftExceptionType',
    },
    replacementGuardId: {
      key: 'replacementGuardId',
      label: '@EN.platforms.panoptes.guardShiftExceptions.label.ReplacementGuard',
      type: 'reference',
      order: 50,
      nullable: true,
    },
    revisedStartsAt: {
      key: 'revisedStartsAt',
      label: '@EN.platforms.panoptes.guardShiftExceptions.label.RevisedStartsAt',
      type: 'datetime',
      order: 60,
      nullable: true,
    },
    revisedEndsAt: {
      key: 'revisedEndsAt',
      label: '@EN.platforms.panoptes.guardShiftExceptions.label.RevisedEndsAt',
      type: 'datetime',
      order: 70,
      nullable: true,
    },
    reason: {
      key: 'reason',
      label: '@EN.platforms.panoptes.guardShiftExceptions.label.Reason',
      type: 'string',
      order: 80,
      nullable: true,
      maxLength: 2000,
    },
  },
};
