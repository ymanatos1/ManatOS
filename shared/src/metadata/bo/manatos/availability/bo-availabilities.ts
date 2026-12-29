import type { SysBOAvailability } from '../../../../domain/entities.js';
import { commonSysBOFields } from '../../common.js';
import type {
  ManatOSRelationshipMetadata,
  SysBOFieldMetadata,
  SysBOMetadata,
} from '../../types.js';

/** Canonical forward binding for consumers of the optional Availability subsystem.
 * The owning Entity remains effective when Availability is deselected. Its
 * physical FK is retained, and the generic owned-record resolver determines
 * whether the private resource can be accessed in the selected runtime.
 */
export const availabilityOwnerRelationship: ManatOSRelationshipMetadata = {
  fields: ['availabilityId'],
  references: { objectKey: 'sys-availabilities', fields: ['id'] },
  cardinality: 'one-to-one',
  policies: {
    delete: { action: 'restrict', confirmation: 'inherit' },
    ownedRecord: true,
  },
};

/** An uninitialized owner has no schedule. Only owning Entry Save may change
 * the association; ordinary Field projections must not expose its identity.
 */
export const availabilityOwnerField: SysBOFieldMetadata = {
  key: 'availabilityId',
  label: '@EN.manatos.availability.label.Availability',
  type: 'reference',
  order: 80,
  nullable: true,
  unique: true,
  readOnly: true,
  applicationManaged: true,
  sensitive: true,
  createDefaultValue: null,
};

/** Private owned schedule; ordinary List and Entry routes are deliberately absent. */
export const sysBOAvailabilitiesMetadata: SysBOMetadata<SysBOAvailability> = {
  key: 'sys-availabilities',
  name: 'sysAvailabilities',
  subsystem: 'availability',
  exposure: 'internal',
  label: '@EN.manatos.availability.label.Availability',
  pluralLabel: '@EN.manatos.availability.label.Availabilities',
  primaryField: 'name',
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
    weekdays: {
      key: 'weekdays',
      label: '@EN.manatos.availability.label.Weekdays',
      type: 'weekdays',
      order: 20,
      required: true,
      createDefaultValue: 'YYYYYYY',
    },
    startTime: {
      key: 'startTime',
      label: '@EN.manatos.availability.label.StartTime',
      type: 'time',
      order: 30,
      required: true,
      createDefaultValue: 0,
    },
    endTime: {
      key: 'endTime',
      label: '@EN.manatos.availability.label.EndTime',
      type: 'time',
      order: 40,
      required: true,
      allowEndOfDay: true,
      createDefaultValue: 1440,
    },
    validFrom: {
      key: 'validFrom',
      label: '@EN.manatos.availability.label.ValidFrom',
      type: 'date',
      order: 50,
      nullable: true,
      createDefaultValue: null,
    },
    validUntil: {
      key: 'validUntil',
      label: '@EN.manatos.availability.label.ValidUntil',
      type: 'date',
      order: 60,
      nullable: true,
      createDefaultValue: null,
    },
  },
};
