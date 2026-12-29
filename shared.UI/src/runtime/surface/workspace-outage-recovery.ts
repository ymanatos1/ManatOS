import { uiBrowserUuid } from '../../browser/browser-uuid.js';
import type { Ctx2ApplicationState } from '../ctx2-application-state.js';
import {
  assertUiRecoveryValue,
  type UiRecoveryRecord,
  type UiSurfaceRecoveryCapability,
  type UiSurfaceRecoverySnapshot,
} from './recovery.js';
import type {
  UiChangeReport,
  UiChangeNode,
} from '../../components/common/change-report/change-report.js';
import {
  UiWorkspaceRecoveryStore,
  type UiRecoveryHost,
  type UiWorkspaceRecoverySurface,
} from './workspace-recovery-store.js';

export interface UiWorkspaceOutageHost {
  readonly host: UiRecoveryHost;
  freeze(): void;
  ordinaryPage?(): UiSurfaceRecoveryCapability | null;
  retirePresentation(): void | Promise<void>;
  presentationRetired(): boolean;
}

export type UiWorkspaceOutageResult =
  | { readonly status: 'retired'; readonly workspaceId: string; readonly packageId: string | null }
  | { readonly status: 'blocked'; readonly phase: 'retirement'; readonly reason: string };

/** A proposal describes only changes that the captured semantic owner retained. */
function captureReport(
  report: UiChangeReport | null | undefined,
  snapshot: UiSurfaceRecoverySnapshot,
): UiChangeReport | undefined {
  if (!report) return undefined;
  if (report.kind === 'entry' && snapshot.state.partial === true) {
    const fields = new Set(
      (snapshot.state.fields as UiRecoveryRecord[]).map((field) => field.field),
    );
    const collections = new Set(
      (snapshot.state.collections as UiRecoveryRecord[]).map((item) => item.key),
    );
    const project = (node: UiChangeNode): UiChangeNode => {
      const details = node.details?.filter((item) => fields.has(item.key));
      const children = node.children
        ?.filter(
          (item) =>
            item.id !== 'protected-operations' &&
            (!item.id.startsWith('collection:') ||
              collections.has(item.id.slice('collection:'.length))),
        )
        .map(project)
        .filter((item) => item.count !== 0);
      return {
        ...node,
        ...(details ? { details, count: details.length } : {}),
        ...(children
          ? { children, count: children.reduce((sum, item) => sum + (item.count ?? 1), 0) }
          : {}),
      };
    };
    const projectReport = (source: UiChangeReport): UiChangeReport => {
      const nodes = source.nodes.map(project);
      return { ...source, nodes, count: nodes.reduce((sum, node) => sum + (node.count ?? 0), 0) };
    };
    report = {
      ...projectReport(report),
      ...(report.localized
        ? {
            localized: Object.fromEntries(
              Object.entries(report.localized).map(([language, localized]) => [
                language,
                projectReport(localized),
              ]),
            ),
          }
        : {}),
    };
  }
  assertUiRecoveryValue(report);
  return structuredClone(report);
}

/** A single outage cycle. Capture and retire each owner, then persist the
 * image if it contains recoverable changes. Storage failure does not block logout. */
export class UiWorkspaceOutageRecovery {
  readonly workspaceId = uiBrowserUuid();
  readonly #store: Pick<UiWorkspaceRecoveryStore, 'write'>;
  #flight: Promise<UiWorkspaceOutageResult> | null = null;
  #completed: Extract<UiWorkspaceOutageResult, { status: 'retired' }> | null = null;
  #retiring = false;
  #packageId: string | null = null;

  constructor(
    private readonly state: Ctx2ApplicationState,
    private readonly host: UiWorkspaceOutageHost,
    store?: Pick<UiWorkspaceRecoveryStore, 'write'>,
  ) {
    const userId = state.nativeRoot.preferenceOwnerId;
    if (!userId || userId === 'anonymous') throw new Error('Authenticated workspace required');
    this.#store = store ?? new UiWorkspaceRecoveryStore({ userId, host: host.host });
  }

  captureAndRetire(): Promise<UiWorkspaceOutageResult> {
    if (this.#completed) return Promise.resolve(this.#completed);
    if (this.#flight) return this.#flight;
    // Publish the flight before invoking any host callbacks.
    const flight = Promise.resolve().then(() => this.#run());
    this.#flight = flight;
    void flight.finally(() => {
      if (this.#flight === flight) this.#flight = null;
    });
    return flight;
  }

  async #run(): Promise<UiWorkspaceOutageResult> {
    const root = this.state.nativeRoot;
    try {
      if (!this.#retiring) {
        root.freezeWorkspaceForOutage(this);
        try {
          this.host.freeze();
        } finally {
          this.state.setUserSession('unverified');
        }
        const language = this.state.currentLanguageId.toUpperCase() === 'EL' ? 'EL' : 'EN';
        const platformId = root.currentPlatformId;
        let owners: ReturnType<typeof root.workspaceRecoverySurfaces> = [];
        let chainAvailable = true;
        try {
          owners = root.workspaceRecoverySurfaces(this);
        } catch {
          chainAvailable = false;
        }
        const ordinary =
          !chainAvailable || owners.at(-1)?.nodes.control.getChild('host')?.getValue() === 'page'
            ? null
            : (this.host.ordinaryPage?.() ?? null);
        const surfaces: UiWorkspaceRecoverySurface[] = [];
        root.beginWorkspaceOutageRetirement(this);
        this.#retiring = true;
        // A missing business owner invalidates its dependent descendants; retain
        // earlier ancestors rather than replaying a child against the wrong owner.
        for (const owner of owners) {
          if (owner.recoveryPolicy === 'recoverable') {
            try {
              const captured = await owner.captureRecovery();
              if (captured.status === 'captured') {
                let report;
                try {
                  report = captureReport(owner.recoveryReport(language), captured.snapshot);
                } catch {
                  /* Report is optional presentation. */
                }
                surfaces.push({
                  surfaceId: 'surface-' + (surfaces.length + 1),
                  parentId: null,
                  snapshot: captured.snapshot,
                  ...(report ? { report } : {}),
                });
              } else surfaces.length = 0;
            } catch {
              surfaces.length = 0;
            }
          } else if (owner.recoveryPolicy !== 'excluded') surfaces.length = 0;
          // Native retirement is the canonical forced close. It removes dirty
          // protection and releases the renderer without invoking Save/Cancel.
          try {
            if (owner.isActive) owner.level.delete();
          } catch {
            /* Root logout retires any remainder. */
          }
        }
        if (ordinary) {
          try {
            const captured = await ordinary.capture();
            if (captured.status === 'captured') {
              let report;
              try {
                report = captureReport(ordinary.report?.(language), captured.snapshot);
              } catch {
                /* Report is optional presentation. */
              }
              surfaces.push({
                surfaceId: 'surface-' + (surfaces.length + 1),
                parentId: null,
                snapshot: captured.snapshot,
                ...(report ? { report } : {}),
              });
            } else surfaces.length = 0;
          } catch {
            surfaces.length = 0;
          }
        }
        try {
          await this.host.retirePresentation();
        } catch {
          /* Retry cleanup after logout. */
        }
        const first = surfaces.at(-1)?.snapshot.invocation;
        if (
          (first?.kind === 'page' || first?.host === 'page') &&
          surfaces.some(({ snapshot }) => snapshot.hasChanges)
        ) {
          try {
            const saved = await this.#store.write(
              {
                workspaceId: this.workspaceId,
                platformId,
                language,
                surfaces: surfaces.map((surface, index) => ({
                  ...surface,
                  parentId: surfaces[index + 1]?.surfaceId ?? null,
                })),
              },
              null,
            );
            this.#packageId = saved?.packageId ?? null;
          } catch {
            /* The user expressly accepts loss on storage failure. */
          }
        }
      }
      if (root.preferenceOwnerId !== null || this.state.uiState.preferenceOwnerId !== null)
        this.state.setRuntimeUser(null);
      root.finishWorkspaceOutageNativeRetirement(this);
      if (!this.host.presentationRetired()) await this.host.retirePresentation();
      if (!this.host.presentationRetired()) throw new Error('Presentation retirement incomplete');
      root.releaseWorkspaceOutageFreeze(this);
      this.#completed = {
        status: 'retired',
        workspaceId: this.workspaceId,
        packageId: this.#packageId,
      };
      return this.#completed;
    } catch {
      return { status: 'blocked', phase: 'retirement', reason: 'workspace-retirement-incomplete' };
    }
  }
}
