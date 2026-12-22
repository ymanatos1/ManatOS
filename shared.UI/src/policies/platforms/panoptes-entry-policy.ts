import {
  isPanoptesDelegatedIdentityEntity,
  panoptesIdentityFieldRestriction,
  panoptesReferenceProjectionField,
  SysBOUserRole,
} from '@manatos/shared/modern';
import type {
  EntryPolicySubject,
  PlatformEntryPolicy,
  PlatformEntryPolicyModule,
} from '../platform-entry-policy.js';

/** Committed changes to these entities may change the delegated policy. */
export function panoptesPolicyAffectedByRecord(
  subject: EntryPolicySubject,
  entityKey: string,
): boolean {
  return (
    entityKey === 'sys-projects' ||
    ((subject.role === SysBOUserRole.Superuser || subject.role === SysBOUserRole.User) &&
      isPanoptesDelegatedIdentityEntity(entityKey))
  );
}

/** Presentation restrictions only. API capabilities and reference eligibility
 * remain authoritative; the server supplies the organizational parent/defaults.
 */
export function panoptesEntryPolicy(
  subject: EntryPolicySubject,
  entityKey: string,
): PlatformEntryPolicy | undefined {
  if (
    entityKey !== 'sys-principals' &&
    (subject.role !== SysBOUserRole.Superuser || !isPanoptesDelegatedIdentityEntity(entityKey))
  )
    return undefined;
  return {
    field: (field, mode, record) =>
      panoptesIdentityFieldRestriction(subject, entityKey, field, mode, record),
  };
}

export const panoptesEntryPolicyModule: PlatformEntryPolicyModule = {
  resolve: panoptesEntryPolicy,
  affectedByRecord: panoptesPolicyAffectedByRecord,
  referenceProjectionField: panoptesReferenceProjectionField,
};
