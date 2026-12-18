/** Subsystem-owned canonical Entity/Value Object declarations. */
import { sysBOEmailAddressesMetadata } from '../../bo/manatos/contacts/bo-email-addresses.js';
import { sysBOEmailAddressesUIMetadata } from '../../ui/manatos/contacts/ui-email-addresses.js';
import { sysBOTelephoneNumbersMetadata } from '../../bo/manatos/contacts/bo-telephone-numbers.js';
import { sysBOTelephoneNumbersUIMetadata } from '../../ui/manatos/contacts/ui-telephone-numbers.js';
import { sysBOAddressesMetadata } from '../../bo/manatos/contacts/bo-addresses.js';
import { sysBOAddressesUIMetadata } from '../../ui/manatos/contacts/ui-addresses.js';

export const CONTACTS_OBJECTS = [
  {
    kind: 'entity' as const,
    metadata: sysBOEmailAddressesMetadata,
    uiMetadata: sysBOEmailAddressesUIMetadata,
  },
  {
    kind: 'entity' as const,
    metadata: sysBOTelephoneNumbersMetadata,
    uiMetadata: sysBOTelephoneNumbersUIMetadata,
  },
  {
    kind: 'entity' as const,
    metadata: sysBOAddressesMetadata,
    uiMetadata: sysBOAddressesUIMetadata,
  },
] as const;
