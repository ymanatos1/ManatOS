/** Native semantic record branches are never diagnostic payloads. */
export const API_CALCULATION_RECORD_KIND = 'api-calculation-record';

/** Shared key policy for inspectable API CTX values and diagnostic projections. */
const sensitiveContextKey =
  /(password|secret|token|authorization|cookie|api[-_]?key|client[-_]?secret|private[-_]?key|dataBase64|recordSavingOperations|^operations$|credential|connection[-_]?string|refresh[-_]?token|access[-_]?token|session[-_]?id)/i;

export function isSensitiveContextKey(key: string): boolean {
  return sensitiveContextKey.test(key);
}
