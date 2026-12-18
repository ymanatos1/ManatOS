/** Subsystem-owned canonical Entity/Value Object declarations. */
import { sysBOApplicationsMetadata } from '../../../bo/platforms/protocrm/applications/bo-applications.js';
import { sysBOApplicationsUIMetadata } from '../../../ui/platforms/protocrm/applications/ui-applications.js';

export const APPLICATIONS_OBJECTS = [
  {
    kind: 'entity' as const,
    metadata: sysBOApplicationsMetadata,
    uiMetadata: sysBOApplicationsUIMetadata,
  },
] as const;
