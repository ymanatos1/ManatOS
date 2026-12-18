import { hasIndependentIdentityAuthority } from '../../auth/authorization-rule.js';
import argon2 from 'argon2';

import {
  AuthenticationError,
  ForbiddenAppError,
  NotFoundError,
  SysBOUserRole,
  ValidationAppError,
  sysBOUsersMetadata,
  validatePassword,
  type EmailVerificationSource,
  type SysBOUser,
  type UiAuthenticationMethod,
} from '@manatos/shared/modern';
import { operationContext } from '@manatos/shared/node';

import {
  sameUserSessionAuthority,
  type InMemoryDataStore,
} from '../../storage/in-memory-data-store.js';
import { accessTokenStore, type SessionClientInfo } from '../../auth/access-token-store.js';
import { AuthorizationService } from '../../auth/authorization-service.js';
import {
  activePlatformCreateDefaults,
  activePlatformEntryFields,
} from '../../auth/platform-policy.js';

import { GenericSysBOService } from './generic-service.js';
import { projectInverseReferences } from './runtime-record-projection.js';
import { publicUser } from './public-record.js';
import {
  SYSTEM_AUDIT_ACTOR,
  registrationAuditActor,
  type AuditActor,
} from '../../audit/audit-service.js';

/**
 * Input accepted when creating a website SysBOUser.
 *
 * Technical persistence fields such as:
 *
 * - id
 * - createdAt
 * - updatedAt
 * - passwordHash
 *
 * are not supplied directly by the caller.
 */
export interface CreateSysBOUserInput {
  name: string;
  email: string;
  telephoneNumber?: string | null;

  password?: string;

  role?: SysBOUserRole;
  principalId?: string | null;

  firstName?: string | null;
  lastName?: string | null;
  description?: string | null;

  emailVerified?: boolean;
  emailVerificationSource?: EmailVerificationSource;
  enabled?: boolean;
}

/**
 * Application service for website/security users.
 *
 * SysBOUser represents a website identity and is deliberately
 * separate from SysBOPrincipal, which represents a customer or
 * commercial identity.
 */
export class SysBOUserService extends GenericSysBOService<SysBOUser> {
  constructor(store: InMemoryDataStore) {
    super(store, store.sysUsers, sysBOUsersMetadata);
    store.onUserAuthorizationChanged = (userId) => {
      accessTokenStore.revokeAllForUser(userId);
    };
  }

  /** All sign-in methods must issue a token against the same committed authority.
   * Reject stale authentication information obtained before a change or during an unfinished write. */
  issueSession(
    user: SysBOUser,
    lifetimeMinutes: number,
    clientInfo: SessionClientInfo,
    method: UiAuthenticationMethod | null,
  ) {
    const committed = this.store.committedUser(user.id);
    if (
      !committed?.enabled ||
      !committed.emailVerified ||
      !sameUserSessionAuthority(committed, user) ||
      (method === 'password' && committed.passwordHash !== user.passwordHash)
    )
      throw new AuthenticationError();
    const permissions = new AuthorizationService(this.store).sessionPermissions({
      userId: committed.id,
      userName: committed.name,
      role: committed.role,
      platformId: committed.platformId,
    });
    const projection = publicUser(committed);
    const token = accessTokenStore.create(
      { ...committed, permissions },
      lifetimeMinutes,
      clientInfo,
      method,
    );
    return { ...token, user: { ...projection, permissions: token.permissions } };
  }

  getCommittedUser(id: string, resolveInverse = true): SysBOUser | null {
    const user = this.store.committedUser(id);
    if (!user || !resolveInverse) return user;
    // Account uses canonical User Fields and the committed relationship snapshot.
    return projectInverseReferences(
      this.store,
      sysBOUsersMetadata.key,
      sysBOUsersMetadata.fieldDefinition,
      user as unknown as Readonly<Record<string, unknown>>,
      (key) => this.store.committedAuthorizationRows(key),
    ) as unknown as SysBOUser;
  }

  protected override async applyNonPersistentUpdates(
    userId: string,
    changes: Readonly<Record<string, unknown>>,
    actor: AuditActor,
    mode: 'create' | 'edit',
  ): Promise<void> {
    if (!Object.prototype.hasOwnProperty.call(changes, 'principalId')) return;
    const desired =
      changes.principalId == null || changes.principalId === ''
        ? null
        : String(changes.principalId);
    if (mode === 'create' && desired === null) return;
    if (actor.source === 'user') {
      // Ordinary CRUD and Record Saving must honor the same contextual create lock.
      if (mode === 'create' && desired) {
        const record = await this.store.sysUsers.getById(userId);
        if (
          record &&
          activePlatformEntryFields(this.store, this.metadata.key)?.('principalId', mode, {
            ...record,
            principalId: desired,
          })?.editable === false
        )
          throw new ForbiddenAppError(
            "Field 'principalId' is locked by the authorized Entry policy.",
          );
      }
      const acting = actor.userId ? this.store.committedUser(actor.userId) : null;
      if (
        !hasIndependentIdentityAuthority(acting?.role) &&
        !(desired && this.store.permitsPlatformIdentityAssignment(actor.userId, desired, userId))
      )
        throw new ValidationAppError(
          'Only an Administrator or authorized platform operator can modify the User-to-Principal relationship.',
          'Choose an eligible Person Principal.',
        );
    }
    const linked = (
      await this.store.sysPrincipals.list({
        page: 1,
        pageSize: 2,
        direction: 'asc',
        filters: { userId },
      })
    ).items;
    if (linked.length > 1) {
      throw new ValidationAppError(
        `User '${userId}' is linked to multiple Principals.`,
        'The User-to-Principal relationship violates one-to-one cardinality.',
      );
    }
    if (desired) {
      const target = await this.store.sysPrincipals.getById(desired);
      if (!target) throw new NotFoundError('SysBOPrincipal', desired);
      if (target.principalType !== 'Person') {
        throw new ValidationAppError(
          `Principal '${desired}' is not a Person.`,
          'Only a Person Principal can be linked to a User.',
        );
      }
      if (target.userId && target.userId !== userId) {
        throw new ValidationAppError(
          `Principal '${desired}' is already linked to another User.`,
          'Choose an unlinked Person Principal.',
        );
      }
    }
    for (const principal of linked) {
      if (principal.id !== desired) {
        await this.store.sysPrincipals.update(principal.id, { userId: null }, actor);
      }
    }
    if (desired) {
      const target = await this.store.sysPrincipals.getById(desired);
      if (target?.userId !== userId) {
        await this.store.sysPrincipals.update(desired, { userId }, actor);
      }
    }
  }

  /**
   * Create a new website account.
   *
   * The supplied password is optional because accounts created through
   * external identity providers may initially have no local password.
   *
   * When supplied, the password is validated and stored only as an
   * Argon2id hash.
   */
  //async createUser(input: CreateSysBOUserInput): Promise<SysBOUser> {
  async createUser(
    input: CreateSysBOUserInput,
    actor: AuditActor,
    preparedValues = false,
  ): Promise<SysBOUser> {
    return operationContext.run(
      'Prepare SysBOUser account',

      async (scope) => {
        /*
         * OperationScope automatically masks password because its
         * property name is classified as sensitive.
         */
        scope.addContext({
          name: input.name,
          email: input.email,
          password: input.password,
        });

        const passwordHash = input.password ? await this.hashPassword(input.password) : null;

        const passwordChangedAt = passwordHash ? new Date().toISOString() : null;

        return this.create(
          {
            name: input.name.trim(),

            email: input.email.trim().toLowerCase(),

            ...(input.telephoneNumber !== undefined
              ? { telephoneNumber: input.telephoneNumber }
              : {}),

            emailVerified: input.emailVerified ?? false,

            ...((input.emailVerified ?? false)
              ? {
                  emailVerifiedAt: new Date().toISOString(),
                  emailVerificationSource: input.emailVerificationSource ?? 'internal',
                }
              : {
                  emailVerifiedAt: null,
                  emailVerificationSource: null,
                }),

            passwordHash,
            passwordChangedAt,

            role:
              input.role ??
              (activePlatformCreateDefaults(this.store, this.metadata.key, {}).role as
                SysBOUserRole | undefined) ??
              SysBOUserRole.Guest,

            // Public registration must never acquire a business identity.
            ...(actor.source !== 'self-registration' && input.principalId !== undefined
              ? { principalId: input.principalId }
              : {}),

            ...(input.firstName !== undefined
              ? {
                  firstName: input.firstName,
                }
              : {}),

            ...(input.lastName !== undefined
              ? {
                  lastName: input.lastName,
                }
              : {}),

            ...(input.description !== undefined
              ? {
                  description: input.description,
                }
              : {}),

            enabled: input.enabled ?? true,
          },
          actor,
          preparedValues,
        );
      },
    );
  }

  /**
   * Business-rule hook for future qualifying license/provisioning transactions.
   * The entitlement workflow can call this inside the same datastore transaction:
   * a Guest becomes User, while existing User/Admin roles remain unchanged.
   *
   * Identity-link changes deliberately do NOT invoke this rule.
   */
  async promoteGuestForEntitlement(userId: string, actor: AuditActor): Promise<SysBOUser> {
    const user = await this.get(userId);
    if (!user) throw new NotFoundError('SysBOUser', userId);
    if (user.role !== SysBOUserRole.Guest) return user;
    return this.update(userId, { role: SysBOUserRole.User }, actor);
  }

  /**
   * Public website registration.
   *
   * The caller can never choose User/Admin here.
   */
  async registerGuest(
    input: Omit<CreateSysBOUserInput, 'role' | 'emailVerified' | 'principalId'>,
  ): Promise<SysBOUser> {
    return this.createUser(
      {
        ...input,

        role: SysBOUserRole.Guest,

        emailVerified: false,
        enabled: true,
      },

      registrationAuditActor(input.name),
    );
  }

  /**
   * Locate a user by either:
   *
   * - unique user-name; or
   * - unique email address.
   */
  async lookupByIdentity(identity: string): Promise<SysBOUser | null> {
    return this.store.committedUserByIdentity(identity);
  }

  /**
   * Authenticate a user using local credentials.
   *
   * Accounts without passwordHash cannot authenticate locally,
   * but may still authenticate through an external provider.
   */
  async verifyLocalCredentials(identity: string, password: string): Promise<SysBOUser> {
    return operationContext.run(
      'Verify local SysBOUser credentials',

      async (scope) => {
        scope.addContext({
          identity,
          password,
        });

        const user = await this.lookupByIdentity(identity);

        /*
         * Do not disclose which part of authentication failed.
         *
         * The same AuthenticationError is returned for:
         *
         * - unknown user;
         * - disabled user;
         * - account without local password;
         * - incorrect password.
         */
        if (!user || !user.enabled || !user.passwordHash) {
          throw new AuthenticationError();
        }

        const passwordMatches = await argon2.verify(user.passwordHash, password);

        const committed = this.store.committedUser(user.id);
        if (
          !passwordMatches ||
          !committed ||
          !sameUserSessionAuthority(committed, user) ||
          committed.passwordHash !== user.passwordHash
        ) {
          throw new AuthenticationError();
        }

        return committed;
      },
    );
  }

  /**
   * Set or replace the user's local password.
   *
   * This also allows an externally registered account to acquire
   * local email/user-name + password authentication later.
   */
  async setPassword(
    id: string,
    password: string,
    actor: AuditActor,
    expected?: { passwordHash: SysBOUser['passwordHash']; recoveryEmail?: string },
  ): Promise<SysBOUser> {
    const passwordHash = await this.hashPassword(password);

    return this.store.executeTransaction(async () => {
      // Recheck the authorized credential revision after hashing, inside the
      // write transaction. Recovery additionally proves the delivery address.
      const changedAt = new Date().toISOString();
      let verification: Partial<SysBOUser> = {};
      if (expected !== undefined) {
        const current = await this.repository.getById(id);
        if (
          !current?.enabled ||
          current.passwordHash !== expected.passwordHash ||
          (expected.recoveryEmail !== undefined && current.email !== expected.recoveryEmail)
        )
          throw new AuthenticationError();
        if (expected.recoveryEmail !== undefined && !current.emailVerified) {
          verification = {
            emailVerified: true,
            emailVerifiedAt: changedAt,
            emailVerificationSource: 'internal',
          };
        }
      }
      return this.update(
        id,
        {
          passwordHash,
          passwordChangedAt: changedAt,
          ...verification,
        },
        actor,
      );
    });
  }

  /**
   * Change or establish the currently authenticated user's local password.
   *
   * If a password already exists, the current password must be supplied.
   *
   * An externally authenticated account without a local password may set
   * its first local password without an old password because possession
   * of the Bearer token already proves authenticated account access.
   */
  async changePassword(
    userId: string,
    currentPassword: string | undefined,
    newPassword: string,
    actor: AuditActor,
  ): Promise<SysBOUser> {
    const user = this.getCommittedUser(userId, false);

    if (!user?.enabled) {
      throw new AuthenticationError();
    }

    if (user.passwordHash) {
      if (!currentPassword) {
        throw new AuthenticationError();
      }

      const valid = await argon2.verify(user.passwordHash, currentPassword);

      if (!valid) {
        throw new AuthenticationError();
      }
    }

    return this.setPassword(userId, newPassword, actor, { passwordHash: user.passwordHash });
  }

  /**
   * Mark the user's email address as verified.
   */
  async setEmailVerified(
    id: string,
    actor: AuditActor,
    source: EmailVerificationSource = 'internal',
    expectedEmail?: string,
  ): Promise<SysBOUser> {
    const verify = async (): Promise<SysBOUser> => {
      const user = await this.get(id);

      if (expectedEmail !== undefined && (!user?.enabled || user.email !== expectedEmail))
        throw new AuthenticationError();
      if (!user) {
        throw new NotFoundError('SysBOUser', id);
      }

      /*
       * Verification provenance records how the CURRENT ManatOS email first
       * became trusted. Linking/authenticating another provider later must not
       * rewrite that history.
       */
      if (user.emailVerified) return user;

      return this.update(
        id,
        {
          emailVerified: true,
          emailVerifiedAt: new Date().toISOString(),
          emailVerificationSource: source,
        },
        actor,
      );
    };
    return expectedEmail === undefined ? verify() : this.store.executeTransaction(verify);
  }

  /**
   * Create the optional bootstrap administrator.
   *
   * Bootstrap occurs only when:
   *
   * - the SysBOUser repository is empty;
   * - name is supplied;
   * - email is supplied;
   * - password is supplied.
   *
   * This mechanism is independent from the reset-data development seed.
   */
  async bootstrapAdmin(name?: string, email?: string, password?: string): Promise<void> {
    if (this.repository.values().length > 0 || !name || !email || !password) {
      return;
    }

    await this.createUser(
      {
        name,
        email,
        password,

        emailVerified: true,
        emailVerificationSource: 'internal',

        role: SysBOUserRole.Admin,

        description: 'Bootstrap administrator created from environment configuration.',
      },
      SYSTEM_AUDIT_ACTOR,
    );
  }

  /**
   * Validate and securely hash a local password.
   *
   * Password policy is centralized in the shared package so the same
   * rules can be reused by the API and UI.
   */
  private async hashPassword(password: string): Promise<string> {
    const failures = validatePassword(password);

    if (failures.length > 0) {
      throw new ValidationAppError(failures.join(' '));
    }

    return argon2.hash(
      password,

      {
        type: argon2.argon2id,
      },
    );
  }
}
