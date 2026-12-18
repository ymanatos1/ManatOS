/** Subsystem-owned canonical Entity/Value Object declarations. */
import { sysBOConfigurationsMetadata } from '../../bo/manatos/configuration/bo-configurations.js';

export const CONFIGURATION_OBJECTS = [
  { kind: 'entity' as const, metadata: sysBOConfigurationsMetadata },
] as const;
