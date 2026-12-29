import { Router } from 'express';
import {
  AuthenticationError,
  ConflictError,
  ForbiddenAppError,
  NotFoundError,
  ValidationAppError,
  SHARED_FAVORED_FILTERS_MAX_LENGTH,
  FAVORED_LIST_ENTITY,
  favoredListNameKey,
  favoredListFolderPath,
  sameFavoredListFolder,
  isCanonicalGuidFieldValue,
  listEnumSuperFilterGroups,
  listFilterValueAllowed,
  listSuperFilterSelectionsIssue,
  relationshipForField,
  resolveSysBOUIListView,
  type FavoredListFilterPreset,
  type FavoredListVisibility,
  type FavoredListTreeNode,
  type SharedFavoredListSummary,
  type SharedFavoredListFolderCommand,
  type SysBOEntity,
  type SysBOMetadata,
  type SysBOFavoredList,
  type SysBOFavoredListFolderTree,
} from '@manatos/shared/modern';
import type { AuthorizationSubject } from '../../auth/authorization-service.js';
import { AuthorizationService } from '../../auth/authorization-service.js';
import { authenticatedAuditActor, isRecordCreator } from '../../audit/audit-service.js';
import { apiContextRuntime } from '../../context/api-context-runtime.js';
import type { GenericSysBOService } from '../../services/sysbo/generic-service.js';
import {
  assertOrdinarySavingValue,
  recordSavingRevision,
} from '../../services/sysbo/record-saving.js';
import { projectRuntimeStorageRecord } from '../../services/sysbo/runtime-record-projection.js';
import type { InMemoryDataStore } from '../../storage/in-memory-data-store.js';
import { submissionFingerprint } from '../../storage/submission-fingerprint.js';
import { sendQuery } from '../response.js';
import {
  onlineFavoredListFolders,
  onlineFolderId,
  onlineFolderPath,
  storedFavoredListFolder as storedFolder,
  updateOnlineFavoredListTree,
} from '../../services/favored-list-folders.js';

function invalid(): never {
  throw new ValidationAppError('Invalid Shared Favored List.');
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

function details(body: Record<string, unknown>) {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 120) invalid();
  return { name, folderPath: onlineFolderPath(body.folderPath) };
}

function folderCommand(body: Record<string, unknown>): SharedFavoredListFolderCommand | null {
  const { action, id, name } = body;
  if (action === 'create-folder') {
    if (typeof name !== 'string') invalid();
    return { action, name, parentId: onlineFolderId(body.parentId) };
  }
  if (action !== 'edit-folder' && action !== 'delete-folder' && action !== 'move-node') return null;
  if (!isCanonicalGuidFieldValue(id)) invalid();
  if (action === 'delete-folder') return { action, id };
  if (action === 'edit-folder') {
    if (typeof name !== 'string') invalid();
    return { action, id, name, parentId: onlineFolderId(body.parentId) };
  }
  const placement = object(body.placement);
  const parentId = onlineFolderId(placement.parentId);
  if (placement.relative === undefined) return { action, id, placement: { parentId } };
  const relative = object(placement.relative);
  if (
    !isCanonicalGuidFieldValue(relative.id) ||
    (relative.position !== 'before' && relative.position !== 'after')
  )
    invalid();
  return {
    action,
    id,
    placement: { parentId, relative: { id: relative.id, position: relative.position } },
  };
}

function preset(value: unknown, entityKey: string, subject: AuthorizationSubject) {
  const input = object(value);
  const fields = object(input.filters);
  const ui = apiContextRuntime.entityUIMetadata(entityKey);
  const entity = apiContextRuntime.entityMetadata(
    entityKey,
  ) as unknown as SysBOMetadata<SysBOEntity> | null;
  if (!ui || !entity) invalid();
  const level = apiContextRuntime.currentLevel();
  const enums = level && apiContextRuntime.getContext().getNode('$enums', level);
  const enumItems = (key: string) =>
    (enums?.getChild(key)?.getChild('values')?.getChildren() ?? []).flatMap((node) => {
      const value = node.getChild('value')?.getValue();
      return typeof value === 'string' || typeof value === 'number' ? [{ value }] : [];
    });
  const groups = listEnumSuperFilterGroups(entity.fieldDefinition, ui.superFilters, enumItems);
  const superFilterFields = new Set(groups.map(({ field }) => field));
  const filterFields = new Set(
    Object.keys(ui.list.views).flatMap(
      (key) => resolveSysBOUIListView(ui, key).metadata.filterFields,
    ),
  );
  const filters: [string, string][] = [];
  const references: { entityKey: string; id: string }[] = [];
  for (const [field, selection] of Object.entries(fields)) {
    const definition = Object.hasOwn(entity.fieldDefinition, field)
      ? entity.fieldDefinition[field]
      : undefined;
    if (
      !filterFields.has(field) ||
      superFilterFields.has(field) ||
      !definition ||
      definition.sensitive ||
      !listFilterValueAllowed(
        {
          type: definition.type,
          maxLength:
            definition.type === 'string' ? Math.min(definition.maxLength ?? 512, 512) : 512,
          options:
            definition.type === 'enum'
              ? definition.enum
                ? enumItems(definition.enum)
                : (definition.enumItems ?? [])
              : [],
        },
        selection,
      )
    )
      invalid();
    if (definition.type === 'reference' && selection) {
      const target =
        relationshipForField(entity, field)?.relationship.references.objectKey ??
        definition.inverseRelationship?.objectKey;
      if (!target) invalid();
      references.push({ entityKey: target, id: selection });
    }
    filters.push([field, selection]);
  }
  const allowedPlatforms = AuthorizationService.allowedPlatformIds(subject);
  const platformOptions = enumItems('SysPlatform').filter(
    ({ value }) => typeof value === 'string' && allowedPlatforms.includes(value),
  );
  const platformField = entity.fieldDefinition.platformId;
  const applicableGroups =
    platformField &&
    !platformField.sensitive &&
    platformField.persistent !== false &&
    !platformField.inverseRelationship &&
    platformOptions.length
      ? [...groups, { id: 'platform', options: platformOptions }]
      : groups;
  if (listSuperFilterSelectionsIssue(applicableGroups, input.superFilters)) invalid();
  const superFilters = (input.superFilters as FavoredListFilterPreset['superFilters']).map(
    ({ id, selected }) => ({ id, selected }),
  );
  const selection = { filters: Object.fromEntries(filters), superFilters };
  const payload = JSON.stringify({ formatVersion: 1, selection });
  if (payload.length > SHARED_FAVORED_FILTERS_MAX_LENGTH) invalid();
  return { selection, payload, references };
}

function requestedProject(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (!isCanonicalGuidFieldValue(value)) invalid();
  return value;
}

function requestedVisibility(value: unknown): FavoredListVisibility {
  const metadata = apiContextRuntime.entityMetadata(
    FAVORED_LIST_ENTITY,
  ) as unknown as SysBOMetadata<SysBOFavoredList> | null;
  const field = metadata?.fieldDefinition.visibility;
  if (!field || typeof value !== 'string') invalid();
  assertOrdinarySavingValue(field, value);
  return value as FavoredListVisibility;
}

function localPublicationSource(value: unknown) {
  const { id, updatedAt } = object(value);
  if (
    !isCanonicalGuidFieldValue(id) ||
    typeof updatedAt !== 'number' ||
    !Number.isSafeInteger(updatedAt) ||
    updatedAt < 0
  )
    invalid();
  return { id, updatedAt };
}

/** Bookmark workflows use the same record policy and Save path as canonical entities. */
export function createSharedFavoredListRouter(
  store: InMemoryDataStore,
  service: GenericSysBOService<SysBOFavoredList>,
  folderService: GenericSysBOService<SysBOFavoredListFolderTree>,
  authorization: AuthorizationService,
): Router {
  const router = Router();
  const rows = () => store.collectionForObjectKey(FAVORED_LIST_ENTITY)!;
  const effective = (row: Record<string, unknown>, platformId: string | null) =>
    (row.platformId === platformId
      ? projectRuntimeStorageRecord(store, FAVORED_LIST_ENTITY, row)
      : row) as unknown as SysBOFavoredList;
  const revisionOf = (record: SysBOFavoredList) =>
    recordSavingRevision(FAVORED_LIST_ENTITY, record.platformId, { ...record });

  async function checkReferences(
    subject: AuthorizationSubject,
    references: ReturnType<typeof preset>['references'],
  ) {
    const platforms = AuthorizationService.allowedPlatformIds(subject);
    for (const { entityKey, id } of references) {
      const target = store.collectionForObjectKey(entityKey)?.get(id) as SysBOEntity | undefined;
      if (
        !target ||
        (target.platformId != null && !platforms.includes(target.platformId)) ||
        !(await authorization.can('read', subject, entityKey)) ||
        !(await authorization.can('read', subject, entityKey, target))
      )
        throw new ForbiddenAppError('A saved reference is unavailable.');
    }
  }

  router.post('/', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const subject = req.auth;
    if (!subject) throw new AuthenticationError();
    if (req.header('x-manatos-transaction-id') !== undefined) invalid();
    const body = object(req.body);
    const { action, entityKey } = body;
    if (typeof entityKey !== 'string' || !/^[a-z][a-z0-9-]*$/.test(entityKey)) invalid();
    const platformId = apiContextRuntime.currentPlatformId();
    const assertCurrent = req.assertCommittedRead ?? authorization.beginCommittedRead();
    const execute = async () => {
      assertCurrent();
      const access = authorization.favoredListAccess(subject);
      const { rules, audience } = access;
      const targetReadable = access.canReadTarget(entityKey);
      if (!rules.read.allows() || (!targetReadable && action !== 'list'))
        throw new ForbiddenAppError('List access denied.');
      const canPublish = targetReadable && rules.create.allows();
      const summary = (record: SysBOFavoredList): SharedFavoredListSummary => {
        const project =
          record.visibility === 'Project' ? audience?.projectDetails(record) : undefined;
        return {
          id: record.id,
          platformId: record.platformId,
          visibility: record.visibility,
          projectId: project?.id ?? null,
          ...(project?.name ? { projectName: project.name } : {}),
          name: record.name,
          folderPath: storedFolder(record),
          creator: record.createdBy,
          updatedAt: record.updatedAt,
          canApply: access.canApply(record),
          canEdit: rules.update.allows(record),
          canWithdraw: rules.delete.allows(record),
        };
      };
      if (action === 'projects') {
        if (!audience || !canPublish)
          throw new ForbiddenAppError('Project sharing is unavailable.');
        return {
          entries: audience.projectChoices(),
        };
      }
      const records = [...rows().values()]
        .filter((row) => row.entityKey === entityKey && row.platformId === platformId)
        .map((row) => effective(row, platformId));
      const folders = onlineFavoredListFolders(
        store,
        folderService,
        platformId,
        entityKey,
        records,
      );
      if (action === 'list') {
        const readable = targetReadable ? records.filter((row) => rules.read.allows(row)) : [];
        return {
          entries: readable.map(summary),
          libraries: targetReadable
            ? folders.libraries(
                subject.userId,
                subject.userName,
                new Set(readable.map(({ id }) => id)),
              )
            : [],
          canPublish,
        };
      }

      if (action === 'folders') {
        const own = records.filter(
          (record) => isRecordCreator(subject.userId, record) && rules.read.allows(record),
        );
        return {
          library: folders.libraries(
            subject.userId,
            subject.userName,
            new Set(own.map(({ id }) => id)),
          )[0],
        };
      }

      const actor = authenticatedAuditActor(subject.userId, subject.userName);
      const byId = new Map(records.map((record) => [record.id, record]));
      const transferReceipt = (
        direction: 'publish' | 'move-to-local',
        sourceId: string,
        revision: string | number,
      ) => {
        const scope = submissionFingerprint([
          subject.userId,
          platformId,
          entityKey,
          direction,
          sourceId,
          revision,
        ]);
        return { key: `favored-list:${scope}`, scope };
      };
      if (action === 'keep-local') {
        const source = localPublicationSource(body.localSource);
        const { key, scope } = transferReceipt('publish', source.id, source.updatedAt);
        const receipt = store.recordSavingReceipt(key);
        if (receipt && receipt.scope !== scope) throw new ForbiddenAppError();
        // A missing receipt is not evidence that a delayed publish won't arrive.
        // Fence that revision in the same transaction used by publication.
        if (!receipt) store.registerRecordSavingReceipt(key, { scope, cancelled: true });
        return { id: source.id };
      }
      const nameAvailable = (
        nodes: readonly FavoredListTreeNode[],
        parentId: string | null,
        name: string,
        visibility: FavoredListVisibility,
        audienceValues: Record<string, unknown>,
        ignoredId?: string,
      ) => {
        const duplicate = nodes.some((node) => {
          if (node.kind !== 'bookmark' || node.id === ignoredId || node.parentId !== parentId)
            return false;
          const row = byId.get(node.id);
          return (
            row?.visibility === visibility &&
            (visibility !== 'Company' || row.companyId === audienceValues.companyId) &&
            (visibility !== 'Project' || row.projectId === audienceValues.projectId) &&
            favoredListNameKey(row.name) === favoredListNameKey(name)
          );
        });
        if (duplicate)
          throw new ConflictError(
            'FAVORED_LIST_NAME_CONFLICT',
            'Duplicate bookmark in its audience and folder',
            'A Favored List with this name already exists in this folder.',
          );
      };
      const saveValues = async (
        previous: SysBOFavoredList | null,
        values: Record<string, unknown>,
        managed: Record<string, unknown> = {},
      ) => {
        const write = await service.persistRelatedRecord(previous, values, managed, actor, {
          authorizeRead: async (record) => {
            if (!rules.read.allows(record)) throw new ForbiddenAppError();
          },
          authorizeWrite: async (record) => {
            if (record ? !rules.update.allows(record) : !canPublish) throw new ForbiddenAppError();
          },
        });
        return write.confirm();
      };
      const saveTree = async (
        tree: ReturnType<typeof folders.ownerTree>,
        nodes: readonly FavoredListTreeNode[],
      ) => {
        for (const node of nodes) {
          const path = onlineFolderPath(
            favoredListFolderPath(nodes, node.kind === 'folder' ? node.id : node.parentId),
          );
          if (node.kind === 'folder') continue;
          const row = byId.get(node.id);
          if (!row || !isRecordCreator(subject.userId, row)) throw new ForbiddenAppError();
          if (sameFavoredListFolder(storedFolder(row), path)) continue;
          nameAvailable(
            nodes,
            node.parentId,
            row.name,
            row.visibility,
            { companyId: row.companyId, projectId: row.projectId },
            row.id,
          );
          await saveValues(row, { folderPath: JSON.stringify(path) });
        }
        await folders.save(tree, nodes, actor);
      };
      const command = folderCommand(body);
      if (command) {
        const tree = folders.ownerTree(subject.userId);
        if (!canPublish && !tree.stored && !records.some((record) => rules.update.allows(record)))
          throw new ForbiddenAppError();
        const update = updateOnlineFavoredListTree(tree.nodes, command);
        await saveTree(tree, update.nodes);
        return { id: update.id ?? ('id' in command ? command.id : undefined) };
      }

      const save = async (previous: SysBOFavoredList | null) => {
        const visibility = requestedVisibility(body.visibility);
        const projectId = requestedProject(body.projectId);
        if (projectId && visibility !== 'Project') invalid();
        const draft = details(body);
        const tree = folders.ownerTree(subject.userId);
        const parentId =
          body.folderId === undefined
            ? folders.pathId(tree, draft.folderPath)
            : onlineFolderId(body.folderId);
        if (
          parentId !== null &&
          !tree.nodes.some((node) => node.kind === 'folder' && node.id === parentId)
        )
          invalid();
        const path = onlineFolderPath(favoredListFolderPath(tree.nodes, parentId));
        const audienceValues = audience?.audienceFields(visibility, previous, projectId);
        if ((visibility === 'Company' || visibility === 'Project') && !audienceValues)
          throw new ForbiddenAppError('The selected sharing audience is unavailable.');
        nameAvailable(
          tree.nodes,
          parentId,
          draft.name,
          visibility,
          audienceValues ?? {},
          previous?.id,
        );
        const managedValues: Record<string, unknown> = { ...audienceValues };
        if (!previous) {
          const filters = preset(body.filters, entityKey, subject);
          await checkReferences(subject, filters.references);
          Object.assign(managedValues, { entityKey, payload: filters.payload });
        }
        const result = await saveValues(
          previous,
          { name: draft.name, visibility, folderPath: JSON.stringify(path) },
          managedValues,
        );
        byId.set(result.id, result);
        const placement = tree.nodes.find(({ id }) => id === result.id);
        const nodes =
          placement?.parentId === parentId && placement
            ? tree.nodes
            : [
                ...tree.nodes.filter(({ id }) => id !== result.id),
                { kind: 'bookmark' as const, id: result.id, parentId },
              ];
        await saveTree(tree, nodes);
        return result;
      };

      if (action === 'publish') {
        if (!canPublish) throw new ForbiddenAppError('This List cannot be bookmarked.');
        if (body.localSource === undefined) return summary(await save(null));
        const source = localPublicationSource(body.localSource);
        const { key, scope } = transferReceipt('publish', source.id, source.updatedAt);
        const fingerprint = submissionFingerprint([
          details(body),
          requestedVisibility(body.visibility),
          requestedProject(body.projectId),
          body.filters,
          ...(body.folderId === undefined ? [] : [onlineFolderId(body.folderId)]),
        ]);
        const receipt = store.recordSavingReceipt(key);
        if (receipt) {
          if (receipt.cancelled || receipt.scope !== scope || receipt.fingerprint !== fingerprint)
            throw new ConflictError(
              'FAVORED_LIST_CHANGED',
              'Different bookmark transfer intent.',
              'Retry the original bookmark transfer.',
            );
          const raw = rows().get(receipt.recordId);
          if (!raw || raw.platformId !== platformId || raw.entityKey !== entityKey)
            throw new NotFoundError('Favored List', receipt.recordId);
          const record = effective(raw, platformId);
          if (!rules.read.allows(record) || !isRecordCreator(subject.userId, record))
            throw new NotFoundError('Favored List', receipt.recordId);
          if (receipt.revision !== revisionOf(record))
            throw new ConflictError(
              'FAVORED_LIST_CHANGED',
              'The published bookmark changed.',
              'The online bookmark has changed. The local bookmark was kept.',
            );
          return summary(record);
        }
        const result = await save(null);
        store.registerRecordSavingReceipt(key, {
          scope,
          fingerprint,
          recordId: result.id,
          revision: revisionOf(result),
        });
        return summary(result);
      }
      if (!isCanonicalGuidFieldValue(body.id)) invalid();
      if (
        action === 'move-to-local' &&
        body.revision !== undefined &&
        (typeof body.revision !== 'string' || !/^[0-9a-f]{64}$/.test(body.revision))
      )
        invalid();
      const transfer =
        action === 'move-to-local' && typeof body.updatedAt === 'string'
          ? transferReceipt(
              'move-to-local',
              body.id,
              typeof body.revision === 'string' ? body.revision : body.updatedAt,
            )
          : null;
      if (action === 'move-to-local' && !transfer) invalid();
      const completed = transfer && store.recordSavingReceipt(transfer.key);
      if (completed) {
        if (
          completed.cancelled ||
          completed.scope !== transfer?.scope ||
          completed.recordId !== body.id
        )
          throw new NotFoundError('Favored List', body.id);
        return { id: body.id };
      }
      const raw = rows().get(body.id);
      if (!raw || raw.entityKey !== entityKey || raw.platformId !== platformId)
        throw new NotFoundError('Favored List', body.id);
      const row = effective(raw, platformId);
      const unavailable = () => new NotFoundError('Favored List', row.id);
      if (!rules.read.allows(row)) throw unavailable();
      if (action === 'read') {
        if (!access.canApply(row)) throw unavailable();
        const saved = object(JSON.parse(row.payload));
        if (saved.formatVersion !== 1) invalid();
        const filters = preset(saved.selection, entityKey, subject);
        await checkReferences(subject, filters.references);
        return { ...summary(row), filters: filters.selection, revision: revisionOf(row) };
      }
      if (action === 'withdraw' || action === 'move-to-local') {
        if (action === 'move-to-local' ? !rules.update.allows(row) : !rules.delete.allows(row))
          throw unavailable();
        if (
          action === 'move-to-local' &&
          (body.updatedAt !== row.updatedAt ||
            (body.revision !== undefined && body.revision !== revisionOf(row)))
        )
          throw new ConflictError(
            'FAVORED_LIST_CHANGED',
            'Bookmark changed during conversion',
            'The Favored List changed. Reload it before moving it.',
          );
        await service.delete(row.id, actor);
        if (transfer)
          store.registerRecordSavingReceipt(transfer.key, {
            scope: transfer.scope,
            fingerprint: transfer.scope,
            recordId: row.id,
          });
        return { id: row.id };
      }
      if (action !== 'edit') invalid();
      if (!rules.update.allows(row)) throw unavailable();
      return summary(await save(row));
    };
    const readOnly =
      action === 'list' || action === 'read' || action === 'projects' || action === 'folders';
    const data = await (readOnly ? execute() : store.executeTransaction(execute));
    if (readOnly) assertCurrent();
    sendQuery(res, data);
  });
  return router;
}
