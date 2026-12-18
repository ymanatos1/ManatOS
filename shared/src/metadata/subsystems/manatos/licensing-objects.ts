/** Subsystem-owned canonical Entity/Value Object declarations. */
import { sysBOLicensesMetadata } from '../../bo/manatos/licensing/bo-licenses.js';
import { sysBOLicensesUIMetadata } from '../../ui/manatos/licensing/ui-licenses.js';

export const LICENSING_OBJECTS = [
  { kind: 'entity' as const, metadata: sysBOLicensesMetadata, uiMetadata: sysBOLicensesUIMetadata },
] as const;
