import { evaluateExpression } from '../expressions/evaluator-core.js';
import { recordEvalEnvironment } from '../expressions/record-eval-environment.js';
import type { SysBOFieldMetadata } from './bo/types.js';
import { isCalendarDate, parseDateTimeEpoch } from '../expressions/functions/registry.js';
import { ValidationAppError } from '../errors/app-error.js';

/** One canonical Date Field value: YYYY-MM-DD, with a real Gregorian day. */
export function isCanonicalDateFieldValue(value: unknown): value is string {
  return typeof value === 'string' && value.length === 10 && isCalendarDate(value);
}

/** Canonical record and Reference identity, without presentation coercion. */
export function isCanonicalGuidFieldValue(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}

/** Numeric major.minor.patch, the declared canonical version grammar. */
export function isCanonicalVersionFieldValue(value: unknown): value is string {
  return typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value);
}

/** Text length constraints are canonical metadata, not renderer policy. */
export function fieldTextLengthIssues(
  field: Pick<SysBOFieldMetadata, 'minLength' | 'maxLength'>,
  value: unknown,
): string[] {
  const issues: string[] = [];
  if (typeof value !== 'string' || value === '') return issues;
  if (field.maxLength !== undefined && value.length > field.maxLength)
    issues.push(`Maximum ${field.maxLength} characters`);
  if (field.minLength !== undefined && value.length < field.minLength)
    issues.push(`Minimum ${field.minLength} characters`);
  return issues;
}

/** A DateTime Field stores an unambiguous instant, never a browser-local wall time. */
export function isCanonicalDateTimeFieldValue(value: unknown): value is string {
  return parseDateTimeEpoch(value) !== null;
}

/** Monday-first weekday mask, independent of language and calendar presentation. */
export function isCanonicalWeekdaysFieldValue(value: unknown): value is string {
  return typeof value === 'string' && value.length === 7 && /^[Yn]{7}$/.test(value);
}

/** Whole civil minutes since midnight; 1440 is reserved for an admitted end boundary. */
export function isCanonicalTimeFieldValue(value: unknown, allowEndOfDay = false): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= (allowEndOfDay ? 1440 : 1439)
  );
}

/** A Duration Field contains exactly its three nonnegative integer calendar parts. */
export function isCanonicalDurationFieldValue(
  value: unknown,
): value is { years: number; months: number; days: number } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const parts = value as Record<string, unknown>;
  return (
    Object.keys(parts).length === 3 &&
    ['years', 'months', 'days'].every(
      (key) =>
        Object.hasOwn(parts, key) &&
        typeof parts[key] === 'number' &&
        Number.isSafeInteger(parts[key]) &&
        (parts[key] as number) >= 0,
    )
  );
}

/**
 * Apply canonical metadata-declared field normalization to a partial record.
 * This is intentionally host-neutral so API CRUD and owner-managed UI aggregates
 * cannot diverge on normalization semantics.
 */
export function normalizeMetadataFieldValues(
  metadata: { fieldDefinition: Record<string, SysBOFieldMetadata> },
  values: Record<string, unknown>,
): Record<string, unknown> {
  const candidate = { ...values };

  for (const [key, field] of Object.entries(metadata.fieldDefinition)) {
    if (!Object.prototype.hasOwnProperty.call(candidate, key)) continue;
    const expression =
      field.normalize?.expression ??
      (field.type === 'telephone' ? 'TelephoneNbr(value)' : undefined);
    const raw = candidate[key];
    const value = expression && typeof raw === 'string' && !field.sensitive ? raw.trim() : raw;
    if (expression) candidate[key] = value;
    if (expression && value !== null && value !== undefined && value !== '') {
      try {
        candidate[key] = evaluateExpression(
          expression,
          { value },
          { value },
          {
            source: 'field-normalization',
            sourcePath: `fieldDefinition.${key}.normalize`,
            targetPath: key,
            purpose: 'normalize canonical field value',
          },
          { environment: recordEvalEnvironment },
        );
      } catch {
        throw new ValidationAppError(`Invalid normalization for Field '${key}'.`);
      }
    }
    if (candidate[key] != null) {
      if (field.type === 'weekdays' && !isCanonicalWeekdaysFieldValue(candidate[key]))
        throw new ValidationAppError(
          `Invalid Weekdays Field '${key}': expected seven Y/n characters, Monday first.`,
        );
      if (
        field.type === 'time' &&
        !isCanonicalTimeFieldValue(candidate[key], field.allowEndOfDay === true)
      )
        throw new ValidationAppError(
          `Invalid Time Field '${key}': expected whole minutes since midnight.`,
        );
    }
    if (
      field.type === 'date' &&
      candidate[key] != null &&
      !isCanonicalDateFieldValue(candidate[key])
    ) {
      throw new ValidationAppError(
        `Invalid Date Field '${key}': expected a real calendar day in YYYY-MM-DD form.`,
      );
    }
  }

  return candidate;
}
