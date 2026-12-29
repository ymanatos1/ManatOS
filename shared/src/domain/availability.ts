import { ValidationAppError } from '../errors/app-error.js';
import {
  isCanonicalDateFieldValue,
  isCanonicalTimeFieldValue,
  isCanonicalWeekdaysFieldValue,
} from '../metadata/field-normalization.js';
import type { SysBOAvailability, SysBOAvailabilityException } from './entities.js';
import { parseDateTimeEpoch } from '../expressions/functions/registry.js';
import { compileExpression } from '../expressions/parser.js';
import { evaluateCompiledExpression } from '../expressions/evaluator-core.js';
import { recordEvalEnvironment } from '../expressions/record-eval-environment.js';

/** These values belong to the shared ManatOS subsystem, not to a particular consumer. */
export type AvailabilityPattern = Pick<
  SysBOAvailability,
  'enabled' | 'weekdays' | 'startTime' | 'endTime' | 'validFrom' | 'validUntil'
>;
export type AvailabilityExceptionValue = Pick<
  SysBOAvailabilityException,
  'enabled' | 'validFrom' | 'validUntil' | 'available'
>;

/** A half-open interval of instants, expressed in epoch milliseconds. */
export interface AvailabilityInterval {
  readonly from: number;
  readonly until: number;
}

/** Row-local Availability invariants, reusable by the owner-mediated writer
 * and authoritative evaluator. Ownership and cross-row checks belong to the
 * Save transaction; no calendar interpretation is needed to validate a row. */
export function assertValidAvailabilityPattern(pattern: Readonly<AvailabilityPattern>): void {
  if (
    pattern.enabled !== true ||
    !isCanonicalWeekdaysFieldValue(pattern.weekdays) ||
    !isCanonicalTimeFieldValue(pattern.startTime) ||
    !isCanonicalTimeFieldValue(pattern.endTime, true) ||
    pattern.endTime === 0 ||
    pattern.startTime === pattern.endTime
  )
    throw new ValidationAppError('Invalid Availability normal hours or weekday pattern.');
  if (
    (pattern.validFrom !== null && !isCanonicalDateFieldValue(pattern.validFrom)) ||
    (pattern.validUntil !== null && !isCanonicalDateFieldValue(pattern.validUntil)) ||
    (pattern.validFrom !== null &&
      pattern.validUntil !== null &&
      pattern.validFrom > pattern.validUntil)
  )
    throw new ValidationAppError('Invalid Availability validity period.');
}

/** Validate and interpret canonical DateTime instants, irrespective of the
 * offset used to represent them. Never compare exception bounds lexically. */
export function availabilityExceptionInterval(
  exception: Readonly<AvailabilityExceptionValue>,
): AvailabilityInterval {
  const from = parseDateTimeEpoch(exception.validFrom);
  const until = parseDateTimeEpoch(exception.validUntil);
  if (
    exception.enabled !== true ||
    typeof exception.available !== 'boolean' ||
    from === null ||
    until === null
  )
    throw new ValidationAppError('Invalid Availability exception.');
  if (from >= until)
    throw new ValidationAppError('An Availability exception must end after it starts.');
  return { from, until };
}

export function assertValidAvailabilityException(
  exception: Readonly<AvailabilityExceptionValue>,
): void {
  availabilityExceptionInterval(exception);
}

/** Local civil boundaries share the same conversion for validation and queries.
 * UTC is only a civil-date coordinate for advancing the date, NOT its instant. */
function localDayStart(date: string): number {
  return Date.parse(date + 'T00:00:00');
}

function nextLocalDayStart(date: string): number {
  const next = new Date(date + 'T00:00:00.000Z');
  next.setUTCDate(next.getUTCDate() + 1);
  // Retain the extended ISO year after the last supported day, 9999-12-31.
  return localDayStart(next.toISOString().split('T')[0]!);
}

/** Convert inclusive civil validity into half-open operational instant bounds.
 * Never add 24 elapsed hours to a local midnight across a DST transition. */
export function availabilityValidityInterval(
  pattern: Readonly<AvailabilityPattern>,
): AvailabilityInterval {
  assertValidAvailabilityPattern(pattern);
  const from = pattern.validFrom === null ? -Infinity : localDayStart(pattern.validFrom);
  const until = pattern.validUntil === null ? Infinity : nextLocalDayStart(pattern.validUntil);
  if (Number.isNaN(from) || Number.isNaN(until) || from >= until)
    throw new ValidationAppError(
      'Invalid Availability validity period in the operational calendar.',
    );
  return { from, until };
}

type AvailabilityOverride = AvailabilityInterval & { readonly available: boolean };

/** Validate one complete final aggregate without changing the input records.
 * Opposite overrides cannot overlap; identical overrides can. Adjacent
 * half-open intervals are not an overlap. The validated, sorted intervals
 * are shared by writing and evaluation. */
function validatedAvailabilityIntervals(
  pattern: Readonly<AvailabilityPattern>,
  exceptions: Iterable<Readonly<AvailabilityExceptionValue>>,
) {
  const valid = availabilityValidityInterval(pattern);
  const ranges: AvailabilityOverride[] = [];
  for (const exception of exceptions) {
    const interval = availabilityExceptionInterval(exception);
    if (interval.from < valid.from || interval.until > valid.until)
      throw new ValidationAppError('An Availability exception is outside the validity period.');
    ranges.push({ ...interval, available: exception.available });
  }

  // With ranges ordered by start instant, retain the furthest end of each
  // polarity. Only an overlapping opposite polarity is contradictory.
  ranges.sort((a, b) => a.from - b.from);
  let availableUntil = -Infinity;
  let unavailableUntil = -Infinity;
  for (const range of ranges) {
    if (range.available) {
      if (range.from < unavailableUntil)
        throw new ValidationAppError('Contradictory Availability exceptions overlap.');
      availableUntil = Math.max(availableUntil, range.until);
    } else {
      if (range.from < availableUntil)
        throw new ValidationAppError('Contradictory Availability exceptions overlap.');
      unavailableUntil = Math.max(unavailableUntil, range.until);
    }
  }
  return { valid, ranges };
}

/** Save uses the same complete-aggregate admission as temporal evaluation. */
export function assertValidAvailabilityAggregate(
  pattern: Readonly<AvailabilityPattern>,
  exceptions: Iterable<Readonly<AvailabilityExceptionValue>>,
): void {
  validatedAvailabilityIntervals(pattern, exceptions);
}

/* -------------------------------------------------------------------------
 * Availability temporal evaluation
 *
 * The weekly business rule is an ordinary evaluator expression over the
 * supplied record and explicit civil coordinates. It shares the canonical
 * registry, AST and record environment with other ManatOS expressions; no
 * availability-specific evaluator, CTX root lookup or operator is needed.
 * Exception membership is relational interval selection, not a CTX callback
 * that searches unrelated records. The consumer must supply the complete,
 * authorized aggregate (the same invariant used by the Save transaction).
 * ---------------------------------------------------------------------- */

interface AvailabilityClock {
  readonly date: string;
  readonly weekday: number;
  readonly minute: number;
}

const clockExpression = compileExpression(
  '[DateTimeLocalDate(instant), CalendarWeekday(DateTimeLocalDate(instant)), DateTimeLocalMinute(instant)]',
);

// Validity clips every instant, including the early-morning continuation of
// an overnight shift that starts on a selected preceding weekday. Calendar
// weekday arithmetic is Monday-first and both hour boundaries are half-open.
const normalAvailabilityExpression = compileExpression(`
  enabled && CalendarDateInRange(date, validFrom, validUntil) &&
  (startTime < endTime
    ? StrCharAt(weekdays, weekday) == 'Y' && minute >= startTime && minute < endTime
    : (StrCharAt(weekdays, weekday) == 'Y' && minute >= startTime)
      || (StrCharAt(weekdays, (weekday + 6) % 7) == 'Y' && minute < endTime))
`);

const evaluationOptions = { environment: recordEvalEnvironment };

function availabilityClock(instant: number): AvailabilityClock {
  const scope = { instant };
  // This internal compiled expression has a fixed three-scalar result;
  // the registered functions reject invalid instants before returning it.
  const [date, weekday, minute] = evaluateCompiledExpression(
    clockExpression,
    scope,
    scope,
    { source: 'other', purpose: 'Resolve operational civil coordinates' },
    evaluationOptions,
  ) as [string, number, number];
  return { date, weekday, minute };
}

function normallyAvailable(
  pattern: Readonly<AvailabilityPattern>,
  clock: AvailabilityClock,
): boolean {
  const scope = { ...pattern, ...clock };
  return (
    evaluateCompiledExpression(
      normalAvailabilityExpression,
      scope,
      scope,
      { source: 'other', purpose: 'Evaluate normal availability' },
      evaluationOptions,
    ) === true
  );
}

type OptionalAvailabilityPattern = Readonly<AvailabilityPattern> | null;
type AvailabilityExceptions = readonly Readonly<AvailabilityExceptionValue>[];

function assertNoOrphanExceptions(exceptions: AvailabilityExceptions): void {
  if (exceptions.length)
    throw new ValidationAppError('Availability exceptions require an Availability record.');
}

/**
 * Prepare the explicit civil coordinates once for a point-in-time query.
 * The returned predicate admits/validates each complete aggregate before using
 * it; the caller must supply the complete membership, not a prefiltered editor
 * projection. A missing schedule is unavailable; a matching exception
 * overrides normal hours regardless of its weekday.
 */
export function createAvailabilityInstantPredicate(instant: number) {
  const clock = availabilityClock(instant);
  return (pattern: OptionalAvailabilityPattern, exceptions: AvailabilityExceptions): boolean => {
    if (pattern === null) {
      assertNoOrphanExceptions(exceptions);
      return false;
    }
    const { valid, ranges } = validatedAvailabilityIntervals(pattern, exceptions);
    if (instant < valid.from || instant >= valid.until) return false;
    // Opposite overlaps are prohibited during aggregate validation. Any match
    // therefore gives the same answer, including same-polarity overlaps.
    const override = ranges.find((range) => range.from <= instant && instant < range.until);
    return override ? override.available : normallyAvailable(pattern, clock);
  };
}

/** Entry/domain convenience for a single instant; batch queries use the prepared predicate. */
export function isAvailableAt(
  pattern: OptionalAvailabilityPattern,
  exceptions: AvailabilityExceptions,
  instant: number,
): boolean {
  return createAvailabilityInstantPredicate(instant)(pattern, exceptions);
}

const minuteMs = 60_000;

/** A contiguous run of real minutes whose civil clock increases one-for-one.
 * A forward/backward DST discontinuity starts a new run, not a fabricated or
 * discarded civil interval. Runs are private immutable query preparation. */
interface AvailabilityDayRun extends AvailabilityInterval {
  readonly clock: AvailabilityClock;
}

function availabilityDay(date: string): AvailabilityInterval & {
  readonly runs: readonly AvailabilityDayRun[];
} {
  if (!isCanonicalDateFieldValue(date))
    throw new ValidationAppError('Invalid Availability query date.');
  const from = localDayStart(date);
  const until = nextLocalDayStart(date);
  if (
    !Number.isFinite(from) ||
    !Number.isFinite(until) ||
    until < from ||
    from % minuteMs !== 0 ||
    until % minuteMs !== 0 ||
    until - from > 26 * 60 * minuteMs
  )
    throw new ValidationAppError('Unsupported operational calendar day.');

  // Inspect the bounded real-minute grid once per requested civil day. Verify
  // both cell edges: this release supports contemporary minute-aligned civil
  // calendars (including ordinary DST folds/gaps), not historical sub-minute
  // transitions. A skipped day has no cells and cannot have availability.
  const runs: AvailabilityDayRun[] = [];
  for (let cursor = from; cursor < until; cursor += minuteMs) {
    const clock = availabilityClock(cursor);
    const last = availabilityClock(cursor + minuteMs - 1);
    if (
      clock.date !== date ||
      last.date !== date ||
      !Number.isInteger(clock.minute) ||
      Math.floor(last.minute) !== clock.minute ||
      last.weekday !== clock.weekday
    )
      throw new ValidationAppError('Unsupported operational calendar minute.');
    const previous = runs[runs.length - 1];
    if (previous && clock.minute === previous.clock.minute + (cursor - previous.from) / minuteMs) {
      runs[runs.length - 1] = { ...previous, until: cursor + minuteMs };
    } else {
      runs.push({ from: cursor, until: cursor + minuteMs, clock });
    }
  }
  return { from, until, runs };
}

/** True iff any positive-duration part of an interval remains after removing
 * sorted negative overrides. Touching/overlapping intervals cover continuously;
 * even a millisecond gap counts. No duration rounding or per-minute exception
 * sampling, and no mutation of the validated exception records. */
function hasUncoveredTime(
  from: number,
  until: number,
  ranges: readonly AvailabilityOverride[],
): boolean {
  if (from >= until) return false;
  let cursor = from;
  for (const range of ranges) {
    if (range.available || range.until <= cursor) continue;
    if (range.from > cursor) return true;
    cursor = Math.max(cursor, range.until);
    if (cursor >= until) return false;
  }
  return true;
}

/**
 * Prepare a date-only predicate once for all candidates. "Available on a date"
 * means any actual positive-duration availability on that date, not guaranteed
 * coverage of a shift. A positive override contributes directly; otherwise
 * evaluate the SAME normal expression for each constant portion of a civil
 * run. Whole-minute normal hours can only change at startTime, endTime or a
 * clock discontinuity already represented by a separate run. Splitting there
 * removes the need to execute the AST 1,440 times per candidate.
 *
 * The caller must execute this on the authoritative operational host; no
 * facility for arbitrary per-record timezones or full-shift coverage is added.
 */
export function createAvailabilityDatePredicate(date: string) {
  const day = availabilityDay(date);
  return (pattern: OptionalAvailabilityPattern, exceptions: AvailabilityExceptions): boolean => {
    if (pattern === null) {
      assertNoOrphanExceptions(exceptions);
      return false;
    }
    const { valid, ranges } = validatedAvailabilityIntervals(pattern, exceptions);
    const from = Math.max(day.from, valid.from);
    const until = Math.min(day.until, valid.until);
    if (from >= until) return false;
    if (ranges.some((range) => range.available && range.from < until && from < range.until))
      return true;

    for (const run of day.runs) {
      const start = Math.max(run.from, from);
      const end = Math.min(run.until, until);
      if (start >= end) continue;

      // Map the two civil normal-hour boundaries into this real-time run.
      // An overnight pattern has the SAME boundaries; its weekday/early-late
      // semantics are decided exclusively by the normal evaluator expression.
      const boundaries = [start, end];
      for (const minute of [pattern.startTime, pattern.endTime]) {
        const boundary = run.from + (minute - run.clock.minute) * minuteMs;
        if (start < boundary && boundary < end) boundaries.push(boundary);
      }
      boundaries.sort((a, b) => a - b);
      for (let index = 1; index < boundaries.length; index += 1) {
        const segmentFrom = boundaries[index - 1]!;
        const segmentUntil = boundaries[index]!;
        const clock = {
          ...run.clock,
          minute: run.clock.minute + (segmentFrom - run.from) / minuteMs,
        };
        if (
          normallyAvailable(pattern, clock) &&
          hasUncoveredTime(segmentFrom, segmentUntil, ranges)
        )
          return true;
      }
    }
    return false;
  };
}

/** Single-aggregate civil-day convenience; use the prepared predicate for candidate queries. */
export function isAvailableOnDate(
  pattern: OptionalAvailabilityPattern,
  exceptions: AvailabilityExceptions,
  date: string,
): boolean {
  return createAvailabilityDatePredicate(date)(pattern, exceptions);
}
