import { expect, it } from 'vitest';
import { SysBOUserRole, type SysBOFavoredList } from '@manatos/shared/modern';
import { preparePanoptesFavoredListAudience } from '../src/auth/platforms/panoptes-favored-list-audience.js';

function fixture() {
  const parent = { id: 'parent', principalType: 'Company', parentId: null };
  const group = { id: 'group', principalType: 'Group', parentId: parent.id };
  const child = { id: 'child', principalType: 'Company', parentId: parent.id };
  const person = { id: 'person', principalType: 'Person', parentId: child.id, userId: 'owner' };
  const principals = new Map<string, Record<string, unknown>>(
    [parent, group, child, person].map((record) => [record.id, record]),
  );
  const projects = new Map<string, Record<string, unknown>>([
    [
      'project',
      { id: 'project', name: 'Project', platformId: 'panoptes', contractorCompanyId: parent.id },
    ],
  ]);
  const row = { id: 'bookmark', platformId: 'panoptes', visibility: 'Project' } as SysBOFavoredList;
  const audience = (canRead: boolean) =>
    preparePanoptesFavoredListAudience(
      { userId: 'owner', userName: 'Owner', role: SysBOUserRole.User },
      {
        committedAuthorizationRows: (key) => (key === 'sys-principals' ? principals : projects),
        extensionRecord: () => ({ companyId: parent.id, projectId: 'project' }),
      },
      () => () => canRead,
    );
  return { audience, child, group, parent, principals, projects, row };
}

it('lets descendants discover a project bookmark and requires project read access to disclose or apply it', () => {
  const { audience, projects, row } = fixture();
  const denied = audience(false);
  expect(denied.readRules.some((rule) => rule.allows(row))).toBe(true);
  expect(denied.projectDetails(row)).toBeUndefined();
  expect(denied.canApply(row, false)).toBe(false);
  const allowed = audience(true);
  expect(allowed.projectDetails(row)).toEqual({ id: 'project', name: 'Project' });
  expect(allowed.canApply(row, false)).toBe(true);
  projects.clear();
  expect(audience(true).canApply(row, true)).toBe(false);
});

it('rejects invalid company ancestry and never applies a bookmark for a missing audience company', () => {
  const { audience, child, group, parent, principals, row } = fixture();
  const bookmark = { ...row, visibility: 'Company' } as const;
  expect(audience(true).canApply(bookmark, false)).toBe(true);
  principals.set(child.id, { ...child, parentId: group.id });
  expect(audience(true).canApply(bookmark, false)).toBe(false);
  principals.delete(parent.id);
  expect(audience(true).canApply(bookmark, true)).toBe(false);
});
