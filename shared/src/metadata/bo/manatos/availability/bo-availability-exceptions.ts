import type { SysBOAvailabilityException } from '../../../../domain/entities.js';
import { commonSysBOFields } from '../../common.js';
import type { SysBOMetadata } from '../../types.js';

export const sysBOAvailabilityExceptionsMetadata: SysBOMetadata<SysBOAvailabilityException> = {
  key: 'sys-availability-exceptions',
  name: 'sysAvailabilityExceptions',
  subsystem: 'availability',
  exposure: 'internal',
  label: '@EN.manatos.availability.label.Exception',
  pluralLabel: '@EN.manatos.availability.label.Exceptions',
  primaryField: 'name',
  relationships: {
    availability: {
      fields: ['availabilityId'],
      references: { objectKey: 'sys-availabilities', fields: ['id'] },
      cardinality: 'many-to-one',
      policies: {
        delete: { action: 'cascade', confirmation: 'silent' },
        // All exception mutations belong to the admitted owning Entry Save.
        collectionWrite: { kind: 'children', authority: 'owner', remove: 'delete' },
      },
    },
  },
  fieldDefinition: {
    ...commonSysBOFields,
    // Stable technical identity; the user never has to name a private row.
    name: {
      ...commonSysBOFields.name!,
      readOnly: true,
      applicationManaged: true,
      calculation: { expression: 'id', persisted: true },
    },
    enabled: { ...commonSysBOFields.enabled!, readOnly: true, applicationManaged: true },
    availabilityId: {
      key: 'availabilityId',
      label: '@EN.manatos.availability.label.Availability',
      type: 'reference',
      order: 20,
      required: true,
      nullable: false,
      readOnly: true,
      applicationManaged: true,
      sensitive: true,
    },
    validFrom: {
      key: 'validFrom',
      label: '@EN.manatos.availability.label.ValidFrom',
      type: 'datetime',
      order: 30,
      required: true,
    },
    validUntil: {
      key: 'validUntil',
      label: '@EN.manatos.availability.label.ValidUntil',
      type: 'datetime',
      order: 40,
      required: true,
    },
    available: {
      key: 'available',
      label: '@EN.manatos.availability.label.Available',
      type: 'boolean',
      order: 50,
      required: true,
      createDefaultValue: false,
    },
    description: {
      key: 'description',
      label: '@CM.Description',
      type: 'string',
      order: 60,
      nullable: true,
      createDefaultValue: null,
      maxLength: 2000,
    },
  },
};
