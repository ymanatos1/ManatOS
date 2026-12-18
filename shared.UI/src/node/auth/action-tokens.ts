import { credentialId, makeCredential, matchesCredential } from './credential.js';

type Purpose = 'verify-email' | 'reset-password';

type TokenRecord = {
  userId: string;
  purpose: Purpose;
  hash: Buffer;
  expiresAt: number;
  used: boolean;
  reserved?: boolean;
  invalidated: boolean;
  verifiedBy?: string;
  email?: string;
};

export type AuthTokenResult =
  | { status: 'valid'; userId: string; email?: string }
  | { status: 'already-verified'; userId: string; source: string }
  | { status: 'invalid' };

/** Single-process, hashed, expiring, one-use email and recovery credentials. */
export class AuthActionTokens {
  private readonly records = new Map<string, TokenRecord>();

  constructor(private readonly now: () => number = Date.now) {}

  issue(userId: string, purpose: Purpose, email?: string): string {
    if (!userId.trim()) throw new Error('A user ID is required.');

    this.prune();

    if (purpose === 'reset-password') this.invalidate(userId, purpose);

    const { id, value, digest } = makeCredential();

    this.records.set(id, {
      userId,
      purpose,
      hash: digest,
      expiresAt: this.now() + (purpose === 'verify-email' ? 24 * 60 : 30) * 60_000,
      used: false,
      invalidated: false,
      ...(email === undefined ? {} : { email }),
    });

    return value;
  }

  inspect(value: string, purpose: Purpose): AuthTokenResult {
    const id = credentialId(value);
    const record = id ? this.records.get(id) : undefined;

    if (!record || record.purpose !== purpose || !matchesCredential(record.hash, value)) {
      return { status: 'invalid' };
    }

    if (record.used || record.reserved || record.expiresAt <= this.now()) {
      return { status: 'invalid' };
    }

    if (record.invalidated) {
      return purpose === 'verify-email' && record.verifiedBy
        ? { status: 'already-verified', userId: record.userId, source: record.verifiedBy }
        : { status: 'invalid' };
    }

    return {
      status: 'valid',
      userId: record.userId,
      ...(record.email === undefined ? {} : { email: record.email }),
    };
  }

  /** Exclude competing redemption while the authoritative operation is pending. */
  reserve(
    value: string,
    purpose: Purpose,
  ):
    | Exclude<AuthTokenResult, { status: 'valid' }>
    | (Extract<AuthTokenResult, { status: 'valid' }> & { finish(committed: boolean): void }) {
    const result = this.inspect(value, purpose);
    if (result.status !== 'valid') return result;
    const id = credentialId(value);
    const record = id ? this.records.get(id) : undefined;
    if (!record) return { status: 'invalid' };
    record.reserved = true;
    let finished = false;
    return {
      ...result,
      finish: (committed) => {
        if (finished) return;
        finished = true;
        record.reserved = false;
        if (committed) record.used = true;
      },
    };
  }

  consume(value: string, purpose: Purpose): AuthTokenResult {
    const result = this.reserve(value, purpose);
    if (result.status !== 'valid') return result;
    const { finish, ...identity } = result;
    finish(true);
    return identity;
  }

  invalidate(userId: string, purpose: Purpose, verifiedBy?: string): void {
    for (const record of this.records.values()) {
      if (record.userId !== userId || record.purpose !== purpose || record.used) continue;

      record.invalidated = true;

      if (purpose === 'verify-email' && verifiedBy) {
        record.verifiedBy = verifiedBy;
      }
    }
  }

  prune(): void {
    const now = this.now();

    for (const [id, record] of this.records) {
      if (record.expiresAt <= now || record.used) {
        this.records.delete(id);
      }
    }
  }
}
