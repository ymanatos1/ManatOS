import { SysBOPrincipalType } from '@manatos/shared/modern';

type PrincipalRows = ReadonlyMap<string, Readonly<Record<string, unknown>>>;

export function indexPrincipalOrganization(principals: PrincipalRows) {
  const links = new Map<string, string | null>();
  const children = new Map<string, string[]>();
  for (const [id, principal] of principals) {
    const userId = principal.userId;
    if (typeof userId === 'string' && userId)
      links.set(
        userId,
        links.has(userId) ||
          !id ||
          principal.id !== id ||
          principal.principalType !== SysBOPrincipalType.Person
          ? null
          : id,
      );
    const parentId = principal.parentId;
    if (!id || principal.id !== id || typeof parentId !== 'string' || !parentId) continue;
    const siblings = children.get(parentId);
    if (siblings) siblings.push(id);
    else children.set(parentId, [id]);
  }
  return { links, children };
}

export function principalCompanyAncestry(
  principals: PrincipalRows,
  personId: string,
  parentAllowed: (childType: unknown, parentType: unknown) => boolean,
) {
  let companyId: string | null = null;
  let id = personId;
  const ancestors = new Set<string>();
  for (;;) {
    const principal = principals.get(id);
    if (!principal || principal.id !== id || ancestors.has(id)) return null;
    ancestors.add(id);
    if (!companyId && principal.principalType === SysBOPrincipalType.Company) companyId = id;
    const parentId = principal.parentId;
    if (parentId == null || parentId === '') break;
    if (typeof parentId !== 'string') return null;
    const parent = principals.get(parentId);
    if (!parent || !parentAllowed(principal.principalType, parent.principalType)) return null;
    id = parentId;
  }
  return companyId ? { companyId, ancestors, rootId: id } : null;
}
