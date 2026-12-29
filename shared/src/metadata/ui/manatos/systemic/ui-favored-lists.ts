import { FAVORED_LIST_ENTITY } from '../../../../domain/favored-lists.js';
import {
  standardAddAction,
  standardEntryActions,
  systemFieldOverrides,
  systemTab,
  tab,
} from '../../common.js';
import type { SysBOUIMetadata } from '../../types.js';

export const sysBOFavoredListsUIMetadata: SysBOUIMetadata = {
  key: FAVORED_LIST_ENTITY,
  bookmarks: false,
  platformSuperFilterDefault: 'all',
  defaultUIView: 'main',
  uiViews: { main: { viewType: 'full', label: '@UIS.FavoredLists' } },
  list: {
    common: {
      visibleFields: ['name', 'platformId', 'entityKey', 'visibility', 'createdBy', 'updatedAt'],
      filterFields: ['name', 'entityKey', 'createdBy'],
      sortableFields: ['name', 'platformId', 'entityKey', 'visibility', 'createdBy', 'updatedAt'],
      addAction: standardAddAction(),
    },
    views: { main: { addAction: { ...standardAddAction(), visible: false } } },
  },
  record: {
    readOnly: true,
    fieldOverrides: {
      ...systemFieldOverrides,
      platformId: {
        presentation: { ...systemFieldOverrides.platformId.presentation, tone: 'secondary' },
      },
      createdBy: {
        presentation: {
          ...systemFieldOverrides.createdBy.presentation,
          entryLink: { entityKey: 'sys-users', idField: 'createdByLinkId' },
        },
      },
      updatedBy: {
        presentation: {
          ...systemFieldOverrides.updatedBy.presentation,
          entryLink: { entityKey: 'sys-users', idField: 'updatedByLinkId' },
        },
      },
      companyId: { visible: { expression: "visibility === 'Company'" } },
      projectId: { visible: { expression: "visibility === 'Project'" } },
    },
    tabs: [
      tab('general', '@CM.AccountGeneral', 10, {
        icon: 'info-circle',
        layout: 'summary',
        content: [
          { kind: 'field', field: 'name' },
          { kind: 'field', field: 'entityKey' },
          { kind: 'field', field: 'visibility' },
          { kind: 'field', field: 'companyId', optional: true },
          { kind: 'field', field: 'projectId', optional: true },
          { kind: 'field', field: 'folderPath' },
        ],
      }),
      tab('content', '@UIS.FavoredListContent', 20, {
        icon: 'code-slash',
        layout: 'details',
        content: [{ kind: 'field', field: 'content', representation: 'json' }],
      }),
      systemTab(),
    ],
    entryActions: {
      ...standardEntryActions,
      delete: {
        ...standardEntryActions.delete,
        label: '@UIS.FavoredListWithdraw',
        allowInView: true,
      },
    },
  },
};
