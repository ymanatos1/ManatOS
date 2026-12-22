import type { UiChangeReport } from '../../components/common/change-report/change-report.js';
import { equivalentCalculatedValue, type MetadataLanguage } from '@manatos/shared/modern';

/** Persistent outage recovery is independent of ReSignIn and Save.
 * Classification belongs to the existing semantic Surface definition/owner.
 * An undeclared Surface must block recovery, never be silently omitted. */
export type UiSurfaceRecoveryPolicy = 'recoverable' | 'excluded' | 'unclassified';

/** Explicit semantic data only, including missing-vs-undefined Field values
 * and owned immutable image bytes. No runtime objects or callbacks. */
export type UiRecoveryValue =
  | null
  | undefined
  | boolean
  | number
  | string
  | Blob
  | readonly UiRecoveryValue[]
  | UiRecoveryRecord;

export interface UiRecoveryRecord {
  readonly [key: string]: UiRecoveryValue;
}

/** An owner projects its normal opening intent and its own user state.
 * Capture clean Surfaces too. Never serialize CTX namespaces, cached grants,
 * credentials, protected operation inputs, or pending Save submissions. */
export interface UiSurfaceRecoverySnapshot {
  readonly invocation: UiRecoveryRecord;
  readonly state: UiRecoveryRecord;
  readonly hasChanges: boolean;
}

/** Outage capture preserves pending query intent; replay readiness requires fresh initialization. */
export type UiSurfaceRecoveryCapturePurpose = 'outage' | 'replay';

export type UiSurfaceRecoveryCapture =
  | { readonly status: 'captured'; readonly snapshot: UiSurfaceRecoverySnapshot }
  | {
      readonly status: 'blocked';
      readonly reason:
        'sensitive-input' | 'operation-in-progress' | 'not-ready' | 'incomplete-state';
    };

/** One capability per physical Surface. Embedded/renderer owners contribute
 * through that capability, not a second registry or duplicate draft model.
 * Reopening and normal initialization are the caller's responsibility.
 * Apply through normal semantic edit APIs; verify independently against actual
 * owner state. Neither method may perform a business commit. */
export interface UiSurfaceRecoveryCapability {
  capture(
    purpose?: UiSurfaceRecoveryCapturePurpose,
  ): UiSurfaceRecoveryCapture | Promise<UiSurfaceRecoveryCapture>;
  apply(state: UiRecoveryRecord, invocation: UiRecoveryRecord): void | Promise<void>;
  verify(state: UiRecoveryRecord, invocation: UiRecoveryRecord): boolean | Promise<boolean>;
  report?(language: MetadataLanguage): UiChangeReport | null;
}

/** Shared apply/verify sequence for native and ordinary Page owners.
 * Guard the live physical identity and authorization across each await. */
export async function verifyUiSurfaceRecovery(
  capability: UiSurfaceRecoveryCapability,
  snapshot: UiSurfaceRecoverySnapshot,
  guard: () => void,
): Promise<void> {
  const expected = cloneUiSurfaceRecoverySnapshot(snapshot);
  guard();
  const verified = await capability.verify(expected.state, expected.invocation);
  guard();
  if (verified !== true) throw new Error('UI Surface recovery verification failed');
}

export async function restoreUiSurfaceRecovery(
  capability: UiSurfaceRecoveryCapability,
  snapshot: UiSurfaceRecoverySnapshot,
  guard: () => void,
): Promise<void> {
  const expected = cloneUiSurfaceRecoverySnapshot(snapshot);
  guard();
  await capability.apply(structuredClone(expected.state), structuredClone(expected.invocation));
  await verifyUiSurfaceRecovery(capability, expected, guard);
}

/** Check the newly authorized opening before any draft or resource is installed. */
export function assertUiRecoveryInvocation(
  actual: UiRecoveryRecord,
  expected: UiRecoveryRecord,
): void {
  if (!equivalentCalculatedValue(actual, expected)) throw new Error('Recovery invocation changed');
}

function invalidValue(): never {
  throw new Error('Invalid semantic recovery value');
}

function isRecord(value: unknown): value is UiRecoveryRecord {
  return (
    value !== null &&
    typeof value === 'object' &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

/** Reject unsupported values instead of silently losing them via JSON or
 * structured-clone coercion. This is a structural check, not a secret filter:
 * the owning adapter must explicitly allowlist its semantic fields. */
function assertRecoveryValue(value: unknown, ancestors: Set<object>): void {
  if (
    value === null ||
    value === undefined ||
    typeof value === 'string' ||
    typeof value === 'boolean'
  )
    return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) invalidValue();
    return;
  }
  if (typeof value !== 'object' || ancestors.has(value)) invalidValue();
  if (typeof Blob !== 'undefined' && Object.getPrototypeOf(value) === Blob.prototype) {
    // A genuine Blob carries immutable bytes. Browser Blobs have no own
    // keys; Node's implementation has native symbol slots. Reject additions
    // which structuredClone would otherwise discard, and reject File handles.
    const nativeKeys = Reflect.ownKeys(new Blob());
    const keys = Reflect.ownKeys(value);
    if (keys.length !== nativeKeys.length || keys.some((key) => !nativeKeys.includes(key)))
      invalidValue();
    Blob.prototype.slice.call(value, 0, 0);
    return;
  }
  const array = Array.isArray(value);
  if (array ? Object.getPrototypeOf(value) !== Array.prototype : !isRecord(value)) invalidValue();
  ancestors.add(value);
  try {
    const keys = Reflect.ownKeys(value);
    if (array && keys.length !== value.length + 1) invalidValue();
    for (const key of keys) {
      if (array && key === 'length') continue;
      if (typeof key !== 'string') invalidValue();
      if (array && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length)) invalidValue();
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !('value' in descriptor)) invalidValue();
      assertRecoveryValue(descriptor.value, ancestors);
    }
  } finally {
    ancestors.delete(value);
  }
}

/** Shared structural admission for semantic data, including complete packages. */
export function assertUiRecoveryValue(value: unknown): asserts value is UiRecoveryValue {
  assertRecoveryValue(value, new Set());
}

/** Check the owner contract after structural admission of the semantic data. */
export function assertUiSurfaceRecoverySnapshotShape(
  snapshot: unknown,
): asserts snapshot is UiSurfaceRecoverySnapshot {
  if (
    !isRecord(snapshot) ||
    Object.keys(snapshot).length !== 3 ||
    !Object.hasOwn(snapshot, 'invocation') ||
    !Object.hasOwn(snapshot, 'state') ||
    !Object.hasOwn(snapshot, 'hasChanges') ||
    !isRecord(snapshot.invocation) ||
    !isRecord(snapshot.state) ||
    typeof snapshot.hasChanges !== 'boolean'
  ) {
    invalidValue();
  }
}

/** The detached snapshot is the only value handed to persistence/replay.
 * Do not use this helper to project arbitrary live runtime state. */
export function cloneUiSurfaceRecoverySnapshot(
  snapshot: UiSurfaceRecoverySnapshot,
): UiSurfaceRecoverySnapshot {
  assertUiRecoveryValue(snapshot);
  assertUiSurfaceRecoverySnapshotShape(snapshot);
  return structuredClone(snapshot);
}

/** Admit the one shared capture result contract at a physical or ordinary
 * Page owner boundary. Blocked owners never become empty clean snapshots. */
export function cloneUiSurfaceRecoveryCapture(
  result: UiSurfaceRecoveryCapture,
): UiSurfaceRecoveryCapture {
  if (result?.status === 'captured')
    return { status: 'captured', snapshot: cloneUiSurfaceRecoverySnapshot(result.snapshot) };
  if (
    result?.status === 'blocked' &&
    ['sensitive-input', 'operation-in-progress', 'not-ready', 'incomplete-state'].includes(
      result.reason,
    )
  )
    return { status: 'blocked', reason: result.reason };
  throw new Error('Invalid UI Surface recovery capture result');
}

/** Recovery storage verification must additionally compare immutable bytes.
 * Ordinary semantic equality already covers all admitted non-Blob values. */
export async function equalUiRecoveryBlobs(left: Blob, right: Blob): Promise<boolean> {
  if (left === right) return true;
  if (left.size !== right.size || left.type !== right.type) return false;
  const a = new Uint8Array(await left.arrayBuffer());
  const b = new Uint8Array(await right.arrayBuffer());
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/** Compare admitted semantic projections without JSON coercion or ignoring
 * Blob bytes. Traverse immutable data, never runtime owners or raw CTX. */
export async function equalUiRecoveryData(left: unknown, right: unknown): Promise<boolean> {
  if (!equivalentCalculatedValue(left, right)) return false;
  const blobs: [Blob, Blob][] = [];
  function collect(a: unknown, b: unknown): boolean {
    if (a instanceof Blob || b instanceof Blob) {
      if (!(a instanceof Blob && b instanceof Blob)) return false;
      blobs.push([a, b]);
    } else if (a !== null && typeof a === 'object' && b !== null && typeof b === 'object') {
      const first = a as Record<string, unknown>,
        second = b as Record<string, unknown>;
      for (const key of Object.keys(first)) if (!collect(first[key], second[key])) return false;
    }
    return true;
  }
  if (!collect(left, right)) return false;
  for (const [a, b] of blobs) if (!(await equalUiRecoveryBlobs(a, b))) return false;
  return true;
}
