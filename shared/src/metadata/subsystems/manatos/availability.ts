import { sysBOAvailabilitiesMetadata } from '../../bo/manatos/availability/bo-availabilities.js';
import { sysBOAvailabilityExceptionsMetadata } from '../../bo/manatos/availability/bo-availability-exceptions.js';
import { sysBOAvailabilitiesUIMetadata } from '../../ui/manatos/availability/ui-availabilities.js';
import { sysBOAvailabilityExceptionsUIMetadata } from '../../ui/manatos/availability/ui-availability-exceptions.js';
import type { ManatOSSubsystemMetadata } from '../types.js';

export const AVAILABILITY_SUBSYSTEM = {
  key: 'availability',
  name: 'availability',
  label: '@SS.manatos.availability.label.Availability',
  description: '@SS.manatos.availability.description.ReusableAvailability',
  owner: { kind: 'manatos' },
  modernOnly: true,
} as const satisfies ManatOSSubsystemMetadata;

/** Internal BOs include scoped presentation metadata, not standalone resource routes. */
export const AVAILABILITY_OBJECTS = [
  {
    kind: 'entity',
    metadata: sysBOAvailabilitiesMetadata,
    uiMetadata: sysBOAvailabilitiesUIMetadata,
    apiResource: 'dedicated',
  },
  {
    kind: 'entity',
    metadata: sysBOAvailabilityExceptionsMetadata,
    uiMetadata: sysBOAvailabilityExceptionsUIMetadata,
    apiResource: 'dedicated',
  },
] as const;
