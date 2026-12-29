import {
  PANOPTES_FAVORED_LIST_STORAGE,
  PANOPTES_PLATFORM_ID,
  SysBOPrincipalType,
  panoptesDelegatedParentTypes,
  panoptesProjectCompanyRoles,
  type SysBOEntity,
  type SysBOFavoredList,
} from '@manatos/shared/modern';
import type { AuthorizationSubject } from '../authorization-service.js';
import type {
  FavoredListAudienceReadPredicate,
  FavoredListPlatformAudience,
} from '../favored-list-policy.js';
import type { InMemoryDataStore } from '../../storage/in-memory-data-store.js';
import { scopedRule } from '../authorization-rule-internal.js';
import { indexPrincipalOrganization, principalCompanyAncestry } from '../principal-organization.js';

const projectCompanyFields = Object.keys(panoptesProjectCompanyRoles);

export function preparePanoptesFavoredListAudience(
  subject: AuthorizationSubject,
  store: Pick<InMemoryDataStore, 'committedAuthorizationRows' | 'extensionRecord'>,
  readPredicate: FavoredListAudienceReadPredicate,
): FavoredListPlatformAudience {
  // Permission descriptions can compose the rule without materializing its record scope.
  type Rows = ReturnType<InMemoryDataStore['committedAuthorizationRows']>;
  let organization:
    { principals: Rows; membership: ReturnType<typeof principalCompanyAncestry> } | undefined;
  const organizationScope = () => {
    if (organization) return organization;
    const principals = store.committedAuthorizationRows('sys-principals');
    const personId = principals && indexPrincipalOrganization(principals).links.get(subject.userId);
    const membership =
      principals && personId
        ? principalCompanyAncestry(principals, personId, (child, parent) =>
            panoptesDelegatedParentTypes(child).some((type) => type === parent),
          )
        : null;
    return (organization = { principals, membership });
  };
  let projects: Rows | undefined;
  const projectRows = () =>
    projects === undefined
      ? (projects = store.committedAuthorizationRows('sys-projects'))
      : projects;
  const project = (id: unknown) => {
    const record = typeof id === 'string' ? projectRows()?.get(id) : undefined;
    return record && (record.platformId == null || record.platformId === PANOPTES_PLATFORM_ID)
      ? record
      : undefined;
  };
  let canReadProject: ReturnType<FavoredListAudienceReadPredicate> | undefined;
  const readableProject = (id: unknown) => {
    const record = project(id);
    return record &&
      (canReadProject ??= readPredicate('sys-projects'))(record as unknown as SysBOEntity)
      ? record
      : undefined;
  };
  const companyExists = (id: unknown): id is string =>
    typeof id === 'string' &&
    organizationScope().principals?.get(id)?.principalType === SysBOPrincipalType.Company;
  const inCompany = (id: unknown) => {
    return companyExists(id) && organizationScope().membership?.ancestors.has(id) === true;
  };
  const inProject = (record: Readonly<Record<string, unknown>>) =>
    projectCompanyFields.some((field) => inCompany(record[field]));
  const eligible = (id: string) => {
    const record = readableProject(id);
    return record && inProject(record) ? record : undefined;
  };
  const fields = (record: SysBOEntity) =>
    record.platformId === PANOPTES_PLATFORM_ID
      ? store.extensionRecord(PANOPTES_FAVORED_LIST_STORAGE, record.id)
      : null;
  const companyRule = scopedRule(
    (record) =>
      (record as SysBOFavoredList).visibility === 'Company' && inCompany(fields(record)?.companyId),
    false,
    [{ code: 'favoredListCompany' }],
  );
  const projectRule = scopedRule(
    (record) => {
      // Audience members may discover the bookmark. Project details and use have a separate read gate.
      if ((record as SysBOFavoredList).visibility !== 'Project') return false;
      const selected = project(fields(record)?.projectId);
      return !!selected && inProject(selected);
    },
    false,
    [{ code: 'favoredListProject' }],
  );
  return {
    readRules: [companyRule, projectRule],
    publishExplanations: [
      { code: 'favoredListCompanyPublish' },
      { code: 'favoredListProjectPublish' },
    ],
    applyExplanations: [{ code: 'favoredListProjectUse' }],
    canApply(record, administrator) {
      if (record.visibility === 'Company')
        return administrator
          ? companyExists(fields(record)?.companyId)
          : companyRule.allows(record);
      return (
        record.visibility === 'Project' &&
        (administrator || projectRule.allows(record)) &&
        !!readableProject(fields(record)?.projectId)
      );
    },
    audienceFields(visibility, previous, projectId) {
      if (visibility === 'Company') {
        const companyId =
          previous?.visibility === 'Company'
            ? previous.companyId
            : organizationScope().membership?.companyId;
        return companyExists(companyId) ? { companyId, projectId: null } : undefined;
      }
      if (visibility === 'Project') {
        if (
          !projectId ||
          ((previous?.visibility !== 'Project' || previous.projectId !== projectId) &&
            !eligible(projectId))
        )
          return undefined;
        return { companyId: null, projectId };
      }
      return previous?.companyId || previous?.projectId ? { companyId: null, projectId: null } : {};
    },
    projectChoices() {
      return [...(projectRows()?.keys() ?? [])].flatMap((id) => {
        const name = eligible(id)?.name;
        return typeof name === 'string' ? [{ id, name }] : [];
      });
    },
    projectDetails(record) {
      const id = fields(record)?.projectId;
      if (typeof id !== 'string') return undefined;
      const project = readableProject(id);
      if (!project) return undefined;
      return { id, ...(typeof project.name === 'string' ? { name: project.name } : {}) };
    },
  };
}
