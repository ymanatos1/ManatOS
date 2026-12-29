import { FAVORED_LIST_BOOKMARKS_PATH, FAVORED_LIST_PATH } from '@manatos/shared/modern';
import { failureResponse } from './common.js';
import {
  deleteImpactOperation,
  genericItemOperations,
  genericOperations,
  sysBOCapabilityPaths,
  sysBOMetadataOperation,
  sysBOUIMetadataOperation,
} from './sysbo-operations.js';

const name = 'Favored List';
const tag = 'SysBO / Favored Lists';
const id = { type: 'string', format: 'uuid' };
const text = { type: 'string' };
const flag = { type: 'boolean' };
const revision = { type: 'string', pattern: '^[0-9a-f]{64}$' };
const folderPath = { type: 'array', maxItems: 32, items: text };
const visibility = { type: 'string', enum: ['Private', 'Public', 'Company', 'Project'] };
const projectId = { type: ['string', 'null'], format: 'uuid' };
const folderId = { ...id, type: ['string', 'null'] };
const folderName = { ...text, minLength: 1, maxLength: 120 };
const placement = {
  type: 'object',
  required: ['parentId'],
  properties: {
    parentId: folderId,
    relative: {
      type: 'object',
      required: ['id', 'position'],
      properties: { id, position: { enum: ['before', 'after'] } },
    },
  },
};
const libraryFields = {
  id: text,
  platformId: { type: ['string', 'null'] },
  creator: text,
  owned: flag,
  nodes: {
    type: 'array',
    items: {
      oneOf: [
        {
          type: 'object',
          required: ['kind', 'id', 'parentId', 'name'],
          properties: { kind: { const: 'folder' }, id, parentId: folderId, name: folderName },
        },
        {
          type: 'object',
          required: ['kind', 'id', 'parentId'],
          properties: { kind: { const: 'bookmark' }, id, parentId: folderId },
        },
      ],
    },
  },
};
const library = { type: 'object', required: Object.keys(libraryFields), properties: libraryFields };

const filters = {
  type: 'object',
  required: ['filters', 'superFilters'],
  properties: {
    filters: { type: 'object', additionalProperties: text },
    superFilters: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'selected'],
        properties: {
          id: text,
          selected: {
            type: 'array',
            uniqueItems: true,
            items: { type: ['string', 'number', 'boolean'] },
          },
        },
      },
    },
  },
};
const localSource = {
  type: 'object',
  required: ['id', 'updatedAt'],
  properties: { id, updatedAt: { type: 'integer', minimum: 0 } },
};

const editFields = { name: { ...text, minLength: 1, maxLength: 120 }, folderPath, visibility };
const summaryFields = {
  ...editFields,
  id,
  platformId: { type: ['string', 'null'] },
  projectId,
  creator: text,
  updatedAt: { ...text, format: 'date-time' },
  canApply: flag,
  canEdit: flag,
  canWithdraw: flag,
};
const summary = {
  type: 'object',
  required: Object.keys(summaryFields),
  properties: { ...summaryFields, projectName: text },
};

function bookmarkRequest(
  action: string,
  properties: Readonly<Record<string, object>> = {},
  optional: Readonly<Record<string, object>> = {},
) {
  return {
    type: 'object',
    required: ['action', 'entityKey', ...Object.keys(properties)],
    properties: { action: { const: action }, entityKey: text, ...properties, ...optional },
  };
}

export function favoredListPaths() {
  const { get: list } = genericOperations(name, tag);
  const { get: read, delete: withdraw } = genericItemOperations(name, tag);
  const capabilities = sysBOCapabilityPaths(FAVORED_LIST_PATH, name, tag);
  const adminOnly = 'Requires Admin inspection access.';
  return {
    [FAVORED_LIST_PATH]: {
      get: { ...list, description: `${adminOnly} ${list.description ?? ''}` },
    },
    [`${FAVORED_LIST_PATH}/$metadata`]: sysBOMetadataOperation(name, tag),
    [`${FAVORED_LIST_PATH}/$metadata-ui`]: sysBOUIMetadataOperation(name, tag),
    [`${FAVORED_LIST_PATH}/$capabilities`]: capabilities[`${FAVORED_LIST_PATH}/$capabilities`],
    [`${FAVORED_LIST_PATH}/{id}/$capabilities`]:
      capabilities[`${FAVORED_LIST_PATH}/{id}/$capabilities`],
    [`${FAVORED_LIST_PATH}/{id}/$delete-impact`]: deleteImpactOperation(name, tag),
    [`${FAVORED_LIST_PATH}/{id}`]: {
      get: {
        ...read,
        description: `${adminOnly} The Entry includes the saved filter JSON as read-only content. The List omits that content.`,
      },
      delete: {
        ...withdraw,
        summary: 'Withdraw an online bookmark as Admin',
        description: 'Requires Admin inspection access and record-level delete permission.',
      },
    },
    [FAVORED_LIST_BOOKMARKS_PATH]: {
      post: {
        summary: 'Browse and manage online List bookmarks and folders',
        description:
          'Requires access to the target List and the selected platform. Folder and placement changes are restricted to the creator of the library. Other viewers see only branches with readable bookmarks. Company and Project visibility are Panoptes extensions. Project details and application also require permission to read the project. Local browser bookmarks use IndexedDB. This operation does not accept a workspace transaction header.',
        tags: [tag],
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: 'x-manatos-platform-id',
            in: 'header',
            schema: text,
            description: 'Authorized platform context for the target List.',
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                oneOf: [
                  bookmarkRequest('list'),
                  bookmarkRequest('folders'),
                  bookmarkRequest('create-folder', { name: folderName, parentId: folderId }),
                  bookmarkRequest('edit-folder', { id, name: folderName, parentId: folderId }),
                  bookmarkRequest('delete-folder', { id }),
                  bookmarkRequest('move-node', { id, placement }),
                  bookmarkRequest('projects'),
                  bookmarkRequest('read', { id }),
                  bookmarkRequest(
                    'publish',
                    { ...editFields, filters },
                    {
                      projectId,
                      folderId,
                      localSource: {
                        ...localSource,
                        description:
                          'Local bookmark identity and revision for an idempotent transfer. Retry with the same publish settings.',
                      },
                    },
                  ),
                  bookmarkRequest('edit', { ...editFields, id }, { projectId, folderId }),
                  bookmarkRequest('withdraw', { id }),
                  bookmarkRequest('keep-local', {
                    localSource: {
                      ...localSource,
                      description:
                        'Closes this publication revision before the caller unlocks its Local copy. An existing Online copy is retained.',
                    },
                  }),
                  bookmarkRequest(
                    'move-to-local',
                    { id, updatedAt: summaryFields.updatedAt },
                    { revision },
                  ),
                ],
              },
            },
          },
        },
        responses: {
          '200': {
            description:
              'List returns entries, visible folder libraries and canPublish. Folders returns the caller’s library. Projects returns eligible project choices. Read returns a summary with filters. Publish and edit return the resulting summary. Folder changes, withdrawal and move-to-local return the affected ID.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success', 'data'],
                  properties: {
                    success: { const: true },
                    data: {
                      anyOf: [
                        {
                          type: 'object',
                          required: ['entries', 'libraries', 'canPublish'],
                          properties: {
                            entries: { type: 'array', items: summary },
                            libraries: { type: 'array', items: library },
                            canPublish: flag,
                          },
                        },
                        { type: 'object', required: ['library'], properties: { library } },
                        {
                          type: 'object',
                          required: ['entries'],
                          properties: {
                            entries: {
                              type: 'array',
                              items: {
                                type: 'object',
                                required: ['id', 'name'],
                                properties: { id, name: text },
                              },
                            },
                          },
                        },
                        summary,
                        {
                          ...summary,
                          required: [...summary.required, 'filters', 'revision'],
                          properties: { ...summary.properties, filters, revision },
                        },
                        { type: 'object', required: ['id'], properties: { id } },
                      ],
                    },
                  },
                },
              },
            },
          },
          '400': failureResponse('Invalid operation or saved filter choices.'),
          '401': failureResponse('Authentication required.'),
          '403': failureResponse('Bookmark, target List, or audience access denied.'),
          '404': failureResponse('Bookmark unavailable.'),
          '409': failureResponse('Duplicate bookmark or folder name, or stale bookmark revision.'),
        },
      },
    },
  };
}
