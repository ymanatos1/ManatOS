import {
  isAuthorizedPlatformSelection,
  resolveMetadataText,
  type MetadataLanguage,
} from '@manatos/shared/modern';
import {
  entryChangeReport,
  localizedChangeReport,
  type UiChangeNode,
  type UiChangeReport,
} from '../../components/common/change-report/change-report.js';
import { uiInvocationEntityKey } from './invocation.js';
import { uiListEntityLabel } from '../../components/list/ListMetadata.js';
import { resolveUiPageRoute } from '../../pages/page.js';
import type { UiRuntimeCatalogue } from '../ctx2-ui-root.js';
import type { Ctx2ApplicationState } from '../ctx2-application-state.js';
import type { Ctx2UiSurfaceRuntime } from './ctx2-surface-runtime.js';
import {
  cloneUiSurfaceRecoverySnapshot,
  restoreUiSurfaceRecovery,
  verifyUiSurfaceRecovery,
  type UiRecoveryRecord,
  type UiSurfaceRecoveryCapability,
} from './recovery.js';
import {
  UiWorkspaceRecoveryStore,
  type UiRecoveryHost,
  type UiWorkspaceRecoveryPackage,
  type UiWorkspaceRecoverySurface,
} from './workspace-recovery-store.js';

export interface UiWorkspaceRecoverySelection {
  readonly workspaceId: string;
  readonly packageId: string;
}

export interface UiWorkspaceRecoveryOffer extends UiWorkspaceRecoverySelection {
  readonly capturedAt: number;
  readonly report: UiChangeReport;
}

/** An actual mounted owner, never a renderer-created second draft or CTX path. */
export type UiWorkspaceReplayOwner =
  { readonly native: Ctx2UiSurfaceRuntime } | { readonly ordinary: UiSurfaceRecoveryCapability };

/** Only the normal opening descriptor goes to host navigation. Picture
 * editors also need their original private source bytes to perform the
 * normal file-backed opening under the restored parent's current policy. */
export interface UiWorkspaceReplayOpening {
  readonly invocation: UiRecoveryRecord;
  readonly pictureState?: UiRecoveryRecord;
}

/** Host mechanics only. Normal route and caller-specific opening must resolve
 * current metadata, rules, permissions and fresh authoritative resources.
 * Never install stored invocation rules or dispatch business completion.
 * The synchronous gate also cancels ordinary navigation (including Account).
 * Async operations must settle after cancellation; no late mounts after
 * retirement, and no identity replacement while acknowledgement is pending. */
export interface UiWorkspaceReplayHost {
  readonly host: UiRecoveryHost;
  hold(): void;
  prepareContext(
    platformId: string | null,
    language: MetadataLanguage,
    signal: AbortSignal,
  ): void | Promise<void>;
  open(
    opening: UiWorkspaceReplayOpening,
    parent: UiWorkspaceReplayOwner | null,
    signal: AbortSignal,
  ): UiWorkspaceReplayOwner | Promise<UiWorkspaceReplayOwner>;
  ordinaryPage?(): UiSurfaceRecoveryCapability | null;
  /** Retire the attempted presentation only, including an opening that failed
   * before returning its owner. Native owners are already retired. Idempotent. */
  retirePresentation(): void | Promise<void>;
  presentationRetired(): boolean;
  /** Release the gate to the restored route or the ordinary navigation owner.
   * Called only after durable consumption (or no matching package). */
  resume(restored: boolean): void;
}

export type UiWorkspaceReplayResult =
  | { readonly status: 'offered'; readonly offers: readonly UiWorkspaceRecoveryOffer[] }
  | { readonly status: 'verified'; readonly report: UiChangeReport }
  | {
      readonly status: 'complete';
      readonly disposition: 'none' | 'forgotten' | 'acknowledged';
      readonly interactive: boolean;
    }
  | { readonly status: 'interrupted' }
  | {
      readonly status: 'blocked';
      readonly phase:
        | 'discovery'
        | 'decision'
        | 'context'
        | 'opening'
        | 'verification'
        | 'acknowledgement'
        | 'retirement';
      readonly reason: string;
    };

type Blocked = Extract<UiWorkspaceReplayResult, { status: 'blocked' }>;
type Storage = Pick<UiWorkspaceRecoveryStore, 'list' | 'read' | 'remove'>;
type Restored = {
  readonly surface: UiWorkspaceRecoverySurface;
  readonly owner: UiWorkspaceReplayOwner;
};
type Epoch = { readonly authorization: number; readonly session: number };

function sameSelection(a: UiWorkspaceRecoverySelection, b: UiWorkspaceRecoverySelection): boolean {
  return a.workspaceId === b.workspaceId && a.packageId === b.packageId;
}

function blocked(phase: Blocked['phase'], reason: string): Blocked {
  return { status: 'blocked', phase, reason };
}

function listRecoverySettings(state: UiRecoveryRecord, language: MetadataLanguage): string {
  const filters = state.filters;
  const filterValues =
    filters && typeof filters === 'object' && !Array.isArray(filters) && !(filters instanceof Blob)
      ? Object.entries(filters)
      : [];
  const settings = ['@CM.ListView'];
  if (filterValues.some(([key, value]) => key === 'search' && value))
    settings.push('@UIS.ListSearch');
  if (filterValues.some(([key, value]) => key !== 'search' && value !== ''))
    settings.push('@UIS.ListFilters');
  if (state.sort) settings.push('@CM.RecoverySortOrder');
  if (Array.isArray(state.selectedIds) && state.selectedIds.length)
    settings.push('@CM.RecoverySelectedRows');
  return settings.map((key) => resolveMetadataText(key, language)).join(' · ');
}

function recoveryReport(
  pkg: UiWorkspaceRecoveryPackage,
  language: MetadataLanguage,
  restored?: readonly Restored[],
  runtime?: UiRuntimeCatalogue,
): UiChangeReport {
  const build = (lang: MetadataLanguage): UiChangeReport => {
    const surfaces = [...pkg.surfaces].reverse();
    const changed = surfaces.filter(({ snapshot }) => snapshot.hasChanges).length;
    const nodes = surfaces.map(
      ({ surfaceId, snapshot, report: capturedReport }, index): UiChangeNode => {
        const invocation = snapshot.invocation;
        const presentation = invocation.presentation as UiRecoveryRecord | undefined;
        const entity = uiInvocationEntityKey(invocation.entityName);
        const owner = restored?.[index]?.owner;
        const report = owner
          ? 'native' in owner
            ? owner.native.recoveryReport(lang)
            : owner.ordinary.report?.(lang)
          : capturedReport;
        // Earlier packages contain the same semantic field deltas but no saved
        // report. Reuse the normal report formatter for those images too.
        let localized = report ? localizedChangeReport(report, lang) : null;
        if (
          !localized &&
          entity &&
          presentation?.layout === 'entry' &&
          Array.isArray(snapshot.state.fields)
        ) {
          const fields = snapshot.state.fields as UiRecoveryRecord[];
          localized = entryChangeReport({
            entityKey: entity,
            runtime,
            language: lang,
            caption: `${resolveMetadataText('@CM.RecoveryEntry', lang)} — ${uiListEntityLabel(entity, lang, runtime)}`,
            original: Object.fromEntries(
              fields
                .filter((field) => field.beforePresent === true)
                .map((field) => [String(field.field), field.before]),
            ),
            current: Object.fromEntries(fields.map((field) => [String(field.field), field.after])),
          });
        }
        const entryNode = localized?.nodes.length === 1 ? localized.nodes[0] : undefined;
        const list = presentation?.layout === 'list';
        const pageTitle =
          invocation.kind === 'page' && typeof invocation.path === 'string'
            ? resolveUiPageRoute(invocation.path, undefined, lang, runtime)?.presentation.title
            : undefined;
        return {
          id: surfaceId,
          label:
            entryNode?.label ??
            pageTitle?.title ??
            (list && entity
              ? uiListEntityLabel(entity, lang, runtime)
              : resolveMetadataText(
                  presentation?.layout === 'entry'
                    ? '@CM.RecoveryEntry'
                    : invocation.host === 'popup'
                      ? '@CM.RecoveryPopup'
                      : '@CM.Page',
                  lang,
                )),
          icon:
            entryNode?.icon ??
            pageTitle?.icon?.replace(/^bi-/, '') ??
            (list ? 'list-ul' : 'window'),
          status: snapshot.hasChanges
            ? resolveMetadataText('@CM.RecoveryChanged', lang)
            : list
              ? listRecoverySettings(snapshot.state, lang)
              : undefined,
          expanded: snapshot.hasChanges,
          ...(localized
            ? { children: entryNode?.children ?? localized.nodes, count: localized.count }
            : {}),
        };
      },
    );
    return {
      kind: 'recovery',
      summary: resolveMetadataText(
        changed ? '@CM.RecoverySurfaceCount' : '@CM.RecoveryCleanSurfaceCount',
        lang,
      )
        .replace('{surfaces}', String(surfaces.length))
        .replace('{changed}', String(changed)),
      count: changed,
      nodes,
    };
  };
  const localized = { EN: build('EN'), EL: build('EL') };
  return { ...localized[language], localized };
}

/** One coordinator per freshly authenticated runtime. No persistent replay
 * flag, business write, per-host draft engine, automatic deletion or recapture. */
export class UiWorkspaceRecoveryReplay {
  readonly #userId: string;
  readonly #userGeneration: number;
  readonly #store: Storage;
  #offers: readonly UiWorkspaceRecoveryOffer[] | null = null;
  #flight: Promise<UiWorkspaceReplayResult> | null = null;
  #controller = new AbortController();
  #owned = false;
  #held = false;
  #attempted = false;
  #verified: {
    readonly pkg: UiWorkspaceRecoveryPackage;
    readonly owners: readonly Restored[];
    readonly epoch: Epoch;
    readonly report: UiChangeReport;
  } | null = null;
  #completed: Extract<UiWorkspaceReplayResult, { status: 'complete' }> | null = null;
  #interrupted = false;
  #interruption: Promise<UiWorkspaceReplayResult> | null = null;

  constructor(
    private readonly state: Ctx2ApplicationState,
    private readonly host: UiWorkspaceReplayHost,
    store?: Storage,
  ) {
    const root = state.nativeRoot;
    const userId = root.preferenceOwnerId;
    if (!userId || !state.hasVerifiedSession)
      throw new Error('Fresh authenticated workspace required');
    this.#userId = userId;
    this.#userGeneration = root.userSessionGeneration;
    this.#store = store ?? new UiWorkspaceRecoveryStore({ userId, host: host.host });
  }

  #assertSession(): void {
    this.#controller.signal.throwIfAborted();
    const root = this.state.nativeRoot;
    if (
      !this.state.hasVerifiedSession ||
      root.preferenceOwnerId !== this.#userId ||
      root.userSessionGeneration !== this.#userGeneration
    )
      throw new Error('Workspace replay session changed');
  }

  #assertContext(pkg: UiWorkspaceRecoveryPackage, epoch?: Epoch): void {
    this.#assertSession();
    const root = this.state.nativeRoot;
    const allowed = root.allowedPlatformIds;
    if (
      !allowed ||
      !isAuthorizedPlatformSelection(allowed, pkg.platformId) ||
      (epoch &&
        (root.currentPlatformId !== pkg.platformId ||
          this.state.currentLanguageId.toUpperCase() !== pkg.language ||
          root.authorizationGeneration !== epoch.authorization ||
          root.sessionGeneration !== epoch.session))
    )
      throw new Error('Workspace replay context changed');
  }

  #assertScope(pkg: UiWorkspaceRecoveryPackage): void {
    if (pkg.userId !== this.#userId || pkg.host !== this.host.host)
      throw new Error('Workspace recovery scope changed');
  }

  #language(): MetadataLanguage {
    return this.state.currentLanguageId.toUpperCase() === 'EL' ? 'EL' : 'EN';
  }

  /** The sole physical owner registry also validates order, parent adjacency,
   * detached/extra native owners and the one possible ordinary EJS1 root. */
  #assertChain(restored: readonly Restored[]): void {
    const chain = [...this.state.nativeRoot.workspaceRecoverySurfaces(this)].reverse();
    const expectedNative = restored.flatMap(({ owner }) =>
      'native' in owner ? [owner.native] : [],
    );
    const native = chain.filter((owner) => owner.recoveryPolicy === 'recoverable');
    if (
      chain.some((owner) => owner.recoveryPolicy === 'unclassified') ||
      expectedNative.length !== native.length ||
      expectedNative.some((owner, index) => native[index] !== owner)
    )
      throw new Error('Workspace replay native owner chain changed');
    const first = restored[0]?.owner;
    const ordinary = first && 'ordinary' in first ? first.ordinary : null;
    if (
      ordinary !== (this.host.ordinaryPage?.() ?? null) ||
      (ordinary && this.host.host !== 'ejs1') ||
      restored.slice(1).some(({ owner }) => 'ordinary' in owner)
    )
      throw new Error('Workspace replay ordinary Page changed');
    if (
      native.length &&
      native[0]?.nodes.control.getChild('host')?.getValue() !== (ordinary ? 'popup' : 'page')
    )
      throw new Error('Workspace replay root presentation changed');
    // Retained List -> Entry is a genuine Page child in both modern hosts.
    // Verify the captured host of every level, not a popup-only assumption.
    for (const { owner, surface } of restored) {
      if (!('native' in owner)) continue;
      const expected =
        surface.snapshot.invocation.host ??
        (surface.snapshot.invocation.kind === 'page' ? 'page' : undefined);
      if (
        expected !== undefined &&
        owner.native.nodes.control.getChild('host')?.getValue() !== expected
      )
        throw new Error('Workspace replay presentation changed');
    }
  }

  #run(action: () => Promise<UiWorkspaceReplayResult>): Promise<UiWorkspaceReplayResult> {
    if (this.#flight) return Promise.resolve(blocked('decision', 'operation-in-progress'));
    if (this.#completed) return Promise.resolve(this.#completed);
    if (this.#interrupted) return Promise.resolve({ status: 'interrupted' });
    // Install the latch before any synchronous/reentrant host callback.
    let resolve!: (value: UiWorkspaceReplayResult) => void;
    const flight = new Promise<UiWorkspaceReplayResult>((done) => {
      resolve = done;
    });
    this.#flight = flight;
    void (async () => {
      let result: UiWorkspaceReplayResult;
      try {
        result = await action();
      } catch {
        result = blocked('decision', 'recovery-operation-failed');
      }
      this.#flight = null;
      resolve(result);
    })();
    return flight;
  }

  #complete(
    disposition: 'none' | 'forgotten' | 'acknowledged',
    verifyPromotion?: () => void,
  ): UiWorkspaceReplayResult {
    // Committed exact consumption is irreversible. Even if promotion fails or
    // outage intervenes, do not retire an acknowledged live workspace.
    this.#attempted = false;
    this.#verified = null;
    this.#completed = { status: 'complete', disposition, interactive: false };
    if (this.#owned) {
      this.state.nativeRoot.releaseWorkspaceReplay(this);
      this.#owned = false;
    }
    try {
      this.#assertSession();
      verifyPromotion?.();
      this.host.resume(disposition === 'acknowledged');
      this.#completed = { ...this.#completed, interactive: true };
    } catch {
      /* host retains the gate and handles the new interruption */
    }
    return this.#completed;
  }

  discover(refresh = false): Promise<UiWorkspaceReplayResult> {
    return this.#run(async () => {
      try {
        this.#assertSession();
        if (!this.#owned) {
          this.state.nativeRoot.beginWorkspaceReplay(this);
          this.#owned = true;
        }
        if (!this.#held) {
          this.host.hold();
          this.#held = true;
        }
        if (refresh && (this.#attempted || this.#verified))
          return blocked('decision', 'active-reconstruction');
        if (this.#offers && !refresh)
          return { status: 'offered', offers: structuredClone(this.#offers) };
        const packages = await this.#store.list().catch(() => []);
        this.#assertSession();
        const language = this.#language();
        this.#offers = packages.map((pkg) => {
          this.#assertScope(pkg);
          return {
            workspaceId: pkg.workspaceId,
            packageId: pkg.packageId,
            capturedAt: pkg.capturedAt,
            report: recoveryReport(pkg, language, undefined, this.state.nativeRoot),
          };
        });
        if (!this.#offers.length) return this.#complete('none');
        return { status: 'offered', offers: structuredClone(this.#offers) };
      } catch {
        return blocked('discovery', 'workspace-packages-unavailable');
      }
    });
  }

  #selected(selection: UiWorkspaceRecoverySelection): UiWorkspaceRecoverySelection | null {
    return this.#offers?.find((offer) => sameSelection(offer, selection)) ?? null;
  }

  async #retireAttempt(): Promise<boolean> {
    if (!this.#attempted) return true;
    this.#verified = null;
    try {
      this.state.nativeRoot.retireWorkspaceReplay(this);
      await this.host.retirePresentation();
      if (!this.host.presentationRetired()) return false;
      this.#attempted = false;
      return true;
    } catch {
      return false;
    }
  }

  async #verify(
    pkg: UiWorkspaceRecoveryPackage,
    epoch: Epoch,
    restored: readonly Restored[],
  ): Promise<number> {
    this.#assertContext(pkg, epoch);
    this.#assertChain(restored);
    const revision = this.state.nativeRoot.context.getRevision();
    for (const { owner, surface } of restored) {
      const expected = cloneUiSurfaceRecoverySnapshot(surface.snapshot);
      if ('native' in owner) await owner.native.verifyRecovery(expected);
      else
        await verifyUiSurfaceRecovery(owner.ordinary, expected, () => {
          this.#assertContext(pkg, epoch);
          this.#assertChain(restored);
        });
      this.#assertContext(pkg, epoch);
      this.#assertChain(restored);
    }
    if (revision !== this.state.nativeRoot.context.getRevision())
      throw new Error('Workspace changed during final verification');
    return revision;
  }

  recover(selection: UiWorkspaceRecoverySelection): Promise<UiWorkspaceReplayResult> {
    const selected = this.#selected(selection);
    return this.#run(async () => {
      if (!selected || this.#verified) return blocked('decision', 'selection-unavailable');
      let phase: Blocked['phase'] = 'decision';
      try {
        this.#assertSession();
        if (!(await this.#retireAttempt()))
          return blocked('retirement', 'partial-workspace-retirement-incomplete');
        const pkg = await this.#store.read(selected.workspaceId, selected.packageId);
        this.#assertSession();
        if (!pkg || !sameSelection(pkg, selected))
          return blocked('decision', 'package-generation-changed');
        this.#assertScope(pkg);
        phase = 'context';
        this.#assertContext(pkg);
        // The attempt owns even a partially opened context/presentation.
        this.#attempted = true;
        await this.host.prepareContext(pkg.platformId, pkg.language, this.#controller.signal);
        const root = this.state.nativeRoot;
        const epoch = {
          authorization: root.authorizationGeneration,
          session: root.sessionGeneration,
        };
        this.#assertContext(pkg, epoch);
        this.#assertChain([]);
        const restored: Restored[] = [];
        for (const surface of [...pkg.surfaces].reverse()) {
          phase = 'opening';
          const parent = restored.at(-1);
          if ((parent?.surface.surfaceId ?? null) !== surface.parentId)
            throw new Error('Workspace replay parent changed');
          const expected = cloneUiSurfaceRecoverySnapshot(surface.snapshot);
          const opening: UiWorkspaceReplayOpening = {
            invocation: structuredClone(expected.invocation),
            ...(expected.invocation.kind === 'picture-editor'
              ? { pictureState: structuredClone(expected.state) }
              : {}),
          };
          const owner = await this.host.open(
            opening,
            parent?.owner ?? null,
            this.#controller.signal,
          );
          restored.push({ surface, owner });
          this.#assertContext(pkg, epoch);
          this.#assertChain(restored);
          phase = 'verification';
          if ('native' in owner) await owner.native.restoreRecovery(expected);
          else
            await restoreUiSurfaceRecovery(owner.ordinary, expected, () => {
              this.#assertContext(pkg, epoch);
              this.#assertChain(restored);
            });
          this.#assertContext(pkg, epoch);
          this.#assertChain(restored);
        }
        phase = 'verification';
        await this.#verify(pkg, epoch, restored);
        const report = recoveryReport(pkg, pkg.language, restored, this.state.nativeRoot);
        this.#assertContext(pkg, epoch);
        this.#verified = { pkg, epoch, owners: restored, report };
        return { status: 'verified', report: structuredClone(report) };
      } catch {
        if (!(await this.#retireAttempt()))
          return blocked('retirement', 'partial-workspace-retirement-incomplete');
        return blocked(phase, 'workspace-reconstruction-obstructed');
      }
    });
  }

  acknowledge(selection: UiWorkspaceRecoverySelection): Promise<UiWorkspaceReplayResult> {
    const verified = this.#verified;
    return this.#run(async () => {
      if (!verified || !sameSelection(verified.pkg, selection))
        return blocked('decision', 'verified-selection-required');
      const { pkg, epoch, owners } = verified;
      let removed = false;
      try {
        this.#assertContext(pkg, epoch);
        this.#assertChain(owners);
        const revision = await this.#verify(pkg, epoch, owners);
        const root = this.state.nativeRoot;
        this.#assertContext(pkg, epoch);
        root.beginWorkspaceReplayAcknowledgement(this);
        try {
          removed = await this.#store.remove(
            pkg.workspaceId,
            pkg.packageId,
            this.#controller.signal,
            () => {
              this.#assertContext(pkg, epoch);
              this.#assertChain(owners);
              if (root.context.getRevision() !== revision)
                throw new Error('Workspace changed before exact retirement');
            },
          );
        } finally {
          root.finishWorkspaceReplayAcknowledgement(this);
        }
        if (removed) return this.#complete('acknowledged', () => this.#assertContext(pkg, epoch));
      } catch {
        if (removed) return this.#complete('acknowledged', () => this.#assertContext(pkg, epoch));
      }
      if (!(await this.#retireAttempt()))
        return blocked('retirement', 'partial-workspace-retirement-incomplete');
      return blocked('acknowledgement', 'package-not-consumed');
    });
  }

  forget(selection: UiWorkspaceRecoverySelection): Promise<UiWorkspaceReplayResult> {
    const selected = this.#selected(selection);
    return this.#run(async () => {
      if (!selected || this.#verified) return blocked('decision', 'selection-unavailable');
      try {
        this.#assertSession();
        if (!(await this.#retireAttempt()))
          return blocked('retirement', 'partial-workspace-retirement-incomplete');
        this.#assertSession();
        if (
          await this.#store.remove(
            selected.workspaceId,
            selected.packageId,
            this.#controller.signal,
          )
        )
          return this.#complete('forgotten');
      } catch {
        /* exact deletion failed or was interrupted */
      }
      return blocked('decision', 'package-not-consumed');
    });
  }

  /** Interrupt immediately, then wait for the in-flight normal opening or
   * exact transaction to settle. A committed acknowledgement wins over abort;
   * an unacknowledged attempt is never recaptured, resumed or consumed. */
  interrupt(): Promise<UiWorkspaceReplayResult> {
    if (this.#interruption) return this.#interruption;
    this.#interrupted = true;
    const flight = Promise.resolve()
      .then(() => this.#finishInterruption())
      .catch(() => blocked('retirement', 'partial-workspace-retirement-incomplete'));
    this.#interruption = flight;
    this.#controller.abort();
    void flight.then(
      () => {
        this.#interruption = null;
      },
      () => {
        this.#interruption = null;
      },
    );
    return flight;
  }

  async #finishInterruption(): Promise<UiWorkspaceReplayResult> {
    await this.#flight;
    if (this.#completed) return this.#completed;
    if (!(await this.#retireAttempt()))
      return blocked('retirement', 'partial-workspace-retirement-incomplete');
    if (this.#owned) {
      this.state.nativeRoot.releaseWorkspaceReplay(this);
      this.#owned = false;
    }
    return { status: 'interrupted' };
  }
}
