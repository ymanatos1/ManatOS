import { uiEntryRelatedCollection } from '../components/entry/EntrySections.js';
import { relationshipForField, type MetadataLanguage } from '@manatos/shared/modern';
import type { Ctx2ApplicationState } from '../runtime/ctx2-application-state.js';
import type { Ctx2UiSurfaceRuntime } from '../runtime/surface/ctx2-surface-runtime.js';
import type { Ctx2UiEntryPageRuntime } from '../components/entry/Ctx2EntryPageRuntime.js';
import {
  uiInvocationEntityKey,
  uiNativeInvocationCaller,
  type UiEntityInvocationOpening,
} from '../runtime/surface/invocation.js';
import type {
  UiWorkspaceReplayOpening,
  UiWorkspaceReplayOwner,
} from '../runtime/surface/workspace-recovery-replay.js';
import type { UiRecoveryRecord, UiSurfaceRecoveryCapture } from '../runtime/surface/recovery.js';
import { pictureEditorPolicy, pictureRecoveryFiles } from '../components/picture/PictureEditor.js';
import { loadUiPlatformAuthorization, type UiBrowserAuthClient } from './auth-client.js';

/** Wait for the owner's own semantic readiness, not a guessed renderer delay.
 * No pending opener may publish after abort. */
export async function awaitWorkspaceRecoveryReady(
  read: () => UiSurfaceRecoveryCapture | Promise<UiSurfaceRecoveryCapture>,
  signal: AbortSignal,
): Promise<void> {
  const end = Date.now() + 30000;
  for (;;) {
    signal.throwIfAborted();
    const result = await read();
    signal.throwIfAborted();
    if (result.status === 'captured') return;
    if (
      result.reason === 'sensitive-input' ||
      result.reason === 'incomplete-state' ||
      Date.now() >= end
    )
      throw new Error('Workspace Surface is not ready');
    await recoveryDelay(signal);
  }
}
function recoveryDelay(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const finish = () => {
      signal.removeEventListener('abort', abort);
      resolve();
    };
    const timer = setTimeout(finish, 25);
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}
export async function awaitWorkspaceRecoveryChild(
  state: Ctx2ApplicationState,
  parent: Ctx2UiSurfaceRuntime | null,
  signal: AbortSignal,
): Promise<Ctx2UiSurfaceRuntime> {
  const end = Date.now() + 30000;
  for (;;) {
    signal.throwIfAborted();
    const owner = state.nativeRoot.workspaceReplayMountedChild(parent);
    if (owner) {
      await awaitWorkspaceRecoveryReady(() => owner.captureRecovery('replay'), signal);
      return owner;
    }
    if (Date.now() >= end) throw new Error('Workspace Surface did not mount');
    await recoveryDelay(signal);
  }
}

/** Fresh session authorization for desired context; publish once through the
 * established verified platform path rather than select then race Account refresh. */
export async function prepareWorkspaceRecoveryContext(
  state: Ctx2ApplicationState,
  auth: Pick<UiBrowserAuthClient, 'session'>,
  platform: string | null,
  language: MetadataLanguage,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  const root = state.nativeRoot;
  const generation = root.authorizationGeneration;
  const userGeneration = root.userSessionGeneration;
  const id = root.preferenceOwnerId;
  const name = state.context.getNode('$user.fields.name.value')?.getValue();
  const role = state.context.getNode('$user.fields.role.value')?.getValue();
  if (!id || typeof name !== 'string' || typeof role !== 'string' || !state.hasVerifiedSession)
    throw new Error('Workspace authenticated owner unavailable');
  const authorization = await loadUiPlatformAuthorization(
    auth,
    { id, name, role } as Parameters<typeof loadUiPlatformAuthorization>[1],
    state.authenticationMethod,
    platform,
  );
  signal.throwIfAborted();
  if (
    root.authorizationGeneration !== generation ||
    root.userSessionGeneration !== userGeneration ||
    !state.hasVerifiedSession ||
    authorization.platformId !== platform
  )
    throw new Error('Workspace recovery platform or authorization changed');
  state.applyPlatformAuthorization(authorization);
  state.selectLanguage(language);
}

type Opened = { isOpen(): boolean };
export interface UiBrowserWorkspaceOpeningPort {
  page(
    path: string,
    parent: UiWorkspaceReplayOwner | null,
    signal: AbortSignal,
  ): Promise<UiWorkspaceReplayOwner>;
  entry(parent: Ctx2UiSurfaceRuntime): Ctx2UiEntryPageRuntime | null;
  list(
    entity: string,
    path: string,
    selected: (ids: readonly string[], active: () => boolean) => Promise<boolean>,
    invocation: UiEntityInvocationOpening,
  ): Opened;
  entryPopup(
    entity: string,
    path: string,
    mode: 'create' | 'edit' | 'view',
    id: string,
    created: (record: Readonly<Record<string, unknown>>) => Promise<boolean>,
    invocation: UiEntityInvocationOpening,
  ): Opened;
  readonlyObject(
    objectKey: string,
    record: Readonly<Record<string, unknown>>,
    collectionKey: string,
  ): void;
  storage(id: string | null, readOnly: boolean): void;
  picture(
    parent: Ctx2UiEntryPageRuntime,
    field: string,
    files: readonly File[],
    collection: boolean,
  ): void | Promise<void>;
}
const record = (value: unknown): UiRecoveryRecord => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof Blob)
    throw new Error('Invalid recovery invocation');
  return value as UiRecoveryRecord;
};
const string = (value: unknown): string => {
  if (typeof value !== 'string' || !value) throw new Error('Invalid recovery invocation');
  return value;
};

/** One semantic dispatch for both hosts. Normal route/popup constructors are
 * the only openers; commands below regenerate current caller restrictions and
 * the ordinary post-replay callbacks, never persisted rules or callbacks. */
export async function openBrowserWorkspaceSurface(
  state: Ctx2ApplicationState,
  port: UiBrowserWorkspaceOpeningPort,
  opening: UiWorkspaceReplayOpening,
  parent: UiWorkspaceReplayOwner | null,
  signal: AbortSignal,
): Promise<UiWorkspaceReplayOwner> {
  signal.throwIfAborted();
  const invocation = opening.invocation;
  if (invocation.kind === 'page') {
    return port.page(string(invocation.path), parent, signal);
  }
  const native = parent && 'native' in parent ? parent.native : null;
  if (invocation.kind === 'administration.storage') {
    if (!parent || typeof invocation.readOnly !== 'boolean')
      throw new Error('Storage recovery parent unavailable');
    const id = invocation.configurationId === null ? null : string(invocation.configurationId);
    port.storage(id, invocation.readOnly);
  } else if (invocation.kind === 'picture-editor') {
    const owner = native && port.entry(native);
    if (!owner || !opening.pictureState || typeof invocation.collection !== 'boolean')
      throw new Error('Picture recovery parent unavailable');
    const field = string(invocation.field);
    if (!owner.level.state.fields[field]?.editable)
      throw new Error('Picture recovery field denied');
    const entity = string(uiInvocationEntityKey(owner.level.control.invocation.entityName));
    await port.picture(
      owner,
      field,
      pictureRecoveryFiles(
        opening.pictureState,
        pictureEditorPolicy(entity, field, state.nativeRoot),
      ),
      invocation.collection,
    );
  } else if (invocation.kind === 'semantic.readonlyObject') {
    const owner = native && port.entry(native);
    if (!owner) throw new Error('Related object recovery parent unavailable');
    const collection = string(invocation.collectionKey),
      id = string(invocation.recordId);
    const entity = string(uiInvocationEntityKey(owner.level.control.invocation.entityName));
    const definition = uiEntryRelatedCollection(
      entity,
      collection,
      owner.level.state.entry.uiViewKey,
      state.nativeRoot,
    );
    if (
      !definition ||
      (definition.relatedEntityKey ?? definition.entityKey) !== invocation.objectKey
    )
      throw new Error('Related object collection changed');
    const rows = owner.level.data.relatedCollections?.[collection]?.rows?.filter(
      (row) => row.id === id,
    );
    if (rows?.length !== 1) throw new Error('Related object recovery row unavailable');
    port.readonlyObject(string(invocation.objectKey), rows[0]!, collection);
  } else {
    const entity = string(uiInvocationEntityKey(invocation.entityName));
    const presentation = record(invocation.presentation),
      behavior = record(invocation.behavior);
    const mode = invocation.purpose;
    if (invocation.host === 'page') {
      if (presentation.layout === 'list')
        return port.page('/bo/' + encodeURIComponent(entity), parent, signal);
      if (presentation.layout !== 'entry') throw new Error('Invalid Entry Page recovery');
      const id = string(invocation.recordId);
      return port.page(
        invocation.account === true
          ? '/account'
          : '/bo/' + encodeURIComponent(entity) + '/' + encodeURIComponent(id),
        parent,
        signal,
      );
    }
    if (invocation.host !== 'popup' || !native) throw new Error('Entity Popup parent unavailable');
    const owner = port.entry(native);
    const caller = record(invocation.caller);
    if (
      !owner ||
      uiInvocationEntityKey(caller.entityName) !==
        uiInvocationEntityKey(owner.level.control.invocation.entityName)
    )
      throw new Error('Entity Popup caller changed');
    const field = typeof caller.field === 'string' ? caller.field : undefined;
    const collection = typeof caller.collection === 'string' ? caller.collection : undefined;
    // Regenerate normal authorized caller opening. Stored presentation hints are
    // limited to canonical opening choices and independently verified after mount.
    const options: UiEntityInvocationOpening = {
      presentation: {
        view: typeof presentation.view === 'string' ? presentation.view : undefined,
        title: typeof presentation.title === 'string' ? presentation.title : undefined,
        entryDensity:
          presentation.entryDensity === 'normal' || presentation.entryDensity === 'compact'
            ? presentation.entryDensity
            : undefined,
        anchorToTrigger:
          typeof presentation.anchorToTrigger === 'boolean'
            ? presentation.anchorToTrigger
            : undefined,
        showControls:
          typeof presentation.showControls === 'boolean' ? presentation.showControls : undefined,
        fieldToolsVisible:
          typeof presentation.fieldToolsVisible === 'boolean'
            ? presentation.fieldToolsVisible
            : undefined,
        entryLinkTarget: presentation.entryLinkTarget === 'page' ? 'page' : undefined,
      },
      behavior: {
        selection: behavior.selection as 'none' | 'single' | 'multiple',
        allowClear: behavior.allowClear === true,
        autofocus: behavior.autofocus === true,
        recoverable: true,
      },
      initialSelection: Array.isArray(invocation.initialSelection)
        ? invocation.initialSelection.map(string)
        : [],
      allowXClosure: invocation.allowXClosure === true,
      allowBackdropClosure: invocation.allowBackdropClosure === true,
      ...(field ? { callerField: field } : {}),
      ...(collection ? { callerCollection: collection } : {}),
    };
    if (mode === 'select' && presentation.layout === 'list' && field) {
      if (!owner.level.state.fields[field]?.editable) throw new Error('Reference selector denied');
      const scope = await owner.referenceListInvocation(
        field,
        entity,
        () => !signal.aborted && owner.isActive,
      );
      signal.throwIfAborted();
      if (!scope) throw new Error('Reference selector unavailable');
      const config = {
        ...options,
        ...scope,
        presentation: { ...options.presentation, ...scope.presentation },
      };
      port.list(
        entity,
        native.levelPath,
        (ids, active) =>
          (ids.length === 1 || (ids.length === 0 && config.behavior?.allowClear)) && owner.isActive
            ? owner.selectAuthorizedReference(field, entity, ids[0] ?? null, active)
            : Promise.resolve(false),
        config,
      );
    } else if (mode === 'create' && field) {
      if (!owner.level.state.fields[field]?.editable) throw new Error('Reference creation denied');
      const scope = owner.referenceCreateInvocation(field, entity);
      if (!scope) throw new Error('Reference creation unavailable');
      port.entryPopup(
        entity,
        native.levelPath,
        mode,
        'new',
        (row) => owner.acceptCreatedReference(field, entity, row),
        { ...options, ...scope },
      );
    } else if ((mode === 'view' || mode === 'edit') && presentation.layout === 'entry') {
      const id = string(invocation.recordId);
      if (field) {
        const source = state.nativeRoot.entityMetadata(
          string(uiInvocationEntityKey(owner.level.control.invocation.entityName)),
        );
        const def = source?.fieldDefinition[field];
        if (
          !source ||
          def?.type !== 'reference' ||
          def.sensitive ||
          (relationshipForField(source, field)?.relationship.references.objectKey ??
            def.inverseRelationship?.objectKey) !== entity ||
          owner.level.data.current?.[field] !== id
        )
          throw new Error('Related Entry source unavailable');
      } else if (collection) {
        const source = string(uiInvocationEntityKey(owner.level.control.invocation.entityName));
        const definition = uiEntryRelatedCollection(
          source,
          collection,
          owner.level.state.entry.uiViewKey,
          state.nativeRoot,
        );
        if (
          !definition ||
          (definition.relatedEntityKey ?? definition.entityKey) !== entity ||
          !owner.level.data.relatedCollections?.[collection]?.rows.some((row) => row.id === id)
        )
          throw new Error('Related Entry row unavailable');
      } else if (
        !owner.isActive ||
        caller.recordId !== uiNativeInvocationCaller(native)?.recordId
      ) {
        throw new Error('Related Entry caller unavailable');
      }
      port.entryPopup(entity, native.levelPath, mode, id, async () => false, options);
    } else throw new Error('Unsupported Entity recovery invocation');
  }
  return { native: await awaitWorkspaceRecoveryChild(state, native, signal) };
}
