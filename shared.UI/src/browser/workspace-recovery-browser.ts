import type { Ctx2ApplicationState } from '../runtime/ctx2-application-state.js';
import { UiWorkspaceOutageRecovery } from '../runtime/surface/workspace-outage-recovery.js';
import {
  UiWorkspaceRecoveryReplay,
  type UiWorkspaceReplayHost,
  type UiWorkspaceReplayResult,
  type UiWorkspaceRecoverySelection,
} from '../runtime/surface/workspace-recovery-replay.js';
import type { UiSurfaceHandle, UiSurfaceManager } from '../runtime/surface/uiSurfaceManager.js';

export interface UiBrowserWorkspaceRecoveryHost extends Omit<
  UiWorkspaceReplayHost,
  'hold' | 'resume'
> {
  /** Synchronously suspend normal navigation and input; invalidate late page
   * presentations, but leave the live owners intact until the coordinator retires them. */
  gate(blocked: boolean): void;
  /** Invalidate old host authentication/session requests, without clearing CTX. */
  suspendSession(): void;
  /** Clear the host's old local session identity after canonical retirement. */
  sessionRetired(): void | Promise<void>;
  readonly surfaces: UiSurfaceManager;
  prepareProposal(): void | Promise<void>;
  promoted?(restored: boolean): void;
  /** Commit the successfully reconstructed Page history using ordinary host history. */
  commitPageHistory(path: string, replace: boolean): void;
}

/** One shared browser lifecycle/presentation. The two shells own only their
 * actual session, routes and renderer mechanics. No new popup/window or draft. */
export class UiBrowserWorkspaceRecovery {
  #capture: UiWorkspaceOutageRecovery | null = null;
  #replay: UiWorkspaceRecoveryReplay | null = null;
  #outageFlight: Promise<boolean> | null = null;
  #discoveryFlight: Promise<void> | null = null;
  #blocked = false;
  #retired = false;
  #generation: number | null = null;
  #outage = false;
  #sessionSuspended = false;
  #popup: UiSurfaceHandle | null = null;
  #resumeDefault: (() => void) | null = null;
  #pagePaths: string[] = [];
  constructor(
    private readonly state: Ctx2ApplicationState,
    private readonly host: UiBrowserWorkspaceRecoveryHost,
  ) {}
  get needsDiscovery(): boolean {
    return this.#generation === null;
  }
  get blocked(): boolean {
    return this.#blocked;
  }
  get outageRetired(): boolean {
    return this.#retired;
  }
  get captureFailureMessage(): string {
    return '@CM.SessionRecoveryIncomplete';
  }
  #gate(blocked: boolean): void {
    this.#blocked = blocked;
    this.host.gate(blocked);
  }
  /** Used synchronously at normal authenticated session publication, before
   * ordinary route observers or a deferred Sign-In destination can mount. */
  holdForSignIn(): void {
    if (!this.#outage) this.#gate(true);
  }
  /** Confirmed API outage only. Replayed-but-unacknowledged data is never captured. */
  captureOutage(): Promise<boolean> {
    if (this.#outageFlight) return this.#outageFlight;
    if (this.#retired) return Promise.resolve(true);
    let resolve!: (retired: boolean) => void;
    const flight = new Promise<boolean>((done) => {
      resolve = done;
    });
    this.#outageFlight = flight;
    this.#outage = true;
    const finish = (retired: boolean) => {
      if (this.#outageFlight === flight) this.#outageFlight = null;
      resolve(retired);
    };
    try {
      this.#closePopup();
      this.#gate(true);
      void this.host.surfaces
        .withBusy(() => this.#captureOutage(), { title: '@CM.CapturingWorkspace' })
        .then(finish, () => finish(false));
    } catch {
      finish(false);
    }
    return flight;
  }
  #suspendSession(): void {
    if (this.#sessionSuspended) return;
    this.host.suspendSession();
    this.#sessionSuspended = true;
  }
  async #captureOutage(): Promise<boolean> {
    try {
      if (this.#replay) {
        this.#suspendSession();
        const interrupted = await this.#replay.interrupt();
        if (interrupted.status === 'blocked') return false;
        this.#replay = null;
        if (!(interrupted.status === 'complete' && interrupted.disposition === 'acknowledged')) {
          this.#suspendSession();
          this.state.setRuntimeUser(null);
          await this.host.retirePresentation();
          if (!this.host.presentationRetired()) return false;
          await this.host.sessionRetired();
          this.#retired = true;
          return true;
        }
      }
      const root = this.state.nativeRoot;
      if (
        !this.#capture &&
        root.preferenceOwnerId &&
        (root.context.getNode('ctx.ui.level') || this.host.ordinaryPage?.())
      ) {
        this.#capture = new UiWorkspaceOutageRecovery(this.state, {
          host: this.host.host,
          freeze: () => this.#suspendSession(),
          ordinaryPage: this.host.ordinaryPage,
          retirePresentation: () => this.host.retirePresentation(),
          presentationRetired: () => this.host.presentationRetired(),
        });
      }
      if (this.#capture) {
        if ((await this.#capture.captureAndRetire()).status !== 'retired') return false;
      } else {
        this.#suspendSession();
        if (root.preferenceOwnerId) this.state.setRuntimeUser(null);
        await this.host.retirePresentation();
        if (!this.host.presentationRetired()) return false;
      }
      await this.host.sessionRetired();
      this.#retired = true;
      return true;
    } catch {
      return false;
    }
  }
  /** Connectivity and host revocation must have succeeded before this call. */
  finishOutage(): void {
    if (!this.#retired) throw new Error('Workspace outage retirement incomplete');
    this.#capture = null;
    this.#replay = null;
    this.#generation = null;
    this.#retired = false;
    this.#outage = false;
    this.#pagePaths = [];
    this.#sessionSuspended = false;
    this.#gate(false);
  }

  /** A ready Page was opened by the normal host. Failed attempts never push
   * browser history; the exact successfully verified Page sequence is committed
   * only when durable authority is acknowledged. */
  recordPage(path: string): void {
    if (!this.#replay || !this.#blocked || this.#outage)
      throw new Error('Workspace recovery Page is not owned');
    this.#pagePaths.push(path);
  }

  /** After normal authentication and disposal of its Sign In Flow. One offer
   * per authenticated runtime, including restoration from a verified session. */
  discover(resumeDefault: () => void): Promise<void> {
    if (this.#discoveryFlight) return this.#discoveryFlight;
    if (this.#outage || !this.state.hasVerifiedSession) return Promise.resolve();
    const generation = this.state.nativeRoot.userSessionGeneration;
    if (this.#generation === generation) return Promise.resolve();
    this.#generation = generation;
    this.#resumeDefault = resumeDefault;
    this.#gate(true);
    const flight = this.#discover(generation, resumeDefault);
    this.#discoveryFlight = flight;
    void flight.then(() => {
      if (this.#discoveryFlight === flight) this.#discoveryFlight = null;
    });
    return flight;
  }
  async #discover(generation: number, resumeDefault: () => void): Promise<void> {
    try {
      if (
        this.#outage ||
        this.#generation !== generation ||
        !this.state.hasVerifiedSession ||
        generation !== this.state.nativeRoot.userSessionGeneration
      )
        return;
      this.#replay = new UiWorkspaceRecoveryReplay(this.state, {
        host: this.host.host,
        hold: () => this.#gate(true),
        prepareContext: async (...args) => {
          this.#pagePaths = [];
          await this.host.retirePresentation();
          args[2].throwIfAborted();
          if (
            this.state.nativeRoot.userSessionGeneration !== generation ||
            !this.host.presentationRetired()
          )
            throw new Error('Sign-In presentation retirement incomplete');
          await this.host.prepareContext(...args);
        },
        open: (...args) => this.host.open(...args),
        ordinaryPage: this.host.ordinaryPage,
        retirePresentation: () => {
          if (this.state.nativeRoot.userSessionGeneration === generation)
            return this.host.retirePresentation();
        },
        presentationRetired: () =>
          this.state.nativeRoot.userSessionGeneration !== generation ||
          this.host.presentationRetired(),
        resume: (restored) => {
          if (this.#outage) return;
          if (restored && this.#pagePaths.length) {
            try {
              this.#pagePaths.forEach((path, index) =>
                this.host.commitPageHistory(path, index === 0),
              );
            } catch {
              // Exact acknowledgement already committed. Never lock or discard its
              // authoritative live owners because the browser refused history.
              try {
                this.host.commitPageHistory(this.#pagePaths.at(-1)!, true);
              } catch {
                /* live workspace remains authoritative */
              }
            }
          }
          this.#pagePaths = [];
          this.#replay = null;
          this.#resumeDefault = null;
          this.#closePopup();
          this.host.promoted?.(restored);
          this.#gate(false);
          if (!restored) resumeDefault();
        },
      });
      const result = await this.#replay.discover();
      await this.#present(result);
    } catch {
      if (!this.#outage)
        await this.#showFailure(() => {
          this.#generation = null;
          void this.discover(resumeDefault);
        });
    }
  }

  /** An ordinary available-API expiry while replaying must not restore a partial
   * workspace. Keep its durable package for a new ordinary authenticated offer. */
  async interruptReplay(): Promise<boolean> {
    this.#generation = null;
    if (!this.#replay) {
      this.#closePopup();
      if (!this.#outage) this.#gate(false);
      return true;
    }
    const result = await this.#replay.interrupt();
    if (result.status === 'blocked') return false;
    this.#replay = null;
    this.#closePopup();
    this.#generation = null;
    if (!this.#outage) this.#gate(false);
    return true;
  }
  #closePopup(): void {
    const popup = this.#popup;
    this.#popup = null;
    if (popup?.isOpen()) popup.close('host');
  }

  async #showFailure(retry: () => void, prepare = true): Promise<void> {
    this.#closePopup();
    if (this.#outage) return;
    if (prepare) {
      try {
        await this.host.prepareProposal();
      } catch {
        /* The message can still be opened. */
      }
    }
    if (this.#outage) return;
    const popup = this.host.surfaces.open('message.error', {
      params: {
        caption: '@CM.RecoveryFailed',
        text: '@CM.RecoveryFailed',
        errorInfo: { userMessage: '@CM.RecoveryFailed', retryable: true },
      },
      events: { retry: 'workspace.retry', cancel: 'workspace.cancel' },
      allowXClosure: false,
      allowBackdropClosure: false,
    });
    this.#popup = popup;
    popup.onEvent((event) => {
      if (this.#popup !== popup) return;
      if (event === 'workspace.retry') {
        this.#closePopup();
        retry();
      } else if (event === 'workspace.cancel' || event === 'disposing') {
        this.#popup = null;
        if (event === 'workspace.cancel' && popup.isOpen()) popup.close('host');
        void this.#cancelFailure();
      }
    });
  }

  async #cancelFailure(): Promise<void> {
    const resume = this.#resumeDefault;
    const generation = this.#generation;
    if (this.#outage) return;
    if (!(await this.interruptReplay())) {
      await this.#showFailure(() => void this.#cancelFailure());
      return;
    }
    if (this.#outage || generation !== this.state.nativeRoot.userSessionGeneration) return;
    this.#generation = generation;
    this.#resumeDefault = null;
    if (!this.#outage && this.state.hasVerifiedSession) resume?.();
  }

  async #action(
    work: () => Promise<UiWorkspaceReplayResult>,
    selection?: UiWorkspaceRecoverySelection,
    retry = work,
  ): Promise<void> {
    if (this.#outage || !this.#replay) return;
    this.#closePopup();
    let result: UiWorkspaceReplayResult | undefined;
    try {
      result = await this.host.surfaces.withBusy(work, { title: '@CM.RecoveringWorkspace' });
      await this.#present(result, selection, 0, retry);
    } catch {
      if (!this.#outage) {
        const verified = result?.status === 'verified' ? result : undefined;
        await this.#showFailure(() => {
          if (verified) void this.#action(async () => verified, selection, retry);
          else void this.#action(retry, selection);
        }, !verified);
      }
    }
  }

  async #present(
    result: UiWorkspaceReplayResult,
    selection?: UiWorkspaceRecoverySelection,
    index = 0,
    retry?: () => Promise<UiWorkspaceReplayResult>,
  ): Promise<void> {
    const replay = this.#replay;
    if (this.#outage || !replay || result.status === 'interrupted') return;
    if (result.status === 'complete') return;
    if (result.status === 'blocked') {
      await this.#showFailure(
        () => void this.#action(retry ?? (() => replay.discover(true)), selection),
      );
      return;
    }
    const offered = result.status === 'offered';
    if (offered) {
      this.#closePopup();
      await this.host.prepareProposal();
    }
    if (this.#outage || this.#replay !== replay) return;
    const offer = offered ? result.offers[index] : null;
    if (offered && !offer) return;
    this.#closePopup();
    const popup = this.host.surfaces.open('semantic.workspaceRecovery', {
      params: {
        recoveryReportKind: offered ? 'proposal' : 'success',
        recoveryMultiple: offered && result.offers.length > 1,
        report: offer?.report ?? (result.status === 'verified' ? result.report : null),
      },
      events: {
        recover: 'workspace.recover',
        forget: 'workspace.forget',
        next: 'workspace.next',
        acknowledge: 'workspace.acknowledge',
      },
      allowXClosure: false,
      allowBackdropClosure: false,
    });
    this.#popup = popup;
    popup.onEvent((event) => {
      if (!popup.isOpen() || this.#popup !== popup) return;
      if (event === 'workspace.recover' && offer)
        void this.#action(() => replay.recover(offer), offer);
      else if (event === 'workspace.forget' && offer)
        void this.#action(() => replay.forget(offer), offer);
      else if (event === 'workspace.next' && offered)
        void this.#present(result, undefined, (index + 1) % result.offers.length).catch(() =>
          this.#showFailure(() => void this.#action(() => replay.discover(true))),
        );
      else if (event === 'workspace.acknowledge' && selection)
        void this.#action(
          () => replay.acknowledge(selection),
          selection,
          () => replay.recover(selection),
        );
    });
  }
}
