import {
  createRuntimeUserContext,
  createRuntimeUserPermissions,
  type ManatOSRuntimeUserContext,
  type RuntimeUserIdentity,
} from '@manatos/shared/modern';

import type { ManatosApiClient } from '../api/api-client.js';

export interface UiAuthorizationContextProjection {
  platformId: string;
  /** UI-host feature switches, not API permission grants. */
  clientFeatures?: Readonly<Record<string, boolean>>;
  user: RuntimeUserIdentity;
  platformCapabilities: Readonly<Record<string, unknown>>;
  entities: Readonly<Record<string, Readonly<Record<string, boolean>>>>;
}

export class UiAuthorizationClient {
  constructor(private readonly api: ManatosApiClient) {}

  async load(platformId: string): Promise<UiAuthorizationContextProjection> {
    const response = await this.api.get<UiAuthorizationContextProjection>(
      `/api/v1/authorization/context/${encodeURIComponent(platformId)}/$capabilities`,
    );

    return response.data;
  }
}

export function runtimeUserFromAuthorization(
  projection: UiAuthorizationContextProjection,
): ManatOSRuntimeUserContext {
  return createRuntimeUserContext(
    projection.user,
    createRuntimeUserPermissions(
      projection.user.role,
      { [projection.platformId]: projection.platformCapabilities },
      projection.entities,
    ),
  );
}

/** Identity is retained while authoritative platform grants are pending. */
export function runtimeUserWithoutPlatform(
  identity: RuntimeUserIdentity,
  pendingPlatformId: string | null = null,
): ManatOSRuntimeUserContext {
  return createRuntimeUserContext(
    identity,
    createRuntimeUserPermissions(
      identity.role,
      pendingPlatformId ? { [pendingPlatformId]: { platformAccess: false } } : {},
    ),
  );
}

/** Absolute host expiration in milliseconds, representable by the native Date projection. */
export function isUiSessionExpiration(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= 8_640_000_000_000_000
  );
}
