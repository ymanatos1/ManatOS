import { uiInvocationEntityKey } from '../runtime/surface/invocation.js';
import {
  isNativeUiLayoutKind,
  readUiSemanticLayoutNodeProperties,
} from '../runtime/layout/node.js';
import type { Ctx2, Ctx2Node, Ctx2SubscriptionType, CtxChange } from '@manatos/shared/context2';

import {
  appendContextPathMember,
  contextCollectionMemberKey,
  tokenizeContextPath,
} from '@manatos/shared/modern';

/** Neutral read-only facts used by CTX2 and detached snapshots. */
export interface CtxViewerNodeDescription {
  readonly path: string;
  readonly kind: string;
  readonly type: string;
  readonly javascriptType: string;
  readonly childCount: number;
  readonly calculated: boolean;
  readonly pointer: boolean;
  readonly badge?: string;
}
export interface CtxViewerStatistics {
  readonly nodes: number;
  readonly bytes: number;
}
export interface CtxViewerMutation {
  readonly revision: number;
  readonly kind: 'set-root-members' | 'set' | 'add' | 'delete';
  readonly path: string;
  readonly paths: readonly string[];
  readonly originPath: string | null;
}
export interface CtxViewerSubscriptionInfo {
  readonly id: number;
  readonly label: string;
  readonly path: string | null;
  readonly recursive: boolean;
}
export interface CtxViewerSubscriptionOptions {
  readonly path?: string;
  readonly recursive?: boolean;
  readonly label?: string;
  readonly async?: boolean;
}

/** A node Type may be a BO-declared type (e.g. guid, enum.Status), not JS typeof. */
export type CtxNodeType = string;

/** Minimal read-only CTX source needed by reusable tree projections. */
export interface CtxTreeSource {
  get(path: string): unknown;
  describe(path: string): CtxViewerNodeDescription | null;
  /** Native CTX2 is read directly. No second tree, mutable mirror or registry. */
  readonly ctx2?: Ctx2;
  /** Detached API diagnostics: no live owner, registry, events or subscribers. */
  readonly snapshot?: true;
}

/** Only the operations already consumed by the existing CTX viewer/CLI.
 * The legacy ContextTreeRuntime conforms directly; CTX2 uses the native tree below.
 */
export interface CtxDebuggerContext extends CtxTreeSource {
  readonly revision: number;
  statistics(path?: string): CtxViewerStatistics;
  subscribe(
    listener: (mutation: CtxViewerMutation) => void,
    options?: CtxViewerSubscriptionOptions,
  ): () => void;
}

/** Native CTX2 events are projected ONLY into the existing viewer mutation shape.
 * This is a read-only facade over the same native subscription registry, not a
 * second context or event authority. The viewer already owns incremental DOM updates.
 */
export function createCtx2DebuggerContext(ctx2: Ctx2): CtxDebuggerContext {
  const inspection = createCtx2TreeSource(ctx2);
  return Object.freeze({
    ...inspection,
    get revision() {
      return ctx2.getRevision();
    },
    // CTX2 statistics are global logical estimates; non-root panels hide them.
    statistics(_path = 'ctx'): CtxViewerStatistics {
      // This facade retains the public per-path parameter; CTX2 totals are global.
      void _path;
      return ctx2.statistics();
    },
    subscribe(
      listener: (mutation: CtxViewerMutation) => void,
      options: CtxViewerSubscriptionOptions = {},
    ): () => void {
      const observed = options.path ?? null;
      const positional = observed !== null && /\[\d+\]/.test(observed);
      const receive = (event: CtxChange): void => {
        if (event.action === 'deleting') return; // Render only committed state.
        // CTX2 decides which native events match; map their physical paths to
        // this watch's current positional address for incremental UI updates.
        // Without this mapping every ordinary `ctx.rows.A.x` value write would
        // incorrectly force a structural redraw of `ctx.rows[0]`.
        const physical = positional ? ctx2.getNode(observed!)?.getPath() : null;
        const withinPhysical = (path: string): boolean =>
          physical !== null &&
          physical !== undefined &&
          (path === physical || path.startsWith(`${physical}.`) || path.startsWith(`${physical}[`));
        const displayPath = (path: string): string =>
          withinPhysical(path) ? observed! + path.slice(physical!.length) : path;
        const unmatchedPosition = positional && !event.paths.some(withinPhysical);
        const paths = new Set(event.paths.map(displayPath));
        if (event.structure) paths.add(displayPath(event.structure.path));
        if (event.action === 'batch') {
          for (const change of event.changes) {
            if (change.structure) paths.add(displayPath(change.structure.path));
            if (change.action === 'add') {
              const parent = ctx2.getNode(change.path)?.getParent();
              if (parent) paths.add(displayPath(parent.getPath()));
            }
          }
        }
        // A queued old-occupant event or an ordinal rebind may no longer map
        // to today's physical node. Refresh the selected branch in that case.
        if (unmatchedPosition) paths.add(observed!);
        const kind: CtxViewerMutation['kind'] =
          event.action === 'deleted'
            ? 'delete'
            : event.action === 'add'
              ? 'add'
              : event.action === 'batch'
                ? 'set-root-members'
                : 'set';
        // A collapsed Surface/Flow row still displays its control badge.
        // Refresh the owning row for changes to its canonical badge inputs.
        const badgeOwners = new Set<string>();
        for (const path of paths) {
          const ownerPath =
            /^(.*)\.control(?:\.(?:host|kind|entityKey|name|id|status)|\.invocation(?:\.entityName)?)?$/.exec(
              path,
            )?.[1];
          if (ownerPath && isNativeBadgeOwner(ctx2.getNode(ownerPath))) badgeOwners.add(ownerPath);
        }
        // Deleted paths have removal semantics in the viewers; do not append
        // a surviving owner to a delete event. Reconcile opened branches instead.
        if (kind !== 'delete') for (const owner of badgeOwners) paths.add(owner);
        const nativeStructure =
          Boolean(event.structure) ||
          event.action === 'structure' ||
          (event.action === 'batch' &&
            event.changes.some(
              (change) => change.action === 'structure' || Boolean(change.structure),
            )) ||
          unmatchedPosition ||
          (kind === 'delete' && badgeOwners.size > 0);
        listener(
          Object.freeze({
            ...(nativeStructure ? { nativeStructure: true } : {}),
            revision: event.revision,
            kind,
            path: event.path,
            paths: Object.freeze([...paths]),
            originPath: event.originPath,
          }),
        );
      };
      const nativeOptions = {
        ...(options.label ? { label: options.label } : {}),
        ...(options.async ? { async: true } : {}),
      };
      if (observed === null) return ctx2.subscribe(receive, nativeOptions);
      // All five committed CTX2 event types use its ONE native registry. The
      // same listener is deduplicated per native event; no manual path matcher.
      const types: readonly Ctx2SubscriptionType[] = [
        'change',
        'add',
        'deleted',
        'structure',
        'batch',
      ];
      const stops: Array<() => void> = [];
      try {
        for (const type of types)
          stops.push(
            ctx2.subscribe(observed, type, receive, {
              ...nativeOptions,
              includeDescendants: options.recursive !== false,
            }),
          );
      } catch (error) {
        for (const stop of stops) stop();
        throw error;
      }
      return () => {
        for (const stop of stops) stop();
      };
    },
  });
}

/** Debugger-only reflection guard. Never change CTX2's stored value or metadata. */
function safeNativeNodeType(node: Ctx2Node): string {
  try {
    return node.getType();
  } catch {
    return 'unavailable';
  }
}
function safeNativeNodeJsType(node: Ctx2Node): string {
  try {
    return node.getJSType();
  } catch {
    return 'unavailable';
  }
}

function isNativeBadgeOwner(node: Ctx2Node | null): boolean {
  const kind = node?.getKind();
  return kind === 'ui-level' || kind === 'flow-context' || kind === 'flow-step';
}

/** Control badges describe the actual native Surface or Flow, never arbitrary record data. */
function nativeControlBadge(node: Ctx2Node): string | undefined {
  if (!isNativeBadgeOwner(node)) return undefined;
  const control = node.getChild('control');
  const read = (key: string) => control?.getChild(key)?.getValue();
  const host = read('host');
  const kind = read('kind');
  if (typeof host !== 'string' || typeof kind !== 'string') return undefined;
  const entityKey = uiInvocationEntityKey(
    control?.getChild('invocation')?.getChild('entityName')?.getValue(),
  );
  const subject =
    [read('entityKey'), entityKey, read('name'), read('id'), kind].find(
      (value): value is string => typeof value === 'string' && value.length > 0,
    ) ?? kind;
  if (host === 'flow') {
    const status = read('status');
    return [
      kind === 'step' ? 'STEP' : 'FLOW',
      subject.toUpperCase(),
      ...(typeof status === 'string' ? [status.toUpperCase()] : []),
    ].join(' · ');
  }
  return [host.toUpperCase(), kind.toUpperCase(), subject].join(' · ');
}

/** Existing viewer projections can inspect native nodes without projecting a raw tree. */
export function createCtx2TreeSource(ctx2: Ctx2): CtxTreeSource {
  return Object.freeze({
    ctx2,
    get(path: string): unknown {
      return ctx2.getNode(path)?.getValue();
    },
    describe(path: string): CtxViewerNodeDescription | null {
      const node = ctx2.getNode(path);
      if (!node) return null;
      const badge = nativeControlBadge(node);
      return {
        path: node.getPath(),
        kind: node.getKind() ?? 'unspecified',
        type: safeNativeNodeType(node),
        javascriptType: safeNativeNodeJsType(node),
        childCount: node.getChildren().length,
        calculated: false,
        pointer: false,
        ...(badge ? { badge } : {}),
      };
    },
  });
}

export interface CtxNodeProjection {
  readonly key: string;
  readonly path: string;
  readonly type: CtxNodeType;
  readonly javascriptType: string;
  readonly value: unknown;
  readonly preview: string;
  readonly childCount: number;
  readonly hasChildren: boolean;
  readonly kind: string;
  readonly calculated: boolean;
  readonly pointer: boolean;
  readonly badge?: string;
  /** Viewer-only semantic label; never used in canonical CTX paths. */
  readonly displayKey?: string;
  /** UI component identity and brief role, independent of framework renderer. */
  readonly tooltipTitle?: string;
  readonly tooltipDetail?: string;
}

export interface CtxPropertyRow {
  readonly name: string;
  readonly value: string;
  readonly path?: string;
}

export interface CtxNodePropertiesProjection {
  readonly main: readonly CtxPropertyRow[];
  readonly properties: readonly CtxPropertyRow[];
  readonly attributes: readonly CtxPropertyRow[];
  readonly subscribers: readonly CtxViewerSubscriptionInfo[];
  readonly subscriberRegistrations: readonly CtxSubscriberProjection[];
}

export type CtxSubscriberMatch = 'direct' | 'dependent' | 'global';

export interface CtxSubscriberProjection extends CtxViewerSubscriptionInfo {
  /** Native-only registration facts; absent on legacy CTX. */
  readonly targetType?: 'node' | 'path';
  readonly eventType?: string;
  readonly async?: boolean;
  readonly match: CtxSubscriberMatch;
  readonly displayPath: string;
}

export interface CtxSearchResult {
  readonly path: string;
  readonly key: string;
  readonly preview: string;
}

export type CtxTreeVisitDecision = 'continue' | 'skip' | 'stop';

export type CtxTreeVisitor = (
  node: CtxNodeProjection,
  depth: number,
) => CtxTreeVisitDecision | void;

const ROOT_ORDER = ['company', 'system', 'runtime', 'flow', 'enums', 'entities', 'user'];

/** Stable viewer-only root presentation; never reorder physical CTX2 nodes. */
function compareCtxRootNames(left: string, right: string): number {
  const leftIndex = ROOT_ORDER.indexOf(left);
  const rightIndex = ROOT_ORDER.indexOf(right);
  if (leftIndex < 0 && rightIndex < 0) return 0;
  if (leftIndex < 0) return 1;
  if (rightIndex < 0) return -1;
  return leftIndex - rightIndex;
}
/** Display paths prefer the nearest public alias; canonical paths remain unchanged. */
export function formatCtxPath(path: string): string {
  if (path === 'ctx') return '$';
  if (!path.startsWith('ctx.') && !path.startsWith('ctx[')) return path;
  const aliases: readonly [string, string][] = [
    ['ctx.runtime.entities', '$entities'],
    ['ctx.runtime.enums', '$enums'],
    ['ctx.runtime.user', '$user'],
    ['ctx.entities', '$entities'],
    ['ctx.enums', '$enums'],
    ['ctx.user', '$user'],
    ['ctx.ui', '$ui'],
    ['ctx.flow', '$flow'],
    ['ctx.company', '$company'],
    ['ctx.system', '$system'],
    ['ctx.runtime', '$runtime'],
  ];
  for (const [prefix, alias] of aliases) {
    if (path === prefix || path.startsWith(prefix + '.') || path.startsWith(prefix + '['))
      return alias + path.slice(prefix.length);
  }
  return '$' + path.slice(3);
}

/** Resolve a stale debugger selection to the closest still-existing ancestor. */
export function nearestExistingCtxPath(
  runtime: CtxTreeSource,
  path: string,
  minimumPath = 'ctx',
): string {
  const minimumMembers = tokenizeContextPath(minimumPath);
  const members = [...tokenizeContextPath(path)];

  while (members.length >= minimumMembers.length) {
    let candidate = 'ctx';
    for (const member of members) candidate = appendContextPathMember(candidate, member);
    if (
      candidate === 'ctx' ||
      (runtime.ctx2
        ? runtime.ctx2.getNode(candidate) !== null
        : runtime.snapshot
          ? runtime.describe(candidate) !== null
          : runtime.get(candidate) !== undefined)
    )
      return candidate;
    members.pop();
  }

  return minimumPath;
}

/** Choose a stable CLI execution root. Scalar selections start from their parent container. */
export function ctxCliRootPath(
  runtime: CtxTreeSource,
  selectedPath: string,
  minimumPath = 'ctx',
): string {
  const resolved = nearestExistingCtxPath(runtime, selectedPath, minimumPath);
  const value = runtime.get(resolved);
  if (runtime.ctx2) {
    const node = runtime.ctx2.getNode(resolved);
    if (resolved === minimumPath || (node && node.getChildren().length > 0)) return resolved;
  } else if (resolved === minimumPath || (value !== null && typeof value === 'object'))
    return resolved;

  const members = [...tokenizeContextPath(resolved)];
  const minimumMembers = tokenizeContextPath(minimumPath);
  if (members.length <= minimumMembers.length) return minimumPath;
  members.pop();

  let parent = 'ctx';
  for (const member of members) parent = appendContextPathMember(parent, member);
  return parent;
}

export function displayValue(value: unknown, maxLength = 160): string {
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (typeof value === 'string')
    return JSON.stringify(value.length > maxLength ? `${value.slice(0, maxLength)}…` : value);
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint')
    return String(value);
  if (typeof value === 'function') return '[Function]';
  if (typeof value === 'symbol') return String(value);
  try {
    if (Array.isArray(value)) return `Array(${value.length})`;
    return `{${Object.keys(value as Record<string, unknown>).length}}`;
  } catch {
    return '[Unavailable]';
  }
}

export function propertyValue(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (typeof value === 'string') return value;
  return displayValue(value);
}

function childPath(parentPath: string, key: string, value: unknown, index?: number): string {
  if (index !== undefined && Array.isArray(value)) return `${parentPath}[${index}]`;
  return appendContextPathMember(parentPath, key);
}

function orderedObjectEntries(path: string, value: Record<string, unknown>): [string, unknown][] {
  const entries = Object.entries(value);
  if (path !== 'ctx') return entries;
  return entries.sort(([left], [right]) => compareCtxRootNames(left, right));
}

/** A deliberately small shared semantic description catalogue. No separate viewer registry. */
const LAYOUT_ROLE: Readonly<Record<string, string>> = {
  List: 'List content and component layout.',
  ListHeader: 'Entry count and List toolbar controls.',
  ListColumnsRow: 'Column headers and sorting controls.',
  ListColumnHeader: 'Column label and sorting control.',
  ListRow: 'One record in the List.',
  ListCell: 'Presentation of one record field.',
  ListPagination: 'Page navigation and page-size controls.',
  Entry: 'Entry record content and tab layout.',
  EntryTab: 'A metadata-defined Entry tab and its fields.',
  EntryField: 'One canonical record field.',
};
function semanticPresentation(
  runtime: CtxTreeSource,
  path: string,
  key: string,
): {
  displayKey?: string;
  tooltipTitle?: string;
  tooltipDetail?: string;
} {
  const marker = path.indexOf('.layout.');
  if (marker < 0) return {};
  const layoutRoot = path.slice(0, marker + '.layout'.length);
  let cursor = path;
  let rendererRef: string | undefined;
  while (cursor.length > layoutRoot.length) {
    const value = runtime.get(cursor);
    if (value && typeof value === 'object') {
      // Rendering metadata is optional. An opaque/hostile value must not
      // prevent the debugger from inspecting the actual native node.
      try {
        const physical = runtime.ctx2?.getNode(cursor);
        const candidate = runtime.ctx2
          ? physical && isNativeUiLayoutKind(physical.getKind())
            ? readUiSemanticLayoutNodeProperties(value, true)
            : null
          : readUiSemanticLayoutNodeProperties(value);
        const ref = candidate?.rendererRef;
        if (typeof ref === 'string' && ref) {
          rendererRef = ref;
          break;
        }
      } catch {
        /* no readable renderer metadata at this node */
      }
    }
    cursor = cursor.slice(0, cursor.lastIndexOf('.'));
  }
  if (!rendererRef) return {};
  const ref = rendererRef;
  const component = ref.split(':').at(-1) ?? '';
  let base = component.replace(/\d+$/, '');
  if (ref.startsWith('entry:') && base === 'Field') base = 'EntryField';
  const ownNode = cursor === path;
  const parent = path.slice(0, path.lastIndexOf('.'));
  const inColumns = /\.ListColumnsRow$/.test(parent);
  const inRows = /\.rows$/.test(parent);
  if (ref.startsWith('entry:') && /\.EntryTabs$/.test(parent) && component.endsWith('Tab'))
    base = 'EntryTab';
  let displayKey: string | undefined;
  if (ownNode && component === 'ListHeader') displayKey = 'header';
  else if (ownNode && component === 'ListColumnsRow') displayKey = 'columns';
  else if (ownNode && component === 'ListPagination') displayKey = 'pagination';
  else if (ownNode && inColumns && base === 'ListColumnHeader')
    displayKey = `[${component.slice('ListColumnHeader'.length)}]`;
  else if (ownNode && inRows && base === 'ListRow')
    displayKey = `[${component.slice('ListRow'.length)}]`;
  else if (ownNode && base === 'ListCell') displayKey = `cell${component.slice('ListCell'.length)}`;
  else if (ownNode && base === 'EntryTab') displayKey = component;
  else if (ownNode && base === 'EntryField') displayKey = `field${component.slice('Field'.length)}`;
  const role = LAYOUT_ROLE[base] ?? 'UI Surface component.';
  return {
    ...(displayKey ? { displayKey } : {}),
    tooltipTitle: ownNode ? base : key,
    tooltipDetail: ownNode ? role : `${base} — ${role}`,
  };
}

function projectNode(
  runtime: CtxTreeSource,
  path: string,
  key: string,
  value: unknown,
): CtxNodeProjection {
  const description = runtime.describe(path);
  if (!description) throw new Error('CTX node disappeared during projection: ' + path);
  return Object.freeze({
    key,
    path,
    type: description.type,
    javascriptType: description.javascriptType,
    value,
    // Native CTX2 containers show PHYSICAL child count, never own-value keys/length.
    // Legacy CTX and detached snapshots keep their existing value previews.
    preview:
      runtime.ctx2 &&
      (description.childCount > 0 ||
        description.javascriptType === 'array' ||
        description.javascriptType === 'object' ||
        description.type === 'array-value' ||
        description.kind === 'context-root' ||
        description.kind.endsWith('-context') ||
        description.type === 'array' ||
        description.type === 'object' ||
        description.kind === 'array' ||
        description.kind === 'object')
        ? `{${description.childCount}}`
        : displayValue(value),
    childCount: description.childCount,
    hasChildren: description.childCount > 0,
    kind: description.kind,
    calculated: description.calculated,
    pointer: description.pointer,
    ...(description.badge ? { badge: description.badge } : {}),
    ...semanticPresentation(runtime, path, key),
  });
}

/** Framework-independent live CTX children projection. */
export function projectCtxChildren(
  runtime: CtxTreeSource,
  parentPath: string,
): readonly CtxNodeProjection[] {
  if (runtime.ctx2) {
    const parent = runtime.ctx2.getNode(parentPath);
    if (!parent) return [];
    // A native node's own value is independent of its structural children.
    // Match the established legacy/snapshot root presentation in both renderers;
    // never mutate CTX2 physical order or reorder non-root collections.
    const physicalParentPath = parent.getPath();
    const children = [...parent.getChildren()];
    if (parentPath === 'ctx') {
      children.sort((left, right) =>
        compareCtxRootNames(String(left.getName()), String(right.getName())),
      );
    }
    return children.map((child) => {
      const name = child.getName();
      const value = child.getValue();
      const key = typeof name === 'number' ? `[${name}]` : String(name);
      // Preview is best effort: even Array.isArray can throw on a revoked Proxy.
      let isArray = false;
      try {
        isArray = Array.isArray(value);
      } catch {
        /* opaque value */
      }
      // An indexed parent (ctx.rows[0]) resolves to a named physical node
      // (ctx.rows.A). Keep its descendants under the viewer's logical path,
      // so EJS1/NG1 expansion, selection and collapse share one ancestry.
      // Read access still resolves each live CTX2 node; ordinal rebinding is
      // never cached or mirrored. Keep the native suffix to preserve quoting.
      const physicalChildPath = child.getPath();
      const path =
        parentPath === physicalParentPath
          ? physicalChildPath
          : parentPath + physicalChildPath.slice(physicalParentPath.length);
      return projectNode(runtime, path, isArray ? `${key}[]` : key, value);
    });
  }
  const value = runtime.get(parentPath);
  if (!value || typeof value !== 'object') return [];

  if (Array.isArray(value)) {
    const semanticKeys = value.map(contextCollectionMemberKey);
    const frequencies = new Map<string, number>();
    for (const key of semanticKeys) if (key) frequencies.set(key, (frequencies.get(key) ?? 0) + 1);
    return value.map((item, index) => {
      const semanticKey = semanticKeys[index];
      const uniqueSemanticKey =
        semanticKey && frequencies.get(semanticKey) === 1 ? semanticKey : null;
      const key = uniqueSemanticKey ? `[${uniqueSemanticKey}]` : `[${index}]`;
      const path = uniqueSemanticKey
        ? appendContextPathMember(parentPath, uniqueSemanticKey)
        : `${parentPath}[${index}]`;
      return projectNode(runtime, path, key, item);
    });
  }

  return orderedObjectEntries(parentPath, value as Record<string, unknown>).map(([key, item]) =>
    projectNode(
      runtime,
      childPath(parentPath, key, item),
      Array.isArray(item) ? `${key}[]` : key,
      item,
    ),
  );
}

export function projectCtxNode(runtime: CtxTreeSource, path: string): CtxNodeProjection | null {
  const value = runtime.get(path);
  if (
    runtime.ctx2
      ? runtime.ctx2.getNode(path) === null
      : runtime.snapshot
        ? runtime.describe(path) === null
        : value === undefined && path !== 'ctx'
  )
    return null;
  const nativeName = runtime.ctx2?.getNode(path)?.getName();
  const key =
    runtime.ctx2 && path !== 'ctx' && nativeName !== null && nativeName !== undefined
      ? typeof nativeName === 'number'
        ? `[${nativeName}]`
        : String(nativeName)
      : path === 'ctx'
        ? '$'
        : (path
            .replace(/^ctx\.?/, '')
            .split(/\.|\[/)
            .filter(Boolean)
            .at(-1) ?? '$');
  return projectNode(runtime, path, key, value);
}

/**
 * Traverse the projected CTX path tree depth-first.
 *
 * Object identity is tracked only along the active ancestor chain. This stops
 * genuine circular references while still allowing the same object to appear
 * under multiple legitimate CTX paths (for example runtime members and their
 * root compatibility aliases).
 */
export function visitCtxTree(
  runtime: CtxTreeSource,
  rootPath: string,
  visitor: CtxTreeVisitor,
): void {
  const root = projectCtxNode(runtime, rootPath);
  if (!root) return;

  const ancestors = new Set<object>();

  const visit = (node: CtxNodeProjection, depth: number): boolean => {
    const decision = visitor(node, depth) ?? 'continue';
    if (decision === 'stop') return false;
    if (decision === 'skip' || !node.hasChildren) return true;

    if (runtime.ctx2) {
      // CTX2 ancestry is a physical tree. Own scalar/undefined values do not
      // determine whether a node has children, nor introduce value cycles.
      for (const child of projectCtxChildren(runtime, node.path)) {
        if (!visit(child, depth + 1)) return false;
      }
      return true;
    }

    const value = node.value;
    if (!value || typeof value !== 'object') return true;
    if (ancestors.has(value)) return true;

    ancestors.add(value);
    try {
      for (const child of projectCtxChildren(runtime, node.path)) {
        if (!visit(child, depth + 1)) return false;
      }
    } finally {
      ancestors.delete(value);
    }

    return true;
  };

  visit(root, 0);
}

/** Native metadata comes from the existing CTX2 registry, never inferred raw objects. */
function projectCtx2NodeProperties(ctx2: Ctx2, path: string): CtxNodePropertiesProjection {
  const node = ctx2.getNode(path);
  if (!node)
    return Object.freeze({
      main: [],
      properties: [],
      attributes: [],
      subscribers: [],
      subscriberRegistrations: [],
    });
  const value = node.getValue();
  const children = node.getChildren();
  const main: CtxPropertyRow[] = [
    { name: 'Kind', value: node.getKind() ?? 'unspecified' },
    { name: 'Type', value: safeNativeNodeType(node) },
    { name: 'Watchable', value: 'yes' },
    { name: 'JavaScript type', value: safeNativeNodeJsType(node) },
    {
      name: 'Value',
      value: value !== null && typeof value === 'object' ? '' : propertyValue(value),
    },
    { name: 'Children', value: String(children.length) },
    { name: 'Revision', value: String(ctx2.getRevision()) },
  ];
  if (node === ctx2.getRoot()) {
    const totals = ctx2.statistics();
    main.push({ name: 'Logical nodes', value: String(totals.nodes) });
    main.push({ name: 'Logical bytes (estimate)', value: String(totals.bytes) });
  }
  const nativeRegistrations = ctx2.subscriptionInfo(node.getPath());
  const subscribers: CtxViewerSubscriptionInfo[] = nativeRegistrations.map((entry) =>
    Object.freeze({
      id: entry.id,
      label: entry.label,
      path: entry.target === '*' ? null : entry.target,
      recursive: entry.includeDescendants,
    }),
  );
  const registrations: CtxSubscriberProjection[] = nativeRegistrations.map((entry, i) =>
    Object.freeze({
      ...subscribers[i]!,
      targetType: entry.targetType,
      eventType: entry.eventType,
      async: entry.async,
      // Positional path registrations bind to the CURRENT physical node.
      // Compare node identity, not `ctx.rows[0]` against `ctx.rows.A` text.
      match:
        entry.eventType === '*'
          ? 'global'
          : ctx2.getNode(entry.target) === node
            ? 'direct'
            : 'dependent',
      displayPath: entry.target === '*' ? '*' : formatCtxPath(entry.target),
    }),
  );
  return Object.freeze({
    main: Object.freeze(main),
    properties: Object.freeze([]),
    attributes: Object.freeze([]),
    subscribers: Object.freeze(subscribers),
    subscriberRegistrations: Object.freeze(registrations),
  });
}

/** A captured diagnostic value is not a watchable CTX node. Do not invent
 * revisions, subscriptions, canonical root aliases or mutable metadata for it. */
function projectSnapshotNodeProperties(
  source: CtxTreeSource,
  path: string,
): CtxNodePropertiesProjection {
  const node = projectCtxNode(source, path);
  if (!node)
    return Object.freeze({
      main: [],
      properties: [],
      attributes: [],
      subscribers: [],
      subscriberRegistrations: [],
    });
  const value = node.value;
  const main: CtxPropertyRow[] = [
    { name: 'Kind', value: node.kind },
    { name: 'Type', value: node.type },
    { name: 'Watchable', value: 'no' },
    { name: 'JavaScript type', value: node.javascriptType },
    {
      name: 'Value',
      value: value !== null && typeof value === 'object' ? '' : propertyValue(value),
    },
    { name: 'Children', value: String(node.childCount) },
  ];
  const properties: CtxPropertyRow[] = [];
  const attributes: CtxPropertyRow[] = [];
  if (node.calculated && value && typeof value === 'object') {
    properties.push({
      name: 'Expression',
      value: String((value as Record<string, unknown>).expression ?? ''),
    });
    attributes.push({ name: 'Calculated', value: 'yes' });
  }
  if (node.pointer && value && typeof value === 'object') {
    properties.push({
      name: 'Pointer value',
      value: displayValue((value as Record<string, unknown>).value),
    });
    attributes.push({ name: 'Pointer', value: 'yes' });
  }
  return Object.freeze({
    main: Object.freeze(main),
    properties: Object.freeze(properties),
    attributes: Object.freeze(attributes),
    subscribers: Object.freeze([]),
    subscriberRegistrations: Object.freeze([]),
  });
}

/** Modern viewer: live native CTX2 or detached API snapshots only. */
export function projectCtxNodeProperties(
  runtime: CtxTreeSource,
  path: string,
): CtxNodePropertiesProjection {
  if (runtime.ctx2) return projectCtx2NodeProperties(runtime.ctx2, path);
  if (runtime.snapshot) return projectSnapshotNodeProperties(runtime, path);
  throw new Error('CTX viewer requires a native CTX2 or detached snapshot source');
}

export type CtxSearchMode = 'key' | 'value' | 'both';
export type CtxSearchSyntax = 'wildcard' | 'regex';

export interface CtxSearchOptions {
  readonly mode?: CtxSearchMode;
  readonly syntax?: CtxSearchSyntax;
  readonly limit?: number;
}

function wildcardPattern(term: string): string {
  return term
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
}

function searchMatcher(
  query: string,
  syntax: CtxSearchSyntax,
): ((candidate: string) => boolean) | null {
  const term = query.trim();
  if (!term) return null;

  if (syntax === 'regex') {
    try {
      const regex = new RegExp(term, 'i');
      return (candidate) => regex.test(candidate);
    } catch {
      return null;
    }
  }

  if (term.includes('*') || term.includes('?')) {
    const regex = new RegExp(`^${wildcardPattern(term)}$`, 'i');
    return (candidate) => regex.test(candidate);
  }

  const normalized = term.toLocaleLowerCase();
  return (candidate) => candidate.toLocaleLowerCase().includes(normalized);
}

function searchableValue(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  return '';
}

export function searchCtx(
  runtime: CtxTreeSource,
  rootPath: string,
  query: string,
  options: CtxSearchOptions = {},
): readonly CtxSearchResult[] {
  const matcher = searchMatcher(query, options.syntax ?? 'wildcard');
  if (!matcher) return [];

  const mode = options.mode ?? 'both';
  const limit = Math.max(1, options.limit ?? 250);
  const results: CtxSearchResult[] = [];

  visitCtxTree(runtime, rootPath, (node) => {
    if (results.length >= limit) return 'stop';
    const key = node.path === rootPath && rootPath !== 'ctx' ? rootPath : node.key;
    const byKey = mode !== 'value' && matcher(key);
    const byValue = mode !== 'key' && matcher(searchableValue(node.value));
    if (byKey || byValue) {
      results.push(Object.freeze({ path: node.path, key, preview: node.preview }));
      if (results.length >= limit) return 'stop';
    }
    return 'continue';
  });

  return Object.freeze(results);
}

export function formatCtxValue(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    try {
      return String(value);
    } catch {
      return '[Unavailable]';
    }
  }
}
