import type { SysBOMetadata, ManatOSRelationshipMetadata } from '../bo/types.js';
import { relationshipForField } from '../bo/relationships.js';
import { resolveSysBOUIView } from './view-resolution.js';
import type {
  SysBOUIComponentMetadata,
  SysBOUITabContentMetadata,
  SysBOUIMetadata,
} from './types.js';

/** Options of one ordinary metadata-declared, read-only Org occurrence. */
export type OrgLevelOptions = Readonly<{
  entity: string;
  level?: number;
  id?: string;
  parentLevelId?: string;
  parentField?: string;
  recursive?: boolean;
  /** False limits this level to the opened Entry's ancestry path; descendants are unrestricted. */
  siblings?: boolean;
}>;
export type OrgOptions = Readonly<{
  levels: readonly OrgLevelOptions[];
  startLevelId?: string;
  viewModes?: readonly ('tree' | 'chart')[];
  defaultView?: 'tree' | 'chart';
}>;
export const ORG_COMPONENT_KEY = 'org';
export type OrgViewMode = 'tree' | 'chart';

export function defaultOrgView(modes: readonly OrgViewMode[]): OrgViewMode {
  return modes.includes('chart') ? 'chart' : (modes[0] ?? 'chart');
}

export interface OrgLevel {
  readonly id: string;
  readonly depth: number;
  readonly entity: string;
  readonly parentId: string | null;
  readonly recursive: boolean;
  readonly siblings: boolean;
  readonly relationship?: ManatOSRelationshipMetadata;
}
export interface OrgDefinition {
  readonly levels: readonly OrgLevel[];
  readonly start: OrgLevel;
  readonly viewModes: readonly OrgViewMode[];
  readonly defaultView: OrgViewMode;
}
export interface OrgRecordIdentity {
  readonly entityKey: string;
  readonly id: string;
}
export interface OrgNode extends OrgRecordIdentity {
  readonly key: string;
  readonly parentKey: string | null;
  readonly record: Readonly<Record<string, unknown>>;
}
export interface OrgSnapshot {
  readonly rootKey: string;
  readonly focusKey: string;
  readonly nodes: readonly OrgNode[];
  readonly references: Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>;
  readonly imageVariants: Readonly<Record<string, unknown>>;
}
const identifier = /^[A-Za-z][A-Za-z0-9_-]*$/;
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/** Resolve depth declarations to an unambiguous single-parent topology using canonical BO FKs.
 * No global hierarchy registry, parallel FK catalogue or implicit relationship traversal. */
export function resolveOrgDefinition(
  options: unknown,
  anchorEntity: string,
  metadata: (
    key: string,
  ) => Pick<SysBOMetadata<unknown>, 'key' | 'fieldDefinition' | 'relationships'> | null | undefined,
): OrgDefinition {
  if (!object(options) || !Array.isArray(options.levels) || !options.levels.length)
    throw new Error('Missing Organization levels.');
  const raw = options.levels;
  const declarations = raw.map((entry: unknown, index: number) => {
    if (!object(entry) || typeof entry.entity !== 'string' || !metadata(entry.entity))
      throw new Error('Unknown Organization entity.');
    const depth = entry.level ?? (raw.length === 1 ? 1 : undefined);
    if (typeof depth !== 'number' || !Number.isSafeInteger(depth) || depth < 1)
      throw new Error('Invalid Organization level.');
    const id = entry.id ?? `level-${index + 1}`;
    if (typeof id !== 'string' || !identifier.test(id))
      throw new Error('Invalid Organization level ID.');
    if (entry.recursive !== undefined && typeof entry.recursive !== 'boolean')
      throw new Error('Invalid Organization recursion.');
    if (entry.siblings !== undefined && typeof entry.siblings !== 'boolean')
      throw new Error('Invalid Organization siblings option.');
    if (entry.parentField !== undefined && typeof entry.parentField !== 'string')
      throw new Error('Invalid Organization parent Field.');
    if (entry.parentLevelId !== undefined && typeof entry.parentLevelId !== 'string')
      throw new Error('Invalid Organization parent level ID.');
    return {
      id,
      depth,
      entity: entry.entity,
      parentField: entry.parentField,
      parentLevelId: entry.parentLevelId,
      recursive: entry.recursive === true,
      siblings: entry.siblings !== false,
    };
  });
  if (new Set(declarations.map((entry) => entry.id)).size !== declarations.length)
    throw new Error('Duplicate Organization level ID.');
  if (declarations.filter((entry) => entry.depth === 1).length !== 1)
    throw new Error('An Organization tree must have exactly one root declaration.');
  const levels: OrgLevel[] = declarations.map((entry) => {
    const owner = metadata(entry.entity)!;
    if (entry.depth === 1 && !entry.recursive) {
      if (entry.parentField !== undefined || entry.parentLevelId !== undefined)
        throw new Error('The Organization root cannot declare a parent.');
      return {
        id: entry.id,
        entity: entry.entity,
        depth: entry.depth,
        recursive: false,
        siblings: entry.siblings,
        parentId: null,
      };
    }
    // Recursive declarations are self-referencing roots. This preserves a strict
    // single-parent tree without inventing a second relationship for a nested recursive group.
    if (entry.recursive && (entry.depth !== 1 || entry.parentLevelId !== undefined))
      throw new Error('Recursive Organization level must be the root declaration.');
    const binding =
      typeof entry.parentField === 'string'
        ? relationshipForField(owner, entry.parentField)
        : undefined;
    if (
      !binding ||
      binding.relationship.fields.some((key) => owner.fieldDefinition[key]?.sensitive)
    )
      throw new Error('Invalid Organization parent relationship.');
    const relationship = binding.relationship;
    const target = metadata(relationship.references.objectKey);
    if (
      !target ||
      relationship.references.fields.some(
        (key) => !target.fieldDefinition[key] || target.fieldDefinition[key]?.sensitive,
      )
    )
      throw new Error('Invalid Organization parent endpoint.');
    const parents = declarations.filter(
      (candidate) =>
        candidate.entity === relationship.references.objectKey &&
        (entry.recursive ? candidate.id === entry.id : candidate.depth === entry.depth - 1) &&
        (entry.parentLevelId === undefined || candidate.id === entry.parentLevelId),
    );
    if (parents.length !== 1)
      throw new Error('Ambiguous or missing Organization parent declaration.');
    return {
      id: entry.id,
      entity: entry.entity,
      depth: entry.depth,
      recursive: entry.recursive,
      siblings: entry.siblings,
      parentId: parents[0]!.id,
      relationship,
    };
  });
  const starts = levels.filter(
    (level) =>
      level.entity === anchorEntity &&
      (options.startLevelId === undefined || options.startLevelId === level.id),
  );
  if (starts.length !== 1) throw new Error('Ambiguous or missing Organization starting level.');
  const modes = options.viewModes ?? ['tree', 'chart'];
  if (
    !Array.isArray(modes) ||
    !modes.length ||
    modes.some((mode) => mode !== 'tree' && mode !== 'chart') ||
    new Set(modes).size !== modes.length
  )
    throw new Error('Invalid Organization view modes.');
  const defaultView = options.defaultView ?? defaultOrgView(modes as OrgViewMode[]);
  if (!modes.includes(defaultView)) throw new Error('Invalid Organization default view.');
  return {
    levels,
    start: starts[0]!,
    viewModes: modes as OrgViewMode[],
    defaultView: defaultView as OrgViewMode,
  };
}

/** Resolve one registered occurrence through existing effective Entry UI metadata.
 * The API accepts a view and tab identity, not caller-provided hierarchy rules. */
export function orgComponentForTab(
  ui: SysBOUIMetadata,
  view: string,
  tabId: string,
): SysBOUIComponentMetadata | null {
  const tab = resolveSysBOUIView(ui, view).metadata.record.tabs.find((item) => item.id === tabId);
  if (!tab || tab.visible === false) return null;
  const found: SysBOUIComponentMetadata[] = [];
  const visitComponent = (component: SysBOUIComponentMetadata): void => {
    if (component.composition) visit(component.composition);
    else if (component.key === ORG_COMPONENT_KEY) found.push(component);
  };
  const visit = (items: readonly SysBOUITabContentMetadata[]): void => {
    for (const item of items) {
      if (item.kind === 'component') visitComponent(item.component);
      else if (item.kind === 'inline' || item.kind === 'column') visit(item.content);
    }
  };
  visit(tab.content ?? (tab.component ? [{ kind: 'component', component: tab.component }] : []));
  if (found.length > 1) throw new Error('Declare only one Organization component per Entry tab.');
  return found[0] ?? null;
}

export function orgRecordKey(entityKey: string, id: string): string {
  return JSON.stringify([entityKey, id]);
}
