import type { MetadataLanguage } from '@manatos/shared/modern';
import type { UiChangeReport } from '../../components/common/change-report/change-report.js';
/**
 * Stage 15B — one native CTX2 Page/Popup surface owner.
 *
 * The running UIS still uses its legacy surface hosts until the coordinated
 * cutover. This owner is constructed only with the Stage 15A native UI root;
 * it never mirrors or subscribes to a legacy CTX tree. `prepare` builds the
 * actual typed physical children while the caller's consolidated publication
 * is open. Business shown/action/disposing events remain explicitly emitted
 * by the presentation/content owner, never inferred from CTX2 mutations.
 */
import {
  type Ctx2Node,
  type Ctx2UiControl,
  type CtxChange,
  type CtxValue,
  type Ctx2SubscriptionType,
} from '@manatos/shared/context2';
import { Ctx2UiRoot } from '../ctx2-ui-root.js';
import type { UiRecordCommit } from './content-contract.js';
import { disposeUiSurfaceResources } from './lifecycle.js';
import { UiSurfaceEvents, type UiSurfaceEventListener } from './events.js';
import {
  cloneUiSurfaceRecoveryCapture,
  restoreUiSurfaceRecovery,
  verifyUiSurfaceRecovery,
  type UiSurfaceRecoveryCapability,
  type UiSurfaceRecoveryCapture,
  type UiSurfaceRecoveryCapturePurpose,
  type UiSurfaceRecoveryPolicy,
  type UiSurfaceRecoverySnapshot,
} from './recovery.js';

/** Actual native namespace nodes, not a mutable JS snapshot of their values. */
export interface Ctx2UiSurfaceNodes {
  readonly level: Ctx2Node;
  readonly control: Ctx2Node;
  readonly state: Ctx2Node;
  readonly layout: Ctx2Node;
  readonly data: Ctx2Node;
}

/** Page/Popup owns the initial layout, invocation/result and nested content. */
export type Ctx2UiSurfacePrepare = (nodes: Ctx2UiSurfaceNodes) => void;

const OWNED_EVENTS: readonly Ctx2SubscriptionType[] = [
  'change',
  'add',
  'deleted',
  'structure',
  'batch',
];

export class Ctx2UiSurfaceRuntime {
  readonly levelPath: string;
  readonly #rootOwner: Ctx2UiRoot;
  readonly #sessionGeneration: number;
  readonly #userSessionGeneration: number;
  readonly #level: Ctx2Node;
  readonly #initialNodes: Ctx2UiSurfaceNodes;
  readonly #events: UiSurfaceEvents<Ctx2Node>;
  readonly #releaseContent: (() => void) | undefined;
  readonly #watchers = new Set<() => void>();
  #recoveryCapability: UiSurfaceRecoveryCapability | undefined;
  #recoveryInvalidated = false;
  #pendingChildClose: (() => void) | null = null;
  #nativeDeleting = false;
  #contentReleased = false;
  #disposingEventSent = false;
  #closingRequested = false;
  #disposing = false;
  #disposed = false;

  /**
   * Prepare ALL four namespaces before observers can see an initialized level.
   * Explicit `parent` denotes its owning Page/Popup, not the globally deepest
   * UI context. Standalone root Pages and Popups both use the single root slot.
   */
  constructor(
    rootOwner: Ctx2UiRoot,
    control: Ctx2UiControl & { readonly host: 'page' | 'popup'; readonly instanceId: string },
    prepare: Ctx2UiSurfacePrepare,
    parent: Ctx2UiSurfaceRuntime | null = null,
    releaseContent?: () => void,
    readonly recoveryPolicy: UiSurfaceRecoveryPolicy = 'unclassified',
  ) {
    if (!rootOwner.isReady) throw new Error('Native UI root is not ready');
    if (rootOwner.workspaceAuthorizationFrozen)
      throw new Error('Native UI Surface opening is frozen for outage recovery');
    if (
      (control.host !== 'page' && control.host !== 'popup') ||
      typeof control.kind !== 'string' ||
      !control.kind.trim() ||
      typeof control.instanceId !== 'string' ||
      !control.instanceId.trim()
    ) {
      throw new Error('Invalid native UI Page/Popup control');
    }
    if (typeof prepare !== 'function') throw new Error('Native UI content preparation required');
    if (
      parent &&
      (parent.#rootOwner !== rootOwner || !parent.isActive || parent.#closingRequested)
    ) {
      throw new Error('Native UI surface parent is foreign, retired or closing');
    }
    this.#rootOwner = rootOwner;
    this.#sessionGeneration = rootOwner.sessionGeneration;
    this.#userSessionGeneration = rootOwner.userSessionGeneration;
    this.#releaseContent = releaseContent;
    const ctx = rootOwner.context;
    const sessionGeneration = rootOwner.authorizationGeneration;
    const uiBefore = ctx.getRoot().getChild('ui');
    const publication: { level: Ctx2Node | null; nodes: Ctx2UiSurfaceNodes | null } = {
      level: null,
      nodes: null,
    };
    try {
      ctx.mutate('consolidated', () => {
        const level = rootOwner.host.createUiLevel(control, parent ? parent.#level : undefined);
        publication.level = level;
        const controlNode = level.getChild('control');
        const state = level.getChild('state');
        const layout = level.getChild('layout');
        const data = level.getChild('data');
        if (!controlNode || !state || !layout || !data) {
          throw new Error('Native UI host failed to construct four namespaces');
        }
        publication.nodes = { level, control: controlNode, state, layout, data };
        // Typed Field/layout construction and explicit invocation/result facts
        // belong to the real Page/Popup content, not a generic raw-tree copier.
        prepare(publication.nodes);
        if (rootOwner.authorizationGeneration !== sessionGeneration) {
          throw new Error('Native UI surface owner session changed during preparation');
        }
        if (
          !controlNode.getChild('invocation') ||
          (control.host === 'popup' && !controlNode.getChild('result'))
        ) {
          throw new Error('Native Page/Popup initial control is incomplete');
        }
      });
      if (
        !publication.level ||
        !publication.nodes ||
        !rootOwner.isReady ||
        rootOwner.authorizationGeneration !== sessionGeneration ||
        !this.#stillAttached(ctx, publication.level, publication.nodes)
      ) {
        throw new Error('Native UI surface detached during initial publication');
      }
    } catch (error) {
      // Undo only our actual node. A reentrant replacement at the same path
      // must never be deleted by this failed constructor. Also release any
      // content already prepared even though no owner was returned to caller.
      try {
        if (publication.level?.getParent()) publication.level.delete();
        const ui = ctx.getRoot().getChild('ui');
        if (!uiBefore && ui && ui.getChildren().length === 0) ui.delete();
      } finally {
        try {
          releaseContent?.();
        } catch {
          /* preserve construction error */
        }
      }
      throw error;
    }
    const opened = publication.level;
    const nodes = publication.nodes;
    if (!opened || !nodes) throw new Error('Native UI surface publication incomplete');
    this.#level = opened;
    this.#initialNodes = nodes;
    this.levelPath = opened.getPath();
    this.#events = new UiSurfaceEvents(this.levelPath, () => this.#level);
    this.#watchers.add(
      rootOwner.registerSessionSurface(this.levelPath, () => this.#notifyRetiringPopup(), this),
    );
    // The owning root may be torn down externally (logout/owner retirement)
    // without calling each Page/Popup wrapper's dispose(). Native pre-delete
    // is the last reliable time to release owned business resources.
    const stop = ctx.subscribe(this.#level, 'deleting', () => this.#onNativeDeleting(), {
      includeDescendants: false,
      label: 'native-ui:owner-deleting',
    });
    this.#watchers.add(stop);
    // If a consumer removes one of the four structural namespaces directly,
    // this Page/Popup can no longer render correctly. Retire its resources
    // using native completed-removal events, not a whole-tree observer.
    for (const name of ['control', 'state', 'layout', 'data'] as const) {
      const path = this.levelPath + '.' + name;
      const unwatch = ctx.subscribe(
        path,
        'deleted',
        (event) => {
          if (event.path === path && !this.#nativeDeleting && !this.#disposing) this.dispose();
        },
        { includeDescendants: false, label: 'native-ui:namespace-deleted' },
      );
      this.#watchers.add(unwatch);
    }
  }

  #stillAttached(ctx: Ctx2UiRoot['context'], level: Ctx2Node, nodes: Ctx2UiSurfaceNodes): boolean {
    let owner: Ctx2Node | null = level;
    while (owner?.getParent()) owner = owner.getParent();
    return (
      owner === ctx.getRoot() &&
      level.getChild('control') === nodes.control &&
      level.getChild('state') === nodes.state &&
      level.getChild('layout') === nodes.layout &&
      level.getChild('data') === nodes.data
    );
  }

  #ownsPath(): boolean {
    // Identity, never path equality alone: another surface can occupy the same
    // address after an earlier one is physically deleted.
    return (
      this.#level.getParent() !== null &&
      this.#rootOwner.context.getNode(this.levelPath) === this.#level
    );
  }

  get isActive(): boolean {
    return (
      !this.#disposed &&
      !this.#disposing &&
      this.#rootOwner.isReady &&
      this.#rootOwner.sessionGeneration === this.#sessionGeneration &&
      this.#ownsPath() &&
      this.#stillAttached(this.#rootOwner.context, this.#level, this.#initialNodes)
    );
  }

  #requireActive(): void {
    if (!this.isActive) throw new Error('Native UI surface retired or not active');
  }

  /** Recovery attaches to the existing physical owner, never to a path or a
   * parallel hierarchy. Missing support must prevent destructive capture. */
  registerRecoveryCapability(capability: UiSurfaceRecoveryCapability): void {
    this.#requireRecoveryOwner();
    if (this.#recoveryCapability)
      throw new Error('UI Surface recovery capability already registered');
    if (
      typeof capability.capture !== 'function' ||
      typeof capability.apply !== 'function' ||
      typeof capability.verify !== 'function'
    ) {
      throw new Error('Incomplete UI Surface recovery capability');
    }
    this.#recoveryCapability = capability;
  }

  #requireRecoveryOwner(authorizationGeneration?: number): void {
    this.#requireActive();
    if (this.#recoveryInvalidated) throw new Error('UI Surface recovery publication incomplete');
    if (this.#closingRequested || this.#contentReleased || this.#nativeDeleting)
      throw new Error('UI Surface recovery owner is closing');
    if (this.recoveryPolicy !== 'recoverable')
      throw new Error('UI Surface is excluded or not classified for recovery');
    if (
      authorizationGeneration !== undefined &&
      this.#rootOwner.authorizationGeneration !== authorizationGeneration
    ) {
      throw new Error('UI Surface recovery authorization changed');
    }
  }

  #requireRecoveryCapability(): UiSurfaceRecoveryCapability {
    this.#requireRecoveryOwner();
    if (!this.#recoveryCapability) throw new Error('UI Surface recovery capability is unavailable');
    return this.#recoveryCapability;
  }

  async captureRecovery(
    purpose: UiSurfaceRecoveryCapturePurpose = 'outage',
  ): Promise<UiSurfaceRecoveryCapture> {
    const capability = this.#requireRecoveryCapability();
    const generation = this.#rootOwner.authorizationGeneration;
    const result = await capability.capture(purpose);
    this.#requireRecoveryOwner(generation);
    return cloneUiSurfaceRecoveryCapture(result);
  }

  /** Invoked only after normal reopening/initialization and authorization.
   * Never advance to a child until this exact owner has verified restoration. */
  async restoreRecovery(snapshot: UiSurfaceRecoverySnapshot): Promise<void> {
    const capability = this.#requireRecoveryCapability();
    const generation = this.#rootOwner.authorizationGeneration;
    await restoreUiSurfaceRecovery(capability, snapshot, () =>
      this.#requireRecoveryOwner(generation),
    );
  }

  /** Recheck a restored owner without applying its delta again. */
  async verifyRecovery(snapshot: UiSurfaceRecoverySnapshot): Promise<void> {
    const capability = this.#requireRecoveryCapability();
    const generation = this.#rootOwner.authorizationGeneration;
    await verifyUiSurfaceRecovery(capability, snapshot, () =>
      this.#requireRecoveryOwner(generation),
    );
  }

  recoveryReport(language: MetadataLanguage): UiChangeReport | null {
    return this.#requireRecoveryCapability().report?.(language) ?? null;
  }

  /** Live native identity; never expose an old raw-object snapshot. */
  get level(): Ctx2Node {
    this.#requireActive();
    return this.#level;
  }
  get nodes(): Ctx2UiSurfaceNodes {
    this.#requireActive();
    return this.#initialNodes;
  }

  /** Subscribe for the lifetime of this exact native resource owner. */
  onRecordCommitted(
    listener: (commit: UiRecordCommit) => void,
    authorizationChanged?: (deniedReads: ReadonlySet<string>) => void,
  ): void {
    this.#requireActive();
    const stop = this.#rootOwner.registerRecordChangeListener(
      this,
      (commit) => {
        if (this.isActive) listener(commit);
      },
      false,
      authorizationChanged
        ? (deniedReads) => {
            if (this.isActive) authorizationChanged(deniedReads);
          }
        : undefined,
    );
    this.#watchers.add(stop);
  }

  /** A late confirmed response still invalidates other owners in this session. */
  notifyRecordCommitted(commit: UiRecordCommit): void {
    this.#rootOwner.notifyRecordCommitted(
      this,
      this.#sessionGeneration,
      this.#userSessionGeneration,
      commit,
    );
  }

  /** Actual parent-child ownership, not existence of a raw JS member value. */
  hasChild(): boolean {
    return this.isActive && this.#level.getChild('level') !== null;
  }

  /** Explicit business event; caller must invoke shown/disposing at the right DOM boundary. */
  onEvent(listener: UiSurfaceEventListener<Ctx2Node>): () => void {
    this.#requireActive();
    const unsubscribe = this.#events.subscribe(listener);
    this.#watchers.add(unsubscribe);
    return () => {
      unsubscribe();
      this.#watchers.delete(unsubscribe);
    };
  }

  emit(eventName: string): void {
    this.#requireActive();
    if (this.#contentReleased) throw new Error('Native UI surface content already released');
    if (eventName === 'disposing') {
      // A root-session retirement may already have delivered the final Flow
      // event before the renderer calls dispose(). Do not deliver it twice.
      if (this.#disposingEventSent) return;
      this.#disposingEventSent = true;
    }
    this.#events.emit(eventName);
  }

  /**
   * Watch only this owner's four actual namespace subtrees. A nested Popup's
   * own `level` branch is intentionally excluded from rendering subscriptions.
   */
  subscribe(
    listener: (nodes: Ctx2UiSurfaceNodes, event: CtxChange) => void,
    label: string,
  ): () => void {
    this.#requireActive();
    const callback = (event: CtxChange): void => {
      if (this.isActive) listener(this.#initialNodes, event);
    };
    const cancels: Array<() => void> = [];
    try {
      for (const node of [
        this.#initialNodes.control,
        this.#initialNodes.state,
        this.#initialNodes.layout,
        this.#initialNodes.data,
      ]) {
        for (const type of OWNED_EVENTS) {
          cancels.push(
            this.#rootOwner.context.subscribe(node, type, callback, {
              includeDescendants: true,
              label,
            }),
          );
        }
      }
    } catch (error) {
      for (const cancel of cancels) cancel();
      throw error;
    }
    let active = true;
    const unsubscribe = (): void => {
      if (!active) return;
      active = false;
      for (const cancel of cancels) cancel();
      this.#watchers.delete(unsubscribe);
    };
    this.#watchers.add(unsubscribe);
    return unsubscribe;
  }

  /** Ordinary change to an existing owned State/Data leaf: one native event. */
  set(relativePath: string, value: CtxValue): void {
    this.#requireActive();
    if (this.#contentReleased) throw new Error('Native UI surface content already released');
    if (!/^(?:state|data)(?:\.[A-Za-z][A-Za-z0-9]*)+$/.test(relativePath)) {
      throw new Error('Invalid owned native UI value path');
    }
    const node = this.#level.getNode('.' + relativePath);
    if (!node) throw new Error('Native UI value node does not exist: ' + relativePath);
    node.setValue(value);
  }

  /**
   * Explicit *coordinated* State/Data publication, not the ordinary sequential
   * setMembers contract. Never treat this session as a transaction or rollback.
   */
  publish(work: (state: Ctx2Node, data: Ctx2Node) => void): void {
    this.#requireActive();
    if (this.#contentReleased) throw new Error('Native UI surface content already released');
    if (typeof work !== 'function' || work.constructor.name === 'AsyncFunction') {
      throw new Error('Native UI surface publication must be synchronous');
    }
    try {
      this.#rootOwner.context.mutate('consolidated', () => {
        work(this.#initialNodes.state, this.#initialNodes.data);
      });
      this.#requireActive();
    } catch (error) {
      // Coordinated publication does not roll back partial writes. During
      // outage freeze, preserve the inaccessible owner and forbid recovery
      // admission of that incomplete publication; never destroy a draft
      // merely because its final capture/late callback failed.
      if (this.#rootOwner.workspaceClosureProtected) {
        this.#recoveryInvalidated = true;
        throw error;
      }
      // Outside outage capture the existing fail-closed lifecycle applies.
      try {
        if (this.#ownsPath()) this.#level.delete();
      } catch {
        /* preserve original publication failure */
      }
      try {
        this.dispose();
      } catch {
        /* preserve original publication failure */
      }
      throw error;
    }
  }

  /**
   * A native root/ancestor deletion can bypass the normal child-safe host
   * close. Defer business cleanup until the nested child's completed removal,
   * so content resources still unwind child-first. Never attempt a second
   * physical delete while CTX2 is already deleting this owner.
   */
  #notifyRetiringPopup(): void {
    if (
      this.#disposed ||
      this.#disposing ||
      this.#disposingEventSent ||
      this.#initialNodes.control.getChild('host')?.getValue() !== 'popup' ||
      !this.#ownsPath()
    )
      return;
    this.#disposingEventSent = true;
    this.#events.emit('disposing');
  }

  #onNativeDeleting(): void {
    if (this.#disposed || this.#disposing) return;
    this.#nativeDeleting = true;
    this.#closingRequested = true;
    if (this.#level.getChild('level')) this.#watchForChildClose();
    else this.#finishDispose(true);
  }

  #watchForChildClose(): void {
    if (this.#pendingChildClose) return;
    const childPath = this.levelPath + '.level';
    const callback = (event: CtxChange): void => {
      if (event.action !== 'deleted' || event.path !== childPath) return;
      // A completed deletion may be followed by a new occupant under the
      // same parent. Its distinct physical identity still blocks closure.
      if (this.#level.getChild('level')) return;
      if (this.#nativeDeleting || !this.#ownsPath()) this.#finishDispose(true);
      else this.dispose();
    };
    this.#pendingChildClose = this.#rootOwner.context.subscribe(childPath, 'deleted', callback, {
      includeDescendants: false,
      label: 'native-ui:deferred-child-close',
    });
    if (!this.#level.getChild('level')) {
      if (this.#nativeDeleting || !this.#ownsPath()) this.#finishDispose(true);
      else this.dispose();
    }
  }

  /** Before the outage package is durable, ordinary close requests must not
   * destroy the live draft. Native ancestor deletion (e.g. actual application
   * destruction) still owns its mandatory resource cleanup. */
  assertCloseAllowed(): void {
    if (
      this.#rootOwner.workspaceClosureProtected &&
      this.#ownsPath() &&
      !this.#nativeDeleting &&
      this.#rootOwner.isReady
    )
      throw new Error('Native UI Surface closure is frozen for outage recovery');
  }

  /** A Page cannot close while its nested Popup exists; complete on 'deleted'. */
  dispose(): void {
    if (this.#disposed || this.#disposing) return;
    this.assertCloseAllowed();
    if (this.#nativeDeleting) {
      if (this.#level.getChild('level')) this.#watchForChildClose();
      else this.#finishDispose(true);
      return;
    }
    if (this.#ownsPath() && this.#level.getChild('level')) {
      this.#closingRequested = true;
      this.#watchForChildClose();
      return;
    }
    this.#finishDispose();
  }

  #finishDispose(alreadyDeleting = false): void {
    if (this.#disposed || this.#disposing) return;
    this.#disposing = true;
    let releasedError: unknown;
    let cleanupError: unknown;
    let deferred = false;
    let physicallyClosed = false;
    try {
      // Abrupt session/ancestor deletion bypasses the Popup wrapper's usual
      // dispose(). Deliver its one final Flow event child-first while physical
      // values are still attached, without re-enabling any stale UI actions.
      if (
        alreadyDeleting &&
        !this.#disposingEventSent &&
        this.#initialNodes.control.getChild('host')?.getValue() === 'popup'
      ) {
        this.#disposingEventSent = true;
        try {
          this.#events.emit('disposing');
        } catch {
          /* a Flow/presentation listener cannot prevent native retirement */
        }
      }
      // Content releases while its physical nodes are still attached. A
      // reentrant release callback may itself open a nested native surface;
      // never orphan that child or release the same content twice on retry.
      if (!this.#contentReleased) {
        this.#contentReleased = true;
        this.#recoveryCapability = undefined;
        try {
          this.#releaseContent?.();
        } catch (error) {
          releasedError = error;
        }
      }
      if (!alreadyDeleting && this.#ownsPath() && this.#level.getChild('level')) {
        deferred = true;
      } else {
        // A failed host close must not mark a still-attached parent disposed.
        // The caller may retry once the conflicting host transition finishes.
        if (
          !alreadyDeleting &&
          this.#ownsPath() &&
          !this.#rootOwner.host.closeUiLevel(this.#level)
        ) {
          throw new Error('Native UI surface could not be closed');
        }
        physicallyClosed = true;
        const watchers = [...this.#watchers];
        try {
          disposeUiSurfaceResources([
            () => {
              this.#pendingChildClose?.();
              this.#pendingChildClose = null;
            },
            ...watchers,
            () => this.#events.clear(),
          ]);
        } catch (error) {
          cleanupError = error;
        }
        this.#watchers.clear();
        this.#disposed = true;
      }
    } finally {
      this.#disposing = false;
      // Native ancestor deletion already owns physical teardown. In either
      // path this instance has no further published data or resources.
      if (physicallyClosed) this.#disposed = true;
    }
    if (deferred) {
      this.#closingRequested = true;
      this.#watchForChildClose();
    }
    if (releasedError !== undefined) throw releasedError;
    if (cleanupError !== undefined) throw cleanupError;
  }
}
