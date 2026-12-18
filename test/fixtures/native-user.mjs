import { createRuntimeUserPermissions, objectSubsystemOwner } from '@manatos/shared/modern';

/** Construct canonical session permissions for tests that exercise native consumers. */
export function userWithGrants(user, grants) {
  const capabilities = Object.fromEntries(
    Object.entries(user.permissions.platforms)
      .filter(([id]) => id !== 'common')
      .map(([id, scope]) => [id, scope.capabilities]),
  );
  for (const [key, rights] of Object.entries(grants)) {
    const owner = objectSubsystemOwner(key);
    if (owner?.kind === 'platform' && Object.values(rights).some((value) => value === true)) {
      capabilities[owner.platformId] = { ...capabilities[owner.platformId], platformAccess: true };
    }
  }
  return {
    ...user,
    permissions: createRuntimeUserPermissions(user.permissions.userRole, capabilities, grants),
  };
}
