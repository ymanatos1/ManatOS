import {
  relatedRecordIdentity,
  type RelatedRecordIdentity,
  ValidationAppError,
} from '@manatos/shared/modern';

/** Both persistence paths resolve historical, non-normalized rows by the same
 * declared identity. Never silently choose between two canonical matches. */
export function findRelatedRecordByIdentity<T extends object>(
  identity: RelatedRecordIdentity,
  candidates: Iterable<T>,
  key: string,
): T | undefined {
  let match: T | undefined;
  for (const candidate of candidates) {
    const record = candidate as Readonly<Record<string, unknown>>;
    const values = Object.fromEntries(identity.inputFields.map((field) => [field, record[field]]));
    let candidateKey: unknown;
    try {
      candidateKey = relatedRecordIdentity(identity, values);
    } catch {
      // An unrelated historical row with malformed input cannot be a candidate.
      continue;
    }
    if (candidateKey !== key) continue;
    if (match) throw new ValidationAppError('Ambiguous canonical related record.');
    match = candidate;
  }
  return match;
}
