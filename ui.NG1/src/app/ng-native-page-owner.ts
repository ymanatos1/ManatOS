/**
 * NG1's single CTX2 Page owner. The application owns the physical route chain;
 * Angular List/Entry hosts only present the exact already-mounted runtimes.
 * Never construct a fallback legacy CTX or identify a retired node by path.
 */
import {
  Ctx2UiSurfaceRuntime,
  Ctx2UiListRuntime,
  Ctx2UiEntryPageRuntime,
  uiEntryOpeningPurpose,
  createUiBrowserSurfaceResourcePort,
  type Ctx2UiRoot,
  type UiSurfaceRecoveryCapability,
} from '@manatos/shared-ui';

export type NgNativePageRoute =
  | { readonly kind: 'ordinary' }
  | { readonly kind: 'list'; readonly entityKey: string }
  | {
      readonly kind: 'entry';
      readonly entityKey: string;
      readonly recordId: string;
      readonly retainList: boolean;
      readonly viewKey?: 'quickView';
      readonly account?: true;
      readonly initialSaveNotice?: string;
    };

export interface NgNativePageHooks {
  readonly ordinaryRecovery?: UiSurfaceRecoveryCapability;
  register(surface: Ctx2UiSurfaceRuntime): () => void;
  closeChildren(surface: Ctx2UiSurfaceRuntime): void;
  canCreate?(entityKey: string): boolean;
  onCreateRequested?(entityKey: string): void;
}

export class NgNativePageOwner {
  private generation: number | null = null;
  private rootPage: Ctx2UiSurfaceRuntime | null = null;
  private list: Ctx2UiListRuntime | null = null;
  private entry: Ctx2UiEntryPageRuntime | null = null;
  private listEntity: string | null = null;
  private entryRecord: string | null = null;
  private unregister: (() => void) | null = null;
  private disposed = false;

  constructor(
    readonly root: Ctx2UiRoot,
    private readonly hooks: NgNativePageHooks,
  ) {}

  get listRuntime(): Ctx2UiListRuntime | null {
    return this.list;
  }
  get entryRuntime(): Ctx2UiEntryPageRuntime | null {
    return this.entry;
  }
  get entryParent(): Ctx2UiSurfaceRuntime | null {
    return this.entry && this.list ? this.list.surface : null;
  }
  get activeSurface(): Ctx2UiSurfaceRuntime | null {
    return this.entry?.surface ?? this.list?.surface ?? this.rootPage;
  }

  /** Principal/platform changes replace an old physical Page; grant refresh does not.
   * Each caller must reconfigure the popup manager before this method is invoked.
   */
  sync(route: NgNativePageRoute): void {
    if (this.disposed || !this.root.isReady) throw new Error('Native NG1 Page root retired');
    // Validate permissions BEFORE retiring an existing Page. Unauthorized
    // routes must neither instantiate privileged content nor strand auth popups.
    const grants =
      route.kind === 'ordinary' ? null : this.root.entityCapabilitiesFor(route.entityKey);
    // The existing Account quick view reads only the authenticated user's own
    // record. The API's record authorization remains authoritative, even when
    // there is no platform and therefore no collection capability projection.
    const ownAccount =
      route.kind === 'entry' &&
      route.account === true &&
      !route.retainList &&
      route.entityKey === 'sys-users' &&
      route.recordId !== 'new' &&
      route.recordId === this.root.context.getNode('$user.fields.id.value')?.getValue();
    if (
      (route.kind === 'list' && grants?.read !== true) ||
      (route.kind === 'entry' &&
        !ownAccount &&
        (route.account === true ||
          (route.recordId === 'new' ? grants?.create !== true : grants?.read !== true) ||
          (route.retainList && grants?.read !== true)))
    ) {
      throw new Error('Native NG1 Page route is not authorized');
    }
    const entryIdentity =
      route.kind === 'entry'
        ? `${route.entityKey}/${route.recordId}/${route.account ? 'account' : (route.viewKey ?? 'default')}`
        : null;
    const generation = this.root.sessionGeneration;
    if (this.generation !== generation) this.closeAll();
    this.generation = generation;

    const listNeeded = route.kind === 'list' || (route.kind === 'entry' && route.retainList);
    const listEntity = listNeeded ? route.entityKey : null;
    if (this.list && (!this.list.isActive || this.listEntity !== listEntity)) this.closeAll();
    if (this.rootPage && (!this.rootPage.isActive || route.kind !== 'ordinary')) this.closeAll();
    if (
      this.entry &&
      (!this.entry.isActive ||
        route.kind !== 'entry' ||
        this.entryRecord !== entryIdentity ||
        Boolean(this.list) !== route.retainList)
    )
      this.closeEntry();

    if (route.kind === 'ordinary') {
      if (!this.rootPage) {
        // One minimal physical Page for Home/Configuration/Documentation/auth.
        // It is a real owner, not a raw page context or display-only shadow.
        const page = new Ctx2UiSurfaceRuntime(
          this.root,
          { host: 'page', kind: 'page', instanceId: 'ng1-shell-page' },
          ({ control }) => {
            control
              .addChild('invocation', undefined, null, 'ui-invocation')
              .addChild('params', { route: 'ordinary' });
          },
          null,
          undefined,
          'recoverable',
        );
        try {
          if (this.hooks.ordinaryRecovery)
            page.registerRecoveryCapability(this.hooks.ordinaryRecovery);
          this.unregister = this.hooks.register(page);
          this.rootPage = page;
        } catch (error) {
          page.dispose();
          throw error;
        }
      }
      return;
    }
    if (listNeeded && !this.list) {
      const list = new Ctx2UiListRuntime(
        this.root,
        route.entityKey,
        createUiBrowserSurfaceResourcePort(fetch, () => this.root.currentPlatformId),
        {
          host: 'page',
          canCreate: () => this.hooks.canCreate?.(route.entityKey) === true,
          onCreateRequested: () => this.hooks.onCreateRequested?.(route.entityKey),
        },
      );
      try {
        this.unregister = this.hooks.register(list.surface);
        this.list = list;
        this.listEntity = route.entityKey;
      } catch (error) {
        list.dispose();
        throw error;
      }
    }
    if (route.kind === 'list') return;
    if (!this.entry) {
      const permissions = this.root.entityCapabilitiesFor(route.entityKey);
      // Existing Entry requests edit as an opening intent, as before CTX2.
      // Shared.UI resolves the actual mode from this record's API grants after GET.
      const mode = uiEntryOpeningPurpose(route.recordId, ownAccount ? 'view' : undefined);
      const viewKey = ownAccount ? 'quickView' : route.viewKey;
      const parent = this.list?.surface;

      const entry = new Ctx2UiEntryPageRuntime(this.root, route.entityKey, undefined, {
        ...(parent ? { parent } : {}),
        host: 'page',
        invocation: {
          recordId: route.recordId,
          purpose: mode,
          presentation: {
            ...(viewKey ? { view: viewKey } : {}),
            ...(ownAccount ? { fieldToolsVisible: false, entryLinkTarget: 'page' as const } : {}),
          },
        },
        ...(route.initialSaveNotice ? { initialSaveNotice: route.initialSaveNotice } : {}),
        ...(ownAccount ? { accountRecord: true } : {}),
        permissions,
        resourcePort: createUiBrowserSurfaceResourcePort(fetch, () => this.root.currentPlatformId),
        enableCreate: !ownAccount && permissions.create === true,
        enableUpdate: mode !== 'view',
        enableUIViewTransitions: !viewKey,
      });

      this.entry = entry;
      this.entryRecord = entryIdentity;
      // EntryContext registers the physical Entry only when its Angular host
      // has actually mounted. No temporary registration or ancestor fallback.
    }
  }

  private closeEntry(): void {
    const entry = this.entry;
    if (!entry) return;
    // Do not forget an attached owner when a child refuses to close; the
    // caller can retry without losing the only handle capable of cleanup.
    if (entry.isActive) this.hooks.closeChildren(entry.surface);
    entry.dispose();
    if (entry.surface.isActive) throw new Error('Native Entry still owns a child');
    this.entry = null;
    this.entryRecord = null;
  }
  private closeAll(): void {
    this.closeEntry();
    const parent = this.list?.surface ?? this.rootPage;
    if (parent?.isActive) this.hooks.closeChildren(parent);
    if (this.list) this.list.dispose();
    if (this.rootPage) this.rootPage.dispose();
    if (parent?.isActive) throw new Error('Native Page still owns a child');
    this.unregister?.();
    this.unregister = null;
    this.list = null;
    this.rootPage = null;
    this.listEntity = null;
  }
  retire(): void {
    this.closeAll();
  }
  dispose(): void {
    if (this.disposed) return;
    this.closeAll();
    this.disposed = true;
  }
}
