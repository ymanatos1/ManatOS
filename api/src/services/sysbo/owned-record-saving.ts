import {
  assertAvailableRecordSaving,
  declaredRelatedCollections,
  ForbiddenAppError,
  isCanonicalGuidFieldValue,
  NotFoundError,
  ValidationAppError,
  type OwnedRecordBinding,
  type OwnedRecordSavingIntent,
  type RecordSavingPayload,
  type RelatedCollectionWriteBinding,
  type SysBOEntity,
  type SysBOMetadata,
} from '@manatos/shared/modern';
import type { AuditActor } from '../../audit/audit-service.js';
import type {
  AuthorizationService,
  AuthorizationSubject,
} from '../../auth/authorization-service.js';
import { apiContextRuntime } from '../../context/api-context-runtime.js';
import type { InMemoryDataStore } from '../../storage/in-memory-data-store.js';
import type { GenericSysBOService, RecordSavingAccess } from './generic-service.js';
import { hasNoOwnedRecordOwner, ownedRecordCollectionBindings } from './owned-record-ownership.js';
import { preflightRecordValues, type OrdinaryRecordSavingOwner } from './record-saving.js';
import {
  registerSavingCreation,
  registerSavingRefresh,
  registerSavingRemoval,
  stageRelatedCollectionWrites,
  type RecordSavingCollectionAccess,
  type SavingEffects,
} from './related-collection-saving.js';

type Metadata = SysBOMetadata<SysBOEntity>;
type Binding = OwnedRecordBinding<Metadata>;
type Row = Readonly<Record<string, unknown>>;

/** Only the trusted independent Save owner constructs this access. No target
 * identifiers, persistence instructions or supporting permissions come from HTTP. */
export interface OwnedRecordSavingAccess {
  readonly authorization: AuthorizationService;
  readonly subject: AuthorizationSubject;
  readonly services: ReadonlyMap<string, GenericSysBOService<SysBOEntity>>;
}

interface OwnedCollectionPlan {
  readonly binding: RelatedCollectionWriteBinding;
  readonly members: ReadonlyMap<string, SysBOEntity>;
}

interface OwnedRecordPlanEntry {
  readonly binding: Binding;
  readonly before: SysBOEntity | null;
  readonly intent: OwnedRecordSavingIntent | null;
  readonly collections: ReadonlyMap<string, OwnedCollectionPlan>;
}

interface OwnedRecordPlan {
  readonly store: InMemoryDataStore;
  readonly rootKey: string;
  readonly rootBefore: SysBOEntity | null;
  readonly actor: AuditActor;
  readonly access: OwnedRecordSavingAccess;
  readonly entries: readonly OwnedRecordPlanEntry[];
}

interface WrittenOwnedRecord extends OwnedRecordPlanEntry {
  readonly saved: SysBOEntity | null;
  readonly confirm?: () => Promise<SysBOEntity>;
}

export interface WrittenOwnedRecords {
  readonly plan: OwnedRecordPlan;
  readonly entries: readonly WrittenOwnedRecord[];
  readonly managedRootValues: Row;
  readonly authorizeRootReference: NonNullable<
    RecordSavingAccess<SysBOEntity>['authorizeScopedReference']
  >;
}

function invalid(): never {
  throw new ValidationAppError('Invalid private owned-record Saving intent.');
}

function assertTransaction(
  store: InMemoryDataStore,
  actor: AuditActor,
  access: OwnedRecordSavingAccess,
): void {
  if (actor.source !== 'user' || !actor.userId || actor.userId !== access.subject.userId)
    throw new ForbiddenAppError('Owned record Saving requires the authenticated owner.');
  store.assertJournaledSavingContext(actor.userId);
}

function serviceFor(access: OwnedRecordSavingAccess, key: string) {
  return access.services.get(key) ?? invalid();
}

async function assertAdmittedPath(
  plan: OwnedRecordPlan,
  entry: OwnedRecordPlanEntry,
  root = plan.rootBefore,
  targetId = entry.before?.id ?? null,
): Promise<void> {
  assertTransaction(plan.store, plan.actor, plan.access);
  // Dependent domain writes may have changed the root since the last
  // projection. Reapply the authority to the current transaction's record.
  const currentRoot = root ? await serviceFor(plan.access, plan.rootKey).get(root.id) : null;
  if (root && !currentRoot) invalid();
  const scope = await plan.access.authorization.resolveOwnedRecordAccess(
    plan.access.subject,
    plan.rootKey,
    entry.binding.relationshipKey,
    currentRoot,
  );
  if (scope?.status !== 'ready')
    throw new ForbiddenAppError('Owned record mutation is not authorized.');
  // A Create-only root grant is sufficient after an authorized root creation;
  // do not retrospectively demand Update permission on that new root. Final
  // root Read and supporting restrictions still apply to the real association.
  if (!scope.mutationAllowed && !(plan.rootBefore === null && root !== null))
    throw new ForbiddenAppError('Owned record mutation is not authorized.');
  plan.access.authorization.assertOwnerSupportingMutation(
    plan.access.subject,
    scope.binding.target,
  );
  if (scope.binding.target.key !== entry.binding.target.key || scope.targetId !== targetId)
    invalid();
}

/** Authorize concrete private members; owner authority replaces only ordinary
 * supporting mutation permission, never Read restrictions or membership checks. */
async function childMembership(
  store: InMemoryDataStore,
  access: OwnedRecordSavingAccess,
  binding: RelatedCollectionWriteBinding,
  target: SysBOEntity | null,
): Promise<Map<string, SysBOEntity>> {
  const members = new Map<string, SysBOEntity>();
  const records = store.collectionForObjectKey(binding.source.key) ?? invalid();
  const service = serviceFor(access, binding.source.key);
  if (!target) return members;
  const foreignKey = binding.relationship.fields[0]!;
  for (const [id, row] of records) {
    if (row[foreignKey] !== target.id) continue;
    const member = await service.get(id);
    if (!member) invalid();
    await access.authorization.assertCan('read', access.subject, binding.source.key, member);
    members.set(id, member);
  }
  return members;
}

/** Check the complete requested membership before creating any forward target.
 * Omitted collections are retained; a null resource intentionally removes all.
 * The existing collection writer will admit actual child values again with
 * the real server-derived endpoint during the aggregate Save. */
function admitChildIntent(
  access: OwnedRecordSavingAccess,
  collection: OwnedCollectionPlan,
  intent: NonNullable<OwnedRecordSavingIntent['relatedCollections']>[string] | undefined,
  removeTarget: boolean,
): void {
  const { binding, members } = collection;
  if (!intent && !removeTarget) return;
  const retained = new Set<string>();
  let mutation = false;
  for (const row of intent?.rows ?? []) {
    const { id, ...values } = row;
    if (id !== undefined) {
      if (!isCanonicalGuidFieldValue(id) || !members.has(id) || retained.has(id)) invalid();
      retained.add(id);
    }
    if (binding.relationship.fields.some((key) => Object.hasOwn(values, key))) invalid();
    assertAvailableRecordSaving(binding.source.fieldDefinition, { record: values });
    if (id === undefined || Object.keys(values).length) mutation = true;
  }
  if (mutation || retained.size !== members.size)
    access.authorization.assertOwnerSupportingMutation(access.subject, binding.source);
}

function targetAccess(
  plan: OwnedRecordPlan,
  entry: OwnedRecordPlanEntry,
): RecordSavingAccess<SysBOEntity> {
  const { access } = plan;
  return {
    authorizeRead: (record) =>
      access.authorization.assertCan('read', access.subject, entry.binding.target.key, record),
    authorizeWrite: async (before) => {
      if ((before?.id ?? null) !== (entry.before?.id ?? null)) invalid();
      await assertAdmittedPath(plan, entry);
    },
    authorizeReference: (key, record) =>
      access.authorization.assertCan('read', access.subject, key, record),
  };
}

/** Admission and membership snapshot only; no resource or database mutations.
 * Runs after the ordinary Save revision gate and before the first private write. */
export async function prepareOwnedRecordPlan<T extends SysBOEntity>(
  store: InMemoryDataStore,
  owner: OrdinaryRecordSavingOwner<T>,
  before: T | null,
  payload: RecordSavingPayload,
  actor: AuditActor,
  access: OwnedRecordSavingAccess,
): Promise<OwnedRecordPlan> {
  assertTransaction(store, actor, access);
  const entries: OwnedRecordPlanEntry[] = [];
  const plan: OwnedRecordPlan = {
    store,
    rootKey: owner.entityKey,
    rootBefore: before,
    actor,
    access,
    entries,
  };
  await preflightRecordValues(store, owner, before, payload.record, {}, payload.operations);
  const intents = payload.ownedRecords ?? {};
  for (const key of Object.keys(intents).sort()) {
    const intent = intents[key]!;
    const scope = await access.authorization.resolveOwnedRecordAccess(
      access.subject,
      owner.entityKey,
      key,
      before,
    );
    if (scope?.status !== 'ready' || !scope.mutationAllowed)
      throw new ForbiddenAppError('Owned record mutation is not authorized.');
    const { binding, targetId } = scope;
    if (Object.hasOwn(payload.record, binding.foreignKey)) invalid();
    const service = serviceFor(access, binding.target.key);
    const current = targetId === null ? null : await service.get(targetId);
    if (targetId !== null && !current) throw new NotFoundError('Owned record', targetId);
    if (current)
      await access.authorization.assertCan('read', access.subject, binding.target.key, current);
    const ui = apiContextRuntime.entityUIMetadata(binding.target.key);
    const bindings = ownedRecordCollectionBindings(
      binding,
      ui ? declaredRelatedCollections(ui) : new Map(),
    );
    const collections = new Map<string, OwnedCollectionPlan>();
    for (const collectionKey of Object.keys(intent?.relatedCollections ?? {}))
      if (!bindings.has(collectionKey)) invalid();
    for (const [collectionKey, childBinding] of bindings) {
      const collection = {
        binding: childBinding,
        members: await childMembership(store, access, childBinding, current),
      };
      admitChildIntent(
        access,
        collection,
        intent?.relatedCollections?.[collectionKey],
        intent === null,
      );
      collections.set(collectionKey, collection);
    }
    const entry: OwnedRecordPlanEntry = { binding, before: current, intent, collections };
    if (intent !== null)
      await service.preflightRelatedRecord(
        current,
        intent.record,
        {},
        actor,
        targetAccess(plan, entry),
      );
    entries.push(entry);
  }
  return plan;
}

/** Forward targets must exist before the ordinary writer can persist the root's
 * managed FK. A deleted target is only scheduled here; the aggregate deletion
 * planner must detach the root and execute all removal effects together. */
export async function persistOwnedForwardTargets(
  plan: OwnedRecordPlan,
  effects: SavingEffects,
): Promise<WrittenOwnedRecords> {
  assertTransaction(plan.store, plan.actor, plan.access);
  const entries: WrittenOwnedRecord[] = [];
  const managedRootValues: Record<string, unknown> = {};
  for (const entry of plan.entries) {
    await assertAdmittedPath(plan, entry);
    if (entry.intent === null) {
      managedRootValues[entry.binding.foreignKey] = null;
      entries.push({ ...entry, saved: null });
      continue;
    }
    const service = serviceFor(plan.access, entry.binding.target.key);
    const write = await service.persistRelatedRecord(
      entry.before,
      entry.intent.record,
      {},
      plan.actor,
      targetAccess(plan, entry),
    );
    if (!entry.before)
      registerSavingCreation(effects, { objectKey: entry.binding.target.key, id: write.saved.id });
    managedRootValues[entry.binding.foreignKey] = write.saved.id;
    entries.push({ ...entry, ...write });
  }
  return {
    plan,
    entries,
    managedRootValues,
    authorizeRootReference: (key, record, relationship, source) => {
      assertTransaction(plan.store, plan.actor, plan.access);
      // A new forward target is temporarily unassociated. Admit only the exact
      // endpoint created by this Save and only through its declaring relationship.
      // Confirmation below must see the actual exclusive root association.
      return entries.some(({ binding, before, saved }) => {
        if (
          before !== null ||
          saved === null ||
          key !== binding.target.key ||
          record.id !== saved.id ||
          relationship.policies?.ownedRecord !== true ||
          relationship.references.objectKey !== key ||
          relationship.references.fields.length !== 1 ||
          relationship.references.fields[0] !== 'id' ||
          relationship.fields.length !== 1 ||
          relationship.fields[0] !== binding.foreignKey ||
          source[binding.foreignKey] !== saved.id
        )
          return false;
        // The temporary exception ends as soon as the real root contains
        // the association. Final reference confirmation uses normal Read
        // authority as well as the independent exclusive-ownership check.
        const roots = plan.store.collectionForObjectKey(binding.owner.key) ?? invalid();
        const currentRoot = typeof source.id === 'string' ? roots.get(source.id) : undefined;
        return currentRoot?.[binding.foreignKey] !== saved.id;
      });
    },
  };
}

/** Final authority is determined from the real persisted root, not the original
 * draft or the temporary target-creation capability. Child confirmation and
 * the physical deletion closure are the responsibility of the outer effects. */
export async function confirmOwnedForwardTargets(
  written: WrittenOwnedRecords,
  root: SysBOEntity,
): Promise<void> {
  const { plan } = written;
  if (plan.rootBefore && root.id !== plan.rootBefore.id) invalid();
  for (const entry of written.entries) {
    await assertAdmittedPath(plan, entry, root, entry.saved?.id ?? null);
    if (!entry.saved) {
      const targetRows = plan.store.collectionForObjectKey(entry.binding.target.key) ?? invalid();
      if (entry.before && targetRows.has(entry.before.id)) invalid();
      for (const { binding, members } of entry.collections.values()) {
        const rows = plan.store.collectionForObjectKey(binding.source.key) ?? invalid();
        for (const id of members.keys()) if (rows.has(id)) invalid();
      }
      continue;
    }
    const target = await entry.confirm?.();
    if (!target || target.id !== entry.saved.id) invalid();
    for (const [key, collection] of entry.collections) {
      const actual = await childMembership(plan.store, plan.access, collection.binding, target);
      // The collection writer confirms submitted desired membership. An
      // omitted collection has an equally important guarantee: no accidental
      // deletion, insertion or reassociation due to another aggregate effect.
      if (!Object.hasOwn(entry.intent?.relatedCollections ?? {}, key))
        assertSameMembership(collection.members, actual);
    }
  }
}

/** Supply the existing Collection Saving writer with a path-bound authority.
 * Use only after the actual root has been saved with this target's managed FK.
 * Unrelated references retain normal Read authorization. No junction delegation,
 * reparenting, or mutation of another target's children is admitted here. */
export function ownedChildCollectionAccess(
  written: WrittenOwnedRecords,
  root: SysBOEntity,
  entry: WrittenOwnedRecord,
): RecordSavingCollectionAccess {
  const { plan } = written;
  const { access, store } = plan;
  const target = entry.saved;
  if (!target || !written.entries.includes(entry)) invalid();
  return {
    services: access.services,
    authorizeOwnerMutation: () => {
      throw new ForbiddenAppError('Private children are not writable junctions.');
    },
    authorize: async (action, key, record, changes) => {
      await assertAdmittedPath(plan, entry, root, target.id);
      if (action === 'read') {
        await access.authorization.assertCan('read', access.subject, key, record);
        return;
      }
      const collection = [...entry.collections.values()].find(
        ({ binding }) => binding.source.key === key,
      );
      if (!collection) invalid();
      const { binding, members } = collection;
      const foreignKey = binding.relationship.fields[0]!;
      if (action === 'create') {
        if (record || changes?.[foreignKey] !== target.id) invalid();
      } else {
        const physical = record && store.collectionForObjectKey(key)?.get(record.id);
        if (!record || !members.has(record.id) || physical?.[foreignKey] !== target.id) invalid();
        if (Object.hasOwn(changes ?? {}, foreignKey) && changes?.[foreignKey] !== target.id)
          invalid();
        await access.authorization.assertCan('read', access.subject, key, record);
      }
      access.authorization.assertOwnerSupportingMutation(access.subject, binding.source);
    },
  };
}

function assertSameMembership(
  expected: ReadonlyMap<string, SysBOEntity>,
  actual: ReadonlyMap<string, SysBOEntity>,
): void {
  if (expected.size !== actual.size || [...expected.keys()].some((id) => !actual.has(id)))
    invalid();
}

/** Stage the private target's ordinary child collections and any complete
 * target removal in the outer Save's one effects accumulator. The root
 * must already contain the new managed FK (or have cleared the old FK).
 * No deletion, confirmation token, or transaction is executed here. */
export async function stageOwnedRecordEffects(
  written: WrittenOwnedRecords,
  root: SysBOEntity,
  effects: SavingEffects,
): Promise<void> {
  const { plan } = written;
  const { store, actor, access } = plan;
  for (const entry of written.entries) {
    await assertAdmittedPath(plan, entry, root, entry.saved?.id ?? null);
    if (entry.saved) {
      const collections = entry.intent?.relatedCollections ?? {};
      for (const collection of entry.collections.values()) {
        const actual = await childMembership(store, access, collection.binding, entry.saved);
        assertSameMembership(collection.members, actual);
      }
      if (Object.keys(collections).length) {
        await stageRelatedCollectionWrites(
          store,
          entry.binding.target.key,
          entry.saved as unknown as Row,
          collections,
          actor,
          ownedChildCollectionAccess(written, root, entry),
          effects,
          {
            bindings: new Map(
              [...entry.collections].map(([key, collection]) => [key, collection.binding]),
            ),
          },
        );
        registerSavingRefresh(effects, entry.binding.target.key, entry.saved.id);
      }
      continue;
    }

    const removed = entry.before;
    if (!removed) continue; // Removing a known absent record is harmless.

    // All removed children are explicit scoped removal roots, rather than a
    // grant to delete arbitrary cascade dependents. The existing integrity
    // planner still examines the full physical closure and its consequences.
    // Stage children first, then the detached target, preserving dependency
    // order for this private ownership path.
    for (const { binding, members } of entry.collections.values()) {
      for (const id of members.keys()) {
        registerSavingRemoval(effects, { objectKey: binding.source.key, id }, async () => {
          assertTransaction(store, actor, access);
          const physical = store.collectionForObjectKey(binding.source.key)?.get(id);
          if (physical?.[binding.relationship.fields[0]!] !== removed.id) invalid();
          const member = await serviceFor(access, binding.source.key).get(id);
          if (!member) invalid();
          await access.authorization.assertCan('read', access.subject, binding.source.key, member);
          access.authorization.assertOwnerSupportingMutation(access.subject, binding.source);
        });
      }
    }
    registerSavingRemoval(
      effects,
      { objectKey: entry.binding.target.key, id: removed.id },
      async () => {
        // Recheck the real current root and the physical ownership graph just
        // before the combined deletion closure is planned. It must still be
        // the same admitted target, detached and not acquired by another owner.
        await assertAdmittedPath(plan, entry, root, null);
        if (!hasNoOwnedRecordOwner(store, entry.binding, removed.id)) invalid();
        const target = await serviceFor(access, entry.binding.target.key).get(removed.id);
        if (!target) invalid();
        await access.authorization.assertCan(
          'read',
          access.subject,
          entry.binding.target.key,
          target,
        );
        for (const collection of entry.collections.values())
          assertSameMembership(
            collection.members,
            await childMembership(store, access, collection.binding, target),
          );
      },
    );
  }
}
