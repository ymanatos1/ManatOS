import {
  PANOPTES_PLATFORM_ID,
  type SysBOUIRecordTabMetadata,
  type EntryPolicySubject,
  type EntryPolicyMode,
  type EntryPolicyRecord,
  type EntryFieldRestriction,
} from '@manatos/shared/modern';
import type { UiRuntimeCatalogue } from '../runtime/ctx2-ui-root.js';
import { panoptesEntryPolicyModule } from './platforms/panoptes-entry-policy.js';

export { entryPolicyReferenceMatches } from '@manatos/shared/modern';
export type {
  EntryPolicySubject,
  EntryPolicyMode,
  EntryPolicyRecord,
  EntryReferenceRestriction,
  EntryFieldRestriction,
} from '@manatos/shared/modern';

export interface PlatformEntryPolicy {
  draftTabs?(tabs: readonly SysBOUIRecordTabMetadata[]): readonly SysBOUIRecordTabMetadata[];
  field(
    field: string,
    mode: EntryPolicyMode,
    record: EntryPolicyRecord,
  ): EntryFieldRestriction | undefined;
}

export interface PlatformEntryPolicyModule {
  resolve(subject: EntryPolicySubject, entityKey: string): PlatformEntryPolicy | undefined;
  affectedByRecord?(subject: EntryPolicySubject, entityKey: string): boolean;
  referenceProjectionField?(entityKey: string, field: string): string | undefined;
}

const platformPolicies = new Map<string, PlatformEntryPolicyModule>([
  [PANOPTES_PLATFORM_ID, panoptesEntryPolicyModule],
]);

/** Resolve against the live native owner, never the previous platform's policy. */
export function entryPlatformPolicy(
  runtime: UiRuntimeCatalogue | undefined,
  entityKey: string,
): PlatformEntryPolicy | undefined {
  const subject = runtime?.entryPolicySubject;
  if (!subject) return undefined;
  const policy = platformPolicies.get(subject.platformId)?.resolve(subject, entityKey);
  const restrictions = subject.referenceRestrictions?.[entityKey];
  if (!restrictions) return policy;
  return {
    ...policy,
    field(field, mode, record) {
      const existing = policy?.field(field, mode, record);
      const reference = mode === 'view' ? undefined : restrictions[field];
      return reference ? { ...existing, reference } : existing;
    },
  };
}

/** The active platform owns the list of records that can affect its policy. */
export function platformPolicyAffectedByRecord(
  runtime: UiRuntimeCatalogue,
  entityKey: string,
): boolean {
  const subject = runtime.entryPolicySubject;
  return subject
    ? platformPolicies.get(subject.platformId)?.affectedByRecord?.(subject, entityKey) === true
    : false;
}

/** Display projections retain only the extra non-sensitive candidate fact the
 * active platform needs. Scope and actual selection eligibility come from API.
 */
export function entryPolicyReferenceProjectionField(
  platformId: string | undefined,
  entityKey: string,
  field: string,
): string | undefined {
  return platformId === undefined
    ? undefined
    : platformPolicies.get(platformId)?.referenceProjectionField?.(entityKey, field);
}
