import { allManatOSStoredObjectDeclarations } from '@manatos/shared/modern';

import type {
  SysBOApplication,
  SysBOAvailability,
  SysBOAvailabilityException,
  SysBOGuard,
  SysBOProject,
  SysBOPost,
  SysBOConfiguration,
  SysBOExternalIdentity,
  SysBOExtAuthProvider,
  SysBOLicense,
  SysEmailAddress,
  SysPrincipalEmailAddress,
  SysTelephoneNumber,
  SysPrincipalTelephoneNumber,
  SysAddress,
  SysPrincipalAddress,
  SysBOPrincipal,
  SysBOUser,
  SysBOUserInvitation,
} from '@manatos/shared/modern';

/**
 * Runtime representation of the complete in-memory database.
 *
 * Every business-object collection is keyed by the entity GUID.
 */
/** Durable receipt for a transactional Save or bookmark transfer. No request values are stored. */
export interface CommittedRecordSavingReceipt {
  readonly fingerprint: string;
  readonly recordId: string;
  readonly scope?: string;
  readonly revision?: string;
  readonly collectionKeys?: readonly string[];
  readonly ownedKeys?: readonly string[];
  readonly notice?: string;
  readonly cancelled?: false;
}

/** A resolved, uncommitted identity cannot subsequently perform a late write. */
export type RecordSavingReceipt =
  | CommittedRecordSavingReceipt
  | Readonly<{
      scope: string;
      cancelled: true;
    }>;

export interface DatabaseState {
  /** Other ordinary Entity collections use their canonical metadata.name as keys. */
  [collection: string]: unknown;
  /** Optional 1:0..1 field extensions keyed by physical collection name. */
  extensions: Record<string, Map<string, Record<string, unknown>>>;
  recordSavingReceipts: Map<string, RecordSavingReceipt>;
  sysUsers: Map<string, SysBOUser>;

  sysPrincipals: Map<string, SysBOPrincipal>;

  sysEmailAddresses: Map<string, SysEmailAddress>;
  sysPrincipalEmailAddresses: Map<string, SysPrincipalEmailAddress>;
  sysTelephoneNumbers: Map<string, SysTelephoneNumber>;
  sysPrincipalTelephoneNumbers: Map<string, SysPrincipalTelephoneNumber>;
  sysAddresses: Map<string, SysAddress>;
  sysPrincipalAddresses: Map<string, SysPrincipalAddress>;

  sysAvailabilities: Map<string, SysBOAvailability>;
  sysAvailabilityExceptions: Map<string, SysBOAvailabilityException>;

  sysApplications: Map<string, SysBOApplication>;
  sysGuards: Map<string, SysBOGuard>;
  sysProjects: Map<string, SysBOProject>;
  sysPosts: Map<string, SysBOPost>;

  sysConfigurations: Map<string, SysBOConfiguration>;

  sysLicenses: Map<string, SysBOLicense>;

  sysExtAuthProviders: Map<string, SysBOExtAuthProvider>;

  sysExternalIdentities: Map<string, SysBOExternalIdentity>;

  sysUserInvitations: Map<string, SysBOUserInvitation>;
}

/**
 * JSON-serializable representation of an entity whose ID is stored
 * exclusively as the containing JSON object's property name.
 *
 * The runtime entity ID is reconstructed from that property name
 * when the JSON database is loaded.
 */
/** Typed entity shape; date strings use their full storage encoding only on disk,
 * while runtime records use the metadata-declared Field format. */
export type PersistedEntity<T extends { id: string }> = Omit<T, 'id'>;

/**
 * JSON-serializable representation of DatabaseState.
 *
 * Runtime Maps are persisted as JSON objects keyed by entity GUID.
 *
 * The GUID exists only once in the JSON representation:
 *
 * {
 *   "entity-guid": {
 *     ...entity fields except id
 *   }
 * }
 *
 * On load, the JSON property name is restored as entity.id.
 */
export interface PersistedDatabaseState {
  /** Additional ordinary Entity collections retain the existing top-level JSON shape. */
  [collection: string]: unknown;
  /** Optional physical extension collections, absent in existing databases. */
  extensions?: Record<string, Record<string, Record<string, unknown>>>;
  recordSavingReceipts?: Record<string, RecordSavingReceipt>;
  sysUsers: Record<string, PersistedEntity<SysBOUser>>;

  sysPrincipals: Record<string, PersistedEntity<SysBOPrincipal>>;

  sysEmailAddresses: Record<string, PersistedEntity<SysEmailAddress>>;
  sysPrincipalEmailAddresses: Record<string, PersistedEntity<SysPrincipalEmailAddress>>;
  sysTelephoneNumbers: Record<string, PersistedEntity<SysTelephoneNumber>>;
  sysPrincipalTelephoneNumbers: Record<string, PersistedEntity<SysPrincipalTelephoneNumber>>;
  sysAddresses: Record<string, PersistedEntity<SysAddress>>;
  sysPrincipalAddresses: Record<string, PersistedEntity<SysPrincipalAddress>>;

  sysAvailabilities: Record<string, PersistedEntity<SysBOAvailability>>;
  sysAvailabilityExceptions: Record<string, PersistedEntity<SysBOAvailabilityException>>;

  sysApplications: Record<string, PersistedEntity<SysBOApplication>>;
  sysGuards: Record<string, PersistedEntity<SysBOGuard>>;
  sysProjects: Record<string, PersistedEntity<SysBOProject>>;
  sysPosts: Record<string, PersistedEntity<SysBOPost>>;

  sysConfigurations: Record<string, PersistedEntity<SysBOConfiguration>>;

  sysLicenses: Record<string, PersistedEntity<SysBOLicense>>;

  sysExtAuthProviders: Record<string, PersistedEntity<SysBOExtAuthProvider>>;

  sysExternalIdentities: Record<string, PersistedEntity<SysBOExternalIdentity>>;

  sysUserInvitations: Record<string, PersistedEntity<SysBOUserInvitation>>;
}

/**
 * Create a new completely empty in-memory database.
 */
export const emptyDatabaseState = (): DatabaseState => {
  const state: Record<string, unknown> = Object.create(null);
  state.extensions = Object.create(null);
  state.recordSavingReceipts = new Map();
  for (const { name } of Object.values(allManatOSStoredObjectDeclarations)) {
    if (Object.hasOwn(state, name)) throw new Error(`Duplicate datastore collection: ${name}`);
    state[name] = new Map();
  }
  return state as DatabaseState;
};
