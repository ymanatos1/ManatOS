import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';

import { dirname, join, resolve } from 'node:path';

import {
  PROTOCRM_PLATFORM_ID,
  allManatOSStoredObjectDeclarations,
  allManatOSSubsystemMetadata,
  convertMetadataStorageFields,
  StorageAppError,
  type SysBOExtAuthProvider,
  type SysBOLicense,
} from '@manatos/shared/modern';
import { operationContext } from '@manatos/shared/node';

import { emptyDatabaseState, type DatabaseState, type PersistedDatabaseState } from './types.js';

/**
 * JSON persistence used only by the in-memory storage adapter.
 */
export class JsonFilePersistence {
  private readonly filePath: string;

  private readonly binaryRootPath: string;

  private readonly recoveryMarkerPath: string;

  /** The old collection stays offline until the operator approves its reset. */
  private legacySharedFavoredLists: unknown;

  constructor(filePath: string, binaryRoot?: string) {
    this.filePath = resolve(process.cwd(), filePath);
    this.recoveryMarkerPath = `${this.filePath}.recovery-pending`;
    this.binaryRootPath = binaryRoot
      ? resolve(process.cwd(), binaryRoot)
      : join(dirname(this.filePath), 'images');
  }

  /** Refuse startup when an interrupted or unrecovered write may be on disk.
   * This marker is deliberately persistent; recovery must be performed by an operator.
   * The JSON adapter cannot safely replay cross-process compensation on startup. */
  async assertRecoveryClear(): Promise<void> {
    try {
      await readFile(this.recoveryMarkerPath, 'utf8');
    } catch (error) {
      if (isNodeError(error) && error.code === 'ENOENT') return;
      throw error;
    }
    throw new StorageAppError(
      `Datastore recovery required: '${this.recoveryMarkerPath}' exists. ` +
        'Review and restore the JSON and picture files before restarting the API.',
    );
  }

  /** Arm a durable fail-closed marker before a write or explicit transaction starts. */
  async markRecoveryPending(reason: string): Promise<void> {
    await mkdir(dirname(this.recoveryMarkerPath), { recursive: true });
    await writeFile(this.recoveryMarkerPath, `${new Date().toISOString()} ${reason}\n`, {
      encoding: 'utf8',
      flag: 'wx',
      flush: true,
    });
  }

  /** Only call once all coordinated writes/compensation completed successfully. */
  async clearRecoveryPending(): Promise<void> {
    await rm(this.recoveryMarkerPath);
  }

  /** Binary assets belonging to the JSON-backed adapter use the configured filesystem root. */
  pictureRootDirectory(): string {
    return this.binaryRootPath;
  }

  /**
   * Load the persisted database from disk.
   *
   * If the file does not exist yet, return a completely empty
   * database state rather than treating that as an error.
   */
  async load(): Promise<DatabaseState> {
    return operationContext.run('Load datastore snapshot', async (scope) => {
      scope.comment('filePath', this.filePath);

      try {
        const serialized = await operationContext.run('Read datastore file', async () =>
          readFile(this.filePath, 'utf8'),
        );
        const raw = JSON.parse(serialized) as PersistedDatabaseState;
        this.legacySharedFavoredLists = raw.sysSharedFavoredLists;
        const identityMigrationChanged = migrateLegacyUserPrincipalIdentity(raw);
        const principalRootMigrationChanged = migrateLegacyPrincipalRootField(raw);
        convertStorageSnapshotFields(raw, 'from-storage');

        const state = emptyDatabaseState();
        const receipts = raw.recordSavingReceipts;
        if (receipts !== undefined) {
          if (!receipts || typeof receipts !== 'object' || Array.isArray(receipts))
            throw new Error('Malformed Record Saving receipts.');
          for (const [id, receipt] of Object.entries(receipts)) {
            if (receipt?.cancelled === true) {
              if (
                typeof receipt.scope !== 'string' ||
                !/^[0-9a-f]{64}$/.test(receipt.scope) ||
                Object.keys(receipt).length !== 2
              )
                throw new Error('Malformed cancelled Record Saving receipt.');
              state.recordSavingReceipts.set(id, receipt);
              continue;
            }
            if (
              !receipt ||
              typeof receipt.recordId !== 'string' ||
              typeof receipt.fingerprint !== 'string' ||
              !/^[0-9a-f]{64}$/.test(receipt.fingerprint) ||
              (receipt.scope !== undefined &&
                (typeof receipt.scope !== 'string' || !/^[0-9a-f]{64}$/.test(receipt.scope))) ||
              (receipt.revision !== undefined &&
                (typeof receipt.revision !== 'string' || !receipt.revision)) ||
              (receipt.notice !== undefined && typeof receipt.notice !== 'string') ||
              (receipt.collectionKeys !== undefined &&
                (!Array.isArray(receipt.collectionKeys) ||
                  !receipt.collectionKeys.every((key) => typeof key === 'string'))) ||
              (receipt.ownedKeys !== undefined &&
                (!Array.isArray(receipt.ownedKeys) ||
                  !receipt.ownedKeys.every((key) => typeof key === 'string' && key.trim()) ||
                  new Set(receipt.ownedKeys).size !== receipt.ownedKeys.length))
            )
              throw new Error('Malformed Record Saving receipt.');
            state.recordSavingReceipts.set(id, receipt);
          }
        }
        state.extensions = Object.fromEntries(
          Object.entries(raw.extensions ?? {}).map(([collection, records]) => {
            if (!records || typeof records !== 'object' || Array.isArray(records))
              throw new Error(`Malformed extension collection '${collection}'.`);
            for (const [id, value] of Object.entries(records)) {
              if (!value || typeof value !== 'object' || Array.isArray(value))
                throw new Error(`Malformed extension record '${collection}.${id}'.`);
            }
            return [collection, fromPersistedRecords(records)];
          }),
        );
        for (const { name } of Object.values(allManatOSStoredObjectDeclarations)) {
          const records = raw[name];
          if (records != null && (typeof records !== 'object' || Array.isArray(records)))
            throw new Error(`Malformed datastore collection '${name}'.`);
          state[name] = fromPersistedRecords(records as Record<string, { id: string }> | undefined);
        }
        const legacyLicenseMigrationChanged = normalizeLegacyLicenses(state.sysLicenses);
        state.sysExtAuthProviders = normalizeLegacyExternalAuthProviders(state.sysExtAuthProviders);

        // 18B is a persisted-schema migration, not merely a runtime normalization.
        // Once a legacy User.principalId has been moved to Principal.userId, make
        // the canonical shape durable immediately during startup.
        if (
          identityMigrationChanged ||
          principalRootMigrationChanged ||
          legacyLicenseMigrationChanged
        ) {
          await this.save(state);
        }

        return state;
      } catch (error) {
        /*
         * A missing database file simply means that this is the first
         * execution of the in-memory store.
         */
        if (isNodeError(error) && error.code === 'ENOENT') {
          this.legacySharedFavoredLists = undefined;
          return emptyDatabaseState();
        }

        throw new StorageAppError(`Failed to load '${this.filePath}'.`, error);
      }
    });
  }

  /**
   * Persist the complete current in-memory state.
   *
   * Data is first written to a temporary file and then renamed over
   * the actual database file. This reduces the chance of leaving a
   * partially written JSON database behind.
   */
  async save(state: DatabaseState): Promise<void> {
    await operationContext.run('Persist datastore snapshot', async (scope) => {
      scope.comment('filePath', this.filePath);

      const persisted = Object.fromEntries(
        Object.values(allManatOSStoredObjectDeclarations).map(({ name }) => [
          name,
          toPersistedRecords(state[name] as Map<string, { id: string }>),
        ]),
      ) as PersistedDatabaseState;
      if (this.legacySharedFavoredLists !== undefined)
        persisted.sysSharedFavoredLists = this.legacySharedFavoredLists;
      if (Object.keys(state.extensions).length) {
        persisted.extensions = Object.fromEntries(
          Object.entries(state.extensions).map(([collection, records]) => [
            collection,
            toPersistedRecords(records as Map<string, { id: string }>),
          ]),
        );
      }

      if (state.recordSavingReceipts.size)
        persisted.recordSavingReceipts = Object.fromEntries(state.recordSavingReceipts);

      convertStorageSnapshotFields(persisted, 'to-storage');

      const temporaryFilePath = `${this.filePath}.tmp`;

      try {
        await mkdir(dirname(this.filePath), {
          recursive: true,
        });

        await operationContext.run('Write temporary datastore file', async () =>
          writeFile(temporaryFilePath, JSON.stringify(persisted, null, 2) + '\n', 'utf8'),
        );

        await operationContext.run('Replace datastore file', async () =>
          rename(temporaryFilePath, this.filePath),
        );
      } catch (error) {
        throw new StorageAppError(`Failed to persist '${this.filePath}'.`, error);
      }
    });
  }
}

/** Persisted JSON is not the API/CTX Field-value representation. */
function convertStorageSnapshotFields(
  snapshot: PersistedDatabaseState,
  direction: 'to-storage' | 'from-storage',
): void {
  for (const metadata of Object.values(allManatOSStoredObjectDeclarations)) {
    const collection = snapshot[metadata.name as keyof PersistedDatabaseState];
    if (!collection) continue;
    for (const record of Object.values(collection)) {
      convertMetadataStorageFields(metadata.metadata, record as Record<string, unknown>, direction);
    }
  }
  for (const subsystem of Object.values(allManatOSSubsystemMetadata)) {
    for (const extension of Object.values(subsystem.entityExtensions ?? {})) {
      if (!extension.storage) continue;
      for (const record of Object.values(snapshot.extensions?.[extension.storage.collection] ?? {}))
        convertMetadataStorageFields(extension, record, direction);
    }
  }
}

/** Migrate the persisted Principal hierarchy cache from rootPrincipalId to rootId. */
function migrateLegacyPrincipalRootField(raw: PersistedDatabaseState): boolean {
  let changed = false;
  for (const persistedPrincipal of Object.values(raw.sysPrincipals ?? {})) {
    const principal = persistedPrincipal as typeof persistedPrincipal & {
      rootId?: string | null;
      rootPrincipalId?: string | null;
    };
    if (Object.prototype.hasOwnProperty.call(principal, 'rootPrincipalId')) {
      if (!Object.prototype.hasOwnProperty.call(principal, 'rootId')) {
        principal.rootId = principal.rootPrincipalId ?? null;
      }
      delete principal.rootPrincipalId;
      changed = true;
    }
  }
  return changed;
}

/**
 * Migrate snapshots written while SysUser.principalId owned the optional 1:1
 * website-account identity relationship. Principal.userId is now the sole
 * persisted endpoint; never retain both directions in memory or on the next save.
 */
function migrateLegacyUserPrincipalIdentity(raw: PersistedDatabaseState): boolean {
  const users = raw.sysUsers ?? {};
  const principals = raw.sysPrincipals ?? {};
  const claimedUsers = new Map<string, string>();

  // Validate any already-migrated Principal.userId endpoints first. This makes
  // repeated loads idempotent while refusing a partially corrupt relationship.
  for (const [principalId, persistedPrincipal] of Object.entries(principals)) {
    const principal = persistedPrincipal as typeof persistedPrincipal & { userId?: string | null };
    if (!principal.userId) continue;
    if (principal.principalType !== 'Person') {
      throw new StorageAppError(
        `Identity migration conflict: non-Person Principal '${principalId}' is linked to User '${principal.userId}'.`,
      );
    }
    if (!users[principal.userId]) {
      throw new StorageAppError(
        `Identity migration conflict: Principal '${principalId}' references missing User '${principal.userId}'.`,
      );
    }
    const previousPrincipalId = claimedUsers.get(principal.userId);
    if (previousPrincipalId && previousPrincipalId !== principalId) {
      throw new StorageAppError(
        `Identity migration conflict: User '${principal.userId}' is linked to both Principals '${previousPrincipalId}' and '${principalId}'.`,
      );
    }
    claimedUsers.set(principal.userId, principalId);
  }

  // Validate every legacy User.principalId before mutating the snapshot. A bad
  // legacy link must never disappear merely because the new owner is Principal.
  const legacyLinks: Array<{ userId: string; principalId: string }> = [];
  for (const [userId, persistedUser] of Object.entries(users)) {
    const legacyUser = persistedUser as typeof persistedUser & { principalId?: string | null };
    if (!legacyUser.principalId) continue;
    const principalId = legacyUser.principalId;
    const persistedPrincipal = principals[principalId];
    if (!persistedPrincipal) {
      throw new StorageAppError(
        `Legacy identity migration conflict: User '${userId}' references missing Principal '${principalId}'.`,
      );
    }
    if (persistedPrincipal.principalType !== 'Person') {
      throw new StorageAppError(
        `Legacy identity migration conflict: User '${userId}' references non-Person Principal '${principalId}'.`,
      );
    }
    const principal = persistedPrincipal as typeof persistedPrincipal & { userId?: string | null };
    if (principal.userId && principal.userId !== userId) {
      throw new StorageAppError(
        `Legacy identity migration conflict: Principal '${principalId}' is linked to both Users '${principal.userId}' and '${userId}'.`,
      );
    }
    const previousPrincipalId = claimedUsers.get(userId);
    if (previousPrincipalId && previousPrincipalId !== principalId) {
      throw new StorageAppError(
        `Legacy identity migration conflict: User '${userId}' is linked to both Principals '${previousPrincipalId}' and '${principalId}'.`,
      );
    }
    claimedUsers.set(userId, principalId);
    legacyLinks.push({ userId, principalId });
  }

  for (const { userId, principalId } of legacyLinks) {
    const principal = principals[principalId] as (typeof principals)[string] & {
      userId?: string | null;
    };
    principal.userId = userId;
  }
  let changed = legacyLinks.length > 0;
  for (const persistedUser of Object.values(users)) {
    const legacyUser = persistedUser as typeof persistedUser & { principalId?: string | null };
    if (Object.prototype.hasOwnProperty.call(legacyUser, 'principalId')) {
      delete legacyUser.principalId;
      changed = true;
    }
  }

  return changed;
}

/**
 * Reconstruct runtime entities from their persisted JSON representation.
 *
 * The JSON object's property name is the single persisted source of truth
 * for the entity ID.
 */
function fromPersistedRecords<T extends { id: string }>(
  records: Record<string, Omit<T, 'id'>> | undefined,
): Map<string, T> {
  return new Map(
    Object.entries(records ?? {}).map(([id, record]) => [
      id,
      {
        ...record,
        id,
      } as T,
    ]),
  );
}

/**
 * Convert runtime entities into their JSON representation.
 *
 * entity.id becomes the JSON object's property name and is deliberately
 * omitted from the persisted value, avoiding duplicate ID storage.
 */
function toPersistedRecords<T extends { id: string }>(
  records: Map<string, T>,
): Record<string, Omit<T, 'id'>> {
  return Object.fromEntries(
    [...records.values()].map((record) => {
      const { id, ...persistedRecord } = record;

      return [id, persistedRecord];
    }),
  ) as Record<string, Omit<T, 'id'>>;
}

/**
 * Type guard for Node.js filesystem errors.
 */
function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error;
}

/**
 * Backward-compatible normalization for databases written before platform ownership was introduced or while protoCRM still used
 * the legacy 'mcrm' platform id. Those records necessarily refer to protoCRM, so
 * the migration is deterministic and does not require a
 * destructive database rebuild.
 */
function normalizeLegacyLicenses(records: Map<string, SysBOLicense>): boolean {
  let changed = false;
  for (const [id, license] of records) {
    // Older snapshots used platformId for the licensed platform. In the new
    // canonical model platformId is the common immutable creation origin.
    const legacy = license as SysBOLicense & { platformId?: string | null };
    if (!license.licensedPlatformId) {
      const target = legacy.platformId;
      records.set(id, {
        ...license,
        licensedPlatformId: target && target !== 'mcrm' ? target : PROTOCRM_PLATFORM_ID,
        platformId: PROTOCRM_PLATFORM_ID,
      });
      changed = true;
    } else if (license.licensedPlatformId === 'mcrm') {
      records.set(id, { ...license, licensedPlatformId: PROTOCRM_PLATFORM_ID });
      changed = true;
    }
  }

  return changed;
}

/**
 * Backward-compatible normalization for provider records written before the
 * persisted credentialsVerified flag was introduced. The previous
 * credentialsVerifiedAt timestamp was already authoritative, so infer the new
 * flag once on load without requiring a destructive database migration.
 */
function normalizeLegacyExternalAuthProviders(
  records: Map<string, SysBOExtAuthProvider>,
): Map<string, SysBOExtAuthProvider> {
  for (const [id, provider] of records) {
    if (typeof provider.credentialsVerified !== 'boolean') {
      records.set(id, {
        ...provider,
        credentialsVerified: Boolean(
          provider.clientId?.trim() &&
          provider.clientSecretEncrypted &&
          provider.credentialsVerifiedAt,
        ),
      });
    }
  }

  return records;
}
