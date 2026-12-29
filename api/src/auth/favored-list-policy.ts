import {
  FAVORED_LIST_VISIBILITY_ENUM,
  MANATOS_COMPANY,
  SysBOUserRole,
  createEnumsContext,
  type FavoredListVisibility,
  type PermissionExplanations,
  type SysBOEntity,
  type SysBOFavoredList,
} from '@manatos/shared/modern';
import { isRecordCreator } from '../audit/audit-service.js';
import { allowAll, anyRecordRule, deniedRule, denyAll } from './authorization-rule.js';
import { makeRule, scopedRule, type AuthorizationRule } from './authorization-rule-internal.js';
import type { AuthorizationSubject, SysBOAuthorizationAction } from './authorization-service.js';

export type FavoredListAudienceReadPredicate = (
  entityKey: string,
) => (record: SysBOEntity) => boolean;

export interface FavoredListPlatformAudience {
  readonly readRules: readonly AuthorizationRule[];
  readonly publishExplanations: PermissionExplanations;
  readonly applyExplanations: PermissionExplanations;
  canApply(record: SysBOFavoredList, administrator: boolean): boolean;
  audienceFields(
    visibility: FavoredListVisibility,
    previous: SysBOFavoredList | null,
    projectId: string | null,
  ): Record<string, unknown> | undefined;
  projectChoices(): readonly { id: string; name: string }[];
  projectDetails(record: SysBOFavoredList): { id: string; name?: string } | undefined;
}

// Admin withdrawal can target a bookmark from a different platform. Resolve its
// audience against the record's platform, using the same metadata as publishing.
const sharingVisibilities = new Map(
  MANATOS_COMPANY.platforms.map((platform) => [
    platform.id,
    new Set(
      Object.values(
        createEnumsContext(MANATOS_COMPANY, platform)[FAVORED_LIST_VISIBILITY_ENUM]?.values ?? {},
      )
        .map(({ value }) => value)
        .filter((value) => value !== 'Private'),
    ),
  ]),
);

/** Collection grants, record decisions and permission explanations share these rules. */
export function prepareFavoredListPolicy(
  subject: AuthorizationSubject,
  platformId: string | null,
  active: boolean,
  canReadTarget: (entityKey: string) => boolean,
  audience: FavoredListPlatformAudience | undefined,
  allowCreator: boolean,
) {
  const administrator = subject.role === SysBOUserRole.Admin;
  const inContext = (record: SysBOEntity) =>
    active &&
    record.platformId === platformId &&
    canReadTarget((record as SysBOFavoredList).entityKey);
  const unavailable = deniedRule(
    platformId === null ? 'favoredListPlatformRequired' : 'platformDenied',
  );
  const publishExplanations = audience?.publishExplanations ?? [];
  const own =
    active && allowCreator
      ? scopedRule(
          (record) => isRecordCreator(subject.userId, record) && inContext(record),
          false,
          [{ code: 'favoredListOwn' }],
        )
      : active
        ? denyAll
        : unavailable;
  const read = administrator
    ? allowAll
    : !active
      ? unavailable
      : anyRecordRule(
          own,
          scopedRule(
            (record) => inContext(record) && (record as SysBOFavoredList).visibility === 'Public',
            true,
            [{ code: 'favoredListPublic' }],
          ),
          ...(audience?.readRules ?? []).map((rule) =>
            scopedRule(
              (record) => inContext(record) && rule.allows(record),
              false,
              rule.explanations,
            ),
          ),
        );
  const readNotes: PermissionExplanations = [
    ...(administrator ? [{ code: 'favoredListAdminInspection' } as const] : []),
    ...(active
      ? [{ code: 'favoredListApply' } as const, ...(audience?.applyExplanations ?? [])]
      : []),
  ];
  const rules: Record<SysBOAuthorizationAction, AuthorizationRule> = {
    read: readNotes.length
      ? makeRule(read.scope, (record) => read.allows(record), read.allows(), [
          ...read.explanations,
          ...readNotes,
        ])
      : read,
    create: active
      ? scopedRule(inContext, true, [{ code: 'favoredListTarget' }, ...publishExplanations])
      : unavailable,
    update:
      own.scope !== 'none' && publishExplanations.length
        ? scopedRule((record) => own.allows(record), false, [
            ...own.explanations,
            ...publishExplanations,
          ])
        : own,
    delete: administrator
      ? anyRecordRule(
          own,
          scopedRule(
            (record) => {
              const { visibility, platformId } = record as SysBOFavoredList;
              return (
                visibility === 'Public' ||
                (platformId !== null &&
                  sharingVisibilities.get(platformId)?.has(visibility) === true)
              );
            },
            false,
            [{ code: 'favoredListModeration' }],
          ),
        )
      : own,
  };
  return {
    rules,
    audience,
    canApply: (record: SysBOFavoredList) =>
      inContext(record) &&
      read.allows(record) &&
      (record.visibility === 'Private' ||
        record.visibility === 'Public' ||
        audience?.canApply(record, administrator) === true),
  };
}
