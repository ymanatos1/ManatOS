import { resolveContextMember } from '../../context/manatos-context.js';
import { ExpressionEvaluationError } from '../diagnostics.js';
import type {
  ExpressionFunctionArgumentType,
  ExpressionFunctionDefinition,
  ExpressionFunctionEvaluationContext,
  ExpressionFunctionRegistry,
} from '../types.js';

/** Contextual primitives share their algorithms across ordinary records and
 * live CTX2 nodes. Only the environment knows how to navigate its children.
 * Unprojected native results are returned by reference, without conversion. */
function contextChildren(
  collection: unknown,
  context: ExpressionFunctionEvaluationContext,
): readonly unknown[] {
  if (context.navigation) return context.navigation.children(collection);
  if (!collection || typeof collection !== 'object') return [];
  return Array.isArray(collection)
    ? collection
    : Object.values(collection as Record<string, unknown>);
}

function contextFirst(collection: unknown, context: ExpressionFunctionEvaluationContext): unknown {
  if (context.navigation) return context.navigation.first(collection);
  if (!collection || typeof collection !== 'object') return null;
  return Array.isArray(collection)
    ? collection[0]
    : Object.values(collection as Record<string, unknown>)[0];
}

function contextMember(
  node: unknown,
  name: string | number,
  context: ExpressionFunctionEvaluationContext,
): unknown {
  return context.navigation
    ? context.navigation.child(node, name)
    : resolveContextMember(node, String(name));
}

function contextMemberValue(
  node: unknown,
  name: string,
  context: ExpressionFunctionEvaluationContext,
): unknown {
  const member = contextMember(node, name, context);
  return context.navigation ? context.navigation.value(member) : member;
}

/**
 * Check one runtime argument against the small type vocabulary supported by
 * expression-function signatures.
 *
 * Developer mini-guide:
 * - `any` accepts anything, including arrays/objects/null.
 * - `scalar` accepts the normal expression value domain: null/string/number/boolean.
 * - the remaining names (`string`, `number`, ...) use JavaScript `typeof`.
 *
 * Keep this deliberately narrower than application TypeScript types: registry
 * signatures are a runtime contract used for diagnostics before a function's
 * implementation executes.
 */
function valueMatches(type: ExpressionFunctionArgumentType, value: unknown): boolean {
  if (type === 'any') return true;
  if (type === 'scalar') {
    return value === null || ['string', 'number', 'boolean'].includes(typeof value);
  }
  return typeof value === type;
}

/**
 * Wrap a registry function with the shared arity/type validation contract.
 *
 * When adding a new function, normally register it through `checked({...})`
 * rather than validating arguments inside the implementation. This gives every
 * function the same error wording and keeps the evaluate callback focused on
 * semantics. `maxArguments: null` means variadic; `variadicType` validates all
 * arguments beyond the explicitly listed `argumentTypes`.
 */
function checked(definition: ExpressionFunctionDefinition): ExpressionFunctionDefinition {
  const validate = (args: readonly unknown[]) => {
    const { signature } = definition;
    if (
      args.length < signature.minArguments ||
      (signature.maxArguments !== null && args.length > signature.maxArguments)
    ) {
      throw new ExpressionEvaluationError(
        `${definition.name} expects ${signature.text}; received ${args.length} argument(s).`,
      );
    }

    args.forEach((value, index) => {
      const expected = signature.argumentTypes?.[index] ?? signature.variadicType;
      if (expected && !valueMatches(expected, value)) {
        throw new ExpressionEvaluationError(
          `${definition.name} argument ${index + 1} must be ${expected}; received ${value === null ? 'null' : typeof value}.`,
        );
      }
    });
  };

  return {
    ...definition,
    evaluate(args, context) {
      validate(args);
      return definition.evaluate(args, context);
    },
    ...(definition.evaluateAsync
      ? {
          async evaluateAsync(args, context) {
            validate(args);
            return definition.evaluateAsync!(args, context);
          },
        }
      : {}),
  };
}

const durationDayMs = 24 * 60 * 60 * 1000;
const firstCalendarYear = 1;
const lastCalendarYear = 9999;

/** Calendar values use their written civil day, not a timezone-converted instant. */
function daysInCalendarMonth(year: number, monthIndex: number): number {
  if (monthIndex === 1) {
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return leap ? 29 : 28;
  }
  return monthIndex === 3 || monthIndex === 5 || monthIndex === 8 || monthIndex === 10 ? 30 : 31;
}

/** Date.UTC silently maps years 00..99 to 1900..1999; setUTCFullYear does not. */
function calendarDateUtc(year: number, monthIndex: number, day: number): Date {
  const date = new Date(0);
  date.setUTCFullYear(year, monthIndex, day);
  date.setUTCHours(0, 0, 0, 0);
  return date;
}

function validCalendarDate(date: Date): boolean {
  const time = date.getTime();
  const year = date.getUTCFullYear();
  return (
    Number.isFinite(time) &&
    year >= firstCalendarYear &&
    year <= lastCalendarYear &&
    date.getUTCHours() === 0 &&
    date.getUTCMinutes() === 0 &&
    date.getUTCSeconds() === 0 &&
    date.getUTCMilliseconds() === 0
  );
}

function parseCalendarDate(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  // Date-only, HTML datetime-local, and well-formed ISO datetime suffixes.
  // The time/offset is validated, but does not change the supplied calendar day.
  const match =
    /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2})?)?$/.exec(
      value,
    );
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (
    year < firstCalendarYear ||
    year > lastCalendarYear ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInCalendarMonth(year, month - 1)
  )
    return null;
  if (match[4] !== undefined) {
    if (
      Number(match[4]) > 23 ||
      Number(match[5]) > 59 ||
      (match[6] !== undefined && Number(match[6]) > 59)
    )
      return null;
    const zone = match[8];
    if (zone && zone !== 'Z') {
      const hours = Number(zone.slice(1, 3));
      const minutes = Number(zone.slice(4, 6));
      if (hours > 23 || minutes > 59) return null;
    }
  }
  return calendarDateUtc(year, month - 1, day);
}

/** Validate the written calendar day without converting it to a timezone instant. */
export function isCalendarDate(value: unknown): boolean {
  return parseCalendarDate(value) !== null;
}

/**
 * Parse an unambiguous ISO DateTime instant using the existing civil-calendar
 * validator. Unlike Date.parse alone, this rejects impossible dates, missing
 * offsets, local wall times, year zero and noncanonical fractional seconds.
 * The wire grammar is shared with DateTime Field admission: milliseconds are
 * the precision of the stored instant. Null indicates invalid input, NOT the
 * Unix epoch (which is a valid zero).
 *
 * Kept independent of Field/Entity metadata so both the evaluator and record
 * validation consume the same value contract without a dependency cycle.
 */
export function parseDateTimeEpoch(value: unknown): number | null {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
    !parseCalendarDate(value)
  )
    return null;
  const epoch = Date.parse(value);
  return Number.isFinite(epoch) ? epoch : null;
}

/** All calendar operations share the existing Gregorian grammar and diagnostics. */
function requireCalendarDate(value: unknown, functionName: string): Date {
  const date = parseCalendarDate(value);
  if (!date) throw new ExpressionEvaluationError(`${functionName} requires a valid calendar date.`);
  return date;
}

/**
 * Interpret an explicit epoch millisecond in the executing host's local
 * calendar. No context, current clock, inferred offset or timezone registry is
 * consulted. LocalDate and LocalMinute deliberately agree on the same valid
 * instant/civil-year domain (including years 0001..0099 and negative epochs).
 */
function requireLocalInstant(value: number, functionName: string): Date {
  const date = new Date(value);
  if (
    !Number.isSafeInteger(value) ||
    !Number.isFinite(date.getTime()) ||
    date.getFullYear() < firstCalendarYear ||
    date.getFullYear() > lastCalendarYear
  )
    throw new ExpressionEvaluationError(
      `${functionName} requires valid epoch milliseconds in the supported local calendar.`,
    );
  return date;
}

function formatCalendarDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${String(date.getUTCFullYear()).padStart(4, '0')}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function withClampedCalendarYearMonth(date: Date, year: number, monthIndex: number): Date | null {
  if (
    !Number.isSafeInteger(year) ||
    year < firstCalendarYear ||
    year > lastCalendarYear ||
    !Number.isInteger(monthIndex) ||
    monthIndex < 0 ||
    monthIndex > 11
  )
    return null;
  const day = Math.min(date.getUTCDate(), daysInCalendarMonth(year, monthIndex));
  return calendarDateUtc(year, monthIndex, day);
}

function normalizeDurationValue(
  value: unknown,
): { years: number; months: number; days: number } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const part = (key: string) => {
    const numeric = Number(source[key] ?? 0);
    return Number.isFinite(numeric) && numeric >= 0 ? Math.trunc(numeric) : 0;
  };
  return { years: part('years'), months: part('months'), days: part('days') };
}

function addCalendarDurationValue(
  start: Date,
  duration: { years: number; months: number; days: number },
): Date | null {
  const afterYears = withClampedCalendarYearMonth(
    start,
    start.getUTCFullYear() + duration.years,
    start.getUTCMonth(),
  );
  if (!afterYears) return null;
  const monthTotal = afterYears.getUTCFullYear() * 12 + afterYears.getUTCMonth() + duration.months;
  if (!Number.isSafeInteger(monthTotal)) return null;
  const afterMonths = withClampedCalendarYearMonth(
    afterYears,
    Math.floor(monthTotal / 12),
    monthTotal % 12,
  );
  if (!afterMonths || !Number.isSafeInteger(duration.days)) return null;
  const result = new Date(afterMonths.getTime() + duration.days * durationDayMs);
  return validCalendarDate(result) ? result : null;
}

function calendarDurationBetweenValues(
  start: Date,
  end: Date,
): { years: number; months: number; days: number } | null {
  if (end.getTime() < start.getTime()) return null;
  let years = Math.max(0, end.getUTCFullYear() - start.getUTCFullYear());
  while (years > 0) {
    const candidate = addCalendarDurationValue(start, { years, months: 0, days: 0 });
    if (candidate && candidate.getTime() <= end.getTime()) break;
    years -= 1;
  }
  let cursor = addCalendarDurationValue(start, { years, months: 0, days: 0 });
  if (!cursor) return null;
  let months = Math.max(
    0,
    (end.getUTCFullYear() - cursor.getUTCFullYear()) * 12 +
      end.getUTCMonth() -
      cursor.getUTCMonth(),
  );
  while (months > 0) {
    const candidate = addCalendarDurationValue(cursor, { years: 0, months, days: 0 });
    if (candidate && candidate.getTime() <= end.getTime()) break;
    months -= 1;
  }
  cursor = addCalendarDurationValue(cursor, { years: 0, months, days: 0 });
  if (!cursor) return null;
  const days = (end.getTime() - cursor.getTime()) / durationDayMs;
  return Number.isSafeInteger(days) && days >= 0 ? { years, months, days } : null;
}

/* ==========================================================================
 * Contact normalization helpers
 *
 * These helpers implement canonical contact-value normalization used by both
 * metadata expressions and trusted domain code. Keep them entity agnostic:
 * they normalize values, never decide which SysBO owns or may edit them.
 * ======================================================================== */

/**
 * Normalize a telephone number to canonical E.164-like `+<digits>` form.
 *
 * Accepted forms:
 * - `TelephoneNbr('+306944386714')` for an already-composed international number;
 * - `TelephoneNbr('+30', '6944386714')` when UI metadata captures country code
 *   and national number separately.
 *
 * Spaces, parentheses, hyphens and dots are formatting only. An explicit
 * international prefix (+ or 00) takes precedence. Until a country setting is
 * defined, an unprefixed full number is interpreted as a Greek national number.
 * Empty full-number input returns null for optional Fields.
 */
export function normalizeTelephoneNumber(...rawArgs: unknown[]): string | null {
  if (rawArgs.length !== 1 && rawArgs.length !== 2) {
    throw new ExpressionEvaluationError(
      'TelephoneNbr expects one full-number value or countryCode + number.',
    );
  }
  const invalid = (): never => {
    throw new ExpressionEvaluationError('TelephoneNbr requires a valid international number.');
  };
  const clean = (value: unknown): string => {
    if (value == null) return '';
    if (typeof value !== 'string' && typeof value !== 'number') return invalid();
    if (typeof value === 'number' && (!Number.isSafeInteger(value) || value < 0)) return invalid();
    const raw = String(value).trim();
    // Reject misplaced plus signs, letters and malformed parentheses rather than
    // silently converting them into a different number.
    if (!/^\+?(?:[\d\s.-]|\(\d+(?:[\s.-]+\d+)*\))*$/.test(raw)) return invalid();
    return raw.replace(/[\s().-]/g, '');
  };
  const fullNumber = clean(rawArgs[0]);
  let digits: string;
  if (rawArgs.length === 1) {
    if (rawArgs[0] == null || String(rawArgs[0]).trim() === '') return null;
    if (fullNumber.startsWith('+')) digits = fullNumber.slice(1);
    else if (fullNumber.startsWith('00')) digits = fullNumber.slice(2);
    else {
      if (!/^[1-9]\d{9}$/.test(fullNumber)) return invalid();
      digits = `30${fullNumber}`;
    }
  } else {
    const country = fullNumber.startsWith('00') ? `+${fullNumber.slice(2)}` : fullNumber;
    const national = clean(rawArgs[1]);
    if (!/^\+[1-9]\d{0,2}$/.test(country) || !/^\d{3,}$/.test(national)) return invalid();
    digits = `${country.slice(1)}${national}`;
  }
  if (!/^[1-9]\d{3,14}$/.test(digits)) return invalid();
  return `+${digits}`;
}

/**
 * Normalize an email address for canonical identity/deduplication use.
 *
 * Leading/trailing whitespace is removed and the value is lower-cased before
 * a deliberately small structural validation (`local@domain.tld`). This is not
 * an SMTP deliverability check; it keeps storage/deduplication deterministic
 * without embedding provider-specific policy in the expression language.
 */
export function normalizeEmailAddress(value: unknown): string | null {
  const normalized = String(value ?? '')
    .trim()
    .toLocaleLowerCase();
  if (!normalized) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    throw new ExpressionEvaluationError('EmailAddress requires a valid email address.');
  }
  return normalized;
}

/**
 * Hard-coded, keyed expression-function registry.
 *
 * This is the single developer entry point for evaluator functions used by
 * canonical metadata and UI metadata. Function names are intentionally
 * PascalCase and become part of the metadata language, so rename them only as
 * a deliberate metadata-contract migration.
 *
 * Functions are grouped below by semantic area. Keep new registrations in the
 * narrowest existing group (or add a clearly named new group) instead of
 * appending unrelated functions at the end.
 *
 * To add a function:
 * 1. add one keyed definition below using `checked(...)`;
 * 2. document purpose, examples and edge/null behaviour in JSDoc;
 * 3. describe its signature in human-readable `signature.text`;
 * 4. choose the narrowest execution capability (`pure`, `clock`, `ctx`, or
 *    `entityResolver`) and the narrowest useful runtime argument types;
 * 5. keep the implementation entity/field agnostic; resolver-backed functions
 *    consume `context.entityResolver` and never import a storage adapter;
 * 6. add evaluator tests for normal, empty/null, lazy and error behaviour as relevant.
 *
 * The parser validates function existence/arity from this same registry; the
 * evaluator later invokes the registered implementation with already-evaluated
 * arguments and the evaluation context (`context.now()`, etc.).
 */
export const expressionFunctions: ExpressionFunctionRegistry = Object.freeze({
  /* ------------------------------------------------------------------------
   * Contact values
   * --------------------------------------------------------------------- */
  /**
   * Canonical email-address normalization.
   * Example: `EmailAddress('  USER@Example.COM ')` -> `user@example.com`.
   * Empty input becomes null; structurally invalid input raises an evaluator
   * error so metadata/domain validation can surface one consistent failure.
   */
  EmailAddress: checked({
    name: 'EmailAddress',
    capability: 'pure',
    signature: {
      text: 'EmailAddress(value: scalar)',
      minArguments: 1,
      maxArguments: 1,
      argumentTypes: ['scalar'],
    },
    evaluate: ([value]) => normalizeEmailAddress(value),
  }),

  /**
   * Canonical telephone normalization from a full number (Greek by default)
   * or a separate country-code/national-number pair.
   * Examples: `TelephoneNbr('+30 694 438 6714')` and
   * `TelephoneNbr('+30', '6944386714')` -> `+306944386714`.
   */
  TelephoneNbr: checked({
    name: 'TelephoneNbr',
    capability: 'pure',
    signature: {
      text: 'TelephoneNbr(value: scalar) or TelephoneNbr(countryCode: scalar, number: scalar)',
      minArguments: 1,
      maxArguments: 2,
      argumentTypes: ['scalar', 'scalar'],
    },
    evaluate: (args) => normalizeTelephoneNumber(...args),
  }),

  /* ------------------------------------------------------------------------
   * Text values
   * --------------------------------------------------------------------- */
  /**
   * Conservatively uppercase only the first Unicode character of a scalar text
   * value while preserving every remaining character exactly as supplied.
   * Examples: `Capitalize('yiannis')` -> `Yiannis`,
   * `Capitalize('mCdonald')` -> `MCdonald`. Empty text remains empty and null
   * remains null so optional canonical fields keep their nullable semantics.
   */
  Capitalize: checked({
    name: 'Capitalize',
    capability: 'pure',
    signature: {
      text: 'Capitalize(value: scalar)',
      minArguments: 1,
      maxArguments: 1,
      argumentTypes: ['scalar'],
    },
    evaluate: ([value]) => {
      if (value === null) return null;
      const text = String(value);
      if (!text) return text;
      const [first = '', ...rest] = Array.from(text);
      return `${first.toUpperCase()}${rest.join('')}`;
    },
  }),

  /**
   * Join nonempty nullable strings with a caller-chosen separator.
   * Empty/null/undefined elements are omitted, without trimming, coercion,
   * mutation or extra separators. `Concatenate([firstName,lastName], ' ')`
   * preserves the two-Field name calculation when either name is absent.
   */
  Concatenate: checked({
    name: 'Concatenate',
    capability: 'pure',
    signature: {
      text: 'Concatenate(values: array of nullable strings, separator: string)',
      minArguments: 2,
      maxArguments: 2,
      argumentTypes: ['any', 'string'],
    },
    evaluate: ([values, separator]) => {
      if (
        !Array.isArray(values) ||
        values.some((value) => value != null && typeof value !== 'string')
      ) {
        throw new ExpressionEvaluationError(
          'Concatenate values must be an array of nullable strings.',
        );
      }
      return values
        .filter((value): value is string => typeof value === 'string' && value.length > 0)
        .join(separator as string);
    },
  }),

  /**
   * Return the Unicode code point at a zero-based index (not a UTF-16 code
   * unit or a grapheme cluster). For example, StrCharAt('YYYYYnn', 5) = 'n'.
   * A missing position returns null; a negative, fractional or non-finite
   * index is an argument error. No implicit string or index coercion.
   */
  StrCharAt: checked({
    name: 'StrCharAt',
    capability: 'pure',
    signature: {
      text: 'StrCharAt(text: string, index: number)',
      minArguments: 2,
      maxArguments: 2,
      argumentTypes: ['string', 'number'],
    },
    evaluate: ([text, index]) => {
      if (!Number.isSafeInteger(index) || (index as number) < 0)
        throw new ExpressionEvaluationError('StrCharAt requires a nonnegative integer index.');
      // Iteration avoids allocating a second copy of the entire string.
      let position = 0;
      for (const character of text as string) {
        if (position++ === index) return character;
      }
      return null;
    },
  }),

  /* ------------------------------------------------------------------------
   * General numeric and CTX helpers
   * --------------------------------------------------------------------- */

  /**
   * Numeric square root.
   * Example: `SqRoot(81)` -> `9`.
   * Primarily a compact reference implementation for a strict single-number
   * function and useful in metadata formulas that genuinely need it.
   */
  SqRoot: checked({
    name: 'SqRoot',
    capability: 'pure',
    signature: {
      text: 'SqRoot(value: number)',
      minArguments: 1,
      maxArguments: 1,
      argumentTypes: ['number'],
    },
    evaluate: ([value]) => Math.sqrt(value as number),
  }),

  /**
   * Return the first member of a CTX-addressable collection, or null when the
   * collection is absent/empty. With `resultField`, return that member property.
   *
   * Examples:
   * - `FirstCtx(platformId.options, 'value')` -> first enum value.
   * - `FirstCtx(customerId.options, 'id')` -> first reference id.
   * - `FirstCtx(entries)` -> first row (the SAME Ctx2Node instance in CTX2).
   *
   * Native CTX2 navigation uses the collection's ordered structural children,
   * never its separate own JavaScript value. Without resultField the original
   * row node is returned unchanged; consumers choose any conversion explicitly.
   * Legacy-record navigation retains its prior array/object ordering.
   */
  FirstCtx: checked({
    name: 'FirstCtx',
    capability: 'ctx',
    rootDependencies: [],
    ctxCollectionArguments: [0],
    signature: {
      text: 'FirstCtx(collection, resultField?: string)',
      minArguments: 1,
      maxArguments: 2,
      argumentTypes: ['any', 'string'],
    },
    evaluate: ([collection, resultField], context) => {
      if (collection == null || typeof collection !== 'object') return null;
      const first = contextFirst(collection, context);
      if (first == null) return null;
      return resultField
        ? (contextMemberValue(first, resultField as string, context) ?? null)
        : first;
    },
  }),

  /**
   * Find the first member in a CTX-addressable collection whose `matchField`
   * equals `matchValue`. With `resultField`, return that member property.
   * Returns null when the collection/member/result is absent.
   *
   * This is a generic CTX collection primitive; entity/enum semantics belong
   * in metadata and callers, not in this function.
   */
  FindCtx: checked({
    name: 'FindCtx',
    capability: 'ctx',
    rootDependencies: [],
    ctxCollectionArguments: [0],
    signature: {
      text: 'FindCtx(collection, matchField, matchValue, resultField?: string)',
      minArguments: 3,
      maxArguments: 4,
      argumentTypes: ['any', 'string', 'any', 'string'],
    },
    evaluate: ([collection, matchField, matchValue, resultField], context) => {
      if (collection == null || typeof collection !== 'object') return null;
      const members = contextChildren(collection, context);
      const found = members.find(
        (member) => contextMemberValue(member, matchField as string, context) === matchValue,
      );
      if (found === undefined) return null;
      return resultField
        ? (contextMemberValue(found, resultField as string, context) ?? null)
        : found;
    },
  }),

  /* ------------------------------------------------------------------------
   * Calendar and clock functions
   * --------------------------------------------------------------------- */

  /**
   * Return the current local calendar day at midnight in `datetime-local`
   * wire/display form (`YYYY-MM-DDT00:00`).
   *
   * Use this for UI/default expressions such as `CurrentDay()`. It deliberately
   * uses `context.now()` rather than constructing `new Date()` directly so tests
   * and future evaluator hosts can supply a deterministic clock.
   */
  CurrentDay: checked({
    name: 'CurrentDay',
    capability: 'clock',
    signature: {
      text: 'CurrentDay()',
      minArguments: 0,
      maxArguments: 0,
    },
    evaluate: (_args, context) => {
      const now = context.now();
      const year = now.getFullYear();
      const month = String(now.getMonth() + 1).padStart(2, '0');
      const day = String(now.getDate()).padStart(2, '0');
      return `${year}-${month}-${day}T00:00`;
    },
  }),

  /**
   * Inclusive civil-date membership, with independently nullable/open bounds.
   * For example, CalendarDateInRange('2027-01-04', null, '2027-01-04') = true.
   * Like CalendarAddDuration, use the written Gregorian day of a valid
   * date/date-time string, never its timezone-converted day. Null is reserved
   * for an unbounded endpoint; a malformed date or reversed range is an error,
   * not an unrestricted interval. Use DateTimeToEpoch for elapsed instants.
   */
  CalendarDateInRange: checked({
    name: 'CalendarDateInRange',
    capability: 'pure',
    signature: {
      text: 'CalendarDateInRange(date: string, from: string | null, until: string | null)',
      minArguments: 3,
      maxArguments: 3,
      argumentTypes: ['string', 'scalar', 'scalar'],
    },
    evaluate: ([value, fromValue, untilValue]) => {
      const day = requireCalendarDate(value, 'CalendarDateInRange').getTime();
      const from =
        fromValue === null
          ? -Infinity
          : requireCalendarDate(fromValue, 'CalendarDateInRange').getTime();
      const until =
        untilValue === null
          ? Infinity
          : requireCalendarDate(untilValue, 'CalendarDateInRange').getTime();
      if (from > until)
        throw new ExpressionEvaluationError('CalendarDateInRange requires from <= until.');
      return from <= day && day <= until;
    },
  }),

  /**
   * Monday-first Gregorian weekday: Monday = 0, Sunday = 6.
   * CalendarWeekday('2027-01-04') = 0. UTC getters operate on the temporary
   * civil-date coordinate (not on the original instant), so a written calendar
   * day has the same weekday regardless of the runtime host or UTC offset.
   */
  CalendarWeekday: checked({
    name: 'CalendarWeekday',
    capability: 'pure',
    signature: {
      text: 'CalendarWeekday(date: string)',
      minArguments: 1,
      maxArguments: 1,
      argumentTypes: ['string'],
    },
    evaluate: ([value]) => (requireCalendarDate(value, 'CalendarWeekday').getUTCDay() + 6) % 7,
  }),

  /**
   * Convert a canonical ISO DateTime with an explicit UTC offset to Unix
   * milliseconds. Equivalent instants compare as the same number even when
   * their strings differ: DateTimeToEpoch('1970-01-01T02:00:00+02:00') = 0.
   * Missing offsets, invalid dates and null are errors; never substitute zero
   * or a host-local interpretation for invalid data.
   */
  DateTimeToEpoch: checked({
    name: 'DateTimeToEpoch',
    capability: 'pure',
    signature: {
      text: 'DateTimeToEpoch(dateTime: string)',
      minArguments: 1,
      maxArguments: 1,
      argumentTypes: ['string'],
    },
    evaluate: ([value]) => {
      const epoch = parseDateTimeEpoch(value);
      if (epoch === null)
        throw new ExpressionEvaluationError(
          'DateTimeToEpoch requires a valid ISO DateTime with an explicit offset.',
        );
      return epoch;
    },
  }),

  /**
   * Project epoch milliseconds into the execution host's ordinary local
   * calendar as YYYY-MM-DD. Do NOT slice toISOString(): that produces a UTC
   * day and can differ near midnight. Results are deterministic within the
   * host's local calendar; hosts in different timezones may legitimately
   * produce different days. Authoritative business evaluation belongs on its
   * operational host. No clock or implicit CTX dependency.
   */
  DateTimeLocalDate: checked({
    name: 'DateTimeLocalDate',
    capability: 'pure',
    signature: {
      text: 'DateTimeLocalDate(instant: number)',
      minArguments: 1,
      maxArguments: 1,
      argumentTypes: ['number'],
    },
    evaluate: ([instant]) => {
      const date = requireLocalInstant(instant as number, 'DateTimeLocalDate');
      return formatCalendarDate(
        calendarDateUtc(date.getFullYear(), date.getMonth(), date.getDate()),
      );
    },
  }),

  /**
   * Project an epoch instant to the host-local minute of day, in [0, 1440).
   * Seconds and milliseconds remain fractional minutes (08:00:30 = 480.5),
   * so comparisons with whole-minute boundaries are exact at wire precision.
   * Repeated local minutes during a DST fold have the same civil coordinate;
   * the originating epoch still distinguishes their actual instants.
   */
  DateTimeLocalMinute: checked({
    name: 'DateTimeLocalMinute',
    capability: 'pure',
    signature: {
      text: 'DateTimeLocalMinute(instant: number)',
      minArguments: 1,
      maxArguments: 1,
      argumentTypes: ['number'],
    },
    evaluate: ([instant]) => {
      const date = requireLocalInstant(instant as number, 'DateTimeLocalMinute');
      return (
        date.getHours() * 60 +
        date.getMinutes() +
        (date.getSeconds() * 1000 + date.getMilliseconds()) / 60000
      );
    },
  }),

  /**
   * Add a structured `{years, months, days}` duration to a calendar date.
   * Month/year arithmetic is calendar-aware (including end-of-month clamping)
   * and is never flattened into an approximate number of days.
   * Example: `CalendarAddDuration('2024-01-31', duration)`.
   */
  CalendarAddDuration: checked({
    name: 'CalendarAddDuration',
    capability: 'pure',
    signature: {
      text: 'CalendarAddDuration(startDate: string, duration)',
      minArguments: 2,
      maxArguments: 2,
      argumentTypes: ['string', 'any'],
    },
    evaluate: ([startValue, durationValue]) => {
      const start = parseCalendarDate(startValue);
      const duration = normalizeDurationValue(durationValue);
      if (!start || !duration) return null;
      const result = addCalendarDurationValue(start, duration);
      return result ? formatCalendarDate(result) : null;
    },
  }),

  /**
   * Calendar-aware inverse of `CalendarAddDuration`.
   * Returns the largest non-negative `{years, months, days}` duration that
   * reaches `endDate` from `startDate`; returns null when end precedes start.
   */
  CalendarDurationBetween: checked({
    name: 'CalendarDurationBetween',
    capability: 'pure',
    signature: {
      text: 'CalendarDurationBetween(startDate: string, endDate: string)',
      minArguments: 2,
      maxArguments: 2,
      argumentTypes: ['string', 'string'],
    },
    evaluate: ([startValue, endValue]) => {
      const start = parseCalendarDate(startValue);
      const end = parseCalendarDate(endValue);
      if (!start || !end) return null;
      return calendarDurationBetweenValues(start, end);
    },
  }),

  /* ------------------------------------------------------------------------
   * CTX hierarchy/navigation
   * --------------------------------------------------------------------- */

  /**
   * Return the deepest V2 UI context level from the canonical ctx.ui.level chain.
   * This is a CTX query, not stored state: the active level is derived from the
   * nested public context and is therefore equally usable by metadata formulas
   * and engine infrastructure.
   */
  CurrentUiLevel: checked({
    name: 'CurrentUiLevel',
    capability: 'ctx',
    rootDependencies: ['ctx.ui.level'],
    signature: {
      text: 'CurrentUiLevel()',
      minArguments: 0,
      maxArguments: 0,
    },
    evaluate: (_args, context) => {
      const ui = contextMember(context.root, 'ui', context);
      let level = contextMember(ui, 'level', context);
      if (!level || typeof level !== 'object') return null;
      for (let depth = 0; depth < 256; depth += 1) {
        const child = contextMember(level, 'level', context);
        if (!child || typeof child !== 'object') return level;
        level = child;
      }
      throw new ExpressionEvaluationError(
        'CurrentUiLevel exceeded the maximum UI nesting depth of 256.',
      );
    },
  }),

  /**
   * Return the ordered V2 UI ancestry from ctx.ui.level to the deepest level.
   * The public V2 context represents only the currently displayed chain, so no
   * active-child selector or root registry is required.
   */
  TraverseUiLevels: checked({
    name: 'TraverseUiLevels',
    capability: 'ctx',
    rootDependencies: ['ctx.ui.level'],
    signature: {
      text: 'TraverseUiLevels()',
      minArguments: 0,
      maxArguments: 0,
    },
    evaluate: (_args, context) => {
      const ui = contextMember(context.root, 'ui', context);
      let level = contextMember(ui, 'level', context);
      const levels: unknown[] = [];
      for (let depth = 0; level && typeof level === 'object' && depth < 256; depth += 1) {
        levels.push(level);
        level = contextMember(level, 'level', context);
      }
      if (level && typeof level === 'object') {
        throw new ExpressionEvaluationError(
          'TraverseUiLevels exceeded the maximum UI nesting depth of 256.',
        );
      }
      return levels;
    },
  }),

  /**
   * Follow an id-based parent chain inside a CTX collection until the root row.
   * Optionally project one property from that root row.
   *
   * Example:
   * `TraverseCtx(parentId, entries, 'parentId', 'id')`
   * starts at `parentId`, repeatedly reads each row's `parentId`, and returns
   * the terminal/root row's `id`.
   *
   * Collections are resolved through `resolveContextMember`, so keyed arrays and
   * object maps both work. Cycles are reported explicitly and depth is capped to
   * protect the evaluator from malformed or hostile hierarchy data.
   */
  TraverseCtx: checked({
    name: 'TraverseCtx',
    capability: 'ctx',
    rootDependencies: [],
    ctxCollectionArguments: [1],
    signature: {
      text: 'TraverseCtx(startId, collection, parentField: string, resultField?: string)',
      minArguments: 3,
      maxArguments: 4,
      argumentTypes: ['scalar', 'any', 'string', 'string'],
    },
    evaluate: ([startId, collection, parentField, resultField], context) => {
      if (startId === null || startId === undefined || startId === '') return null;
      if (!collection || typeof collection !== 'object') return null;

      const seen = new Set<string>();
      let id: unknown = startId;
      let root: unknown = null;

      for (let depth = 0; depth < 256; depth += 1) {
        const key = String(id);
        if (seen.has(key)) {
          throw new ExpressionEvaluationError(`TraverseCtx detected a parent cycle at ${key}.`);
        }
        seen.add(key);

        const row = context.navigation
          ? context.navigation.keyedChild(collection, key)
          : contextMember(collection, key, context);
        if (!row || typeof row !== 'object') return null;
        root = row;

        const parent = contextMemberValue(row, parentField as string, context);
        if (parent === null || parent === undefined || parent === '') {
          return resultField
            ? (contextMemberValue(root, resultField as string, context) ?? null)
            : root;
        }
        id = parent;
      }

      throw new ExpressionEvaluationError(
        'TraverseCtx exceeded the maximum traversal depth of 256.',
      );
    },
  }),

  /** Read a single metadata-projected field using the EntityResolver. */
  ReadEntityField: checked({
    name: 'ReadEntityField',
    capability: 'entityResolver',
    signature: {
      text: 'ReadEntityField(id, entityKey: string, field: string)',
      minArguments: 3,
      maxArguments: 3,
      argumentTypes: ['scalar', 'string', 'string'],
    },
    evaluate: () => {
      throw new ExpressionEvaluationError(
        'ReadEntityField requires asynchronous entityResolver execution.',
      );
    },
    async evaluateAsync([id, entityKey, field], context) {
      const resolver = context.entityResolver;
      if (!resolver)
        throw new ExpressionEvaluationError('ReadEntityField requires an entity resolver.');
      const record = await resolver.getById(entityKey as string, id);
      if (!record) throw new ExpressionEvaluationError('Referenced entity entry is unavailable.');
      return Object.hasOwn(record, field as string) ? (record[field as string] ?? null) : null;
    },
  }),
  /** Follow a canonical persisted entity hierarchy through the EntityResolver.
   * Empty starts and missing rows return null. Cycles and excessive depth are
   * explicit evaluation errors. */
  TraverseEntity: checked({
    name: 'TraverseEntity',
    capability: 'entityResolver',
    signature: {
      text: 'TraverseEntity(startId, entityKey: string, parentField: string, resultField?: string)',
      minArguments: 3,
      maxArguments: 4,
      argumentTypes: ['scalar', 'string', 'string', 'string'],
    },
    evaluate: () => {
      throw new ExpressionEvaluationError(
        'TraverseEntity requires asynchronous entityResolver execution.',
      );
    },
    async evaluateAsync([startId, entityKey, parentField, resultField], context) {
      if (startId === null || startId === undefined || startId === '') return null;
      const resolver = context.entityResolver;
      if (!resolver) {
        throw new ExpressionEvaluationError(
          `TraverseEntity requires capability 'entityResolver', unavailable to evaluation owner '${context.owner}'.`,
        );
      }

      const seen = new Set<string>();
      let id: unknown = startId;
      let root: Readonly<Record<string, unknown>> | null = null;

      for (let depth = 0; depth < 256; depth += 1) {
        const key = String(id);
        if (seen.has(key)) {
          throw new ExpressionEvaluationError(`TraverseEntity detected a parent cycle at ${key}.`);
        }
        seen.add(key);

        root = await resolver.getById(entityKey as string, id);
        if (!root) return null;

        const parent = root[parentField as string];
        if (parent === null || parent === undefined || parent === '') {
          return resultField ? (root[resultField as string] ?? null) : root;
        }
        id = parent;
      }

      throw new ExpressionEvaluationError(
        'TraverseEntity exceeded the maximum traversal depth of 256.',
      );
    },
  }),

  /* ------------------------------------------------------------------------
   * Runtime and text utilities
   * --------------------------------------------------------------------- */

  /**
   * Current evaluator-clock timestamp in Unix milliseconds.
   * Example: `GetTime()` -> `1788135300000`.
   * Like CurrentDay(), this uses the injectable evaluator clock for deterministic
   * tests and host-independent behaviour.
   */
  GetTime: checked({
    name: 'GetTime',
    capability: 'clock',
    signature: {
      text: 'GetTime()',
      minArguments: 0,
      maxArguments: 0,
    },
    evaluate: (_args, context) => context.now().getTime(),
  }),

  /**
   * Replace zero-based placeholders with scalar values.
   * Example: `StrFormat('{0} / {1}', name, version)`.
   * Unknown placeholder indexes are intentionally left unchanged, which makes
   * partially supplied templates visible instead of silently dropping text.
   */
  StrFormat: checked({
    name: 'StrFormat',
    capability: 'pure',
    signature: {
      text: 'StrFormat(format: string, ...values)',
      minArguments: 1,
      maxArguments: null,
      argumentTypes: ['string'],
      variadicType: 'scalar',
    },
    evaluate: ([format, ...values]) =>
      String(format).replace(/\{(\d+)\}/g, (match, rawIndex: string) => {
        const index = Number(rawIndex);
        return index < values.length ? String(values[index] ?? '') : match;
      }),
  }),
});
