import express from 'express';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';

import {
  SysBOUserRole,
  AppError,
  EmailDeliveryError,
  ForbiddenAppError,
  ValidationAppError,
  RECORD_SAVING_PATH,
  RECORD_SAVING_MAX_BYTES,
  type SysBOEntity,
  allManatOSEntityDeclarations,
  allManatOSValueObjectMetadata,
  sysBOUsersMetadata,
  sysBOAvailabilitiesMetadata,
  sysBOPrincipalsMetadata,
  sysBOExtAuthProvidersMetadata,
  sysBOConfigurationsMetadata,
  sysBOApplicationsMetadata,
  sysBOLicensesMetadata,
  relationshipCandidateMatches,
  FAVORED_LIST_ENTITY,
  FAVORED_LIST_FOLDER_TREE_ENTITY,
  FAVORED_LIST_BOOKMARKS_PATH,
  FAVORED_LIST_PATH,
  type SysBOFavoredListFolderTree,
} from '@manatos/shared/modern';

import { createSysBORouter } from './http/routes/sysbo-router.js';
import { createSharedFavoredListRouter } from './http/routes/shared-favored-list-router.js';
import { apiContextRuntime } from './context/api-context-runtime.js';
import { getEffectiveSysBOUIMetadata } from './metadata/sysbo-ui-registry.js';
import { GenericSysBOService } from './services/sysbo/generic-service.js';
import { SysBOAvailabilityService } from './services/sysbo/availability-service.js';
import { SysBOFavoredListService } from './services/sysbo/favored-list-service.js';
import { serviceReferenceReader } from './services/sysbo/reference-resolution.js';
import {
  collectAuthorizedRelatedCandidates,
  validateRelatedCollectionReaders,
  type RelatedCollectionReader,
} from './services/sysbo/related-collection-resolution.js';

import { createInternalRouter } from './http/internal/index.js';
import {
  InvalidPublicUiEmailOriginError,
  PasswordRecoveryService,
} from './auth/password-recovery.js';
import { logger } from './logging/logger.js';

import { errorHandler } from './http/middleware/error-handler.js';

import { requireInternalApiKey } from './http/middleware/internal-api-key.js';

import { requestContextMiddleware } from './http/middleware/request-context.js';
import { operationMiddleware } from './http/middleware/operation-middleware.js';
import { requestLoggingMiddleware } from './http/middleware/request-logging.js';
import { requestDiagnosticsMiddleware } from './http/middleware/request-diagnostics.js';
import { createCorsMiddleware } from './http/middleware/cors.js';

import { createServerRouter } from './http/routes/server-router.js';
import { createSysBOUserCommandRouter } from './http/routes/sys-user-command-router.js';

import { buildOpenApiSpec } from './openapi.js';

import type { InMemoryDataStore } from './storage/in-memory-data-store.js';

import type { SysBOUserService } from './services/sysbo/user-service.js';

import type {
  ExternalIdentityService,
  SysBOApplicationService,
  SysBOLicenseService,
  SysBOPrincipalService,
} from './services/index.js';

import { requireAuthenticated, requireAuthenticatedSession } from './auth/auth-middleware.js';
import { AuthorizationService } from './auth/authorization-service.js';
import { createAuthRouter } from './auth/router.js';
import { NativeOAuthService } from './auth/native-oauth-service.js';
import {
  createNativeOAuthOperations,
  createNativeOAuthBrowserRoutes,
} from './http/routes/native-oauth-router.js';
import { config } from './config.js';

import { sendFailure } from './http/response.js';
import type { IEmailService } from './email/email-service.js';
import type { SysBOConfigurationService } from './services/sysbo/configuration-service.js';
import type { SystemSettingsStore } from './system-settings.js';

import { createPublicRouter } from './http/routes/public-router.js';
import { createExpressionRouter } from './http/routes/expression-router.js';
import { createPlatformCapabilityRouter } from './http/routes/platform-capability-router.js';
import { createAuthorizationCapabilityRouter } from './http/routes/authorization-capability-router.js';
import { createConfigurationRouter } from './http/routes/configuration-router.js';
import { createExtAuthProviderAdminRouter } from './http/routes/ext-auth-provider-admin-router.js';
import { createSystemSettingsRouter } from './http/routes/system-settings-router.js';
import { createTransactionRouter } from './http/routes/transaction-router.js';
import {
  createWorkspaceCommitRouter,
  type WorkspaceCommitCollectionAdapter,
  type WorkspaceCommitCreateExecutor,
} from './http/routes/workspace-commit-router.js';

import type {
  SysBOExtAuthProviderService,
  SaveSysBOExtAuthProviderInput,
} from './services/sysbo/external-auth-provider-service.js';

/**
 * Application services required by the HTTP/API layer.
 */
export interface ApiServices {
  users: SysBOUserService;

  email: IEmailService;

  principals: SysBOPrincipalService;

  applications: SysBOApplicationService;

  configurations: SysBOConfigurationService;

  licenses: SysBOLicenseService;

  extAuthProviders: SysBOExtAuthProviderService;

  externalIdentities: ExternalIdentityService;

  systemSettings: SystemSettingsStore;
}

/**
 * Construct and configure the Express API application.
 *
 * Keeping application construction separate from server.listen()
 * also makes integration testing considerably easier.
 */
export function createApp(_store: InMemoryDataStore, services: ApiServices) {
  const app = express();

  const authorization = new AuthorizationService(_store);
  const passwordRecovery = new PasswordRecoveryService(services.users, services.email);
  app.locals.authorization = authorization;

  const favoredListFolders = new GenericSysBOService(
    _store,
    _store.repositoryForObjectKey(FAVORED_LIST_FOLDER_TREE_ENTITY)!,
    allManatOSEntityDeclarations[FAVORED_LIST_FOLDER_TREE_ENTITY]!
      .metadata as import('@manatos/shared/modern').SysBOMetadata<SysBOEntity>,
  ) as unknown as GenericSysBOService<SysBOFavoredListFolderTree>;
  const favoredLists = new SysBOFavoredListService(_store, favoredListFolders);
  // Existing specialized services remain the sole owner of their domain operations.
  const specializedServices = new Map<string, GenericSysBOService<SysBOEntity>>([
    [FAVORED_LIST_ENTITY, favoredLists as unknown as GenericSysBOService<SysBOEntity>],
    [
      FAVORED_LIST_FOLDER_TREE_ENTITY,
      favoredListFolders as unknown as GenericSysBOService<SysBOEntity>,
    ],
    [
      sysBOAvailabilitiesMetadata.key,
      new SysBOAvailabilityService(_store) as unknown as GenericSysBOService<SysBOEntity>,
    ],
    [sysBOUsersMetadata.key, services.users as unknown as GenericSysBOService<SysBOEntity>],
    [
      sysBOPrincipalsMetadata.key,
      services.principals as unknown as GenericSysBOService<SysBOEntity>,
    ],
    [
      sysBOApplicationsMetadata.key,
      services.applications as unknown as GenericSysBOService<SysBOEntity>,
    ],
    [sysBOLicensesMetadata.key, services.licenses as unknown as GenericSysBOService<SysBOEntity>],
    [
      sysBOExtAuthProvidersMetadata.key,
      services.extAuthProviders as unknown as GenericSysBOService<SysBOEntity>,
    ],
    [
      sysBOConfigurationsMetadata.key,
      services.configurations as unknown as GenericSysBOService<SysBOEntity>,
    ],
  ]);

  // One service per canonical Entity, shared by CRUD, references and Commit.
  const referenceServices = new Map<string, GenericSysBOService<SysBOEntity>>();
  for (const declaration of Object.values(allManatOSEntityDeclarations)) {
    const repository = _store.repositoryForObjectKey(declaration.key);
    if (!repository) throw new Error(`Missing Entity repository: ${declaration.key}`);
    const service =
      specializedServices.get(declaration.key) ??
      new GenericSysBOService(
        _store,
        repository,
        declaration.metadata as import('@manatos/shared/modern').SysBOMetadata<SysBOEntity>,
      );
    referenceServices.set(declaration.key, service);
  }
  // Preserve the existing specialized Commit exclusions; ordinary Entities use
  // the exact same service that serves their CRUD and reference operations.
  const workspaceCommitServices = new Map(referenceServices);
  workspaceCommitServices.delete(sysBOExtAuthProvidersMetadata.key);
  for (const declaration of Object.values(allManatOSEntityDeclarations)) {
    if (declaration.apiResource === 'dedicated') workspaceCommitServices.delete(declaration.key);
  }
  const referenceReader = serviceReferenceReader(referenceServices);
  // Storage readers are registered at composition time. Each reader applies the
  // complete canonical (possibly composite) relationship predicate and existing
  // record authorization BEFORE the resolver computes totals or pagination.
  const relatedReaders = new Map<string, RelatedCollectionReader>();
  for (const [key, service] of referenceServices) {
    relatedReaders.set(key, async (query) => {
      await authorization.assertCan('read', query.subject, key);
      const candidates = service.matchingRelated(
        (item) =>
          relationshipCandidateMatches(
            query.binding,
            'inverse',
            query.owner,
            item as unknown as Record<string, unknown>,
          ),
        query.binding.relationship.fields,
      );
      const canRead = authorization.readPredicate(query.subject, key);
      return collectAuthorizedRelatedCandidates(
        {
          ...query,
          present: (candidate) =>
            canRead(candidate as unknown as SysBOEntity)
              ? query.present(candidate)
              : Promise.resolve(null),
        },
        candidates as Iterable<Readonly<Record<string, unknown>>>,
      );
    });
  }
  // Value objects have no public CRUD endpoint. Each new type requires an
  // explicit owner-scoped read policy; generic metadata cannot grant access.
  const valueObjectReaders: Readonly<Record<string, string>> = {
    'external-identities': 'sys-users',
  };
  for (const [key, permittedOwner] of Object.entries(valueObjectReaders)) {
    if (!Object.hasOwn(allManatOSValueObjectMetadata, key))
      throw new Error(`Unknown value-object reader policy: ${key}`);
    if (relatedReaders.has(key) || !_store.collectionForObjectKey(key)) continue;
    relatedReaders.set(key, async (query) => {
      if (
        query.binding.targetObjectKey !== permittedOwner ||
        query.binding.relationship.references.objectKey !== permittedOwner
      )
        throw new Error('Value-object reader is not authorized for this owner type.');
      await authorization.assertCan(
        'read',
        query.subject,
        permittedOwner,
        query.owner as unknown as SysBOEntity,
      );
      const collection = _store.collectionForObjectKey(key);
      if (!collection) throw new Error('Related collection storage unavailable.');
      function* matching(): Iterable<Record<string, unknown>> {
        for (const candidate of collection!.values()) {
          if (relationshipCandidateMatches(query.binding, 'inverse', query.owner, candidate))
            yield candidate;
        }
      }
      return collectAuthorizedRelatedCandidates(query, matching());
    });
  }
  // Computed value-object reader: no backing collection and no persistence.
  relatedReaders.set('user-platform-permissions', async (query) => {
    if (query.binding.targetObjectKey !== 'sys-users')
      throw new Error('Permission projection requires a User owner.');
    if (typeof query.owner.id !== 'string')
      throw new Error('Permission projection requires a User ID.');
    const rows = await authorization.userPlatformPermissions(query.subject, query.owner.id);
    return collectAuthorizedRelatedCandidates(query, rows);
  });
  const readRelatedBridgeTarget = async (
    key: string,
    fields: Readonly<Record<string, unknown>>,
    subject: import('./auth/authorization-service.js').AuthorizationSubject,
    canRead = authorization.readPredicate(subject, key),
  ): Promise<Readonly<Record<string, unknown>> | null> => {
    const service = referenceServices.get(key);
    if (!service) return null;
    const keys = Object.keys(fields);
    // The common bridge-to-GUID path is O(1); composite endpoints use the
    // canonical exact predicate rather than guessing the first reference key.
    if (keys.length === 1 && keys[0] === 'id' && typeof fields['id'] === 'string') {
      const record = await service.get(fields['id']);
      if (!record || !canRead(record)) return null;
      return record as unknown as Readonly<Record<string, unknown>>;
    }
    const rows = await service.selectAuthorizedRelated(
      (record) =>
        Object.entries(fields).every(([field, value]) =>
          Object.is((record as unknown as Record<string, unknown>)[field], value),
        ),
      (items) => items.filter(canRead),
      keys,
    );
    return rows.length === 1 ? (rows[0] as unknown as Readonly<Record<string, unknown>>) : null;
  };
  // Validate available collection bindings and active readers at composition time.
  for (const service of referenceServices.values()) {
    const ui = getEffectiveSysBOUIMetadata(service.metadata);
    if (ui) validateRelatedCollectionReaders(ui, relatedReaders);
  }
  /** Exact storage query, independent of List page size and substring filters. */
  const referenceConflict = async (
    objectKey: string,
    field: string,
    candidateId: string,
    sourceId: string,
  ): Promise<boolean> => {
    const service = referenceServices.get(objectKey);
    const metadata = apiContextRuntime.entityMetadata(objectKey);
    if (
      !service ||
      !metadata ||
      !Object.hasOwn(metadata.fieldDefinition as Record<string, unknown>, field)
    )
      throw new Error('Reference uniqueness reader unavailable.');
    for (const row of service.matchingRelated(
      (candidate) =>
        String((candidate as unknown as Record<string, unknown>)[field] ?? '').toLowerCase() ===
          candidateId.toLowerCase() &&
        (sourceId === 'new' || String(candidate.id).toLowerCase() !== sourceId.toLowerCase()),
      [field, 'id'],
    )) {
      if (row) return true;
    }
    return false;
  };
  // Existing domain CRUD hooks are shared by direct routes and related record writes.
  const domainMutationHooks = new Map<
    string,
    {
      create?: (
        body: Record<string, unknown>,
        actor: import('./audit/audit-service.js').AuditActor,
        preparedValues?: boolean,
      ) => Promise<SysBOEntity>;
      update?: (
        id: string,
        body: Record<string, unknown>,
        actor: import('./audit/audit-service.js').AuditActor,
        skipUnchangedWrite?: boolean,
        preparedValues?: boolean,
      ) => Promise<SysBOEntity>;
    }
  >();
  for (const declaration of Object.values(allManatOSEntityDeclarations)) {
    const create =
      declaration.key === sysBOUsersMetadata.key
        ? async (
            body: Record<string, unknown>,
            actor: import('./audit/audit-service.js').AuditActor,
            preparedValues = false,
          ) =>
            services.users.createUser(
              {
                name: String(body.name ?? ''),
                email: String(body.email ?? ''),
                ...(body.telephoneNumber !== undefined
                  ? {
                      telephoneNumber:
                        body.telephoneNumber === null ? null : String(body.telephoneNumber),
                    }
                  : {}),
                ...(body.password ? { password: String(body.password) } : {}),
                ...(body.role ? { role: body.role as SysBOUserRole } : {}),
                ...(body.principalId !== undefined
                  ? { principalId: body.principalId === null ? null : String(body.principalId) }
                  : {}),
                ...(body.firstName !== undefined
                  ? { firstName: body.firstName === null ? null : String(body.firstName) }
                  : {}),
                ...(body.lastName !== undefined
                  ? { lastName: body.lastName === null ? null : String(body.lastName) }
                  : {}),
                ...(body.description !== undefined
                  ? { description: body.description === null ? null : String(body.description) }
                  : {}),
                ...(body.emailVerified !== undefined
                  ? { emailVerified: Boolean(body.emailVerified) }
                  : {}),
                enabled: body.enabled !== false,
              },
              actor,
              preparedValues,
            )
        : declaration.key === sysBOExtAuthProvidersMetadata.key
          ? (
              body: Record<string, unknown>,
              actor: import('./audit/audit-service.js').AuditActor,
              preparedValues = false,
            ) =>
              services.extAuthProviders.createProvider(
                body as unknown as SaveSysBOExtAuthProviderInput,
                actor,
                preparedValues,
              )
          : undefined;
    const update =
      declaration.key === sysBOExtAuthProvidersMetadata.key
        ? (
            id: string,
            body: Record<string, unknown>,
            actor: import('./audit/audit-service.js').AuditActor,
            skipUnchangedWrite = false,
            preparedValues = false,
          ) =>
            services.extAuthProviders.updateProvider(
              id,
              body as unknown as SaveSysBOExtAuthProviderInput,
              actor,
              skipUnchangedWrite,
              preparedValues,
            )
        : undefined;
    if (create || update)
      domainMutationHooks.set(declaration.key, {
        ...(create ? { create } : {}),
        ...(update ? { update } : {}),
      });
  }
  const persistRelatedRecord: import('./services/sysbo/related-collection-saving.js').RelatedRecordPersistence =
    async (key, current, values, actor) => {
      const service = referenceServices.get(key);
      if (!service) throw new Error('Related record service unavailable.');
      const hooks = domainMutationHooks.get(key);
      return service.persistSavingBase(current, values, actor, hooks?.create, hooks?.update);
    };
  const createEntityRouter = <T extends SysBOEntity>(
    ...args: [
      service: GenericSysBOService<T>,
      metadata: import('@manatos/shared/modern').SysBOMetadata<T>,
      authorization: AuthorizationService,
      customCreate?: (
        body: Record<string, unknown>,
        actor: import('./audit/audit-service.js').AuditActor,
        preparedValues?: boolean,
      ) => Promise<T>,
      customUpdate?: (
        id: string,
        body: Record<string, unknown>,
        actor: import('./audit/audit-service.js').AuditActor,
        skipUnchangedWrite?: boolean,
        preparedValues?: boolean,
      ) => Promise<T>,
      inspection?: import('./services/sysbo/inspection-projection.js').SysBOInspection<T>,
    ]
  ) =>
    createSysBORouter(
      args[0],
      args[1],
      args[2],
      args[3],
      args[4],
      referenceReader,
      relatedReaders,
      referenceConflict,
      readRelatedBridgeTarget,
      referenceServices,
      persistRelatedRecord,
      args[1].key === sysBOUsersMetadata.key
        ? (req) => {
            // Only the trusted UIS host may supply its validated mail destination.
            const origin = req.header('x-manatos-ui-origin');
            if (
              origin === undefined ||
              (req.auth?.role !== SysBOUserRole.Admin && req.auth?.role !== SysBOUserRole.Superuser)
            )
              return undefined;
            const trusted = Boolean(
              config.INTERNAL_API_KEY &&
              req.header('x-internal-api-key') === config.INTERNAL_API_KEY,
            );
            return {
              pendingNotice:
                'The User was saved, but invitation delivery has not been confirmed. Check the recipient mailbox before using Forgot password.',
              notify: async (id) => {
                try {
                  // The service checks eligibility before validating the trusted destination.
                  // An unauthenticated caller can never supply an origin used for delivery.
                  await passwordRecovery.invite(id, trusted ? origin : '');
                  return undefined;
                } catch (error) {
                  const configurationFailed = error instanceof InvalidPublicUiEmailOriginError;
                  const deliveryFailed = error instanceof EmailDeliveryError;
                  const reason = configurationFailed
                    ? trusted
                      ? 'public-ui-url'
                      : 'internal-api-key'
                    : deliveryFailed
                      ? 'email-delivery'
                      : 'unexpected';
                  logger.warn('User creation committed; invitation delivery failed.', {
                    userId: id,
                    reason,
                  });
                  const guidance = {
                    'public-ui-url':
                      'Open the UIS at its recipient-accessible IP address, or configure UI_PUBLIC_BASE_URL for this deployment.',
                    'internal-api-key':
                      'Check that the UIS and API INTERNAL_API_KEY settings match.',
                    'email-delivery':
                      'Check whether email delivery is enabled and SMTP is configured correctly.',
                    unexpected:
                      'An unexpected invitation error occurred. Contact your ManatOS administrator.',
                  }[reason];
                  return (
                    'The User was saved, but the invitation email could not be sent. ' + guidance
                  );
                }
              },
            };
          }
        : undefined,
      args[5],
    );

  // Entity-specific creation semantics remain pluggable while CommitPlan execution
  // stays domain-neutral. SysUser creation must pass through the credential-aware
  // service even when the workspace does not supply a local password.
  const workspaceCommitCreateExecutors = new Map<string, WorkspaceCommitCreateExecutor>([
    [
      sysBOUsersMetadata.key,
      async (values, actor) =>
        services.users.createUser(
          {
            name: String(values.name ?? ''),
            email: String(values.email ?? ''),
            ...(values.telephoneNumber ? { telephoneNumber: String(values.telephoneNumber) } : {}),
            ...(values.role ? { role: values.role as SysBOUserRole } : {}),
            ...(values.principalId !== undefined
              ? { principalId: values.principalId === null ? null : String(values.principalId) }
              : {}),
            ...(values.firstName ? { firstName: String(values.firstName) } : {}),
            ...(values.lastName ? { lastName: String(values.lastName) } : {}),
            ...(values.description ? { description: String(values.description) } : {}),
            ...(values.emailVerified !== undefined
              ? { emailVerified: Boolean(values.emailVerified) }
              : {}),
            enabled: values.enabled !== false,
          },
          actor,
        ),
    ],
  ]);

  // Aggregate collection payloads remain generic in CommitPlan. Entity services opt in
  // at the API persistence boundary to translate them into their canonical write contract.
  const workspaceCommitCollectionAdapters = new Map<string, WorkspaceCommitCollectionAdapter>([
    [
      sysBOPrincipalsMetadata.key,
      (collections) => {
        const supported = new Set(['emailAddresses', 'telephoneNumbers', 'addresses']);
        const unsupported = Object.keys(collections).filter((key) => !supported.has(key));
        if (unsupported.length)
          throw new Error(
            `Principal workspace Commit does not support related collection(s): ${unsupported.join(', ')}.`,
          );
        return {
          relatedChanges: Object.fromEntries(
            Object.entries(collections).map(([key, collection]) => {
              const current = collection.current ?? [];
              return [
                key,
                {
                  current:
                    key === 'emailAddresses'
                      ? current.map((item) =>
                          typeof item === 'string'
                            ? item
                            : String(
                                item && typeof item === 'object' && !Array.isArray(item)
                                  ? ((item as Record<string, unknown>).address ?? '')
                                  : '',
                              ),
                        )
                      : current,
                },
              ];
            }),
          ),
        };
      },
    ],
  ]);

  /**
   * Basic security hardening.
   */
  app.disable('x-powered-by');

  /**
   * Establish request/correlation context before every other middleware so
   * security/parser/gateway failures participate in the same semantic tree.
   */
  app.use(requestContextMiddleware);
  app.use(requestDiagnosticsMiddleware);

  app.use(operationMiddleware('Apply HTTP security policy', helmet(), 'Applying request security'));

  /**
   * Log the full request/response lifecycle after correlation context exists so
   * both entries carry the same x-request-id returned to the caller.
   */
  app.use(
    operationMiddleware(
      'Initialize request logging',
      requestLoggingMiddleware,
      'Starting request diagnostics',
    ),
  );

  /**
   * Browser-origin policy belongs at the API boundary rather than individual
   * routes. Preflight terminates here, before body parsing/authentication.
   */
  app.use(createCorsMiddleware());

  /**
   * JSON request parsing.
   *
   * The 2 MB limit protects against unexpectedly large API payloads.
   */
  const saveJson = express.json({ limit: RECORD_SAVING_MAX_BYTES });
  const ordinaryJson = express.json({ limit: '2mb' });
  app.use(
    operationMiddleware(
      'Parse JSON request body',
      (req, res, next) => {
        if (
          req.method !== 'POST' ||
          !req.path.startsWith('/api/v1/') ||
          !req.path.endsWith(RECORD_SAVING_PATH)
        )
          return ordinaryJson(req, res, next);
        // Parser exceptions may contain the raw body (including private operation inputs).
        return saveJson(req, res, (error?: unknown) => {
          if (!error) return next();
          next(
            (error as { type?: string }).type === 'entity.too.large'
              ? new AppError(
                  'REQUEST_ENTITY_TOO_LARGE',
                  'Record Saving payload exceeds limit.',
                  'Record Saving payload exceeds limit.',
                  false,
                )
              : new ValidationAppError('Invalid Record Saving JSON.'),
          );
        });
      },
      'Reading request data',
    ),
  );

  /**
   * Build the OpenAPI specification once during application startup.
   */
  const openApiSpec = buildOpenApiSpec();

  /**
   * Raw OpenAPI document.
   *
   * This remains under the API namespace because it is an API
   * description resource rather than the Swagger user interface.
   */
  app.get(
    '/api/openapi.json',

    (_req, res) => {
      res.json(openApiSpec);
    },
  );

  /**
   * Swagger UI.
   *
   * Swagger is deliberately hosted outside the /api namespace.
   *
   * This prevents the Swagger middleware from intercepting actual
   * REST requests such as:
   *
   *   /api/v1/SysUsers
   *   /api/v1/SysPrincipals
   *   /api/v1/SysApplications
   *   /api/v1/SysLicenses
   *
   * Swagger:
   *
   *   http://localhost:3000/api-docs/
   *
   * OpenAPI JSON:
   *
   *   http://localhost:3000/api/openapi.json
   */
  app.use(
    '/api-docs',

    swaggerUi.serve,

    swaggerUi.setup(openApiSpec),
  );

  /** Native sign-in is an API-owned capability, independent of UI Node hosts. */
  if (config.API_PUBLIC_BASE_URL) {
    const nativeOAuth = new NativeOAuthService(
      services.extAuthProviders,
      services.externalIdentities,
      services.users,
      config.API_PUBLIC_BASE_URL,
    );
    app.use('/api/v1/auth/native-oauth', createNativeOAuthOperations(nativeOAuth));
    app.use('/auth', createNativeOAuthBrowserRoutes(nativeOAuth, config.API_PUBLIC_BASE_URL));
  }

  /**
   * Register auth.
   */
  app.use(
    '/api/v1/auth',

    createAuthRouter(services.users),
  );

  /**
   * API-authoritative platform capability projection.
   *
   * The UI consumes this resolved fact instead of reading SysLicenses and
   * reproducing entitlement policy locally.
   */
  app.use(
    '/api/v1/platforms',
    requireAuthenticatedSession,
    createPlatformCapabilityRouter(authorization),
  );

  /**
   * API-authoritative collection capability projection used by shell/navigation
   * consumers. This prevents the UI from maintaining a parallel role/entity
   * visibility matrix.
   */
  app.use(
    '/api/v1/authorization',
    requireAuthenticatedSession,
    createAuthorizationCapabilityRouter(authorization),
  );

  /** Password-aware User commands stay ahead of the generic User CRUD router. */
  app.use('/api/v1/SysUsers', requireAuthenticated, createSysBOUserCommandRouter(services.users));

  /** Anonymous-safe UI discovery/bootstrap endpoints. */
  app.use('/api/v1/public', createPublicRouter(services.configurations, services.extAuthProviders));

  /** Explicit server-side storage transaction lifecycle for composite UI saves. */
  app.use('/api/v1/transactions', requireAuthenticated, createTransactionRouter(_store));

  /** Capability-backed expression functions delegated to the API. */
  app.use('/api/v1/expressions', createExpressionRouter(_store, authorization));

  /** External-authentication administration/reference endpoints. */
  app.use(
    '/api/v1/SysExtAuthProviders',
    createExtAuthProviderAdminRouter(services.extAuthProviders),
  );

  app.use(
    '/api/v1/workspace',
    requireAuthenticated,
    createWorkspaceCommitRouter(
      _store,
      authorization,
      workspaceCommitServices,
      readRelatedBridgeTarget,
      workspaceCommitCreateExecutors,
      workspaceCommitCollectionAdapters,
    ),
  );

  // These specialized APIs do not expose ordinary Entity CRUD. Their existing
  // administration contracts must remain mounted beside generic Entity routes.
  app.use('/api/v1/SysConfigurations', createConfigurationRouter(services.configurations));
  app.use('/api/v1/system-settings', createSystemSettingsRouter(services.systemSettings));
  app.use(
    FAVORED_LIST_BOOKMARKS_PATH,
    requireAuthenticated,
    createSharedFavoredListRouter(_store, favoredLists, favoredListFolders, authorization),
  );
  app.use(
    FAVORED_LIST_PATH,
    requireAuthenticated,
    (req, _res, next) => {
      const readOnly = req.method === 'GET' || req.method === 'HEAD';
      const withdraw = req.method === 'DELETE' && /^\/[^/]+\/?$/.test(req.path);
      if (
        !req.auth ||
        !authorization.favoredListAccess(req.auth).canInspectAll ||
        (!readOnly && !withdraw)
      )
        throw new ForbiddenAppError();
      next();
    },
    createEntityRouter(favoredLists, favoredLists.metadata, authorization, undefined, undefined, {
      entryText: { content: 'payload' },
      links: [
        {
          field: 'createdBy',
          idField: 'createdByLinkId',
          sourceField: 'createdById',
          entityKey: 'sys-users',
        },
        {
          field: 'updatedBy',
          idField: 'updatedByLinkId',
          sourceField: 'updatedById',
          entityKey: 'sys-users',
        },
      ],
    }),
  );

  /** Standard Entity CRUD, derived from the canonical declaration catalogue. */
  for (const declaration of Object.values(allManatOSEntityDeclarations)) {
    if (declaration.apiResource === 'dedicated') continue;
    const service = referenceServices.get(declaration.key)!;
    const resource = `${declaration.name[0]!.toUpperCase()}${declaration.name.slice(1)}`;
    const hooks = domainMutationHooks.get(declaration.key);
    app.use(
      `/api/v1/${resource}`,
      requireAuthenticated,
      createEntityRouter(service, service.metadata, authorization, hooks?.create, hooks?.update),
    );
  }

  /**
   * Server-level operational routes:
   *
   *   GET  /health
   *   GET  /ready
   *   POST /flush-db
   */
  app.use(createServerRouter(_store));

  /**
   * Trusted internal API.
   *
   * These routes require the internal API key before requests reach
   * authentication/domain-specific handlers.
   */
  app.use(
    '/api/v1/internal',

    requireInternalApiKey,

    createInternalRouter({
      users: services.users,
      externalIdentities: services.externalIdentities,
      email: services.email,
      extAuthProviders: services.extAuthProviders,
      passwordRecovery,
    }),
  );

  /**
   * API/application 404 fallback.
   */
  app.use((_req, res) => {
    sendFailure(res, 404, 'HTTP_NOT_FOUND', 'The requested API resource was not found.', false);
  });

  /**
   * Central error middleware.
   *
   * Error-handling middleware must remain after all normal routes
   * and middleware.
   */
  app.use(errorHandler);

  return app;
}
