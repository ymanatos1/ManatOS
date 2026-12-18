import { AppError } from '@manatos/shared/errors/app-error';
import {
  classifyUiTransportFailure,
  subscribeUiConnectivityFailure,
  UiTransportFailure,
  withUiRequestDeadline,
  type UiTransportDiagnostic,
  type UiTransportFailureKind,
} from '../api/transport-failure.js';
import {
  UiBootstrapResponseError,
  type UiBootstrapClient,
  type UiBootstrapState,
} from './ui-bootstrap.js';
import type { UiBrowserSessionStatus } from '../browser/auth-client.js';

export interface UiBootstrapProbeFailure {
  readonly stage: 'health' | 'bootstrap';
  readonly kind: UiTransportFailureKind | 'http' | 'invalid-response' | 'not-alive';
  readonly transport?: UiTransportDiagnostic;
}

type ProbeResult =
  { bootstrap: UiBootstrapState } | { failure: UiBootstrapProbeFailure; healthVerified: boolean };

function probeFailure(
  stage: UiBootstrapProbeFailure['stage'],
  error: unknown,
): UiBootstrapProbeFailure {
  if (error instanceof UiTransportFailure) {
    return Object.freeze({ stage, kind: error.diagnostic.kind, transport: error.diagnostic });
  }
  const kind =
    error instanceof UiBootstrapResponseError
      ? 'invalid-response'
      : error instanceof AppError
        ? 'http'
        : classifyUiTransportFailure(error).kind;
  return Object.freeze({ stage, kind });
}

/** Last verified API liveness and bootstrap readiness, independent of host session validity. */
export interface UiBootstrapRuntimeState {
  /** null until the first bootstrap verification; false after a verified failure. */
  ready: boolean | null;
  serverAlive: boolean;
  bootstrap: UiBootstrapState | null;
  consecutiveFailures: number;
  unavailable: boolean;
  /** A request failed, but the next authoritative check has not completed. */
  suspect: boolean;
  /** Bounded evidence for the latest failed verification, never raw errors or payloads. */
  lastProbeFailure?: UiBootstrapProbeFailure;
}

export function uiBootstrapConnectionBlocked(state: UiBootstrapRuntimeState): boolean {
  return (
    state.suspect || state.consecutiveFailures > 0 || state.unavailable || state.ready === false
  );
}

/** A mutation attempt may use only the current verified host-session generation. */
export function uiMutationDispatchGeneration(
  state: UiBootstrapRuntimeState,
  status: UiBrowserSessionStatus,
  outage: boolean,
  pendingLogout: boolean,
  generation: number,
  sessionVerified: boolean,
): number | null {
  return status === 'authenticated' &&
    sessionVerified &&
    !outage &&
    !pendingLogout &&
    !uiBootstrapConnectionBlocked(state)
    ? generation
    : null;
}

/** Shared host transition decisions; existing host/session owners perform the effects. */
export function uiBootstrapRecoveryTransition(
  previous: UiBootstrapRuntimeState,
  current: UiBootstrapRuntimeState,
  outage: boolean,
  sessionStatus: UiBrowserSessionStatus,
  verified = false,
):
  'suspend-outage' | 'suspend-transport' | 'reverify' | 'recover-outage' | 'refresh-outage' | null {
  const wasBlocked = uiBootstrapConnectionBlocked(previous);
  const blocked = uiBootstrapConnectionBlocked(current);
  if (
    (current.unavailable && (!outage || !previous.unavailable)) ||
    (outage && !wasBlocked && blocked)
  )
    return 'suspend-outage';
  if (!outage && !wasBlocked && blocked) return 'suspend-transport';
  if (!outage && wasBlocked && !blocked && current.serverAlive && sessionStatus === 'unverified')
    return 'reverify';
  // Recover through the same host action as Retry. A fresh verification can
  // also retry incomplete host recovery, but never reopen a dismissed ReSignIn.
  if (outage && verified && !blocked && current.serverAlive && sessionStatus !== 'interrupted')
    return 'recover-outage';
  return outage &&
    (wasBlocked !== blocked ||
      previous.serverAlive !== current.serverAlive ||
      previous.ready !== current.ready ||
      previous.unavailable !== current.unavailable)
    ? 'refresh-outage'
    : null;
}

/** A transient failure invalidates an interrupted verification without discarding its owner. */
export function uiTransportSessionSuspension(
  status: UiBrowserSessionStatus,
  outage: boolean,
  pendingLogout: boolean,
): 'invalidate' | 'suspend' | null {
  if (outage || pendingLogout) return null;
  if (status === 'interrupted') return 'invalidate';
  return status === 'authenticated' || status === 'restoring' ? 'suspend' : null;
}

export function uiBootstrapHeaderStatus(
  state: UiBootstrapRuntimeState,
): 'checking' | 'retrying' | 'online' | 'offline' {
  if (state.unavailable) return 'offline';
  if (state.suspect) return 'checking';
  if (state.consecutiveFailures > 0) return 'retrying';
  return state.serverAlive ? 'online' : 'checking';
}

/** The outage surface describes current evidence, not the original failure forever. */
export function uiBootstrapOutageCaption(
  state: UiBootstrapRuntimeState,
): 'ManatOsUnresponsive' | 'BootstrapUnavailable' | 'ManatOsRecoveryPending' {
  if (state.unavailable) return 'ManatOsUnresponsive';
  if (state.serverAlive && state.ready === false) return 'BootstrapUnavailable';
  return 'ManatOsRecoveryPending';
}

export type UiBootstrapStateListener = (state: UiBootstrapRuntimeState, verified: boolean) => void;
type ProbeKind = 'bootstrap' | 'heartbeat' | 'retry';
interface ActiveProbe {
  controller: AbortController;
  completion: Promise<boolean>;
  settle: (success: boolean) => void;
}

export interface UiBootstrapRuntimeOptions {
  heartbeatMilliseconds?: number;
  bootstrapRefreshHeartbeats?: number;
  failureThreshold?: number;
  probeTimeoutMilliseconds?: number;
}

export class UiBootstrapRuntime {
  private state: UiBootstrapRuntimeState = {
    ready: null,
    serverAlive: false,
    bootstrap: null,
    consecutiveFailures: 0,
    unavailable: false,
    suspect: false,
  };

  private readonly listeners = new Set<UiBootstrapStateListener>();
  private readonly heartbeatMilliseconds: number;
  private readonly bootstrapRefreshHeartbeats: number;
  private readonly failureThreshold: number;
  private readonly probeTimeoutMilliseconds: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private unsubscribeConnectivity: (() => void) | null = null;
  private successfulHeartbeats = 0;
  private running = false;
  private check: ActiveProbe | null = null;
  private nextOutageCheckAt = 0;
  private lastHintCheck = -Infinity;
  private environmentListeners: AbortController | null = null;
  private pageSuspended = false;
  private frozen = false;
  private paused = false;
  private lastEnvironmentObservation = 0;

  private environmentAvailable(): boolean {
    return (
      !this.pageSuspended &&
      !this.frozen &&
      (typeof document === 'undefined' || !document.hidden) &&
      (typeof navigator === 'undefined' || navigator.onLine !== false)
    );
  }

  // A missed scheduling interval retires obsolete probe results, not the
  // verified session. Allow jitter and the full health/bootstrap budget.
  private environmentStale(now: number): boolean {
    if (!this.environmentListeners) return false;
    const elapsed = now - this.lastEnvironmentObservation;
    return (
      elapsed < 0 ||
      elapsed >= Math.max(2 * this.heartbeatMilliseconds, 2 * this.probeTimeoutMilliseconds)
    );
  }

  private retireCheck(): void {
    const check = this.check;
    this.check = null;
    check?.controller.abort();
    check?.settle(false);
  }

  /** Return true only when an interrupted environment becomes eligible again. */
  private reconcileEnvironment(): boolean {
    const now = Date.now();
    const available = this.environmentAvailable();
    const wasPaused = this.paused;
    const stale = this.environmentStale(now);
    this.paused = !available;
    this.lastEnvironmentObservation = now;
    if (!available || wasPaused || stale) this.retireCheck();
    // Visibility, freezing and scheduling gaps only control probe ownership.
    // Explicit network loss still blocks access until verified recovery.
    if (
      this.state.ready &&
      !uiBootstrapConnectionBlocked(this.state) &&
      typeof navigator !== 'undefined' &&
      navigator.onLine === false
    )
      this.setState({ ...this.state, suspect: true });
    return available && (wasPaused || stale);
  }

  private readonly environmentChanged = (): void => {
    if (!this.running) return;
    if (this.reconcileEnvironment()) void this.verify('heartbeat', true);
  };

  private startEnvironmentMonitoring(): void {
    this.pageSuspended = false;
    this.frozen = false;
    this.paused = !this.environmentAvailable();
    this.lastEnvironmentObservation = Date.now();
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const listeners = new AbortController();
    this.environmentListeners = listeners;
    const options = { signal: listeners.signal };
    document.addEventListener('visibilitychange', this.environmentChanged, options);
    window.addEventListener('online', this.environmentChanged, options);
    window.addEventListener('offline', this.environmentChanged, options);
    window.addEventListener(
      'pagehide',
      () => {
        this.pageSuspended = true;
        this.environmentChanged();
      },
      options,
    );
    window.addEventListener(
      'pageshow',
      () => {
        this.pageSuspended = false;
        this.frozen = false;
        this.environmentChanged();
      },
      options,
    );
    document.addEventListener(
      'freeze',
      () => {
        this.frozen = true;
        this.environmentChanged();
      },
      options,
    );
    document.addEventListener(
      'resume',
      () => {
        this.frozen = false;
        this.environmentChanged();
      },
      options,
    );
  }

  constructor(
    private readonly client: UiBootstrapClient,
    options: UiBootstrapRuntimeOptions = {},
  ) {
    this.heartbeatMilliseconds = options.heartbeatMilliseconds ?? 30_000;
    this.bootstrapRefreshHeartbeats = options.bootstrapRefreshHeartbeats ?? 10;
    this.failureThreshold = Math.max(1, options.failureThreshold ?? 3);
    this.probeTimeoutMilliseconds = options.probeTimeoutMilliseconds ?? 10_000;
  }

  snapshot(): UiBootstrapRuntimeState {
    return this.state;
  }

  subscribe(listener: UiBootstrapStateListener): () => void {
    this.listeners.add(listener);
    listener(this.state, false);
    return () => this.listeners.delete(listener);
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.lastHintCheck = -Infinity;
    this.nextOutageCheckAt = 0;
    this.startEnvironmentMonitoring();
    this.unsubscribeConnectivity = subscribeUiConnectivityFailure(() => this.transportFailed());
    // Install the timer before awaiting startup: stop/restart cannot leave a
    // previous startup continuation owning a second timer.
    this.timer = setInterval(() => void this.verify('heartbeat'), this.heartbeatMilliseconds);
    await this.verify('bootstrap');
  }

  stop(): void {
    this.running = false;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.unsubscribeConnectivity?.();
    this.unsubscribeConnectivity = null;
    this.environmentListeners?.abort();
    this.environmentListeners = null;
    this.retireCheck();
  }

  /** A failed business request immediately blocks verified access, but does
   * not count as a failed health check. Concurrent failures share one probe. */
  private transportFailed(): void {
    if (!this.running || uiBootstrapConnectionBlocked(this.state)) return;
    this.setState({ ...this.state, suspect: true });
    this.checkHint();
  }

  private checkHint(): void {
    if (!this.running || this.paused || this.check || !this.state.suspect || this.state.unavailable)
      return;
    // A healthy API with an unavailable UI host must not create a tight
    // session-restore / connectivity-probe loop. The heartbeat is the fallback.
    const now = Date.now();
    if (now - this.lastHintCheck < this.heartbeatMilliseconds) return;
    void this.verify('heartbeat');
  }

  /** Manual Retry bypasses outage backoff and joins the current probe, if any. */
  retry(): Promise<boolean> {
    return this.verify('retry');
  }

  private markFailure(failure: UiBootstrapProbeFailure, healthVerified: boolean): void {
    this.successfulHeartbeats = 0;
    if (failure.stage === 'bootstrap') {
      // A healthy /health response is not invalidated by a failed service
      // configuration read. Retain the last bootstrap for display only.
      if (healthVerified) this.nextOutageCheckAt = 0;
      this.setState({
        ...this.state,
        ready: false,
        serverAlive: healthVerified || this.state.serverAlive,
        suspect: false,
        consecutiveFailures: healthVerified ? 0 : this.state.consecutiveFailures,
        unavailable: healthVerified ? false : this.state.unavailable,
        lastProbeFailure: failure,
      });
      return;
    }
    const consecutiveFailures = this.state.consecutiveFailures + 1;
    const unavailable = this.state.unavailable || consecutiveFailures >= this.failureThreshold;
    if (unavailable) {
      // Keep the existing heartbeat owner. Back off to two, then at most four
      // heartbeat intervals, without a second timer or an indefinite latch.
      const intervals =
        2 ** Math.min(2, Math.max(1, consecutiveFailures - this.failureThreshold + 1));
      this.nextOutageCheckAt = Date.now() + intervals * this.heartbeatMilliseconds;
    }
    this.setState({
      ...this.state,
      serverAlive: false,
      suspect: false,
      consecutiveFailures,
      lastProbeFailure: failure,
      unavailable,
    });
  }

  private verify(kind: ProbeKind, resumed = false): Promise<boolean> {
    if (!this.running) return Promise.resolve(false);
    resumed = this.reconcileEnvironment() || resumed;
    if (!this.running || this.paused) return Promise.resolve(false);
    if (this.check) return this.check.completion;
    if (
      this.state.unavailable &&
      kind === 'heartbeat' &&
      !resumed &&
      Date.now() < this.nextOutageCheckAt
    )
      return Promise.resolve(false);
    let settle!: (success: boolean) => void;
    let reject!: (error: unknown) => void;
    const completion = new Promise<boolean>((resolve, fail) => {
      settle = resolve;
      reject = fail;
    });
    const check: ActiveProbe = { controller: new AbortController(), completion, settle };
    this.check = check;
    void this.executeCheck(kind, check).then(settle, reject);
    return completion;
  }

  private async executeCheck(kind: ProbeKind, check: ActiveProbe): Promise<boolean> {
    const ownsCheck = () => this.running && this.check === check;
    const current = () =>
      ownsCheck() && this.environmentAvailable() && !this.environmentStale(Date.now());
    const wasSuspect = this.state.suspect;
    if (wasSuspect) this.lastHintCheck = Date.now();
    try {
      const result = await this.probe(kind, check.controller.signal, current, wasSuspect);
      if (!current() || !result) return false;
      if ('failure' in result) {
        this.markFailure(result.failure, result.healthVerified);
        return false;
      }
      // A hint arriving during a previously started check needs a check that
      // began after that hint. An older success cannot clear it.
      if (!wasSuspect && this.state.suspect) return false;
      this.nextOutageCheckAt = 0;
      this.setState(
        {
          ready: true,
          serverAlive: true,
          bootstrap: result.bootstrap,
          consecutiveFailures: 0,
          unavailable: false,
          suspect: false,
        },
        true,
      );
      return true;
    } finally {
      if (ownsCheck()) {
        this.check = null;
        this.environmentChanged();
        this.checkHint();
      }
    }
  }

  private async probe(
    kind: ProbeKind,
    signal: AbortSignal,
    current: () => boolean,
    wasSuspect: boolean,
  ): Promise<ProbeResult | null> {
    let stage: UiBootstrapProbeFailure['stage'] = 'health';
    let healthVerified = false;
    try {
      if (kind !== 'bootstrap') {
        const health = await withUiRequestDeadline(
          signal,
          this.probeTimeoutMilliseconds,
          (requestSignal) => this.client.health(requestSignal),
        );
        if (!current()) return null;
        if (!health.alive)
          return { failure: Object.freeze({ stage, kind: 'not-alive' }), healthVerified };
        healthVerified = true;
        this.successfulHeartbeats += 1;
      }
      let bootstrap = this.state.bootstrap;
      if (
        kind !== 'heartbeat' ||
        this.state.unavailable ||
        !this.state.serverAlive ||
        !this.state.ready ||
        wasSuspect ||
        !bootstrap ||
        this.successfulHeartbeats >= this.bootstrapRefreshHeartbeats
      ) {
        stage = 'bootstrap';
        bootstrap = await withUiRequestDeadline(
          signal,
          this.probeTimeoutMilliseconds,
          (requestSignal) => this.client.load(requestSignal),
        );
        if (!current()) return null;
        if (!bootstrap.server.alive)
          return { failure: Object.freeze({ stage, kind: 'not-alive' }), healthVerified };
        this.successfulHeartbeats = 0;
      }
      return { bootstrap };
    } catch (error) {
      // A retired owner never contributes a failed verification. A cancellation
      // from elsewhere, while still current, is an unsuccessful verification.
      return current() ? { failure: probeFailure(stage, error), healthVerified } : null;
    }
  }

  private setState(state: UiBootstrapRuntimeState, verified = false): void {
    if (!this.running) return;
    const previous = this.state;
    const unchanged =
      state.ready === previous.ready &&
      state.serverAlive === previous.serverAlive &&
      state.bootstrap === previous.bootstrap &&
      state.consecutiveFailures === previous.consecutiveFailures &&
      state.unavailable === previous.unavailable &&
      state.suspect === previous.suspect &&
      state.lastProbeFailure === previous.lastProbeFailure;
    if (unchanged && !verified) return;
    // Host recovery may still be incomplete after connectivity is restored.
    // Notify it on a completed verification, preserving unchanged state identity.
    if (!unchanged) this.state = state;
    const published = this.state;
    for (const listener of this.listeners) {
      try {
        listener(published, verified);
      } catch {
        // A broken presentation observer is not evidence that the API is down.
        console.warn('[ManatOS UI] Connectivity state observer failed.');
      }
    }
  }
}
