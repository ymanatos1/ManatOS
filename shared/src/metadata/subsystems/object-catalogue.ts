import { AVAILABILITY_OBJECTS, AVAILABILITY_SUBSYSTEM } from './manatos/availability.js';
import { AUTH_OBJECTS } from './manatos/auth-objects.js';
import { CONFIGURATION_OBJECTS } from './manatos/configuration-objects.js';
import { CONTACTS_OBJECTS } from './manatos/contacts-objects.js';
import { LICENSING_OBJECTS } from './manatos/licensing-objects.js';
import { PRINCIPALS_OBJECTS } from './manatos/principals-objects.js';
import { APPLICATIONS_OBJECTS } from './platforms/protocrm/applications-objects.js';
import { SURVEILLANCE_OBJECTS } from './platforms/panoptes/surveillance-objects.js';
import type { SysBOUIMetadata } from '../ui/types.js';
import { AUTH_SUBSYSTEM } from './manatos/auth.js';
import { CONTACTS_SUBSYSTEM } from './manatos/contacts.js';
import { PRINCIPALS_SUBSYSTEM } from './manatos/principals.js';
import { LICENSING_SUBSYSTEM } from './manatos/licensing.js';
import { CONFIGURATION_SUBSYSTEM } from './manatos/configuration.js';
import { SYSTEMIC_OBJECTS, SYSTEMIC_SUBSYSTEM } from './manatos/systemic.js';
import { PROTOCRM_APPLICATIONS_SUBSYSTEM } from './platforms/protocrm/applications.js';
import { PANOPTES_SURVEILLANCE_SUBSYSTEM } from './platforms/panoptes/surveillance.js';

/** Subsystem ownership and its objects are registered together, once. */
export const allManatOSSubsystemDeclarations = [
  { subsystem: AUTH_SUBSYSTEM, objects: AUTH_OBJECTS },
  { subsystem: CONTACTS_SUBSYSTEM, objects: CONTACTS_OBJECTS },
  { subsystem: AVAILABILITY_SUBSYSTEM, objects: AVAILABILITY_OBJECTS },
  { subsystem: PRINCIPALS_SUBSYSTEM, objects: PRINCIPALS_OBJECTS },
  { subsystem: LICENSING_SUBSYSTEM, objects: LICENSING_OBJECTS },
  { subsystem: CONFIGURATION_SUBSYSTEM, objects: CONFIGURATION_OBJECTS },
  { subsystem: SYSTEMIC_SUBSYSTEM, objects: SYSTEMIC_OBJECTS },
  { subsystem: PROTOCRM_APPLICATIONS_SUBSYSTEM, objects: APPLICATIONS_OBJECTS },
  { subsystem: PANOPTES_SURVEILLANCE_SUBSYSTEM, objects: SURVEILLANCE_OBJECTS },
] as const;

type Contribution = (typeof allManatOSSubsystemDeclarations)[number]['objects'][number];
export type ManatOSObjectKind = Contribution['kind'];
export type CanonicalObjectMetadata = Contribution['metadata'];
export type CanonicalEntityMetadata = Extract<Contribution, { kind: 'entity' }>['metadata'];

export interface ManatOSObjectDeclaration {
  readonly key: string;
  readonly name: string;
  readonly subsystem: string;
  readonly kind: ManatOSObjectKind;
  readonly metadata: CanonicalObjectMetadata;
  readonly uiMetadata?: SysBOUIMetadata;
  readonly apiResource?: 'dedicated';
}

export interface ManatOSEntityDeclaration extends ManatOSObjectDeclaration {
  readonly kind: 'entity';
  readonly metadata: CanonicalEntityMetadata;
}

export function createCanonicalObjectDeclarations(
  groups: readonly {
    readonly subsystem: { readonly key: string };
    readonly objects: readonly {
      readonly kind: ManatOSObjectKind;
      readonly metadata: CanonicalObjectMetadata;
      readonly uiMetadata?: SysBOUIMetadata;
      readonly apiResource?: 'dedicated';
    }[];
  }[],
): Readonly<Record<string, ManatOSObjectDeclaration>> {
  const seenNames = new Map<string, string>();
  const result: Record<string, ManatOSObjectDeclaration> = Object.create(null);
  for (const group of groups) {
    for (const contribution of group.objects) {
      const metadata = contribution.metadata;
      if (contribution.kind !== 'entity' && contribution.kind !== 'value-object') {
        throw new Error(`Unknown canonical object kind: ${String(contribution.kind)}`);
      }
      if (metadata.subsystem !== group.subsystem.key) {
        throw new Error(
          `Entity ${metadata.key} is declared by ${group.subsystem.key} but owned by ${metadata.subsystem}`,
        );
      }
      if (!metadata.key || !/^[a-z][a-z0-9-]*$/.test(metadata.key)) {
        throw new Error(`Invalid canonical Entity key: ${metadata.key}`);
      }
      if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(metadata.name)) {
        throw new Error(`Invalid canonical Entity symbolic name: ${metadata.name}`);
      }
      if (Object.hasOwn(result, metadata.key)) {
        throw new Error(`Duplicate canonical Entity declaration: ${metadata.key}`);
      }
      const previous = seenNames.get(metadata.name);
      if (previous) {
        throw new Error(
          `Duplicate symbolic Entity name: ${metadata.name} (${previous}, ${metadata.key})`,
        );
      }
      seenNames.set(metadata.name, metadata.key);
      const uiMetadata = contribution.uiMetadata;
      if (uiMetadata && uiMetadata.key !== metadata.key) {
        throw new Error(`UI metadata key mismatch for ${metadata.key}: ${uiMetadata.key}`);
      }
      result[metadata.key] = Object.freeze({
        key: metadata.key,
        name: metadata.name,
        subsystem: metadata.subsystem,
        kind: contribution.kind,
        metadata,
        ...(uiMetadata ? { uiMetadata } : {}),
        ...(contribution.apiResource ? { apiResource: contribution.apiResource } : {}),
      });
    }
  }
  return Object.freeze(result);
}

export const allManatOSObjectDeclarations = createCanonicalObjectDeclarations(
  allManatOSSubsystemDeclarations,
);

/** Only objects with persistent Fields own a datastore collection. */
export const allManatOSStoredObjectDeclarations = Object.freeze(
  Object.fromEntries(
    Object.entries(allManatOSObjectDeclarations).filter(([, { metadata }]) =>
      Object.values(metadata.fieldDefinition).some(
        (field) =>
          field.persistent !== false &&
          (!field.calculation || field.calculation.persisted === true),
      ),
    ),
  ),
);

/** First-class SysBO Entities; value objects never become generic CRUD endpoints. */
export const allManatOSEntityDeclarations = Object.freeze(
  Object.fromEntries(
    Object.entries(allManatOSObjectDeclarations).filter(([, entry]) => entry.kind === 'entity'),
  ),
) as Readonly<Record<string, ManatOSEntityDeclaration>>;
