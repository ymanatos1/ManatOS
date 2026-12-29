/** Subsystem-owned canonical Entity/Value Object declarations. */
import { sysBOConfigurationsMetadata } from '../../bo/manatos/configuration/bo-configurations.js';

export const CONFIGURATION_OBJECTS = [
  { kind: 'entity', metadata: sysBOConfigurationsMetadata, apiResource: 'dedicated' },
] as const;
