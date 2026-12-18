import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

import {
  AuthenticationError,
  parsePublicUiEmailUrl,
  ValidationAppError,
  validatePassword,
  type PasswordRecoveryInspection,
  type SysBOUser,
} from '@manatos/shared/modern';

import { internalAuditActor } from '../audit/audit-service.js';
import type { IEmailService } from '../email/email-service.js';
import type { SysBOUserService } from '../services/sysbo/user-service.js';

/** API-authoritative, single-instance recovery state. UI hosts never create tokens. */
export const PASSWORD_RECOVERY_TTL_MS = 30 * 60 * 1000;

/** A deployment configuration error, not a mailbox or account-specific failure. */
export class InvalidPublicUiEmailOriginError extends Error {
  constructor() {
    super('Invalid trusted UI recovery origin.');
    this.name = 'InvalidPublicUiEmailOriginError';
  }
}
const MAX_OUTSTANDING = 2000;
const MAX_TOKEN_LENGTH = 200;

interface RecoveryTicket {
  userId: string;
  email: string;
  passwordHash: SysBOUser['passwordHash'];
  signInUrl: string;
  digest: Buffer;
  expiresAt: number;
  reserved?: boolean;
}

interface PendingRecoveryIssues {
  next: number;
  published: number;
  active: number;
}

export class PasswordRecoveryService {
  private readonly tickets = new Map<string, RecoveryTicket>();
  private readonly issuing = new Map<string, PendingRecoveryIssues>();
  private readonly completing = new Set<string>();

  constructor(
    private readonly users: SysBOUserService,
    private readonly email: IEmailService,
    private readonly now: () => number = Date.now,
  ) {}

  private cleanup(): void {
    for (const [id, ticket] of this.tickets) {
      if (ticket.expiresAt <= this.now()) this.tickets.delete(id);
    }
    while (this.tickets.size > MAX_OUTSTANDING) {
      const first = this.tickets.keys().next().value;
      if (!first) break;
      this.tickets.delete(first);
    }
  }

  private lookup(token: string): { id: string; ticket: RecoveryTicket } | null {
    if (!token || token.length > MAX_TOKEN_LENGTH) return null;
    const [id, secret, extra] = token.split('.');
    if (!id || !secret || extra !== undefined || secret.length !== 43) return null;
    const ticket = this.tickets.get(id);
    if (!ticket || ticket.reserved || ticket.expiresAt <= this.now()) return null;
    const digest = createHash('sha256').update(secret).digest();
    if (!timingSafeEqual(digest, ticket.digest)) return null;
    return { id, ticket };
  }

  /** Only accepts an origin from a trusted, API-key-authenticated UI host. */
  private trustedOrigin(uiOrigin: string): URL {
    const origin = parsePublicUiEmailUrl(uiOrigin, true);
    if (!origin) throw new InvalidPublicUiEmailOriginError();
    return origin;
  }

  async request(identity: string, uiOrigin: string): Promise<void> {
    this.cleanup();
    const origin = this.trustedOrigin(uiOrigin);
    const value = identity.trim();
    if (!value || value.length > 320) return;
    const user = await this.users.lookupByIdentity(value);
    if (!user || !user.enabled || !user.email) return;
    await this.issue(user, origin);
  }

  /** Called only for a newly committed, administrator-created account. */
  async invite(userId: string, uiOrigin: string): Promise<void> {
    this.cleanup();
    const user = this.users.getCommittedUser(userId, false);
    if (!user?.enabled || !user.email || user.passwordHash) return;
    await this.issue(user, this.trustedOrigin(uiOrigin), true);
  }

  private async issue(user: SysBOUser, origin: URL, invitation = false): Promise<void> {
    const { email, passwordHash } = user;
    const id = randomUUID();
    const secret = randomBytes(32).toString('base64url');
    const url = new URL('/auth/password/reset', origin);
    url.searchParams.set('token', `${id}.${secret}`);
    let pending = this.issuing.get(user.id);
    if (!pending) {
      pending = { next: 0, published: 0, active: 0 };
      this.issuing.set(user.id, pending);
    }
    const order = ++pending.next;
    pending.active++;
    try {
      // Failed delivery cannot revoke a previously usable credential. An older
      // delivery finishing late cannot replace a newer successful delivery.
      if (invitation) await this.email.sendPasswordResetEmail(user, url.toString(), true);
      else await this.email.sendPasswordResetEmail(user, url.toString());
      const current = this.users.getCommittedUser(user.id, false);
      if (
        !current?.enabled ||
        current.email !== email ||
        current.passwordHash !== passwordHash ||
        this.issuing.get(user.id) !== pending ||
        order < pending.published
      )
        return;
      pending.published = order;
      for (const [existingId, ticket] of this.tickets) {
        if (ticket.userId === user.id) this.tickets.delete(existingId);
      }
      this.tickets.set(id, {
        userId: user.id,
        email,
        passwordHash,
        signInUrl: origin.toString(),
        digest: createHash('sha256').update(secret).digest(),
        expiresAt: this.now() + PASSWORD_RECOVERY_TTL_MS,
      });
      this.cleanup();
    } finally {
      if (--pending.active === 0 && this.issuing.get(user.id) === pending)
        this.issuing.delete(user.id);
    }
  }

  private resolve(token: string) {
    const match = this.lookup(token);
    if (!match) return null;
    const user = this.users.getCommittedUser(match.ticket.userId, false);
    // The original address and credential revision must still match committed state.
    if (
      !user?.enabled ||
      user.email !== match.ticket.email ||
      user.passwordHash !== match.ticket.passwordHash
    )
      return null;
    return { ...match, user };
  }

  async inspect(token: string): Promise<PasswordRecoveryInspection> {
    this.cleanup();
    const match = this.resolve(token);
    if (!match) return { valid: false };
    const { user } = match;
    return {
      valid: true,
      identity: {
        accountName: [user.firstName, user.lastName].filter(Boolean).join(' ').trim() || user.name,
        username: user.name,
        email: user.email,
      },
    };
  }

  async complete(token: string, password: string): Promise<boolean> {
    const match = this.resolve(token);
    if (!match || this.completing.has(match.ticket.userId)) return false;
    const failures = validatePassword(password);
    if (failures.length) throw new ValidationAppError(failures.join(' '));
    // Reserve synchronously before the transactional password/verification write.
    // Inspection and concurrent completion cannot reuse the reserved credential.
    match.ticket.reserved = true;
    this.completing.add(match.ticket.userId);
    let user: SysBOUser;
    try {
      user = await this.users.setPassword(match.ticket.userId, password, internalAuditActor(), {
        passwordHash: match.ticket.passwordHash,
        recoveryEmail: match.ticket.email,
      });
    } catch (error) {
      if (error instanceof AuthenticationError) {
        this.tickets.delete(match.id);
        return false;
      }
      // A rolled-back write may be retried, but never resurrect a superseded ticket.
      if (this.tickets.get(match.id) === match.ticket) {
        if (match.ticket.expiresAt <= this.now()) this.tickets.delete(match.id);
        else match.ticket.reserved = false;
      }
      throw error;
    } finally {
      this.completing.delete(match.ticket.userId);
    }
    // Retire the superseded revision. In-flight deliveries recheck committed
    // credentials before publication; a request for a newer revision survives.
    for (const [id, ticket] of this.tickets) {
      if (
        ticket.userId === match.ticket.userId &&
        ticket.passwordHash === match.ticket.passwordHash
      )
        this.tickets.delete(id);
    }
    // Email notification must not turn an already committed password change into a failure.
    try {
      await this.email.sendPasswordChangedEmail(user, match.ticket.signInUrl);
    } catch {
      /* best effort */
    }
    return true;
  }
}
