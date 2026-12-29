import { uiInvocationEntityKey } from '@manatos/shared-ui';
import { Injectable, computed, inject, signal } from '@angular/core';
import { NgUiSurfaceManager } from '../../../runtime/surfaces/uiSurfaceManager';
import { appendContextPathMember, type MetadataLanguage } from '@manatos/shared/modern';
import {
  Ctx2UiEntryPageRuntime,
  confirmEntryFooterAction,
  confirmAvailabilityRemoval,
  type Ctx2UiRoot,
  type Ctx2UiSurfaceRuntime,
  type UiEntryPresentationExpressionContext,
  pictureEditorPolicy,
  assertPictureSource,
  pendingPictureDescriptor,
  uiBrowserUuid,
  type PreparedPicture,
  type PendingPictureDescriptor,
  uiEntryTabs,
  uiIsValueObject,
  uiEntryUIViewOptions,
  uiEntryTabNavigationVisible,
  uiEntryCaption,
  uiEntryRelatedCollectionsInspectPath,
  uiEntryFieldLabel,
  uiEntryFieldPresentation,
  type UiEntryFieldPresentation,
  type UiEntryLayoutItem,
  type UiCollectionEditorAction,
  type UiEntryLevel,
  type UiEntrySaveHandoff,
  type UiEmbeddedInteractionEvent,
  type UiEmbeddedDispatchResult,
} from '@manatos/shared-ui';

@Injectable()
/** UIS ownership: the Angular Entry Surface projection used by tabs/layout/fields; avoid shadow state in child controls. */
export class EntryContext {
  private runtime: Ctx2UiEntryPageRuntime | null = null;
  private nativeRoot: Ctx2UiRoot | null = null;
  private nativeGeneration: number | null = null;
  /** A session transition revokes presentation authority even if its old
   * physical Entry node is temporarily still attached. */
  private nativeCurrent(): boolean {
    const root = this.nativeRoot;
    if (!root) return false;
    const runtime = this.runtime;
    return (
      root.isReady &&
      root.sessionGeneration === this.nativeGeneration &&
      runtime instanceof Ctx2UiEntryPageRuntime &&
      runtime.isActive &&
      root.context.getNode(runtime.levelPath) === runtime.surface.level
    );
  }
  /** Selected physical CTX2 catalogue, valid only for this native Entry owner. */
  runtimeCatalogue(): Ctx2UiRoot | undefined {
    return this.nativeCurrent() ? (this.nativeRoot ?? undefined) : undefined;
  }
  private actionRuntime(): Ctx2UiEntryPageRuntime | null {
    return this.nativeCurrent() ? this.runtime : null;
  }
  private nativeStop: (() => void) | null = null;
  private nativeManagerStop: (() => void) | null = null;
  private readonly surfaces = inject(NgUiSurfaceManager, { optional: true });
  private unsubscribe: (() => void) | null = null;
  readonly level = signal<UiEntryLevel | null>(null);
  readonly language = signal<MetadataLanguage>('EN');
  readonly pictureRequest = signal<{
    field: string;
    files: readonly File[];
    collection: boolean;
  } | null>(null);
  private get picturesPending() {
    return this.runtime?.content?.pictureResources;
  }
  collectionEditorPresentation(
    item: Extract<UiEntryLayoutItem, { kind: 'component' }>,
    language = this.language(),
    relationship?: string,
  ) {
    // Depend on the native level signal, not a second local data store.
    this.level();
    return this.actionRuntime()?.collectionEditorPresentation(item, language, relationship) ?? null;
  }
  performCollectionEditorAction(
    layoutId: string,
    key: string,
    action: UiCollectionEditorAction,
    relationship?: string,
  ): boolean {
    return (
      this.actionRuntime()?.performCollectionEditorAction(layoutId, key, action, relationship) ??
      false
    );
  }
  availabilityPresentation(
    item: Extract<UiEntryLayoutItem, { kind: 'component' }>,
    language = this.language(),
  ) {
    this.level();
    return this.actionRuntime()?.availabilityPresentation(item, language) ?? null;
  }
  setAvailabilityPresent(
    layoutId: string,
    relationship: string,
    present: boolean,
  ): Promise<boolean> {
    const surfaces = this.surfaces;
    return (
      this.actionRuntime()?.setAvailabilityPresent(
        layoutId,
        relationship,
        present,
        surfaces ? () => confirmAvailabilityRemoval(surfaces) : undefined,
      ) ?? Promise.resolve(false)
    );
  }
  getRecordSavingOperation(key: string) {
    return this.nativeCurrent() ? this.runtime?.content?.getRecordSavingOperation(key) : undefined;
  }
  stageRecordSavingOperation(
    key: string,
    input: Readonly<Record<string, unknown>> | null,
    ready?: boolean,
  ): boolean {
    return (
      this.nativeCurrent() &&
      (this.runtime?.content?.setRecordSavingOperation(key, input, ready) ?? false)
    );
  }
  private readonly pictureVersion = signal(0);
  openPictureEditor(field: string, files: readonly File[], collection: boolean): void {
    // Native picture editing requires the exact still-registered physical Entry.
    // A mere CTX path is insufficient after session or owner replacement.
    if (this.nativeRoot && !this.nativePictureOwner())
      throw new Error('Native Angular Picture Editor parent is no longer available');
    if (
      this.level()?.state.entry.recoveryFailed ||
      !this.level()?.state.fields[field]?.editable ||
      !files.length ||
      this.pictureRequest()
    )
      return;
    const policy = pictureEditorPolicy(this.entityKey(), field, this.runtimeCatalogue());
    for (const file of files) assertPictureSource(file, policy);
    this.pictureRequest.set({ field, files, collection });
  }
  /** Presentation-only handle to THIS registered physical CTX2 Entry. */
  nativePictureOwner(): { root: Ctx2UiRoot; parent: Ctx2UiSurfaceRuntime } | null {
    const root = this.nativeRoot;
    const runtime = this.runtime;
    if (
      !root ||
      !(runtime instanceof Ctx2UiEntryPageRuntime) ||
      !this.nativeCurrent() ||
      !root.isReady ||
      !runtime.isActive ||
      root.context.getNode(runtime.levelPath) !== runtime.surface.level ||
      !this.surfaces?.isNativeSurfaceCurrent(root, runtime.surface)
    )
      return null;
    return { root, parent: runtime.surface };
  }
  closePictureEditor(): void {
    this.pictureRequest.set(null);
  }
  pictureSource(descriptor: unknown): string | null {
    this.pictureVersion();
    if (!descriptor || typeof descriptor !== 'object' || !('id' in descriptor)) return null;
    const id = String(descriptor.id);
    const bytes = this.picturesPending?.get(id);
    return bytes ? `data:${bytes.contentType};base64,${bytes.dataBase64}` : null;
  }
  /** History remains authoritative in the owning Entry #data, never a Field component store. */
  fieldHistory(field: string) {
    return this.level()?.data.history[field] ?? null;
  }
  canUndo(field: string): boolean {
    const history = this.fieldHistory(field);
    return this.level()?.state.fields[field]?.editable === true && !!history && history.cursor > 0;
  }
  canRedo(field: string): boolean {
    const history = this.fieldHistory(field);
    return (
      this.level()?.state.fields[field]?.editable === true &&
      !!history &&
      history.cursor < history.changes.length
    );
  }
  async undoField(field: string): Promise<void> {
    await this.actionRuntime()?.undoField(field);
    this.prunePictureResources();
  }
  async redoField(field: string): Promise<void> {
    await this.actionRuntime()?.redoField(field);
    this.prunePictureResources();
  }
  /** Only discard staged image bytes once no live or history state references them. */
  private prunePictureResources(): void {
    const level = this.level();
    if (!level) return;
    const live = new Set<string>();
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) {
        for (const item of value) visit(item);
        return;
      }
      if (!value || typeof value !== 'object') return;
      if ('id' in value && typeof value.id === 'string' && value.id.startsWith('pending:')) {
        live.add(value.id);
      }
    };
    Object.values(level.data.current ?? {}).forEach(visit);
    Object.values(level.data.original ?? {}).forEach(visit);
    for (const collection of Object.values(level.data.relatedCollections ?? {}))
      for (const row of collection.pendingRows ?? []) Object.values(row).forEach(visit);
    for (const history of Object.values(level.data.history ?? {})) {
      for (const change of history.changes) {
        visit(change.before);
        visit(change.after);
      }
    }
    for (const id of this.picturesPending?.ids() ?? []) {
      if (!live.has(id)) this.picturesPending?.remove(id);
    }
    this.pictureVersion.update((v) => v + 1);
  }
  async acceptPictureEdit(
    field: string,
    prepared: readonly PreparedPicture[],
    collection: boolean,
  ): Promise<void> {
    if (
      !this.nativeCurrent() ||
      !this.runtime ||
      !this.level()?.state.fields[field]?.editable ||
      !prepared.length
    )
      return;
    const current = this.level()?.data.current?.[field];
    const descriptors: PendingPictureDescriptor[] = [];
    for (const data of prepared) {
      const id = `pending:${uiBrowserUuid()}`;
      const descriptor = pendingPictureDescriptor(data, id);
      descriptors.push(descriptor);
      this.picturesPending!.add(descriptor, data);
    }
    try {
      await this.runtime.setField(
        field,
        collection ? [...(Array.isArray(current) ? current : []), ...descriptors] : descriptors[0],
      );
      this.prunePictureResources();
    } catch (error) {
      for (const item of descriptors) this.picturesPending?.remove(item.id);
      throw error;
    }
    this.closePictureEditor();
  }
  async removePicture(field: string, index?: number): Promise<void> {
    if (!this.nativeCurrent() || !this.runtime || !this.level()?.state.fields[field]?.editable)
      return;
    const current = this.level()?.data.current?.[field];
    if (Array.isArray(current)) {
      if (index === undefined || index < 0 || index >= current.length) return;
      await this.runtime.setField(
        field,
        current.filter((_, i) => i !== index),
      );
      this.prunePictureResources();
    } else {
      await this.runtime.setField(field, null);
      this.prunePictureResources();
    }
    this.pictureVersion.update((v) => v + 1);
  }
  async movePicture(field: string, from: number, to: number): Promise<void> {
    const current = this.level()?.data.current?.[field];
    if (
      !this.nativeCurrent() ||
      !this.runtime ||
      !this.level()?.state.fields[field]?.editable ||
      !Array.isArray(current) ||
      from < 0 ||
      to < 0 ||
      from >= current.length ||
      to >= current.length
    )
      return;
    const next = [...current];
    next.splice(to, 0, ...next.splice(from, 1));
    await this.runtime.setField(field, next);
    this.prunePictureResources();
  }

  /** Use the exact current Entry's authenticated resource port, not a browser API shortcut. */
  loadProviderDefinitions(): Promise<{ providers: Readonly<Record<string, unknown>>[] }> {
    return (
      this.actionRuntime()?.loadProviderDefinitions() ??
      Promise.reject(new Error('Entry help resource unavailable'))
    );
  }

  /** Exactly one tools menu per Entry surface; the owner controls dismissal. */
  readonly openToolsField = signal<string | null>(null);
  readonly openReferenceField = signal<string | null>(null);
  openReferenceSelector(field: string): void {
    const level = this.level();
    if (
      !this.nativeCurrent() ||
      level?.state.entry.recoveryFailed ||
      !level?.state.fields[field]?.editable
    )
      return;
    this.openReferenceField.set(field);
  }
  dismissReferenceSelector(): void {
    this.openReferenceField.set(null);
  }
  /** The normal field-input path, not a second state setter, commits selection. */
  async browseReferences(
    field: string,
    entityKey: string,
    canCommit: () => boolean = () => true,
  ): Promise<boolean> {
    if (!this.nativeCurrent() || !this.nativeRoot || !this.surfaces?.isNativeOwner(this.nativeRoot))
      return false;
    const level = this.level();
    if (!this.runtime || !this.surfaces || !level?.state.fields[field]?.editable) return false;
    const reference = this.field(field);
    if (reference?.relatedEntityKey !== entityKey || !this.surfaces.canReadEntity(entityKey))
      return false;
    const owner = this.runtime;
    const invocation = await owner.referenceListInvocation(field, entityKey, canCommit);
    if (
      !invocation ||
      !canCommit() ||
      this.runtime !== owner ||
      !this.nativeCurrent() ||
      !this.nativeRoot ||
      !this.surfaces?.isNativeOwner(this.nativeRoot) ||
      !this.surfaces.canReadEntity(entityKey) ||
      owner.surface.hasChild()
    )
      return false;
    this.dismissReferenceSelector();
    let popup: ReturnType<NgUiSurfaceManager['openListSelector']> | null = null;
    popup = this.surfaces.openListSelector(
      entityKey,
      owner.levelPath,
      (ids) =>
        ((ids.length === 1 && ids[0]) || (ids.length === 0 && invocation.behavior?.allowClear)) &&
        this.runtime === owner &&
        popup?.isOpen()
          ? owner.selectAuthorizedReference(
              field,
              entityKey,
              ids[0] ?? null,
              () => this.runtime === owner && popup?.isOpen() === true,
            )
          : Promise.resolve(false),
      invocation,
    );
    return true;
  }
  /** The authenticated List result is authoritative for Browse availability. */
  hasBrowsableReferences(field: string, entityKey: string): Promise<boolean> {
    if (!this.nativeCurrent() || !this.runtime || !this.surfaces?.canReadEntity(entityKey))
      return Promise.resolve(false);
    return this.runtime.hasBrowsableRelatedEntries(field, entityKey);
  }
  /** Quick and Browse selections share the same authenticated, authoritative GUID validation. */
  selectReference(
    field: string,
    entityKey: string,
    id: string,
    canCommit: () => boolean = () => true,
  ): Promise<boolean> {
    const level = this.level();
    if (
      !this.nativeCurrent() ||
      !this.runtime ||
      !level?.state.fields[field]?.editable ||
      this.field(field)?.relatedEntityKey !== entityKey
    )
      return Promise.resolve(false);
    return this.runtime.selectAuthorizedReference(field, entityKey, id, canCommit);
  }
  refreshRelated(reference: string): void {
    this.actionRuntime()?.refreshRelated(reference);
  }
  setRelatedPage(
    reference: string,
    action: 'first' | 'previous' | 'next' | 'last' | 'size' | 'sort',
    value?: string,
  ): void {
    this.actionRuntime()?.setRelatedPage(reference, action, value);
  }
  retryRelated(reference: string): void {
    this.actionRuntime()?.retryRelated(reference);
  }
  selectRelatedView(reference: string, viewKey: string): void {
    this.actionRuntime()?.setRelatedView(reference, viewKey);
  }
  /** Only semantic Entry links opt into the ordinary document-level page router. */
  followEntryLink(event: MouseEvent, entityKey: string, recordId: string, field: string): void {
    if (this.level()?.control.invocation.presentation.entryLinkTarget === 'page') {
      if (
        !this.nativeCurrent() ||
        !this.surfaces?.canReadEntity(entityKey) ||
        !/^[0-9a-f-]{36}$/i.test(recordId)
      )
        event.preventDefault();
      return;
    }
    event.preventDefault();
    this.viewRelatedEntry(entityKey, recordId, { callerField: field });
  }
  viewRelatedEntry(
    entityKey: string,
    recordId: string,
    source:
      | { callerField: string }
      | { callerCollection: string; record: Readonly<Record<string, unknown>> },
  ): void {
    if (uiIsValueObject(entityKey)) {
      if (!('callerCollection' in source)) return;
      const { record, callerCollection: collectionKey } = source;
      if (
        !this.nativeCurrent() ||
        !this.runtime ||
        !this.surfaces ||
        !record ||
        record['id'] !== recordId
      )
        return;
      this.dismissReferenceSelector();
      this.surfaces.open('semantic.readonlyObject', {
        params: { objectKey: entityKey, record, collectionKey },
        allowXClosure: true,
        allowBackdropClosure: true,
      });
      return;
    }
    if (
      !this.nativeCurrent() ||
      !this.runtime ||
      !this.surfaces?.canReadEntity(entityKey) ||
      !/^[0-9a-f-]{36}$/i.test(recordId)
    )
      return;
    this.dismissReferenceSelector();
    this.surfaces.openEntryViewer(
      entityKey,
      this.runtime.levelPath,
      recordId,
      'callerField' in source ? source : { callerCollection: source.callerCollection },
    );
  }
  viewOrganizationNode(tabId: string, key: string): void {
    const runtime = this.actionRuntime();
    const target = runtime?.organizationTarget(tabId, key);
    if (!runtime || !target || !this.surfaces?.canReadEntity(target.entityKey)) return;
    this.surfaces.openEntryViewer(target.entityKey, runtime.levelPath, target.id, {});
  }
  retryOrganization(): void {
    this.actionRuntime()?.retryOrganization();
  }
  /** Use the ONE mounted Entry business runtime. Save policy remains unchanged. */
  save(handoff?: UiEntrySaveHandoff): Promise<Readonly<Record<string, unknown>> | null> {
    const runtime = this.actionRuntime();
    if (runtime) return runtime.save(handoff);
    handoff?.(null);
    return Promise.resolve(null);
  }
  async runFooterAction(key: string): Promise<'deleted' | 'command' | null> {
    const runtime = this.actionRuntime();
    const surfaces = this.surfaces;
    if (!runtime || !surfaces) return null;
    const result = await runtime.runFooterAction(key, (request) =>
      confirmEntryFooterAction(surfaces, request),
    );
    return this.actionRuntime() === runtime ? result : null;
  }
  resumeSave(handoff?: UiEntrySaveHandoff): Promise<Readonly<Record<string, unknown>> | null> {
    const runtime = this.actionRuntime();
    if (runtime) return runtime.resumeSave(handoff);
    handoff?.(null);
    return Promise.resolve(null);
  }
  cancelSaveConfirmation(): void {
    this.actionRuntime()?.cancelSaveConfirmation();
  }
  /** Create uses the identical mounted Entry content and returns the server-issued record. */
  create(): Promise<Readonly<Record<string, unknown>> | null> {
    return this.actionRuntime()?.create() ?? Promise.resolve(null);
  }
  createReference(field: string, entityKey: string): void {
    if (!this.nativeCurrent() || !this.nativeRoot || !this.surfaces?.isNativeOwner(this.nativeRoot))
      return;
    if (!this.runtime || !this.surfaces || !this.level()?.state.fields[field]?.editable) return;
    if (
      this.field(field)?.relatedEntityKey !== entityKey ||
      !this.surfaces.canCreateEntity(entityKey)
    )
      return;
    const owner = this.runtime;
    const invocation = owner.referenceCreateInvocation(field, entityKey);
    if (!invocation) return;
    this.dismissReferenceSelector();
    this.surfaces.openEntryCreator(
      entityKey,
      owner.levelPath,
      async (record) => {
        if (this.runtime !== owner || !this.nativeCurrent() || !owner.isActive) return false;
        return owner.acceptCreatedReference(field, entityKey, record);
      },
      invocation,
    );
  }
  readonly inspectorAllowed = signal(false);
  /** Debugger-only inspection of the already-owned related collection CTX node. */
  inspectRelatedCollection(key: string): void {
    const level = this.level();
    if (
      !this.nativeCurrent() ||
      !this.inspectorAllowed() ||
      !this.runtime ||
      !level?.data.relatedCollections?.[key]
    )
      return;
    const path = uiEntryRelatedCollectionsInspectPath(this.runtime.levelPath);
    window.dispatchEvent(new CustomEvent('manatos:entry-inspect-ctx', { detail: { path } }));
  }
  inspectField(field: string): void {
    const level = this.level();
    if (
      !this.nativeCurrent() ||
      !this.inspectorAllowed() ||
      !this.runtime ||
      !level?.state.fields[field]
    )
      return;
    const parent =
      level.data.current && Object.hasOwn(level.data.current, field)
        ? `${this.runtime.levelPath}.data.current`
        : `${this.runtime.levelPath}.state.fields`;
    const path = appendContextPathMember(parent, field);
    window.dispatchEvent(new CustomEvent('manatos:entry-inspect-ctx', { detail: { path } }));
  }
  toggleTools(field: string): void {
    this.openToolsField.update((current: string | null) => (current === field ? null : field));
  }
  dismissTools(): void {
    this.openToolsField.set(null);
  }
  get presentationExpressionContext(): UiEntryPresentationExpressionContext | null {
    return this.nativeRoot &&
      this.runtime instanceof Ctx2UiEntryPageRuntime &&
      this.runtime.isActive
      ? this.runtime.presentationExpressionContext
      : null;
  }
  get levelPath(): string | null {
    return this.runtime?.levelPath ?? null;
  }
  entityKey(): string {
    return String(uiInvocationEntityKey(this.level()?.control.invocation.entityName) ?? '');
  }
  private readonly englishTabs = computed(() => this.projectTabs('EN'));
  private readonly greekTabs = computed(() => this.projectTabs('EL'));
  tabs(language = this.language()) {
    return language === 'EL' ? this.greekTabs() : this.englishTabs();
  }
  private projectTabs(language: MetadataLanguage) {
    const level = this.level();
    if (level?.state.entry.authorizationRefreshPending) return [];
    return uiEntryTabs(this.entityKey(), language, {
      mode: level?.state.entry.mode ?? 'view',
      permissions: level?.state.entry.permissions ?? {},
      record: level?.data.current,
      viewKey: level?.state.entry.uiViewKey,
      expressionContext: this.presentationExpressionContext ?? undefined,
      runtime: this.runtimeCatalogue(),
    });
  }
  viewOptions() {
    const level = this.level();
    return uiEntryUIViewOptions(
      this.entityKey(),
      level?.state.entry.uiViewKey ?? 'main',
      level?.state.entry.mode ?? 'edit',
      this.language(),
    );
  }
  viewNavigationVisible(): boolean {
    return uiEntryTabNavigationVisible(this.entityKey(), this.level()?.state.entry.uiViewKey);
  }
  pendingUIViewTransition(): { generation: number; viewKey: string } | null {
    return this.actionRuntime()?.pendingUIViewTransition() ?? null;
  }
  acknowledgeUIViewRendered(generation: number, viewKey: string): void {
    this.actionRuntime()?.acknowledgeUIViewRendered(generation, viewKey);
  }
  reportUIViewRenderError(error: unknown): void {
    this.actionRuntime()?.reportUIViewRenderError(error);
  }
  selectUIView(viewKey: string): Promise<void> {
    this.dismissTools();
    this.dismissReferenceSelector();
    return this.actionRuntime()?.selectUIView(viewKey) ?? Promise.resolve();
  }
  caption(): string {
    return uiEntryCaption(
      this.entityKey(),
      this.level()?.state.entry.authorizationRefreshPending
        ? null
        : (this.level()?.data.original ?? null),
      this.language(),
      this.runtimeCatalogue(),
    );
  }
  label(field: string): string {
    return uiEntryFieldLabel(this.entityKey(), field, this.language(), this.runtimeCatalogue());
  }
  field(
    field: string,
    labelOverride?: string,
    language = this.language(),
  ): UiEntryFieldPresentation | null {
    const level = this.level();
    if (level?.state.entry.authorizationRefreshPending) return null;
    const record = level?.data.current;
    const presentation = uiEntryFieldPresentation(
      this.entityKey(),
      field,
      record?.[field],
      language,
      labelOverride,
      typeof record?.id === 'string' ? record.id : undefined,
      level?.data.references,
      level?.state.fields[field],
      undefined,
      level?.data.referenceCatalogueStatus,
      level?.state.entry.uiViewKey,
      this.runtimeCatalogue(),
      level?.control.invocation.presentation.fieldToolsVisible !== false,
    );
    if (!presentation) return null;
    const authorized = {
      ...presentation,
      canViewOwning: this.surfaces?.canReadEntity(presentation.entityKey) === true,
    };
    if (level?.state.entry.recoveryFailed) return { ...authorized, readOnly: true };
    if (!presentation.relatedEntityKey) return authorized;
    return {
      ...authorized,
      canViewRelated: this.surfaces?.canReadEntity(presentation.relatedEntityKey) === true,
      canCreateRelated: this.surfaces?.canCreateEntity(presentation.relatedEntityKey) === true,
    };
  }
  /** Only reference projections for entities the current host may read. */
  authorizedReferenceProjections(): Readonly<
    Record<string, readonly Readonly<Record<string, unknown>>[]>
  > {
    const references = this.level()?.data.references ?? {};
    return Object.fromEntries(
      Object.entries(references).filter(([key]) => this.surfaces?.canReadEntity(key) === true),
    );
  }
  setField(field: string, value: unknown): Promise<void> {
    return this.actionRuntime()?.setField(field, value) ?? Promise.resolve();
  }
  /** Field adapter -> registered semantic owner -> Entry authoritative mutation. */
  dispatchFieldInteraction(
    field: string,
    event: UiEmbeddedInteractionEvent,
    layoutId?: string,
    tabIndex?: number,
  ): UiEmbeddedDispatchResult {
    return (
      this.actionRuntime()?.dispatchFieldInteraction(field, event, layoutId, tabIndex) ?? {
        handled: false,
        consumed: false,
        preventDefault: false,
        effects: [],
      }
    );
  }
  performFieldTool(field: string, action: string): Promise<string | null> {
    return this.actionRuntime()?.performFieldTool(field, action) ?? Promise.resolve(null);
  }
  revertField(field: string): Promise<void> {
    return this.actionRuntime()?.revertField(field) ?? Promise.resolve();
  }
  selectTab(tab: string): void {
    this.dismissTools();
    this.dismissReferenceSelector();
    this.actionRuntime()?.selectTab(tab);
  }
  /** Attach one ALREADY mounted physical Entry. Angular never creates a second
   * context root, record owner or business engine on the native path. */
  bindNative(
    root: Ctx2UiRoot,
    runtime: Ctx2UiEntryPageRuntime,
    entityKey: string,
    recordId: string,
    language: MetadataLanguage,
    options: {
      host?: 'page' | 'popup';
      parentSurface?: Ctx2UiSurfaceRuntime | null;
      parentLevelPath?: string | null;
      mode?: 'view' | 'edit' | 'create' | null;
    } = {},
  ): void {
    const host = options.host ?? 'page';
    const parent = options.parentSurface ?? null;
    const openingGeneration = root.authorizationGeneration;
    const matchesOwner = (): boolean => {
      // Evaluate liveness first, before reading the business projection.
      if (
        !root.isReady ||
        root.authorizationGeneration !== openingGeneration ||
        !runtime.isActive ||
        !runtime.content ||
        root.context.getNode(runtime.levelPath) !== runtime.surface.level
      )
        return false;
      const level = runtime.level;
      const invocation = level.control.invocation;
      return (
        level.control.kind === 'entry' &&
        level.control.host === host &&
        uiInvocationEntityKey(invocation.entityName) === entityKey &&
        invocation.recordId === recordId &&
        (options.mode == null || invocation.purpose === options.mode) &&
        (parent
          ? parent.isActive &&
            root.context.getNode(parent.levelPath) === parent.level &&
            parent.level.getChild('level') === runtime.surface.level &&
            parent.levelPath === options.parentLevelPath &&
            // A nested Page is valid only under the retained actual List Page.
            (host === 'popup' ||
              (host === 'page' &&
                parent.level.getChild('control')?.getChild('kind')?.getValue() === 'list' &&
                parent.level.getChild('control')?.getChild('host')?.getValue() === 'page'))
          : host === 'page' &&
            options.parentLevelPath == null &&
            runtime.levelPath === 'ctx.ui.level')
      );
    };
    if (!matchesOwner())
      throw new Error('Native Angular Entry owner, parent, or invocation mismatch');
    if (this.runtime === runtime && this.nativeRoot === root) {
      this.language.set(language);
      return;
    }
    this.dispose();
    // Retiring the previous presentation can synchronously invoke external
    // lifecycle callbacks. Never attach an owner retired during that boundary.
    if (!matchesOwner()) throw new Error('Native Angular Entry retired while rebinding');
    this.language.set(language);
    this.nativeRoot = root;
    this.nativeGeneration = root.sessionGeneration;
    this.runtime = runtime;
    try {
      this.level.set(this.snapshot(runtime.level));
      this.unsubscribe = runtime.subscribe((level) => {
        if (this.runtime === runtime && this.nativeCurrent()) {
          if (
            level.state.entry.authorizationRefreshPending ||
            (!level.data.current && level.state.entry.recoveryFailed)
          ) {
            this.closePictureEditor();
            this.dismissTools();
            this.dismissReferenceSelector();
          }
          this.level.set(this.snapshot(level));
        }
      });
      this.nativeStop = root.context.subscribe(
        runtime.surface.level,
        'deleting',
        () => {
          // Pre-detach: release Angular/private resources without CTX mutation.
          if (this.runtime !== runtime || this.nativeRoot !== root) return;
          this.releasePresentation();
        },
        { includeDescendants: false, label: 'ng-native-entry:owner-retirement' },
      );
      if (this.surfaces?.isNativeOwner(root))
        this.nativeManagerStop = this.surfaces.registerNativeSurface(root, runtime.surface);
      if (!this.nativeCurrent()) throw new Error('Native Angular Entry retired during binding');
    } catch (error) {
      this.dispose();
      throw error;
    }
  }
  /** UI/private resource teardown only; does not delete an owner mid-event. */
  private releasePresentation(): void {
    this.closePictureEditor();
    this.dismissTools();
    this.dismissReferenceSelector();
    this.inspectorAllowed.set(false);
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.nativeStop?.();
    this.nativeStop = null;
    this.nativeManagerStop?.();
    this.nativeManagerStop = null;
    this.runtime = null;
    this.nativeRoot = null;
    this.nativeGeneration = null;
    this.level.set(null);
  }
  private snapshot(level: UiEntryLevel): UiEntryLevel {
    return {
      ...level,
      state: { ...level.state, entry: { ...level.state.entry } },
      data: { ...level.data },
    };
  }
  dispose(): void {
    const runtime = this.runtime;
    const nativeRoot = this.nativeRoot;
    // The exact physical CTX2 owner, never an alternate legacy Page, controls retirement.
    const owns =
      !!nativeRoot &&
      runtime instanceof Ctx2UiEntryPageRuntime &&
      runtime.isActive &&
      nativeRoot.context.getNode(runtime.levelPath) === runtime.surface.level;
    try {
      if (owns && runtime && nativeRoot && this.surfaces?.isNativeOwner(nativeRoot))
        this.surfaces.closeNativeChildren(nativeRoot, runtime.surface);
    } finally {
      this.releasePresentation();
      if (owns) runtime!.dispose();
    }
  }
}
