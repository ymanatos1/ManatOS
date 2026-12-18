/** Stage 15C native embedded-component ownership.
 * Reuses the public component contracts and semantic-layout writer. Descriptors
 * are private authoring handles; all live layout/data/status facts are read
 * from actual CTX2 nodes, never a mirrored raw ContextTreeRuntime.
 * The host calls mountRoot() inside the 15B outer consolidated preparation,
 * attach() only after successful publication, then dispose() at business close.
 */
import { type Ctx2, type Ctx2Node } from '@manatos/shared/context2';
import { tokenizeContextPath, appendContextPathMember } from '@manatos/shared/modern';
import {
  type UiEmbeddedComponent,
  type UiEmbeddedContextBinding,
  type UiEmbeddedServiceResolver,
  type UiComponentServiceToken,
  type UiEmbeddedInteractionEvent,
  type UiEmbeddedDispatchResult,
  type UiEmbeddedEffect,
  type UiEmbeddedActionEvent,
  type UiEmbeddedLayoutWriter,
  type UiSemanticContentDefinition,
  type UiSemanticLayoutNode,
  type UiEmbeddedRegistration,
  UiEmbeddedComponentRegistry,
} from '../component.js';
import { UI_LAYOUT_NODE_PROPERTIES, validateUiSemanticLayoutMember } from '../layout/node.js';
import { createUiSemanticLayoutWriter } from '../layout/writer.js';
import { appendUiSemanticLayoutPath } from '../layout/path.js';
import type { Ctx2UiSurfaceNodes } from './ctx2-surface-runtime.js';
import { Ctx2UiSurfaceRuntime } from './ctx2-surface-runtime.js';

interface Mounted {
  readonly definition: UiSemanticContentDefinition;
  readonly component: UiEmbeddedComponent;
  readonly path: string;
  readonly dataPath: string;
  readonly statusPath: string | null;
  readonly parentPath: string | null;
  readonly facade: UiSemanticLayoutNode;
  readonly writer: UiEmbeddedLayoutWriter;
  readonly services: UiEmbeddedServiceResolver;
  attached: boolean;
}
export interface Ctx2UiEmbeddedOptions {
  /** The existing renderer-specific semantic descriptor factory. */
  readonly createNode: (
    kind: string,
    id: string,
    elementId: string,
    field?: string,
  ) => UiSemanticLayoutNode;
  readonly services?: ReadonlyMap<symbol, unknown>;
  readonly tabId?: (layoutPath: string) => string;
  /** Optional native error aggregate, owned by State. */
  readonly errorsNode?: Ctx2Node;
}
function isWithin(ancestor: string, path: string): boolean {
  return path === ancestor || path.startsWith(ancestor + '.') || path.startsWith(ancestor + '[');
}
function safeKey(key: string): void {
  validateUiSemanticLayoutMember(key);
}
/** Canonical CTX paths can end in [\"hyphenated-id\"], not only .member. */
function splitNativePath(path: string): { parent: string; key: string } {
  const parts = [...tokenizeContextPath(path)];
  const key = parts.pop();
  if (typeof key !== 'string' || !parts.length)
    throw new Error('Invalid native layout member path: ' + path);
  safeKey(key);
  return {
    parent: parts.reduce<string>((at, name) => appendContextPathMember(at, name), 'ctx'),
    key,
  };
}
function descriptor(node: UiSemanticLayoutNode): Readonly<Record<string, unknown>> {
  const props = Object.getOwnPropertyDescriptor(node, UI_LAYOUT_NODE_PROPERTIES);
  if (!props || !('value' in props) || !props.value || typeof props.value !== 'object')
    throw new Error('Embedded layout node has no valid semantic metadata');
  const data = props.value as Record<string, unknown>;
  if (typeof data.kind !== 'string' || !data.kind || typeof data.key !== 'string')
    throw new Error('Embedded layout metadata requires kind and key');
  return Object.freeze({ ...data });
}
function bindingPath(level: string, path: string): string {
  if (!/^(?:data|state)(?:\.[A-Za-z][A-Za-z0-9]*|\[\d+\])+$/.test(path))
    throw new Error('Invalid embedded CTX2 binding: ' + path);
  for (const key of tokenizeContextPath('ctx.' + path)) if (typeof key === 'string') safeKey(key);
  return level + '.' + path;
}
function live(context: Ctx2, node: Ctx2Node): boolean {
  try {
    return context.getNode(node.getPath()) === node;
  } catch {
    return false;
  }
}
/** A read projection is made only on demand; no persistent raw data mirror. */
function snapshot(node: Ctx2Node, depth = 0): unknown {
  if (depth > 24) throw new Error('Embedded CTX2 read exceeds nesting limit');
  // Named List rows are physical children in CTX2 ordinal order. Existing
  if (node.getStructuralShape() !== undefined) return node.snapshotValue();
  // List embedded controls expect their read-only binding as an ordered array;
  // construct that projection only on demand, never store a raw row mirror.
  if (node.getKind() === 'ui-list-rows')
    return node.getChildren().map((child) => snapshot(child, depth + 1));
  const children = node.getChildren();
  if (children.length) {
    const value: Record<string, unknown> = Object.create(null);
    for (const child of children) value[String(child.getName())] = snapshot(child, depth + 1);
    return value;
  }
  const value = node.getValue();
  return value === undefined ? undefined : structuredClone(value);
}

export class Ctx2UiEmbeddedRuntime {
  readonly #context: Ctx2;
  readonly #nodes: Ctx2UiSurfaceNodes;
  readonly #registry: UiEmbeddedComponentRegistry;
  readonly #options: Ctx2UiEmbeddedOptions;
  readonly #instances: Mounted[] = [];
  readonly #byPath = new Map<string, Mounted>();
  readonly #facades = new Map<string, UiSemanticLayoutNode>();
  readonly #resources = new Map<string, string>();
  #replacement: {
    path: string;
    oldMounted: Mounted[];
    created: Mounted[];
    facades: Map<string, UiSemanticLayoutNode>;
  } | null = null;
  readonly #retiredFacades = new WeakSet<UiSemanticLayoutNode>();
  #stopNative: (() => void) | null = null;
  #stopOwner: (() => void) | null = null;
  #attached = false;
  #disposed = false;
  #presentationDepth = 0;
  readonly #pendingPresentationRoots = new Set<string>();

  constructor(
    context: Ctx2,
    nodes: Ctx2UiSurfaceNodes,
    registry: UiEmbeddedComponentRegistry,
    options: Ctx2UiEmbeddedOptions,
  ) {
    if (
      !live(context, nodes.level) ||
      nodes.level.getChild('layout') !== nodes.layout ||
      nodes.level.getChild('data') !== nodes.data ||
      nodes.level.getChild('state') !== nodes.state
    )
      throw new Error('Native embedded surface owner detached or malformed');
    if (
      options.errorsNode &&
      (!live(context, options.errorsNode) || options.errorsNode.getParent() !== nodes.state)
    )
      throw new Error('Native embedded error owner must belong to this State');
    this.#context = context;
    this.#nodes = nodes;
    this.#registry = registry;
    this.#options = options;
    // A root/ancestor physical delete releases components even when the browser
    // never calls the explicit Page/Popup business disposer.
    this.#stopOwner = nodes.level.subscribe('deleting', () => this.dispose(), {
      includeDescendants: false,
      label: 'native-ui:embedded-owner',
    });
  }
  get isDisposed(): boolean {
    return this.#disposed || !live(this.#context, this.#nodes.level);
  }
  #ensureActive(): void {
    if (this.isDisposed) throw new Error('Native embedded owner disposed or detached');
  }
  #read(path: string): unknown {
    this.#ensureActive();
    if (!isWithin(this.#nodes.level.getPath(), path))
      throw new Error('Embedded read outside owned level');
    const node = this.#context.getNode(path);
    return node ? snapshot(node) : undefined;
  }
  #initResource(entry: UiEmbeddedRegistration): void {
    const resource = entry.resource;
    if (!resource) return;
    const status =
      typeof entry.statusPath === 'string' ? entry.statusPath : `state.${resource.name}`;
    const statusPath = bindingPath(this.#nodes.level.getPath(), status);
    const previous = this.#resources.get(resource.name);
    if (previous) {
      if (previous !== statusPath) throw new Error('Conflicting native resource');
      return;
    }
    if (this.#attached)
      throw new Error('Native embedded resource cannot be declared after publication');
    const key = status.slice('state.'.length);
    if (!/^state\.[A-Za-z][A-Za-z0-9]*$/.test(status) || this.#nodes.state.getChild(key))
      throw new Error('Native resource state conflict: ' + status);
    const cloned = structuredClone(resource.initialValue);
    const resources =
      this.#nodes.data.getChild('resources') ??
      this.#nodes.data.addChild('resources', undefined, null, 'ui-resources');
    const runtime =
      resources.getChild('runtime') ??
      resources.addChild('runtime', undefined, null, 'ui-resources-runtime');
    if (runtime.getChild(resource.name)) throw new Error('Native resource value conflict');
    runtime.addChild(resource.name, cloned as import('@manatos/shared/context2').CtxValue);
    const node = this.#nodes.state.addChild(key, undefined, null, 'ui-resource-status');
    node.addChild('status', resource.initialStatus ?? 'idle');
    node.addChild('error', null);
    this.#resources.set(resource.name, statusPath);
  }
  #publish(path: string, facade: UiSemanticLayoutNode): Ctx2Node {
    if (!isWithin(this.#nodes.layout.getPath(), path))
      throw new Error('Embedded layout escapes owning surface');
    const meta = descriptor(facade);
    const physical =
      path === this.#nodes.layout.getPath() ? this.#nodes.layout : this.#context.getNode(path);
    if (physical) {
      if (path !== this.#nodes.layout.getPath() && this.#facades.get(path) !== facade)
        throw new Error('Duplicate native embedded layout node: ' + path);
      if (path === this.#nodes.layout.getPath()) physical.setValue(meta);
      return physical;
    }
    const { parent: parentPath, key } = splitNativePath(path);
    const parent = this.#context.getNode(parentPath);
    if (!parent || !isWithin(this.#nodes.layout.getPath(), parentPath))
      throw new Error('Missing native embedded parent node: ' + path);
    safeKey(key);
    const child = parent.addChild(key, meta, null, 'ui-layout-node');
    this.#facades.set(path, facade);
    for (const [name, descendant] of Object.entries(facade)) {
      safeKey(name);
      this.#publish(appendUiSemanticLayoutPath(path, [name]), descendant);
    }
    return child;
  }
  #writer(
    path: string,
    facade: UiSemanticLayoutNode,
  ): { writer: UiEmbeddedLayoutWriter; finishInitial: () => void } {
    const session = createUiSemanticLayoutWriter(
      path,
      facade,
      {
        createNode: (kind, key, selector, field) =>
          this.#options.createNode(kind, key, selector, field),
        mountComponent: (definition, location) => this.#mount(definition, location),
        reuseComponent: (definition, location) => {
          const item = this.#byPath.get(location);
          if (
            !item ||
            item.definition.kind !== definition.kind ||
            item.definition.id !== definition.id
          )
            throw new Error('Conflicting native embedded component: ' + location);
          return item.facade;
        },
        addNode: (parent, key, child) => {
          this.#ensureActive();
          safeKey(key);
          const at = appendUiSemanticLayoutPath(parent, [key]);
          const stage = this.#replacement;
          if (stage && isWithin(stage.path, parent)) {
            const draftParent = stage.facades.get(parent);
            if (!draftParent) throw new Error('Native replacement draft parent not owned');
            if (Object.hasOwn(draftParent, key))
              throw new Error('Duplicate native replacement draft child');
            draftParent[key] = child;
            stage.facades.set(at, child);
            return;
          }
          if (!this.#context.getNode(parent)) throw new Error('Native layout parent retired');
          const mounted = this.#facades.get(parent);
          const before = this.#context.getNode(at);
          try {
            this.#publish(at, child);
            // Descriptor-only authoring handles (never data/CTX authority).
            if (mounted) mounted[key] = child;
          } catch (error) {
            // A component callback can fail after adding a native descendant.
            // Never leave a half-authored layout with a supposedly live owner.
            if (!before) {
              try {
                this.#context.getNode(at)?.delete();
              } catch {
                // A retired physical node may reject cleanup; preserve the mount failure.
              }
            }
            this.dispose();
            throw error;
          }
        },
        getNode: (location) => this.#facades.get(location),
        setNode: (location, child) => {
          this.#ensureActive();
          const current = this.#context.getNode(location);
          if (!current || !this.#facades.has(location))
            throw new Error('Native layout target retired');
          const prior = descriptor(this.#facades.get(location)!);
          const replacement = descriptor(child);
          const prepare = (node: UiSemanticLayoutNode): void => {
            descriptor(node);
            for (const [key, value] of Object.entries(node)) {
              safeKey(key);
              if (!value || typeof value !== 'object' || Array.isArray(value))
                throw new Error('Invalid embedded layout descendant');
              prepare(value);
            }
          };
          prepare(child);
          if (prior.kind !== replacement.kind || prior.key !== replacement.key)
            throw new Error('Cannot change immutable native layout semantic identity');
          const stage = this.#replacement;
          const old =
            stage?.path === location
              ? stage.oldMounted
              : this.#instances.filter(
                  (item) => item.path !== location && isWithin(location, item.path),
                );
          if (!current.resetChildren(replacement))
            throw new Error('Native layout replacement denied');
          try {
            if (this.#context.getNode(location) !== current)
              throw new Error('Native layout owner replaced during publication');
            for (const [key, value] of [...this.#facades])
              if (isWithin(location, key)) {
                this.#retiredFacades.add(value);
                this.#facades.delete(key);
              }
            this.#facades.set(location, child);
            const { parent: parentPath, key } = splitNativePath(location);
            const parent = this.#facades.get(parentPath);
            if (parent) parent[key] = child;
            for (const [name, next] of Object.entries(child))
              this.#publish(appendUiSemanticLayoutPath(location, [name]), next);
            for (const item of [...old].reverse()) this.#retire(item);
            if (stage?.path === location && this.#attached) {
              for (const item of stage.created) {
                this.#ensureActive();
                if (this.#context.getNode(item.path) === null)
                  throw new Error('Mounted replacement component is not attached');
                if (!item.attached) {
                  item.component.onAttached?.();
                  this.#ensureActive();
                  item.attached = true;
                }
              }
            }
          } catch (error) {
            // CTX2 is not transactional: a committed deletion cannot roll back.
            // Explicitly retire this embedded owner rather than exposing partial
            // layout as healthy content following a failed reconciliation.
            try {
              if (live(this.#context, this.#nodes.layout))
                this.#nodes.layout.resetChildren(undefined);
            } finally {
              this.dispose();
            }
            throw error;
          }
        },
      },
      true,
    );
    const base = session.writer;
    return {
      writer: {
        add: (parent, key, kind, elementId, field) => {
          this.#ensureActive();
          if (this.#retiredFacades.has(parent))
            throw new Error('Retired embedded layout authoring handle');
          return base.add(parent, key, kind, elementId, field);
        },
        mount: (parent, definition, members) => {
          this.#ensureActive();
          if (this.#retiredFacades.has(parent))
            throw new Error('Retired embedded layout authoring handle');
          return base.mount(parent, definition, members);
        },
        replaceChildren: (members, populate) => {
          this.#ensureActive();
          if (this.#replacement)
            throw new Error('Nested embedded layout replacements are not supported');
          const at = appendUiSemanticLayoutPath(path, members);
          const stage = {
            path: at,
            oldMounted: this.#instances.filter(
              (item) => item.path !== at && isWithin(at, item.path),
            ),
            created: [] as Mounted[],
            facades: new Map<string, UiSemanticLayoutNode>(),
          };
          this.#replacement = stage;
          try {
            return base.replaceChildren(members, populate);
          } catch (error) {
            if (!this.isDisposed) {
              // A failed draft never altered the physical subtree. Restore all
              // logical component owners it may have temporarily shadowed.
              for (const item of [...stage.created].reverse()) this.#retire(item);
              for (const item of stage.oldMounted) this.#byPath.set(item.path, item);
            }
            throw error;
          } finally {
            this.#replacement = null;
          }
        },
      },
      finishInitial: session.finishInitial,
    };
  }
  #retire(item: Mounted): void {
    const index = this.#instances.indexOf(item);
    if (index >= 0) this.#instances.splice(index, 1);
    if (this.#byPath.get(item.path) === item) this.#byPath.delete(item.path);
    try {
      item.component.dispose?.();
    } catch {
      /* independent owned cleanup */
    }
  }
  /** Resolve the nearest registered strict ancestor by path, as in the legacy
   * embedded runtime. An old instance at the same path may remain registered
   * while its replacement is being prepared; it is never the new parent.
   */
  #nearestAncestor(path: string): Mounted | null {
    let prefix = 'ctx';
    let nearest: Mounted | null = null;
    for (const member of tokenizeContextPath(path)) {
      prefix = appendContextPathMember(prefix, member);
      if (prefix === path) break;
      const mounted = this.#byPath.get(prefix);
      if (mounted) nearest = mounted;
    }
    return nearest;
  }
  #mount(
    definition: UiSemanticContentDefinition,
    path: string,
    supplied?: UiSemanticLayoutNode,
  ): UiSemanticLayoutNode {
    this.#ensureActive();
    const stage = this.#replacement;
    const staged = !!stage && isWithin(stage.path, path);
    if (this.#byPath.has(path) && !(staged && stage!.oldMounted.some((item) => item.path === path)))
      throw new Error('Native embedded component already mounted: ' + path);
    const entry = this.#registry.get(definition.kind);
    if (!entry) throw new Error('Unregistered embedded component: ' + definition.kind);
    this.#initResource(entry);
    const data = bindingPath(
      this.#nodes.level.getPath(),
      typeof entry.dataPath === 'function' ? entry.dataPath(definition) : entry.dataPath,
    );
    const statusMember =
      typeof entry.statusPath === 'function'
        ? entry.statusPath(definition)
        : (entry.statusPath ?? (entry.resource ? `state.${entry.resource.name}` : undefined));
    const status = statusMember ? bindingPath(this.#nodes.level.getPath(), statusMember) : null;
    const component = entry.create(definition);
    // Host-neutral components may declare their actual DOM selector in their
    // definition instead of createLayoutNode().  Never substitute the semantic
    // component ID for that selector: it makes e.g. ListHeader, ListPagination,
    // ListRow and related Entry components unhighlightable in native CTX2.
    const declared = definition as UiSemanticContentDefinition & {
      selector?: unknown;
      field?: unknown;
    };
    const facade =
      supplied ??
      component.createLayoutNode?.() ??
      this.#options.createNode(
        definition.kind,
        definition.id,
        typeof declared.selector === 'string' ? declared.selector : definition.id,
        typeof declared.field === 'string' ? declared.field : undefined,
      );
    const parent = this.#nearestAncestor(path);
    const inherited: UiEmbeddedServiceResolver = parent?.services ?? {
      resolve: <T>(token: UiComponentServiceToken<T>): T | undefined =>
        this.#options.services?.get(token.id) as T | undefined,
    };
    const binding: UiEmbeddedContextBinding = {
      dataPath: data,
      statusPath: status,
      layoutPath: path,
      parentLayoutPath: parent?.path ?? null,
      services: inherited,
      ...(this.#options.tabId ? { tabId: this.#options.tabId(path) } : {}),
      readData: <T = unknown>() => this.#read(data) as T | undefined,
      readStatus: <T = unknown>() => (status ? (this.#read(status) as T | undefined) : undefined),
    };
    const before = this.#instances.length;
    try {
      component.bindContext(binding);
      const provided = component.provideServices?.();
      const services: UiEmbeddedServiceResolver = provided
        ? {
            resolve: <T>(token: UiComponentServiceToken<T>): T | undefined =>
              (provided.has(token.id) ? provided.get(token.id) : inherited.resolve(token)) as
                T | undefined,
          }
        : inherited;
      const session = this.#writer(path, facade);
      const writer = session.writer;
      const item: Mounted = {
        definition,
        component,
        path,
        dataPath: data,
        statusPath: status,
        parentPath: parent?.path ?? null,
        facade,
        writer,
        services,
        attached: false,
      };
      this.#instances.push(item);
      this.#byPath.set(path, item);
      if (staged) {
        stage!.created.push(item);
        stage!.facades.set(path, facade);
      } else {
        this.#facades.set(path, facade);
        this.#publish(path, facade);
      }
      component.populateLayout(facade, writer);
      session.finishInitial();
      if (this.#attached && !staged) {
        component.onAttached?.();
        item.attached = true;
      }
      return facade;
    } catch (error) {
      const created = this.#instances.splice(before);
      for (const item of [...created].reverse()) {
        if (this.#byPath.get(item.path) === item) this.#byPath.delete(item.path);
        try {
          item.component.dispose?.();
        } catch {
          // Dispose remaining components even if one already failed.
        }
      }
      if (!created.some((item) => item.component === component))
        try {
          component.dispose?.();
        } catch {
          // Dispose remaining components even if one already failed.
        }
      if (staged) {
        for (const item of created) {
          stage!.created.splice(stage!.created.indexOf(item), 1);
          stage!.facades.delete(item.path);
          const original = stage!.oldMounted.find((old) => old.path === item.path);
          if (original) this.#byPath.set(item.path, original);
        }
        throw error;
      }
      // A failed mount may already have published some physical layout
      // descendants. The owner is not usable afterward; retire all of its
      // components and clear only the layout/resources it actually owns.
      try {
        if (live(this.#context, this.#nodes.layout)) this.#nodes.layout.resetChildren(undefined);
        for (const [name, statusPath] of this.#resources) {
          this.#context.getNode(statusPath)?.delete();
          this.#nodes.data.getNode('.resources.runtime.' + name)?.delete();
        }
        const runtime = this.#nodes.data.getNode('.resources.runtime');
        if (runtime?.getChildren().length === 0) runtime.delete();
        const resources = this.#nodes.data.getChild('resources');
        if (resources?.getChildren().length === 0) resources.delete();
      } finally {
        this.dispose();
      }
      throw error;
    }
  }
  mountRoot(
    definition: UiSemanticContentDefinition,
    layout?: UiSemanticLayoutNode,
    rootMember?: string,
  ): void {
    this.#ensureActive();
    if (this.#instances.length || this.#attached)
      throw new Error('Native embedded root already mounted');
    if (this.#context.getNotificationMode() !== 'consolidated')
      throw new Error(
        'Native embedded initial layout requires consolidated Page/Popup preparation',
      );
    // Optional explicit semantic root. List retains the original layout-root
    // placement; Entry needs layout.Entry.EntryTabs for its existing renderer
    // and transition validation contract. This is the SAME physical CTX2 tree.
    if (rootMember !== undefined) safeKey(rootMember);
    const rootPath =
      this.#nodes.layout.getPath() + (rootMember === undefined ? '' : '.' + rootMember);
    this.#mount(definition, rootPath, layout);
  }
  attach(surface: Ctx2UiSurfaceRuntime): void {
    this.#ensureActive();
    if (this.#attached) throw new Error('Native embedded surface already attached');
    if (surface.nodes.level !== this.#nodes.level || !surface.isActive)
      throw new Error('Foreign or retired native embedded surface');
    this.#attached = true;
    try {
      this.#stopNative = surface.subscribe((_nodes, event) => {
        if (this.isDisposed) return;
        if (this.#presentationDepth) {
          // CTX2 publishes committed 'deleted' segments during a consolidated
          // replace. Do not repeatedly remount semantic rows/cells against
          // an incomplete List; native CTX2 subscribers still see every event.
          for (const path of event.paths) {
            for (const owner of [
              this.#nodes.control,
              this.#nodes.state,
              this.#nodes.layout,
              this.#nodes.data,
            ]) {
              // An external native delete may have retired a namespace before
              // this persistent owner callback receives the completed event.
              let namespace: string;
              try {
                namespace = owner.getPath();
              } catch {
                continue;
              }
              if (isWithin(namespace, path)) this.#pendingPresentationRoots.add(namespace);
            }
          }
          return;
        }
        this.#notifyComponents(event.paths);
      }, 'native-ui:embedded-data');
      for (const item of [...this.#instances])
        if (!item.attached) {
          this.#ensureActive();
          item.component.onAttached?.();
          this.#ensureActive();
          item.attached = true;
        }
    } catch (error) {
      this.dispose();
      throw error;
    }
  }
  /** Coalesce only presentation callbacks, never native CTX2 mutations or
   * causal notifications. A single List query publication must reconcile its
   * semantic row/cell components after *all* named rows are fully attached.
   * The callback is synchronous; no await crosses the caller's CTX2 session.
   */
  withCoordinatedPresentation<T>(work: () => T): T {
    this.#ensureActive();
    if (typeof work !== 'function' || work.constructor.name === 'AsyncFunction')
      throw new Error('Native embedded publication must be synchronous');
    this.#presentationDepth++;
    let completed = false;
    try {
      const result = work();
      if (result && typeof (result as { then?: unknown }).then === 'function')
        throw new Error('Native embedded publication returned a Promise');
      completed = true;
      return result;
    } finally {
      this.#presentationDepth--;
      if (!this.#presentationDepth) {
        const paths = [...this.#pendingPresentationRoots];
        this.#pendingPresentationRoots.clear();
        if (completed && !this.isDisposed && paths.length) this.#notifyComponents(paths);
      }
    }
  }

  /**
   * Native equivalent of the existing embedded tab reconciliation. Revisit only
   * mounted static components; dynamic components retain their own native data
   * subscriptions. Reuse the SAME semantic descriptors and component instances.
   */
  reconcile(prefix: string): void {
    this.#ensureActive();
    const scope = prefix.endsWith('.') ? prefix.slice(0, -1) : prefix;
    if (!isWithin(this.#nodes.layout.getPath(), scope))
      throw new Error('Native embedded reconciliation escapes owned layout');
    const repair = (facade: UiSemanticLayoutNode, path: string): void => {
      for (const [key, child] of Object.entries(facade)) {
        safeKey(key);
        const next = appendUiSemanticLayoutPath(path, [key]);
        if (!this.#context.getNode(next)) this.#publish(next, child);
        else repair(child, next);
      }
    };
    for (const item of [...this.#instances]) {
      if (
        !isWithin(scope, item.path) ||
        item.component.onDataChanged ||
        this.#byPath.get(item.path) !== item
      )
        continue;
      const facade = this.#facades.get(item.path);
      if (!facade || !this.#context.getNode(item.path))
        throw new Error('Native embedded reconciliation requires live mounted component');
      const session = this.#writer(item.path, facade);
      try {
        item.component.populateLayout(facade, session.writer);
      } finally {
        session.finishInitial();
      }
      repair(facade, item.path);
    }
  }

  #notifyComponents(paths: readonly string[]): void {
    if (this.isDisposed) return;
    for (const item of [...this.#instances]) {
      if (!item.component.onDataChanged) continue;
      const relevant = paths.some(
        (path) =>
          isWithin(item.dataPath, path) ||
          isWithin(path, item.dataPath) ||
          (item.statusPath !== null &&
            (isWithin(item.statusPath, path) || isWithin(path, item.statusPath))),
      );
      if (this.isDisposed) return;
      if (relevant && this.#byPath.get(item.path) === item) {
        try {
          item.component.onDataChanged(paths, item.writer);
          this.#setError(item.path, null);
        } catch (error) {
          this.#setError(item.path, error instanceof Error ? error.message : String(error));
        }
      }
    }
  }

  #setError(path: string, message: string | null): void {
    const node = this.#options.errorsNode;
    if (!node || this.isDisposed || !live(this.#context, node)) return;
    const old = node.snapshotValue();
    const next: Record<string, string> =
      old && typeof old === 'object' && !Array.isArray(old)
        ? { ...(old as Record<string, string>) }
        : {};
    if (message === null) delete next[path];
    else next[path] = message;
    const unchanged =
      old &&
      typeof old === 'object' &&
      !Array.isArray(old) &&
      Object.keys(old).length === Object.keys(next).length &&
      Object.entries(next).every(([key, val]) => (old as Record<string, unknown>)[key] === val);
    if (!unchanged) {
      if (node.getStructuralShape() !== undefined) node.reconcile(next);
      else node.setValue(next);
    }
  }
  /** Only current, physically attached registered components can be selected.
   * Like the legacy registry, this returns an identity for the caller to
   * revalidate after a view reconciliation; it never grants mutation rights.
   */
  findComponentPath(
    matches: (definition: UiSemanticContentDefinition, path: string) => boolean,
  ): string | null {
    this.#ensureActive();
    for (const item of this.#instances) {
      if (this.#byPath.get(item.path) !== item || !this.#context.getNode(item.path)) continue;
      if (matches(item.definition, item.path)) return item.path;
    }
    return null;
  }
  /** A replaced or retired registration cannot authorize a stale Field. */
  definitionAt(path: string): UiSemanticContentDefinition | undefined {
    if (this.#disposed) return undefined;
    const item = this.#byPath.get(path);
    return item && this.#context.getNode(path) ? item.definition : undefined;
  }
  /** Preserve multi-owner Field Tools policy without making an alternate
   * Entry mutation path. Only return effects; Entry validates/applies them.
   */
  dispatchAction(
    event: UiEmbeddedActionEvent,
    ownsEvent: (definition: UiSemanticContentDefinition) => boolean,
  ): readonly UiEmbeddedEffect[] {
    this.#ensureActive();
    const effects: UiEmbeddedEffect[] = [];
    for (const item of [...this.#instances]) {
      if (this.#byPath.get(item.path) !== item || !this.#context.getNode(item.path)) continue;
      if (!ownsEvent(item.definition)) continue;
      const effect = item.component.handleAction?.(event);
      this.#ensureActive();
      if (effect) effects.push(effect);
    }
    return effects;
  }
  dispatchEvent(targetPath: string, event: UiEmbeddedInteractionEvent): UiEmbeddedDispatchResult {
    this.#ensureActive();
    if (!isWithin(this.#nodes.layout.getPath(), targetPath) || !this.#context.getNode(targetPath))
      throw new Error('Native embedded event target outside attached layout');
    let current: Mounted | undefined = this.#byPath.get(targetPath);
    while (!current && targetPath !== this.#nodes.layout.getPath()) {
      targetPath = splitNativePath(targetPath).parent;
      current = this.#byPath.get(targetPath);
    }
    const effects: UiEmbeddedEffect[] = [];
    let handled = false,
      consumed = false,
      preventDefault = false;
    while (current) {
      // Event callbacks can retire or replace components synchronously.
      if (this.#disposed || this.#byPath.get(current.path) !== current) break;
      const parentPath = current.parentPath;
      if (parentPath && (parentPath === current.path || !isWithin(parentPath, current.path)))
        throw new Error('Invalid native embedded event ancestry: ' + current.path);
      // Capture the current parent identity before invoking user callbacks:
      // a newly registered replacement is not part of this event's route.
      const parent = parentPath ? this.#byPath.get(parentPath) : undefined;
      let result = current.component.handleEvent?.(event);
      if (
        !result &&
        !this.#disposed &&
        this.#byPath.get(current.path) === current &&
        event.type === 'control-input' &&
        event.control &&
        event.value !== undefined
      ) {
        const effect = current.component.handleControl?.({
          type: 'control-input',
          control: event.control,
          value: event.value,
          ...(event.completed === undefined ? {} : { completed: event.completed }),
          ...(event.checked === undefined ? {} : { checked: event.checked }),
          ...(event.field === undefined ? {} : { field: event.field }),
        });
        if (effect) result = { handled: true, effects: [effect] };
      }
      if (
        !result &&
        !this.#disposed &&
        this.#byPath.get(current.path) === current &&
        event.type === 'action' &&
        event.action
      ) {
        const effect = current.component.handleAction?.({
          type: 'action',
          action: event.action,
          ...(event.field === undefined ? {} : { field: event.field }),
        });
        if (effect) result = { handled: true, effects: [effect] };
      }
      if (result) {
        handled ||= result.handled === true || result.consume === true || !!result.effects?.length;
        consumed ||= result.consume === true;
        preventDefault ||= result.preventDefault === true;
        if (result.effects) effects.push(...result.effects);
      }
      if (consumed || this.#disposed || this.#byPath.get(current.path) !== current) break;
      if (parent && this.#byPath.get(parent.path) !== parent) break;
      current = parent;
    }
    return { handled, consumed, preventDefault, effects };
  }
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#stopNative?.();
    this.#stopNative = null;
    this.#stopOwner?.();
    this.#stopOwner = null;
    for (const item of this.#instances.splice(0).reverse()) {
      try {
        item.component.dispose?.();
      } catch {
        /* independent child cleanup */
      }
    }
    this.#byPath.clear();
    this.#facades.clear();
    this.#resources.clear();
  }
}
