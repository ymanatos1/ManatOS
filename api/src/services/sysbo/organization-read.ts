import {
  entryPresentationFieldKeys,
  isEmptyEntryFieldValue,
  orgComponentForTab,
  orgRecordKey,
  relationshipCandidateMatches,
  resolveOrgDefinition,
  ValidationAppError,
  type OrgLevel,
  type OrgNode,
  type OrgSnapshot,
  type SysBOMetadata,
  type SysBOEntity,
} from '@manatos/shared/modern';
import { apiContextRuntime } from '../../context/api-context-runtime.js';
import type {
  AuthorizationService,
  AuthorizationSubject,
} from '../../auth/authorization-service.js';
import type { GenericSysBOService } from './generic-service.js';
import { sanitize } from './public-record.js';
import { imageVariantMap } from './image-variants.js';
import { resolveEntityReferences, type ReferenceRecordReader } from './reference-resolution.js';
import type { ReferenceTargetReader } from './reference-policy.js';

type Row = Readonly<Record<string, unknown>>;
type Member = { level: OrgLevel; row: SysBOEntity; key: string; parentKey: string | null };
const MAX_RECORDS = (() => {
  const size = Number(process.env['MANATOS_MAX_RELATED_RECORDS'] ?? '20000');
  return Number.isSafeInteger(size) && size > 0 ? size : 20000;
})();
const MAX_BYTES = (() => {
  const size = Number(
    process.env['MANATOS_MAX_RELATED_RESPONSE_BYTES'] ?? String(32 * 1024 * 1024),
  );
  return Number.isSafeInteger(size) && size > 0 ? size : 32 * 1024 * 1024;
})();
const unavailable = () =>
  new ValidationAppError(
    'Organization unavailable.',
    'The complete authorized hierarchy could not be resolved.',
  );
const tooLarge = () =>
  new ValidationAppError(
    'Organization too large.',
    'The organization exceeds the configured read safety bound.',
  );
const rowOf = (record: SysBOEntity): Row => record as unknown as Row;
const memberKey = (level: OrgLevel, id: string) => JSON.stringify([level.id, level.entity, id]);
const valuesKey = (row: Row, fields: readonly string[]): string | null => {
  const values = fields.map((field) => row[field]);
  return values.some(isEmptyEntryFieldValue) ? null : JSON.stringify(values);
};

/** A complete, independently authorized read model. No workspace, List filters,
 * client-supplied FKs or mutable state. The HTTP owner brackets this in a committed read. */
export async function readOrganization(
  ownerKey: string,
  current: SysBOEntity,
  view: string,
  tabId: string,
  subject: AuthorizationSubject,
  authorization: AuthorizationService,
  services: ReadonlyMap<string, GenericSysBOService<SysBOEntity>>,
  referenceReader?: ReferenceRecordReader,
  readBridgeTarget?: ReferenceTargetReader,
): Promise<OrgSnapshot> {
  const ui = apiContextRuntime.entityUIMetadata(ownerKey);
  const metadata = (key: string) => {
    const entity = apiContextRuntime.entityMetadata(key) as SysBOMetadata<SysBOEntity> | null;
    return entity?.exposure === 'internal' ? null : entity;
  };
  let definition;
  try {
    const component = ui && orgComponentForTab(ui, view, tabId);
    if (!component || component.readOnly !== true) throw unavailable();
    definition = resolveOrgDefinition(component.options, ownerKey, metadata);
  } catch {
    throw unavailable();
  }
  const byLevel = new Map(definition.levels.map((level) => [level.id, level]));
  const predicates = new Map<string, (record: SysBOEntity) => boolean>();
  const canRead = (entity: string, record: SysBOEntity): boolean => {
    if (!metadata(entity) || !services.has(entity)) return false;
    let predicate = predicates.get(entity);
    if (!predicate) {
      predicate = authorization.readPredicate(subject, entity);
      predicates.set(entity, predicate);
    }
    return predicate(record);
  };
  if (!canRead(ownerKey, current)) throw unavailable();

  const focusKey = memberKey(definition.start, current.id);
  let root: Member = { level: definition.start, row: current, key: focusKey, parentKey: null };
  const ascending = new Set<string>();
  // Each resolved ancestor points to the one child leading toward the opened Entry.
  // These rows are already authorized and can be reused without sibling discovery.
  const pathChildren = new Map<string, Member>();
  while (root.level.relationship) {
    if (ascending.has(root.key)) throw unavailable();
    if (ascending.size >= MAX_RECORDS) throw tooLarge();
    ascending.add(root.key);
    const relationship = root.level.relationship;
    const source = rowOf(root.row);
    const values = relationship.fields.map((field) => source[field]);
    if (values.every(isEmptyEntryFieldValue)) {
      const fields = metadata(root.level.entity)?.fieldDefinition;
      if (
        relationship.fields.every((key) => {
          const field = fields?.[key];
          return field && !field.required && field.nullable !== false;
        })
      )
        break; // An optional empty relationship makes this node the actual root.
      throw unavailable(); // A missing required ancestor is not a new Organization root.
    }
    if (values.some(isEmptyEntryFieldValue)) throw unavailable();
    const parentLevel = byLevel.get(root.level.parentId!);
    if (!parentLevel) throw unavailable();
    const parentService = services.get(parentLevel.entity);
    if (!parentService) throw unavailable();
    let parent: SysBOEntity | null = null;
    if (
      relationship.references.fields.length === 1 &&
      relationship.references.fields[0] === 'id' &&
      typeof values[0] === 'string'
    ) {
      parent = await parentService.get(values[0]);
    } else if (readBridgeTarget) {
      parent = (await readBridgeTarget(
        parentLevel.entity,
        Object.fromEntries(
          relationship.references.fields.map((field, index) => [field, values[index]]),
        ),
        subject,
        (record) => canRead(parentLevel.entity, record),
      )) as unknown as SysBOEntity | null;
    }
    if (
      !parent ||
      !canRead(parentLevel.entity, parent) ||
      !relationshipCandidateMatches({ relationship }, 'forward', source, rowOf(parent))
    )
      throw unavailable();
    const ancestor: Member = {
      level: parentLevel,
      row: parent,
      key: memberKey(parentLevel, parent.id),
      parentKey: null,
    };
    pathChildren.set(ancestor.key, root);
    root = ancestor;
  }

  const members = new Map<string, Member>([[root.key, root]]);
  let frontier: Member[] = [root];
  // Each breadth is read in batches by declaration, not with one HTTP request per parent.
  // Stored matching is canonical and exact; only matched, authorized rows are projected.
  while (frontier.length) {
    const next: Member[] = [];
    for (const childLevel of definition.levels) {
      const relationship = childLevel.relationship;
      if (!relationship) continue;
      const parents = new Map<string, Member>();
      for (const parent of frontier) {
        if (parent.level.id !== childLevel.parentId) continue;
        const key = valuesKey(rowOf(parent.row), relationship.references.fields);
        if (!key || parents.has(key)) throw unavailable();
        parents.set(key, parent);
      }
      if (!parents.size) continue;
      const append = (row: SysBOEntity, parent: Member): void => {
        if (
          !relationshipCandidateMatches({ relationship }, 'inverse', rowOf(parent.row), rowOf(row))
        )
          throw unavailable();
        const identity = memberKey(childLevel, row.id);
        if (members.has(identity)) throw unavailable(); // cycle or ambiguous parent, never silently prune
        if (members.size >= MAX_RECORDS) throw tooLarge();
        const member: Member = { level: childLevel, row, key: identity, parentKey: parent.key };
        members.set(identity, member);
        next.push(member);
      };
      if (!childLevel.siblings && childLevel.depth <= definition.start.depth) {
        for (const [key, parent] of parents) {
          const pathChild = pathChildren.get(parent.key);
          // A recursive declaration spans actual depths: at and below the focus,
          // its children are descendants, not siblings of an ancestry node.
          if (childLevel.recursive && !pathChild) continue;
          if (pathChild?.level.id === childLevel.id) append(pathChild.row, parent);
          // No candidate lookup whatsoever for excluded siblings.
          parents.delete(key);
        }
      }
      if (!parents.size) continue;
      const service = services.get(childLevel.entity);
      if (!service) throw unavailable();
      const matches = service.matchingRelated((candidate) => {
        const key = valuesKey(rowOf(candidate), relationship.fields);
        const parent = key === null ? undefined : parents.get(key);
        return (
          !!parent &&
          relationshipCandidateMatches(
            { relationship },
            'inverse',
            rowOf(parent.row),
            rowOf(candidate),
          )
        );
      }, relationship.fields);
      for (const candidate of matches) {
        if (!canRead(childLevel.entity, candidate)) continue;
        const row = await service.get(candidate.id);
        if (!row || !canRead(childLevel.entity, row)) continue;
        const key = valuesKey(rowOf(row), relationship.fields);
        const parent = key === null ? undefined : parents.get(key);
        if (!parent) throw unavailable();
        append(row, parent);
      }
    }
    frontier = next;
  }
  if (!members.has(focusKey)) throw unavailable();

  const grouped = new Map<string, Row[]>();
  const nodes: OrgNode[] = [];
  for (const member of members.values()) {
    const entityKey = member.level.entity;
    const entity = metadata(entityKey)!;
    const safe = sanitize(member.row, entity, true);
    const fields = new Set([...entryPresentationFieldKeys(entity), 'enabled']);
    const record = Object.fromEntries(Object.entries(safe).filter(([field]) => fields.has(field)));
    const group = grouped.get(entityKey) ?? [];
    group.push(record);
    grouped.set(entityKey, group);
    nodes.push({
      entityKey,
      id: member.row.id,
      key: member.key,
      parentKey: member.parentKey,
      record,
    });
  }
  const references = new Map<string, Map<string, Row>>();
  const imageVariants: Record<string, unknown> = Object.create(null);
  for (const [entityKey, rows] of grouped) {
    const resolved = referenceReader
      ? await resolveEntityReferences(
          entityKey,
          rows,
          subject,
          authorization,
          referenceReader,
          readBridgeTarget,
        )
      : {};
    for (const [targetKey, records] of Object.entries(resolved)) {
      const group = references.get(targetKey) ?? new Map<string, Row>();
      for (const record of records) {
        if (typeof record.id === 'string') group.set(orgRecordKey(targetKey, record.id), record);
      }
      references.set(targetKey, group);
    }
    const variants = imageVariantMap('thumbnail', entityKey, rows, resolved);
    for (const [key, values] of Object.entries(variants)) {
      imageVariants[key] = { ...(imageVariants[key] as object | undefined), ...values };
    }
  }
  const snapshot: OrgSnapshot = {
    rootKey: root.key,
    focusKey,
    nodes,
    references: Object.fromEntries([...references].map(([key, rows]) => [key, [...rows.values()]])),
    imageVariants,
  };
  if (Buffer.byteLength(JSON.stringify(snapshot)) > MAX_BYTES) throw tooLarge();
  return snapshot;
}
