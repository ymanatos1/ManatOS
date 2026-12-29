import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import request from 'supertest';
import { expect, it } from 'vitest';
import {
  FAVORED_LIST_BOOKMARKS_PATH,
  FAVORED_LIST_PATH,
  FAVORED_LIST_FOLDER_TREE_ENTITY,
  SysBOLicenseStatus,
  SysBOPrincipalType,
  SysBOUserRole,
  type FavoredListTreeNode,
} from '@manatos/shared/modern';
import { SYSTEM_AUDIT_ACTOR } from '../../src/audit/audit-service.js';
import { bearer, createTestApi, loginAdmin, seedAdmin } from '../support/test-helpers.js';

it('publishes and reads a bookmark with effective List choices and rejects unknown choices', async () => {
  const { app, store, services, databasePath } = await createTestApi();
  try {
    await seedAdmin(services.users);
    const token = await loginAdmin(app);
    const bookmark = (body: object) =>
      request(app)
        .post(FAVORED_LIST_BOOKMARKS_PATH)
        .set('Authorization', bearer(token))
        .set('x-manatos-platform-id', 'protocrm')
        .send({ entityKey: 'sys-principals', ...body });
    const draft = { action: 'publish', name: 'Companies', visibility: 'Public', folderPath: [] };
    const filters = {
      filters: { name: 'Example' },
      superFilters: [
        { id: 'principalType', selected: ['Company'] },
        { id: 'platform', selected: ['protocrm'] },
      ],
    };
    const invalid = await bookmark({
      ...draft,
      filters: { ...filters, superFilters: [{ id: 'principalType', selected: ['Unknown'] }] },
    });
    expect(invalid.status).toBe(400);
    expect(store.collectionForObjectKey('sys-favored-lists')?.size).toBe(0);

    const published = await bookmark({ ...draft, filters });
    expect(published.status, JSON.stringify(published.body)).toBe(200);
    const read = await bookmark({ action: 'read', id: published.body.data.id });
    expect(read.status).toBe(200);
    expect(read.body.data.filters).toEqual(filters);
    expect(read.body.data).not.toHaveProperty('content');
    expect(read.body.data).not.toHaveProperty('createdById');

    const adminRead = (path: string) =>
      request(app)
        .get(path)
        .set('Authorization', bearer(token))
        .set('x-manatos-platform-id', 'protocrm')
        .query({ includeReferences: true })
        .expect(200);
    const admin = [...store.sysUsers.values()].find((user) => user.role === SysBOUserRole.Admin)!;
    const list = await adminRead(FAVORED_LIST_PATH);
    const [listed] = list.body.data.items;
    expect(listed).toMatchObject({ createdByLinkId: admin.id, updatedByLinkId: admin.id });
    expect(listed).not.toHaveProperty('createdById');
    expect(listed).not.toHaveProperty('updatedById');
    expect(listed).not.toHaveProperty('content');
    expect(listed).not.toHaveProperty('payload');
    expect(list.body.data.references['sys-users']).toEqual([
      expect.objectContaining({ id: admin.id }),
    ]);
    const listWithoutReferences = await request(app)
      .get(FAVORED_LIST_PATH)
      .set('Authorization', bearer(token))
      .set('x-manatos-platform-id', 'protocrm')
      .expect(200);
    const [listedWithoutReferences] = listWithoutReferences.body.data.items;
    expect(listedWithoutReferences).not.toHaveProperty('createdByLinkId');
    expect(listedWithoutReferences).not.toHaveProperty('updatedByLinkId');

    await bookmark({
      ...draft,
      action: 'edit',
      id: published.body.data.id,
      name: 'Renamed companies',
    }).expect(200);
    const entry = await adminRead(`${FAVORED_LIST_PATH}/${published.body.data.id}`);
    expect(entry.body.data).toMatchObject({
      createdByLinkId: admin.id,
      updatedByLinkId: admin.id,
      name: 'Renamed companies',
    });
    expect(entry.body.data.references['sys-users']).toEqual([
      expect.objectContaining({ id: admin.id }),
    ]);
    expect(entry.body.data).not.toHaveProperty('createdById');
    expect(entry.body.data).not.toHaveProperty('updatedById');
    expect(entry.body.data).not.toHaveProperty('payload');
    expect(JSON.parse(entry.body.data.content)).toMatchObject({ selection: filters });
  } finally {
    await rm(dirname(databasePath), { recursive: true, force: true });
  }
});

it('replays both directions of a bookmark transfer and refuses changed source revisions', async () => {
  const { app, store, services, databasePath } = await createTestApi();
  try {
    await seedAdmin(services.users);
    const token = await loginAdmin(app);
    const bookmark = (body: object) =>
      request(app)
        .post(FAVORED_LIST_BOOKMARKS_PATH)
        .set('Authorization', bearer(token))
        .set('x-manatos-platform-id', 'protocrm')
        .send({ entityKey: 'sys-principals', ...body });
    const draft = {
      action: 'publish',
      name: 'Transferred',
      visibility: 'Public',
      folderPath: [],
      filters: { filters: {}, superFilters: [] },
      localSource: { id: randomUUID(), updatedAt: 1 },
    };
    const published = await bookmark(draft);
    expect(published.status, JSON.stringify(published.body)).toBe(200);
    const { id, updatedAt } = published.body.data;
    const replay = await bookmark(draft);
    expect(replay.status).toBe(200);
    expect(replay.body.data.id).toBe(id);
    expect((await bookmark({ ...draft, name: 'Changed settings' })).status).toBe(409);
    expect(store.collectionForObjectKey('sys-favored-lists')?.size).toBe(1);

    const read = await bookmark({ action: 'read', id });
    expect(read.status).toBe(200);
    const move = { action: 'move-to-local', id, updatedAt, revision: read.body.data.revision };
    expect((await bookmark({ ...move, revision: '0'.repeat(64) })).status).toBe(409);
    expect(store.collectionForObjectKey('sys-favored-lists')?.has(id)).toBe(true);
    expect((await bookmark(move)).status).toBe(200);
    expect((await bookmark(move)).body.data).toEqual({ id });
    expect((await bookmark(draft)).status).toBe(404);
    expect(store.collectionForObjectKey('sys-favored-lists')?.size).toBe(0);
    const snapshot = JSON.parse(await readFile(databasePath, 'utf8'));
    const transfers = Object.values(snapshot.recordSavingReceipts);
    expect(transfers).toEqual([
      expect.objectContaining({ recordId: id }),
      expect.objectContaining({ recordId: id }),
    ]);
    expect(snapshot.sysFavoredLists).toEqual({});

    const pending = { id: randomUUID(), updatedAt: 1 };
    const keep = { action: 'keep-local', localSource: pending };
    await bookmark(keep).expect(200);
    await bookmark(keep).expect(200);
    await bookmark({ ...draft, localSource: pending }).expect(409);
    expect(store.collectionForObjectKey('sys-favored-lists')?.size).toBe(0);
    const next = { ...pending, updatedAt: 2 };
    await bookmark({ ...draft, localSource: next }).expect(200);
    await bookmark({ ...keep, localSource: next }).expect(200);
    expect(store.collectionForObjectKey('sys-favored-lists')?.size).toBe(1);
  } finally {
    await rm(dirname(databasePath), { recursive: true, force: true });
  }
});

it('preserves legacy bookmark paths and restricts Online folder management to their creator', async () => {
  const { app, store, services, databasePath } = await createTestApi();
  try {
    await seedAdmin(services.users);
    const ownerToken = await loginAdmin(app);
    const password = 'BookmarkReader!123';
    const reader = await services.users.createUser(
      {
        name: 'BookmarkReader',
        email: 'bookmark-reader@example.test',
        password,
        role: SysBOUserRole.Superuser,
        emailVerified: true,
        enabled: true,
      },
      SYSTEM_AUDIT_ACTOR,
    );
    const company = await store.sysPrincipals.create(
      { name: 'Reader Company', enabled: true, principalType: SysBOPrincipalType.Company },
      SYSTEM_AUDIT_ACTOR,
    );
    await store.sysPrincipals.create(
      {
        name: 'Reader Person',
        enabled: true,
        principalType: SysBOPrincipalType.Person,
        parentId: company.id,
        rootId: company.id,
        userId: reader.id,
      },
      SYSTEM_AUDIT_ACTOR,
    );
    await store.sysLicenses.create(
      {
        name: 'Reader License',
        principalId: company.id,
        licensedPlatformId: 'protocrm',
        status: SysBOLicenseStatus.Active,
        quantity: 1,
        enabled: true,
      },
      SYSTEM_AUDIT_ACTOR,
    );
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ identity: reader.name, password })
      .expect(200);
    const readerToken = login.body.data.accessToken as string;
    const bookmark = (body: object, token = ownerToken) =>
      request(app)
        .post(FAVORED_LIST_BOOKMARKS_PATH)
        .set('Authorization', bearer(token))
        .set('x-manatos-platform-id', 'protocrm')
        .send({ entityKey: 'sys-principals', ...body });
    const draft = { action: 'publish', filters: { filters: {}, superFilters: [] } };
    const shared = await bookmark({
      ...draft,
      name: 'Shared bookmark',
      visibility: 'Public',
      folderPath: ['Work', 'Shared'],
    }).expect(200);
    const sharedId = shared.body.data.id;
    await request(app)
      .get(`${FAVORED_LIST_PATH}/${sharedId}`)
      .set('Authorization', bearer(readerToken))
      .set('x-manatos-platform-id', 'protocrm')
      .query({ includeReferences: true })
      .expect(403);
    await bookmark({
      ...draft,
      name: 'Private bookmark',
      visibility: 'Private',
      folderPath: ['Work', 'Private'],
    }).expect(200);

    await store.executeTransaction(async () => {
      store.collectionForObjectKey(FAVORED_LIST_FOLDER_TREE_ENTITY)!.clear();
    });
    const legacy = await bookmark({ action: 'folders' }).expect(200);
    const nodes = legacy.body.data.library.nodes as FavoredListTreeNode[];
    const workId = nodes.find((node) => node.kind === 'folder' && node.name === 'Work')!.id;
    const sharedFolderId = nodes.find(
      (node) => node.kind === 'folder' && node.name === 'Shared',
    )!.id;
    const { body: created } = await bookmark({
      action: 'create-folder',
      name: 'Empty',
      parentId: null,
    }).expect(200);
    const emptyId = created.data.id;
    await bookmark({
      action: 'edit-folder',
      id: workId,
      name: 'Work',
      parentId: sharedFolderId,
    }).expect(400);
    await bookmark({ action: 'delete-folder', id: sharedFolderId }).expect(400);
    await bookmark(
      { action: 'edit-folder', id: workId, name: 'Foreign rename', parentId: null },
      readerToken,
    ).expect(400);

    await bookmark({ action: 'edit-folder', id: workId, name: 'Renamed', parentId: null }).expect(
      200,
    );
    await bookmark({
      action: 'move-node',
      id: emptyId,
      placement: { parentId: null, relative: { id: workId, position: 'before' } },
    }).expect(200);
    const beforeMove = await bookmark({ action: 'folders' }).expect(200);
    const placement = beforeMove.body.data.library.nodes as FavoredListTreeNode[];
    expect(placement.filter(({ parentId }) => parentId === null).map(({ id }) => id)).toEqual([
      emptyId,
      workId,
    ]);
    const visible = await bookmark({ action: 'list' }, readerToken).expect(200);
    expect(visible.body.data.entries).toEqual([
      expect.objectContaining({ id: sharedId, folderPath: ['Renamed', 'Shared'], canEdit: false }),
    ]);
    const recipientNodes = visible.body.data.libraries.find(
      ({ owned }: { owned: boolean }) => !owned,
    ).nodes;
    expect(recipientNodes).toHaveLength(3);
    expect(recipientNodes).toEqual(
      expect.arrayContaining([
        { kind: 'folder', id: workId, name: 'Renamed', parentId: null },
        { kind: 'folder', id: sharedFolderId, name: 'Shared', parentId: workId },
        { kind: 'bookmark', id: sharedId, parentId: sharedFolderId },
      ]),
    );
    await bookmark({
      action: 'move-node',
      id: sharedId,
      placement: { parentId: workId },
    }).expect(200);
    const moved = await bookmark({ action: 'read', id: sharedId }, readerToken).expect(200);
    expect(moved.body.data).toMatchObject({ folderPath: ['Renamed'], visibility: 'Public' });
    await bookmark({ action: 'delete-folder', id: sharedFolderId }).expect(200);

    const readerEntry = await bookmark(
      {
        ...draft,
        name: 'Withdrawal candidate',
        visibility: 'Public',
        folderPath: ['Reader folder'],
      },
      readerToken,
    ).expect(200);
    const readerEntryId = readerEntry.body.data.id;
    const readerTree = () =>
      [...store.collectionForObjectKey(FAVORED_LIST_FOLDER_TREE_ENTITY)!.values()].find(
        (tree) => tree.createdById === reader.id,
      )!;
    expect(JSON.parse(String(readerTree().tree))).toContainEqual(
      expect.objectContaining({ kind: 'bookmark', id: readerEntryId }),
    );
    await request(app)
      .delete(`${FAVORED_LIST_PATH}/${readerEntryId}`)
      .set('Authorization', bearer(ownerToken))
      .set('x-manatos-platform-id', 'panoptes')
      .expect(200);
    expect(store.collectionForObjectKey('sys-favored-lists')?.has(readerEntryId)).toBe(false);
    expect(JSON.parse(String(readerTree().tree))).toEqual([
      expect.objectContaining({ kind: 'folder', name: 'Reader folder', parentId: null }),
    ]);
  } finally {
    await rm(dirname(databasePath), { recursive: true, force: true });
  }
});
