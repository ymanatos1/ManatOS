/** Subsystem-owned canonical Entity/Value Object declarations. */
import { sysBOUsersMetadata } from '../../bo/manatos/auth/bo-users.js';
import { sysBOUsersUIMetadata } from '../../ui/manatos/auth/ui-users.js';
import { sysBOExtAuthProvidersMetadata } from '../../bo/manatos/auth/bo-ext-auth-providers.js';
import { sysBOExtAuthProvidersUIMetadata } from '../../ui/manatos/auth/ui-ext-auth-providers.js';
import { sysBOExternalIdentityMetadata } from '../../bo/manatos/auth/bo-external-identities.js';
import { sysBOExternalIdentitiesUIMetadata } from '../../ui/manatos/auth/ui-external-identities.js';
import { sysBOUserInvitationMetadata } from '../../bo/manatos/auth/bo-user-invitations.js';
import {
  sysBOUserPlatformPermissionMetadata,
  sysBOUserEntityPermissionMetadata,
} from '../../bo/manatos/auth/bo-user-platform-permissions.js';

export const AUTH_OBJECTS = [
  { kind: 'entity' as const, metadata: sysBOUsersMetadata, uiMetadata: sysBOUsersUIMetadata },
  {
    kind: 'entity' as const,
    metadata: sysBOExtAuthProvidersMetadata,
    uiMetadata: sysBOExtAuthProvidersUIMetadata,
  },
  {
    kind: 'value-object' as const,
    metadata: sysBOExternalIdentityMetadata,
    uiMetadata: sysBOExternalIdentitiesUIMetadata,
  },
  { kind: 'value-object' as const, metadata: sysBOUserInvitationMetadata },
  { kind: 'value-object' as const, metadata: sysBOUserPlatformPermissionMetadata },
  { kind: 'value-object' as const, metadata: sysBOUserEntityPermissionMetadata },
] as const;
