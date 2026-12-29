import { FAVORED_LIST_VISIBILITY_ENUM } from '../../../domain/favored-lists.js';
import {
  sysBOFavoredListFolderTreesMetadata,
  sysBOFavoredListsMetadata,
} from '../../bo/manatos/systemic/bo-favored-lists.js';
import { sysBOFavoredListsUIMetadata } from '../../ui/manatos/systemic/ui-favored-lists.js';
import type { ManatOSSubsystemMetadata } from '../types.js';

export const SYSTEMIC_SUBSYSTEM = {
  key: 'systemic',
  name: 'systemic',
  label: '@SS.manatos.systemic.label.Systemic',
  description: '@SS.manatos.systemic.description.Systemic',
  owner: { kind: 'manatos' },
  modernOnly: true,
  enums: {
    [FAVORED_LIST_VISIBILITY_ENUM]: {
      key: FAVORED_LIST_VISIBILITY_ENUM,
      name: FAVORED_LIST_VISIBILITY_ENUM,
      label: '@UIS.FavoredListVisibility',
      values: {
        Private: { value: 'Private', label: '@UIS.FavoredListPrivate', icon: 'lock' },
        Public: { value: 'Public', label: '@UIS.FavoredListPublic', icon: 'globe2' },
      },
    },
  },
} as const satisfies ManatOSSubsystemMetadata;

export const SYSTEMIC_OBJECTS = [
  {
    kind: 'entity',
    metadata: sysBOFavoredListsMetadata,
    uiMetadata: sysBOFavoredListsUIMetadata,
    apiResource: 'dedicated',
  },
  { kind: 'entity', metadata: sysBOFavoredListFolderTreesMetadata, apiResource: 'dedicated' },
] as const;
