import { uiInvocationEntityKey } from './surface/invocation.js';
/**
 * Step 15A native UI root/owner preparation. This is NOT installed beside the
 * running legacy ApplicationState: one of these owners is used only in native
 * tests until the Page/Popup/List/Entry/Flow consumers can cut over together.
 *
 * Physical Ctx2Node children are the sole live state. Parent own-value objects
 * are initial factory projections, never a mutable mirror or a current snapshot.
 */
import {
  isPermissionExplanations,
  isEntityOperationScope,
  consistentPermissionOperationMaps,
  isOwnerCollectionPermissions,
  MANATOS_COMPANY,
  authorizedPlatformIds,
  isExternalProviderKey,
  createRuntimeSemanticContext,
  objectSubsystemOwner,
  sysBOUsersMetadata,
  equivalentCalculatedValue,
  effectiveUserPermissions,
  activePlatformPolicyId,
  type CompanyInfo,
  type ManatOSRuntimeUserContext,
  type ManatOSUserPermissionsContext,
  type OwnerCollectionPermissionMap,
  type UiAuthenticationMethod,
  type MetadataLanguage,
  type SysPlatform,
  type SystemContextOptions,
  type ExpressionDiagnosticSink,
  type ManatOSObjectMetadata,
  type SysBOUIMetadata,
  type SysBOEnumItemMetadata,
} from '@manatos/shared/modern';
import { Ctx2, Ctx2Host, Ctx2Node, type CtxValue } from '@manatos/shared/context2';
import { createUiNavigationState } from '../navigation/ui-navigation.js';
import { isUiSessionExpiration } from '../authorization/ui-authorization.js';
import type { UiRecordCommit } from './surface/content-contract.js';
import type { EntryPolicySubject } from '../policies/platform-entry-policy.js';

/** The API is the authority for entity access; catalogue presence never grants it. */
type EntityGrants = Readonly<Record<string, Readonly<Record<string, boolean>>>>;

function required(node: Ctx2Node | null, path: string): Ctx2Node {
  if (!node) throw new Error(`Missing native UI node: ${path}`);
  return node;
}

/**
 * Snapshot one vetted UIS projection BEFORE any native mutation. Descriptors
 * reject getter-backed values; a partially read caller object must never
 * become a partially published CTX2 tree. Only data objects are supported.
 * These snapshots are inputs to physical node construction, not a second tree.
 */
function safeProjection(
  value: unknown,
  path: string,
  active = new Set<object>(),
  depth = 0,
): unknown {
  if (
    value === null ||
    value === undefined ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  )
    return value;
  if (typeof value !== 'object' || depth > 20 || active.has(value)) {
    throw new Error(`Invalid native UI projection at ${path}`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) {
    throw new Error(`Invalid native UI projection object at ${path}`);
  }
  active.add(value);
  try {
    const descriptors = Object.getOwnPropertyDescriptors(value);
    const keys = Reflect.ownKeys(descriptors);
    const result: Record<string, unknown> | unknown[] = Array.isArray(value)
      ? []
      : Object.create(null);
    for (const key of keys) {
      if (typeof key !== 'string')
        throw new Error(`Invalid symbol in native UI projection at ${path}`);
      if (Array.isArray(value) && key === 'length') continue;
      const property = descriptors[key]!;
      if (!property.enumerable) continue;
      if (!('value' in property))
        throw new Error(`Invalid getter in native UI projection at ${path}.${key}`);
      if (
        key === '__proto__' ||
        key === 'prototype' ||
        key === 'constructor' ||
        /^(?:password|passwordHash|clientSecret|clientSecretEncrypted|passphrase|accessToken|refreshToken|idToken|bearer|authorization|secret|apiKey)$/i.test(
          key,
        )
      ) {
        throw new Error(`Unsupported native UI projection field: ${path}.${key}`);
      }
      (result as Record<string, unknown>)[key] = safeProjection(
        property.value,
        `${path}.${key}`,
        active,
        depth + 1,
      );
    }
    if (Array.isArray(value) && (result as unknown[]).length !== value.length) {
      throw new Error(`Invalid sparse native UI projection at ${path}`);
    }
    return Object.freeze(result);
  } finally {
    active.delete(value);
  }
}

function validPlatformEntityOverrides(value: unknown): boolean {
  const isRecord = (record: unknown): record is Record<string, unknown> =>
    record !== null && typeof record === 'object' && !Array.isArray(record);
  return (
    isRecord(value) &&
    Object.values(value).every(
      (scope) =>
        isRecord(scope) &&
        Object.values(scope).every(
          (grants) =>
            isRecord(grants) &&
            Object.entries(grants).every(
              ([action, allowed]) =>
                ['read', 'create', 'update', 'delete'].includes(action) &&
                typeof allowed === 'boolean',
            ),
        ),
    )
  );
}

function validEntityOperationMap(
  value: unknown,
  validOperation: (value: unknown) => boolean,
): boolean {
  const isRecord = (record: unknown): record is Record<string, unknown> =>
    record !== null && typeof record === 'object' && !Array.isArray(record);
  return (
    isRecord(value) &&
    Object.values(value).every(
      (context) =>
        isRecord(context) &&
        Object.values(context).every(
          (entity) =>
            isRecord(entity) &&
            Object.keys(entity).length === 4 &&
            ['read', 'create', 'update', 'delete'].every((key) => validOperation(entity[key])),
        ),
    )
  );
}

/** Presentation facts are not authority changes. Only the access-path identity,
 * structural capability and admitted scope participate in resource invalidation. */
function ownerCollectionScopeFacts(paths: OwnerCollectionPermissionMap | undefined) {
  return Object.fromEntries(
    Object.entries(paths ?? {}).map(([owner, collections]) => [
      owner,
      collections.map(({ read, initial, edit, ...path }) => ({
        ...path,
        read: read.scope,
        initial: initial.scope,
        edit: edit.scope,
      })),
    ]),
  );
}

function prepareUser(user: ManatOSRuntimeUserContext | null): ManatOSRuntimeUserContext | null {
  if (user === null) return null;
  const snapshot = safeProjection(user, 'user') as ManatOSRuntimeUserContext;
  const ownKeys = Object.keys(snapshot);
  if (
    ownKeys.length !== 5 ||
    !['scope', 'entityName', 'mode', 'fields', 'permissions'].every((key) =>
      ownKeys.includes(key),
    ) ||
    !snapshot.fields ||
    typeof snapshot.fields !== 'object' ||
    Array.isArray(snapshot.fields) ||
    Object.entries(snapshot.fields).some(([key, field]) => {
      const definition = sysBOUsersMetadata.fieldDefinition[key];
      return (
        !definition ||
        definition.sensitive ||
        !field ||
        typeof field !== 'object' ||
        Object.keys(field).length !== 1 ||
        !Object.hasOwn(field, 'value')
      );
    }) ||
    !['id', 'name', 'role'].every((key) => typeof snapshot.fields[key]?.value === 'string') ||
    typeof snapshot.scope !== 'string' ||
    typeof snapshot.entityName !== 'string' ||
    !snapshot.permissions ||
    typeof snapshot.permissions !== 'object' ||
    snapshot.permissions.userRole !== snapshot.fields.role.value ||
    !snapshot.permissions.platforms ||
    typeof snapshot.permissions.platforms !== 'object' ||
    Array.isArray(snapshot.permissions.platforms) ||
    !Object.hasOwn(snapshot.permissions.platforms, 'common') ||
    (snapshot.permissions.entityOperationScopes !== undefined &&
      !validEntityOperationMap(
        snapshot.permissions.entityOperationScopes,
        isEntityOperationScope,
      )) ||
    (snapshot.permissions.entityOperationExplanations !== undefined &&
      !validEntityOperationMap(
        snapshot.permissions.entityOperationExplanations,
        isPermissionExplanations,
      )) ||
    !consistentPermissionOperationMaps(
      snapshot.permissions.entityOperationScopes,
      snapshot.permissions.entityOperationExplanations,
    ) ||
    (snapshot.permissions.ownerCollectionPermissions !== undefined &&
      (!snapshot.permissions.ownerCollectionPermissions ||
        typeof snapshot.permissions.ownerCollectionPermissions !== 'object' ||
        Array.isArray(snapshot.permissions.ownerCollectionPermissions) ||
        Object.values(snapshot.permissions.ownerCollectionPermissions).some(
          (context) =>
            !context ||
            typeof context !== 'object' ||
            Array.isArray(context) ||
            !Object.values(context).every(isOwnerCollectionPermissions),
        ))) ||
    (snapshot.permissions.platformEntityOverrides !== undefined &&
      !validPlatformEntityOverrides(snapshot.permissions.platformEntityOverrides)) ||
    (snapshot.permissions.platformRecordScopeRevisions !== undefined &&
      (!snapshot.permissions.platformRecordScopeRevisions ||
        typeof snapshot.permissions.platformRecordScopeRevisions !== 'object' ||
        Array.isArray(snapshot.permissions.platformRecordScopeRevisions) ||
        Object.values(snapshot.permissions.platformRecordScopeRevisions).some(
          (revision) => typeof revision !== 'string' || !/^[0-9a-f]{64}$/.test(revision),
        ))) ||
    Object.values(snapshot.permissions.platforms).some(
      (scope) =>
        !scope?.capabilities ||
        typeof scope.capabilities !== 'object' ||
        Array.isArray(scope.capabilities) ||
        Object.values(scope.capabilities).some((value) => typeof value !== 'boolean') ||
        !scope.entities ||
        typeof scope.entities !== 'object' ||
        Array.isArray(scope.entities) ||
        Object.values(scope.entities).some(
          (rights) =>
            !rights ||
            typeof rights !== 'object' ||
            Array.isArray(rights) ||
            Object.values(rights).some((value) => typeof value !== 'boolean'),
        ),
    )
  ) {
    throw new Error('Invalid native UI user projection');
  }
  return snapshot;
}

function prepareClientFeatures(
  features: Readonly<Record<string, boolean>>,
): Readonly<Record<string, boolean>> {
  const snapshot = safeProjection(features, 'clientFeatures') as Readonly<Record<string, boolean>>;
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    Object.values(snapshot).some((value) => typeof value !== 'boolean')
  ) {
    throw new Error('Invalid native UI client features');
  }
  return snapshot;
}

/** Read the CURRENT physical projection. Parent own-values are never a metadata cache. */
function runtimeCatalogueValue(node: Ctx2Node): unknown {
  const value = node.getValue();
  const children = node.getChildren();
  if (Array.isArray(value)) {
    const result: unknown[] = [];
    for (const child of children) {
      const index = child.getName();
      if (typeof index !== 'number' || index < 0 || !Number.isSafeInteger(index))
        throw new Error('Invalid runtime catalogue array member');
      result[index] = runtimeCatalogueValue(child);
    }
    return result;
  }
  if (
    value !== null &&
    typeof value === 'object' &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  ) {
    const result: Record<string, unknown> = Object.create(null);
    for (const child of children) result[String(child.getName())] = runtimeCatalogueValue(child);
    return result;
  }
  if (children.length) {
    const result: Record<string, unknown> = Object.create(null);
    for (const child of children) result[String(child.getName())] = runtimeCatalogueValue(child);
    return result;
  }
  return value;
}

/** Reconcile the canonical Field wrappers and their structural values in place. */
function projectUserFields(target: Ctx2Node, fields: ManatOSRuntimeUserContext['fields']): void {
  for (const child of target.getChildren()) {
    if (!Object.hasOwn(fields, String(child.getName()))) child.delete();
  }
  for (const [name, field] of Object.entries(fields)) {
    const node = target.getChild(name) ?? target.addChild(name, undefined, null, 'field');
    node.reconcile(field);
  }
}

type UiSessionProjectionStatus = 'active' | 'expired' | 'unverified';

function formatSessionExpiration(expiresAt: number | null): string | null {
  if (expiresAt === null) return null;
  if (!isUiSessionExpiration(expiresAt)) throw new Error('Invalid UI session expiration');
  const date = new Date(expiresAt);
  const pad = (part: number): string => String(part).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())} ${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`;
}

/** Construct all user fields/permissions as real nodes with fixed semantic roles. */
function projectUser(
  target: Ctx2Node,
  user: ManatOSRuntimeUserContext | null,
  authenticationMethod: UiAuthenticationMethod | null,
  status: UiSessionProjectionStatus,
  expiresAt: string | null,
): void {
  if (
    target.getKind() !== 'user-context' ||
    !target.resetChildren(user === null ? null : undefined)
  ) {
    throw new Error('Native UI user is no longer owned by this root');
  }
  if (user === null) return;
  for (const [key, value] of Object.entries(user)) {
    if (key === 'fields') {
      projectUserFields(target.addChild('fields', undefined, null, 'fields'), user.fields);
    } else if (key === 'permissions') {
      target.addChild(key, undefined).reconcile(value);
    } else {
      target.addChild(key, value).populate(value, false);
    }
  }
  target.addChild('authenticationMethod', authenticationMethod);
  const session = target.addChild('session', null);
  session.addChild('status', status);
  session.addChild('expiresAt', expiresAt);
}

/** Update effective catalogues without replacing their stable alias target nodes. */
function projectCatalogue(
  target: Ctx2Node,
  values: Readonly<Record<string, CtxValue>>,
  kind: string,
): void {
  for (const child of target.getChildren()) {
    if (!Object.hasOwn(values, String(child.getName()))) child.delete();
  }
  for (const [name, value] of Object.entries(values)) {
    const previous = target.getChild(name);
    if (previous) {
      if (previous.getKind() !== kind) throw new Error('UI catalogue has incorrect immutable Kind');
      previous.populate(value, true);
    } else {
      target.addChild(name, value, null, kind).populate(value, false);
    }
  }
  // No target.setValue(values): structural children, not an object mirror,
  // are the only authoritative catalogue members after initialization.
}

export class Ctx2UiRoot {
  readonly context: Ctx2;
  readonly host: Ctx2Host;
  readonly #company: CompanyInfo;
  readonly #diagnosticSink: ExpressionDiagnosticSink | undefined;
  #language: MetadataLanguage = 'EN';
  #transitioning = false;
  #disposed = false;
  #authorizationGeneration = 0;
  #userGeneration = 0;
  #userSessionGeneration = 0;
  #sessionGeneration = 0;
  // Trusted expiry instant; CTX2 exposes only its local human-readable projection.
  #sessionExpiresAt: number | null = null;
  // Original session input retained only when an authoritative policy delta exists.
  #permissionDefaults: ManatOSUserPermissionsContext | null = null;
  readonly #sessionSurfaces = new Set<{ path: string; notify: () => void }>();
  readonly #recordChangeListeners = new Map<
    object,
    {
      listener: (commit: UiRecordCommit) => void;
      userScoped: boolean;
      authorizationChanged?: (deniedReads: ReadonlySet<string>) => void;
    }
  >();

  constructor(options: SystemContextOptions, diagnosticSink?: ExpressionDiagnosticSink) {
    this.#company = options.company ?? MANATOS_COMPANY;
    this.#diagnosticSink = diagnosticSink;
    this.context = new Ctx2(undefined, null, 'context-root');
    this.host = new Ctx2Host(this.context);
    this.host.initializeUiRoot(options);
  }

  get currentPlatformId(): string | null {
    this.#assertOpen();
    const value = required(
      this.context.getNode('ctx.company.currentPlatform'),
      'ctx.company.currentPlatform',
    ).getValue();
    if (value !== null && typeof value !== 'string')
      throw new Error('Invalid UI platform selector');
    return value;
  }

  /** The live Page/Popup chain, not a separate lock counter, owns editing context. */
  get platformSelectionLocked(): boolean {
    for (let level = this.context.getNode('ctx.ui.level'); level; level = level.getChild('level')) {
      const mode = level.getNode('.state.entry.mode')?.getValue();
      if (
        level.getNode('.control.kind')?.getValue() === 'entry' &&
        (mode === 'edit' || mode === 'create')
      )
        return true;
    }
    return false;
  }

  /** Structural deletions may flush event segments before the transition ends. */
  get isReady(): boolean {
    return !this.#disposed && !this.#transitioning && this.#hasCompleteRoot();
  }

  /** Existing UIS preference owner, derived from actual native Field nodes. */
  get preferenceOwnerId(): string | null {
    this.#assertReady();
    const value = this.context.getNode('$user.fields.id.value')?.getValue();
    if (typeof value === 'string' && value.trim().length > 0) return value;
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    return null;
  }

  /** The Account page reads only its own authorized physical Field nodes. */
  accountRecord(recordId: string): Readonly<Record<string, unknown>> {
    this.#assertReady();
    if (this.preferenceOwnerId !== recordId) throw new Error('Account owner mismatch');
    const fields = required(this.context.getNode('$user.fields'), '$user.fields');
    return Object.fromEntries(
      fields
        .getChildren()
        .map((field) => [
          String(field.getName()),
          required(field.getChild('value'), 'Account Field value').snapshotValue(),
        ]),
    );
  }

  #recordScopeRevision(permissions: ManatOSUserPermissionsContext | null): string | undefined {
    if (!permissions) return undefined;
    const platform = this.currentPlatformId;
    return permissions.platformRecordScopeRevisions?.[platform ?? 'common'];
  }

  /** A Field-only refresh cannot change authority. A verified full-session refresh
   * may also replace platform policy deltas, but never the original default grants. */
  refreshAccountFields(
    user: ManatOSRuntimeUserContext,
    generation: number,
    refreshPolicy = false,
  ): boolean {
    this.#assertReady();
    if (generation !== this.#userGeneration) return false;
    const prepared = prepareUser(user)!;
    if (generation !== this.#userGeneration) return false;
    const fields = required(this.context.getNode('$user.fields'), '$user.fields');
    const permissions = required(this.context.getNode('$user.permissions'), '$user.permissions');
    const current = permissions.snapshotValue() as ManatOSUserPermissionsContext;
    const original = this.#permissionDefaults ?? current;
    const policyChanged = !equivalentCalculatedValue(original, prepared.permissions);
    if (
      ['id', 'name', 'role'].some(
        (key) =>
          fields.getChild(key)?.getChild('value')?.getValue() !== prepared.fields[key]?.value,
      ) ||
      !equivalentCalculatedValue(
        current,
        effectiveUserPermissions(original, this.currentPlatformId),
      ) ||
      (policyChanged &&
        (!refreshPolicy ||
          !equivalentCalculatedValue(
            effectiveUserPermissions(original, null).platforms,
            effectiveUserPermissions(prepared.permissions, null).platforms,
          )))
    )
      throw new Error('Account refresh authorization mismatch');
    const previous = Object.fromEntries(
      fields.getChildren().map((field) => [String(field.getName()), field.snapshotValue()]),
    );
    const fieldsChanged = !equivalentCalculatedValue(previous, prepared.fields);
    if (!fieldsChanged && !policyChanged) return false;
    if (!policyChanged) {
      this.context.mutate('consolidated', () => projectUserFields(fields, prepared.fields));
      return true;
    }
    const effective = effectiveUserPermissions(prepared.permissions, this.currentPlatformId);
    const previousGrants = this.#effectiveEntityGrants();
    const scopeChanged =
      this.#recordScopeRevision(original) !== this.#recordScopeRevision(prepared.permissions);
    const scopeKey = this.currentPlatformId ?? 'common';
    const collectionScopesChanged = !equivalentCalculatedValue(
      ownerCollectionScopeFacts(original.ownerCollectionPermissions?.[scopeKey]),
      ownerCollectionScopeFacts(prepared.permissions.ownerCollectionPermissions?.[scopeKey]),
    );
    // Preserve the existing grant-change epoch. A revision-only change for
    // an inactive platform must not invalidate current-platform reads.
    const grantsChanged =
      collectionScopesChanged ||
      !equivalentCalculatedValue(
        original.platformEntityOverrides,
        prepared.permissions.platformEntityOverrides,
      ) ||
      !equivalentCalculatedValue(
        original.entityOperationScopes?.[this.currentPlatformId ?? 'common'],
        prepared.permissions.entityOperationScopes?.[this.currentPlatformId ?? 'common'],
      );
    Ctx2Node.validateReconciliation(effective);
    this.#transition(() => {
      if (fieldsChanged) projectUserFields(fields, prepared.fields);
      this.#permissionDefaults =
        prepared.permissions.platformEntityOverrides ||
        prepared.permissions.platformRecordScopeRevisions
          ? prepared.permissions
          : null;
      permissions.reconcile(effective);
    });
    this.#userGeneration++;
    if (scopeChanged || grantsChanged) {
      this.#authorizationGeneration++;
      if (scopeChanged) this.#retireSessionSurface(true);
      else {
        this.#retireRevokedLists(previousGrants);
        if (
          collectionScopesChanged ||
          !equivalentCalculatedValue(previousGrants, this.#effectiveEntityGrants()) ||
          !equivalentCalculatedValue(
            original.entityOperationScopes?.[scopeKey],
            prepared.permissions.entityOperationScopes?.[scopeKey],
          )
        )
          this.#notifyAuthorizationChanged();
      }
    }
    return true;
  }

  /** Capture after establishing the requesting user/session; expires on ANY ownership change. */
  get authorizationGeneration(): number {
    return this.#authorizationGeneration;
  }

  /** Account refreshes belong to an authenticated user projection, not a platform. */
  get userGeneration(): number {
    return this.#userGeneration;
  }

  /** Commit notifications follow the user, including same-user reauthentication. */
  get userSessionGeneration(): number {
    return this.#userSessionGeneration;
  }

  /** Physical Page/Popup ownership changes only with principal or platform, not grant refresh. */
  get sessionGeneration(): number {
    return this.#sessionGeneration;
  }

  /** Runtime entity metadata is read from the selected physical $runtime tree, never static registries. */
  entityMetadata(entityKey: string): ManatOSObjectMetadata<Record<string, unknown>> | null {
    this.#assertReady();
    const entities = required(this.context.getNode('ctx.runtime.entities'), '$runtime.entities');
    for (const node of entities.getChildren()) {
      if (node.getChild('key')?.getValue() !== entityKey) continue;
      const metadataNode = node.getChild('metadata');
      const metadata = metadataNode ? runtimeCatalogueValue(metadataNode) : null;
      const name = node.getChild('name')?.getValue();
      const subsystem = node.getChild('subsystem')?.getValue();
      if (
        !metadata ||
        typeof metadata !== 'object' ||
        Array.isArray(metadata) ||
        typeof name !== 'string' ||
        typeof subsystem !== 'string'
      ) {
        throw new Error(`Invalid runtime entity metadata: ${entityKey}`);
      }
      return {
        ...(metadata as Record<string, unknown>),
        key: entityKey,
        name,
        subsystem,
      } as ManatOSObjectMetadata<Record<string, unknown>>;
    }
    return null;
  }

  /** Effective UI presentation is read from the same physical entity as its BO metadata. */
  entityUIMetadata(entityKey: string): SysBOUIMetadata | null {
    this.#assertReady();
    const entities = required(this.context.getNode('ctx.runtime.entities'), '$runtime.entities');
    for (const entity of entities.getChildren()) {
      if (entity.getChild('key')?.getValue() !== entityKey) continue;
      const node = entity.getChild('ui-metadata');
      if (!node) return null;
      const value = runtimeCatalogueValue(node);
      if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        !('list' in value) ||
        !('record' in value)
      ) {
        throw new Error(`Invalid runtime UI metadata: ${entityKey}`);
      }
      return { ...(value as SysBOUIMetadata), key: entityKey };
    }
    return null;
  }

  /** Enum options and traits are the resolved physical $runtime values, not canonical definitions. */
  enumItems(enumKey: string): readonly SysBOEnumItemMetadata[] | null {
    this.#assertReady();
    const enums = required(this.context.getNode('ctx.runtime.enums'), '$runtime.enums');
    for (const node of enums.getChildren()) {
      if (node.getChild('key')?.getValue() !== enumKey) continue;
      const values = node.getChild('values');
      if (!values) throw new Error(`Missing runtime enum values: ${enumKey}`);
      return values.getChildren().map((member) => {
        const value = runtimeCatalogueValue(member);
        if (!value || typeof value !== 'object' || Array.isArray(value))
          throw new Error(`Invalid runtime enum member: ${enumKey}`);
        return value as SysBOEnumItemMetadata;
      });
    }
    return null;
  }

  /** The sole client-side authentication method is the physical $user member. */
  get authenticationMethod(): UiAuthenticationMethod | null {
    const value = this.context.getNode('$user.authenticationMethod')?.getValue();
    return value === 'password' || (typeof value === 'string' && isExternalProviderKey(value))
      ? value
      : null;
  }

  get userSessionExpiresAt(): number | null {
    return this.#sessionExpiresAt;
  }

  /** Only the existing host-session projection may update these physical CTX2 nodes. */
  setUserSession(status: UiSessionProjectionStatus, expiresAt: number | null): boolean {
    this.#assertReady();
    const nextExpiry = formatSessionExpiration(expiresAt);
    const session = this.context.getNode('$user.session');
    if (!session) return false;
    const statusNode = required(session.getChild('status'), '$user.session.status');
    const expiryNode = required(session.getChild('expiresAt'), '$user.session.expiresAt');
    if (statusNode.getValue() === status && expiryNode.getValue() === nextExpiry) {
      this.#sessionExpiresAt = expiresAt;
      return false;
    }
    const previousExpiry = this.#sessionExpiresAt;
    this.#sessionExpiresAt = expiresAt;
    try {
      this.context.mutate('consolidated', () => {
        statusNode.setValue(status);
        expiryNode.setValue(nextExpiry);
      });
    } catch (error) {
      this.#sessionExpiresAt = previousExpiry;
      throw error;
    }
    return true;
  }

  registerSessionSurface(path: string, notify: () => void): () => void {
    this.#assertOpen();
    const entry = { path, notify };
    this.#sessionSurfaces.add(entry);
    return () => {
      this.#sessionSurfaces.delete(entry);
    };
  }

  /** A committed write may affect other Entities through relationships and
   * projections. Notify mounted resource owners, without broadcasting records,
   * credentials, or guessed dependency sets. CTX2 remains the data authority. */
  registerRecordChangeListener(
    owner: object,
    listener: (commit: UiRecordCommit) => void,
    userScoped = false,
    authorizationChanged?: (deniedReads: ReadonlySet<string>) => void,
  ): () => void {
    this.#assertReady();
    const registration = { listener, userScoped, authorizationChanged };
    this.#recordChangeListeners.set(owner, registration);
    return () => {
      if (this.#recordChangeListeners.get(owner) === registration)
        this.#recordChangeListeners.delete(owner);
    };
  }

  notifyRecordCommitted(
    source: object,
    sessionGeneration: number,
    userSessionGeneration: number,
    commit: UiRecordCommit,
  ): void {
    if (!this.isReady || this.#userSessionGeneration !== userSessionGeneration) return;
    // Never re-enter CTX publication or let a refresh failure change a
    // committed Save into a rejected write. A retired session cannot notify
    // its successor, even if a response arrived after navigation/logout.
    queueMicrotask(() => {
      if (!this.isReady || this.#userSessionGeneration !== userSessionGeneration) return;
      for (const [owner, registration] of [...this.#recordChangeListeners]) {
        if (!this.isReady || this.#userSessionGeneration !== userSessionGeneration) break;
        if (owner === source || this.#recordChangeListeners.get(owner) !== registration) continue;
        // Account follows the authenticated user across platform changes;
        // ordinary resource listeners belong to the selected platform.
        if (!registration.userScoped && this.#sessionGeneration !== sessionGeneration) continue;
        try {
          registration.listener(commit);
        } catch {
          // Each resource owner handles its own read failures and retirement.
        }
      }
    });
  }

  /** Only surviving owners of the newly published authorization may refresh. */
  #notifyAuthorizationChanged(): void {
    // Collection admission is not record authority. Only the canonical API
    // operation summary can establish that no persisted record may be read.
    const scopes = this.context
      .getNode('$user.permissions')
      ?.getChild('entityOperationScopes')
      ?.getChild(this.currentPlatformId ?? 'common');
    const deniedReads = new Set(
      (scopes?.getChildren() ?? [])
        .filter((scope) => scope.getChild('read')?.getValue() === 'none')
        .map((scope) => String(scope.getName())),
    );
    for (const [owner, registration] of [...this.#recordChangeListeners]) {
      if (!this.isReady || this.#recordChangeListeners.get(owner) !== registration) continue;
      try {
        registration.authorizationChanged?.(deniedReads);
      } catch {
        // If a surviving owner cannot invalidate its old projection, retire it
        // through the existing fail-closed session-surface lifecycle.
        this.#retireSessionSurface(true);
        return;
      }
    }
  }

  #notifyRetiringSurfaces(): void {
    // The original Flow must observe 'disposing' while Popup Fields still
    // exist. Notify nested owners first; physical deletion follows afterward.
    for (const entry of [...this.#sessionSurfaces].sort((a, b) => b.path.length - a.path.length)) {
      if (!this.#sessionSurfaces.has(entry)) continue;
      try {
        entry.notify();
      } catch {
        /* retirement is mandatory */
      }
    }
  }

  #retireSessionSurface(platformOnly = false): void {
    this.#notifyRetiringSurfaces();
    this.#sessionGeneration++;
    if (platformOnly) {
      for (const [owner, registration] of this.#recordChangeListeners) {
        if (!registration.userScoped) this.#recordChangeListeners.delete(owner);
      }
    } else {
      this.#recordChangeListeners.clear();
    }
    // Native owner deletion performs Page/Popup resource release child-first.
    const level = this.context.getNode('ctx.ui.level');
    if (level && !level.delete()) {
      this.dispose();
      throw new Error('Native UI session surface could not be retired');
    }
  }

  #retireRevokedLists(previousGrants: EntityGrants, platformScopeChanged = false): void {
    // Preserve the Page on a normal same-user grant refresh, but do not
    // retain List results or in-flight reads after a Read capability is lost.
    const visit = (level: Ctx2Node): void => {
      const child = level.getChild('level');
      if (child) visit(child);
      const entityKey = uiInvocationEntityKey(
        level.getNode('.control.invocation.entityName')?.getValue(),
      );
      if (
        level.getNode('.control.kind')?.getValue() !== 'list' ||
        typeof entityKey !== 'string' ||
        (!platformScopeChanged &&
          (previousGrants[entityKey]?.read !== true ||
            this.entityCapabilitiesFor(entityKey).read === true))
      )
        return;
      if (!level.delete()) {
        this.dispose();
        throw new Error('Revoked native List surface could not be retired');
      }
    };
    const level = this.context.getNode('ctx.ui.level');
    if (level) visit(level);
  }

  /** Authorized platform ids are a view of the physical session projection. */
  get allowedPlatformIds(): readonly string[] | null {
    this.#assertReady();
    const scopes = this.context.getNode('$user.permissions.platforms');
    if (!scopes) return this.context.getNode('$user.fields.id.value') ? [] : null;
    return authorizedPlatformIds(
      this.#company,
      (id) => scopes.getChild(id)?.getNode('.capabilities.platformAccess')?.getValue() === true,
    );
  }

  /** Shared.UI Entry policy selection uses the same active-platform gate as the API. */
  get activePlatformPolicyId(): string | null {
    this.#assertReady();
    const platformId = this.currentPlatformId;
    const role = this.context.getNode('$user.permissions.userRole')?.getValue();
    return typeof role === 'string'
      ? activePlatformPolicyId(
          platformId,
          role,
          platformId !== null && this.allowedPlatformIds?.includes(platformId) === true,
        )
      : null;
  }

  /** Live platform Entry policy facts, not an additional session store. */
  get entryPolicySubject(): EntryPolicySubject | undefined {
    if (!this.isReady) return undefined;
    const platformId = this.activePlatformPolicyId;
    const userId = this.preferenceOwnerId;
    const role = this.context.getNode('$user.permissions.userRole')?.getValue();
    return platformId && userId && typeof role === 'string'
      ? { platformId, userId, role }
      : undefined;
  }

  /** Granted capabilities from the physical session projection, never inferred from metadata. */
  entityCapabilitiesFor(entityKey: string): Readonly<Record<string, boolean>> {
    this.#assertReady();
    const owner = objectSubsystemOwner(entityKey);
    if (!owner || (owner.kind === 'platform' && owner.platformId !== this.currentPlatformId))
      return {};
    const scopes = this.context.getNode('$user.permissions.platforms');
    const scope = scopes?.getChild(owner.kind === 'manatos' ? 'common' : owner.platformId);
    if (
      owner.kind === 'platform' &&
      scope?.getNode('.capabilities.platformAccess')?.getValue() !== true
    )
      return {};
    const rights = scope?.getChild('entities')?.getChild(entityKey);
    return Object.freeze(
      rights
        ? Object.fromEntries(
            rights.getChildren().map((child) => [child.getName(), child.getValue() === true]),
          )
        : {},
    );
  }

  /** A transient view for the existing navigation and revocation algorithms. */
  #effectiveEntityGrants(): EntityGrants {
    const scopes = this.context.getNode('$user.permissions.platforms');
    const selected = this.currentPlatformId;
    const keys = [scopes?.getChild('common'), selected === null ? null : scopes?.getChild(selected)]
      .flatMap((scope) => scope?.getChild('entities')?.getChildren() ?? [])
      .map((node) => String(node.getName()));
    return Object.fromEntries(keys.map((key) => [key, this.entityCapabilitiesFor(key)]));
  }

  /** Compatibility spelling for the same user-and-platform authorization epoch. */
  get platformGeneration(): number {
    return this.authorizationGeneration;
  }

  /** Evaluate the existing navigation rules against live native nodes on demand. */
  get navigation() {
    this.#assertReady();
    return createUiNavigationState(
      this.context,
      this.#diagnosticSink,
      this.#effectiveEntityGrants(),
      this.#language,
    );
  }

  setLanguage(language: MetadataLanguage): void {
    this.#assertOpen();
    this.#language = language;
  }

  /** Authenticated user and grants are applied within the same structural publication. */
  setUser(
    user: ManatOSRuntimeUserContext | null,
    authenticationMethod?: UiAuthenticationMethod | null,
    clientFeatures?: Readonly<Record<string, boolean>>,
    sessionExpiresAt?: number,
  ): void {
    this.#assertTransitionAvailable();
    if (sessionExpiresAt !== undefined && (!user || !isUiSessionExpiration(sessionExpiresAt))) {
      throw new Error('Invalid UI session expiration');
    }
    // Validate/clone the complete payload first. Getter failures, foreign
    // fields and mutable caller grants must never touch the physical tree.
    // Revalidate the epoch: an exotic caller object's Proxy trap can reenter
    // an unrelated user transition while its projection is inspected.
    const requestedGeneration = this.#authorizationGeneration;
    const defaults = prepareUser(user);
    const preparedUser = defaults
      ? {
          ...defaults,
          permissions: effectiveUserPermissions(defaults.permissions, this.currentPlatformId),
        }
      : null;
    const preparedFeatures =
      clientFeatures === undefined ? undefined : prepareClientFeatures(clientFeatures);
    this.#assertTransitionAvailable();
    if (requestedGeneration !== this.#authorizationGeneration) {
      throw new Error('Stale native UI authorization session during projection');
    }
    if (preparedUser === null && authenticationMethod != null) {
      throw new Error('Unauthenticated native UI user cannot have an authentication method');
    }
    const previousPrincipal = this.context.getNode('$user.fields.id.value')?.getValue() ?? null;
    const previousPlatformIds = this.allowedPlatformIds;
    const previousGrants = this.#effectiveEntityGrants();
    const scopeKey = this.currentPlatformId ?? 'common';
    const previousOperationScopes = this.context
      .getNode('$user.permissions')
      ?.getChild('entityOperationScopes')
      ?.getChild(scopeKey)
      ?.snapshotValue();
    const previousCollectionScopes = ownerCollectionScopeFacts(
      this.context
        .getNode('$user.permissions')
        ?.getChild('ownerCollectionPermissions')
        ?.getChild(scopeKey)
        ?.snapshotValue() as OwnerCollectionPermissionMap | undefined,
    );
    const nextPrincipal = preparedUser?.fields.id.value ?? null;
    const previousRole = this.context.getNode('$user.fields.role.value')?.getValue() ?? null;
    const nextRole = preparedUser?.fields.role?.value ?? null;
    if (
      authenticationMethod !== undefined &&
      authenticationMethod !== null &&
      authenticationMethod !== 'password' &&
      !isExternalProviderKey(authenticationMethod)
    ) {
      throw new Error('Invalid UI session authentication method');
    }
    const effectiveMethod =
      preparedUser === null
        ? null
        : authenticationMethod !== undefined
          ? authenticationMethod
          : previousPrincipal === nextPrincipal
            ? this.authenticationMethod
            : null;
    const authorityChanged = previousPrincipal !== nextPrincipal || previousRole !== nextRole;
    const scopeChanged =
      this.#recordScopeRevision(this.#permissionDefaults) !==
      this.#recordScopeRevision(defaults?.permissions ?? null);
    const expiry = sessionExpiresAt ?? (authorityChanged ? null : this.#sessionExpiresAt);
    const formattedExpiry = formatSessionExpiration(expiry);
    const previousStatus = authorityChanged
      ? null
      : this.context.getNode('$user.session.status')?.getValue();
    const status =
      sessionExpiresAt !== undefined
        ? sessionExpiresAt <= Date.now()
          ? 'expired'
          : 'active'
        : previousStatus === 'active' || previousStatus === 'expired'
          ? previousStatus
          : 'unverified';
    this.#transition(() => {
      if (preparedFeatures) {
        const features = required(
          this.context.getNode('$system.client.features'),
          '$system.client.features',
        );
        features.reconcile({
          ...Object.fromEntries(
            features.getChildren().map((child) => [child.getName(), child.getValue()]),
          ),
          ...preparedFeatures,
        });
      }
      this.#permissionDefaults =
        defaults?.permissions.platformEntityOverrides ||
        defaults?.permissions.platformRecordScopeRevisions
          ? defaults.permissions
          : null;
      projectUser(
        required(this.context.getNode('$user'), '$user'),
        preparedUser,
        effectiveMethod,
        status,
        formattedExpiry,
      );
      this.#sessionExpiresAt = expiry;
    });
    // Every authorization response expires older async requests. A different
    // principal, role or active record scope also retires the physical Page/Popup session.
    this.#authorizationGeneration++;
    this.#userGeneration++;
    if (authorityChanged) {
      this.#userSessionGeneration++;
      this.#retireSessionSurface();
    } else if (scopeChanged) {
      this.#retireSessionSurface(true);
    } else {
      const platformScopeChanged = !equivalentCalculatedValue(
        previousPlatformIds,
        this.allowedPlatformIds,
      );
      this.#retireRevokedLists(previousGrants, platformScopeChanged);
      if (
        platformScopeChanged ||
        !equivalentCalculatedValue(previousGrants, this.#effectiveEntityGrants()) ||
        !equivalentCalculatedValue(
          previousOperationScopes,
          preparedUser?.permissions.entityOperationScopes?.[scopeKey],
        ) ||
        !equivalentCalculatedValue(
          previousCollectionScopes,
          ownerCollectionScopeFacts(
            preparedUser?.permissions.ownerCollectionPermissions?.[scopeKey],
          ),
        )
      )
        this.#notifyAuthorizationChanged();
    }
  }

  /** A late A->B->A response cannot authorize the later A generation. */
  applyAuthorization(
    user: ManatOSRuntimeUserContext,
    generation: number,
    authenticationMethod?: UiAuthenticationMethod | null,
    clientFeatures?: Readonly<Record<string, boolean>>,
    sessionExpiresAt?: number,
  ): void {
    this.#assertTransitionAvailable();
    if (generation !== this.#authorizationGeneration) {
      throw new Error('Stale authorization context for selected UI session');
    }
    this.setUser(user, authenticationMethod, clientFeatures, sessionExpiresAt);
  }

  /** Platform transition selects the existing session projection and retires old surfaces. */
  selectPlatform(platform: SysPlatform | null): void {
    this.#assertTransitionAvailable();
    // Always use the company-owned platform instance, never caller-supplied
    // metadata with a coincidentally matching id.
    const selected =
      platform === null
        ? null
        : (this.#company.platforms.find(
            (candidate) => candidate.id === platform.id && candidate.enabled,
          ) ?? null);
    if (platform !== null && !selected) throw new Error('Unknown or disabled native UI platform');
    if (
      selected?.id === this.currentPlatformId ||
      (selected === null && this.currentPlatformId === null)
    )
      return;
    const semantic = createRuntimeSemanticContext(this.#company, selected);
    this.#authorizationGeneration++;
    this.#retireSessionSurface(true);
    this.#transition(() => {
      // Retirement can notify other owners. Use the still-current session input,
      // never a projection captured before those notifications.
      const permissions = this.#permissionDefaults
        ? effectiveUserPermissions(this.#permissionDefaults, selected?.id ?? null)
        : null;
      const company = required(this.context.getNode('ctx.company'), 'ctx.company');
      required(company.getChild('currentPlatform'), 'currentPlatform').setValue(
        selected?.id ?? null,
      );
      required(company.getChild('currentPlatformIndex'), 'currentPlatformIndex').setValue(
        selected === null
          ? -1
          : this.#company.platforms.findIndex((candidate) => candidate.id === selected.id),
      );
      for (const [key, values, kind] of [
        ['subsystems', semantic.subsystems, 'subsystem'],
        ['entities', semantic.entities, 'entity'],
        ['enums', semantic.enums, 'enum'],
      ] as const) {
        projectCatalogue(required(this.context.getNode('ctx.runtime.' + key), key), values, kind);
      }
      if (permissions)
        required(this.context.getNode('$user.permissions'), '$user.permissions').reconcile(
          permissions,
        );
    });
  }

  /** Retire this preparatory owner's attached native branches and node handles. */
  dispose(): void {
    if (this.#disposed) return;
    this.#notifyRetiringSurfaces();
    this.#disposed = true;
    this.#sessionExpiresAt = null;
    this.#permissionDefaults = null;
    this.#authorizationGeneration++;
    this.#userGeneration++;
    this.#userSessionGeneration++;
    this.#sessionGeneration++;
    this.#recordChangeListeners.clear();
    // A pre-delete observer may dispose this owner while a node is resetting;
    // defer the physical teardown until that synchronous transition unwinds.
    if (!this.#transitioning) this.#retireOwnedBranches();
  }

  #retireOwnedBranches(): void {
    // Existing CTX2 deletion retires descendants and node subscriptions.
    // Path/global registrations are external observers and remain caller-owned.
    const root = this.context.getRoot();
    for (const child of root.getChildren()) child.delete();
  }

  /** A completed native publication must still own all essential physical nodes. */
  #hasCompleteRoot(): boolean {
    const root = this.context.getRoot();
    const company = root.getChild('company');
    const runtime = root.getChild('runtime');
    const user = runtime?.getChild('user');
    if (
      root.getKind() !== 'context-root' ||
      root.getChild('system')?.getKind() !== 'system-context' ||
      company?.getKind() !== 'company-context' ||
      company.getChild('currentPlatform') === null ||
      company.getChild('currentPlatformIndex') === null ||
      runtime?.getKind() !== 'runtime-context' ||
      runtime.getChild('subsystems')?.getKind() !== 'subsystems-context' ||
      runtime.getChild('entities')?.getKind() !== 'entities-context' ||
      runtime.getChild('enums')?.getKind() !== 'enums-context' ||
      user?.getKind() !== 'user-context' ||
      root.getChild('flow')?.getKind() !== 'flow-context'
    )
      return false;
    if (user.getValue() === null) return user.getChildren().length === 0;
    const fields = user.getChild('fields');
    return (
      fields?.getKind() === 'fields' &&
      user.getChild('permissions') !== null &&
      ['id', 'name', 'role'].every((name) => {
        const field = fields.getChild(name);
        return field?.getKind() === 'field' && field.getChild('value') !== null;
      })
    );
  }

  #assertOpen(): void {
    if (this.#disposed) throw new Error('Native UI owner disposed');
  }

  #assertReady(): void {
    this.#assertOpen();
    if (this.#transitioning || !this.#hasCompleteRoot()) {
      throw new Error('Native UI root is not ready during publication');
    }
  }

  #assertTransitionAvailable(): void {
    this.#assertOpen();
    if (this.#transitioning) throw new Error('Native UI root transition in progress');
    if (!this.#hasCompleteRoot()) throw new Error('Native UI root is not ready for a transition');
  }

  #transition(work: () => void): void {
    this.#assertTransitionAvailable();
    this.#transitioning = true;
    try {
      this.context.mutate('consolidated', work);
      if (this.#disposed || !this.#hasCompleteRoot()) {
        throw new Error('Native UI root was detached during publication');
      }
    } catch (error) {
      // CTX2's deletion flush is not transactional. Once a structural update
      // fails, retire the whole preparatory owner instead of declaring it ready.
      this.dispose();
      throw error;
    } finally {
      this.#transitioning = false;
      if (this.#disposed) this.#retireOwnedBranches();
    }
  }
}

/** Read-only authority of the selected physical CTX2 catalogues. */
export type UiRuntimeCatalogue = Pick<
  Ctx2UiRoot,
  'entityMetadata' | 'entityUIMetadata' | 'enumItems'
> &
  Partial<Pick<Ctx2UiRoot, 'entryPolicySubject' | 'allowedPlatformIds' | 'currentPlatformId'>>;
