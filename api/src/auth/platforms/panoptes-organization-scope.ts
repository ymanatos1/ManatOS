import { panoptesDelegatedParentTypes, SysBOPrincipalType } from '@manatos/shared/modern';
import type { InMemoryDataStore } from '../../storage/in-memory-data-store.js';
import { indexPrincipalOrganization, principalCompanyAncestry } from '../principal-organization.js';

export type PanoptesOrganizationStore = Pick<InMemoryDataStore, 'committedAuthorizationRows'> &
  Partial<Pick<InMemoryDataStore, 'committedExtensionRecord'>>;

export const PANOPTES_PRINCIPAL_EXTENSION = 'principals_panoptes';

export interface PanoptesOrganizationScope {
  readonly personId: string;
  readonly companyId: string;
  readonly companyName?: string;
  readonly companyRole?: string;
  readonly rootId: string;
  containsPrincipal(principalId: string): boolean;
  canReadPrincipal(principalId: string): boolean;
  containsUser(userId: string): boolean;
  hasUserLink(userId: string): boolean;
}

/** Resolve a fresh, operation-local scope from committed Principal relationships.
 * Membership is not permission: callers must separately authorize the operation.
 */
export function resolvePanoptesOrganizationScope(
  store: PanoptesOrganizationStore,
  userId: string,
): PanoptesOrganizationScope | null {
  const principals = store.committedAuthorizationRows('sys-principals');
  if (!principals || !userId) return null;

  const { links, children } = indexPrincipalOrganization(principals);

  const personId = links.get(userId);
  if (!personId) return null;

  // Panoptes organizational membership uses Company/Group containers. A
  // subsidiary Company may belong to another Company, not to a Group.
  const isContainer = (type: unknown) =>
    type === SysBOPrincipalType.Company || type === SysBOPrincipalType.Group;
  const validParent = (child: unknown, parent: unknown) =>
    panoptesDelegatedParentTypes(child).some((type) => type === parent);

  // Find the nearest Company, but validate the complete ancestry before granting
  // membership. Never trust the materialized rootId or an incomplete/cyclic chain.
  const ancestry = principalCompanyAncestry(principals, personId, validParent);
  if (!ancestry) return null;
  const { companyId, ancestors, rootId } = ancestry;

  // Compute descendants once, iteratively, so list checks are constant-time and
  // the resulting scope cannot change underneath an operation.
  const members = new Set([companyId]);
  const pending = [companyId];
  while (pending.length) {
    const parentId = pending.pop()!;
    const parent = principals.get(parentId)!;
    for (const childId of children.get(parentId) ?? []) {
      const child = principals.get(childId)!;
      if (members.has(childId) || !validParent(child.principalType, parent.principalType)) continue;
      members.add(childId);
      if (isContainer(child.principalType)) pending.push(childId);
    }
  }
  const companyName = principals.get(companyId)?.name;
  const companyRole = store.committedExtensionRecord?.(
    PANOPTES_PRINCIPAL_EXTENSION,
    companyId,
  )?.companyRole;
  return Object.freeze({
    personId,
    companyId,
    ...(typeof companyName === 'string' && companyName ? { companyName } : {}),
    ...(typeof companyRole === 'string' ? { companyRole } : {}),
    rootId,
    containsPrincipal: (principalId: string) => members.has(principalId),
    canReadPrincipal: (principalId: string) =>
      members.has(principalId) || ancestors.has(principalId),
    hasUserLink: (candidateId: string) => links.has(candidateId),
    containsUser: (candidateId: string) => {
      const principalId = links.get(candidateId);
      return principalId != null && members.has(principalId);
    },
  });
}
