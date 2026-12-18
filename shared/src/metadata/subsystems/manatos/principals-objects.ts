/** Subsystem-owned canonical Entity/Value Object declarations. */
import { sysBOPrincipalsMetadata } from '../../bo/manatos/principals/bo-principals.js';
import { sysBOPrincipalsUIMetadata } from '../../ui/manatos/principals/ui-principals.js';
import { sysBOPrincipalEmailAddressesMetadata } from '../../bo/manatos/principals/bo-principal-email-addresses.js';
import { sysBOPrincipalTelephoneNumbersMetadata } from '../../bo/manatos/principals/bo-principal-telephone-numbers.js';
import { sysBOPrincipalAddressesMetadata } from '../../bo/manatos/principals/bo-principal-addresses.js';

export const PRINCIPALS_OBJECTS = [
  {
    kind: 'entity' as const,
    metadata: sysBOPrincipalsMetadata,
    uiMetadata: sysBOPrincipalsUIMetadata,
  },
  { kind: 'entity' as const, metadata: sysBOPrincipalEmailAddressesMetadata },
  { kind: 'entity' as const, metadata: sysBOPrincipalTelephoneNumbersMetadata },
  { kind: 'entity' as const, metadata: sysBOPrincipalAddressesMetadata },
] as const;
