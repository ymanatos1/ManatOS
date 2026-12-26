import type { OrgOptions } from '../../../organization.js';
import type { SysBOUIRecordTabMetadata } from '../../../types.js';
import { tab } from '../../../common.js';

/** Same hierarchy, different runtime Entry anchor. */
export const panoptesOrganizationOptions = {
  levels: [
    { level: 1, entity: 'sys-principals' },
    { level: 2, entity: 'sys-projects', parentField: 'customerCompanyId', siblings: false },
    { level: 3, entity: 'sys-project-locations', parentField: 'projectId' },
    { level: 4, entity: 'sys-posts', parentField: 'locationId' },
  ],
  viewModes: ['tree', 'chart'],
} as const satisfies OrgOptions;

export const panoptesOrganizationTab = (): SysBOUIRecordTabMetadata =>
  tab('organization', '@EN.platforms.panoptes.label.Organization', 890, {
    icon: 'diagram-3',
    layout: 'component',
    readOnly: true,
    visible: { expression: "mode !== 'create' && $system.client.kind !== 'web-ejs'" },
    component: { key: 'org', readOnly: true, options: panoptesOrganizationOptions },
  });
