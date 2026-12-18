import type { Ctx2Node } from '@manatos/shared/context2';
import { Ctx2UiRoot } from '../runtime/ctx2-ui-root.js';
import type { UiSurfaceHandle, UiSurfaceManager } from '../runtime/surface/uiSurfaceManager.js';
import type { UiPopupLevel } from '../popups/popup-contracts.js';
import type { SessionHandler } from './auth/sessionHandler.js';
import type { ApiHandler } from '../api/apiHandler.js';
import { SignInFlow } from './auth/signinFlow.js';
import { RegisterFlow } from './auth/registerFlow.js';
import { ResetPasswordFlow } from './auth/resetPasswordFlow.js';
import { ChangePasswordFlow } from './auth/changePasswordFlow.js';

export type FlowStepStatus =
  'pending' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled';

/** One registered hardcoded step; its children are explicitly activated by their parent Flow. */
export interface FlowStepDefinition {
  readonly id: string;
  readonly run: (
    execution: FlowExecution,
  ) => void | FlowStepOutcome | Promise<void | FlowStepOutcome>;
  readonly children?: readonly string[];
}

export interface FlowStepOutcome {
  readonly stop?: boolean;
}
export interface UiFlow {
  steps(): readonly FlowStepDefinition[];
  /** Optional post-completion presentation, after all Flow ownership is retired. */
  afterCompletion?(): void;
}
export type UiFlowFactory = (params: Readonly<Record<string, unknown>>) => UiFlow;

export interface FlowStepContext {
  readonly control: {
    readonly host: 'flow';
    readonly kind: 'step';
    readonly id: string;
    readonly status: FlowStepStatus;
    readonly startedAt: string | null;
    readonly endedAt: string | null;
    readonly error: string | null;
  };
  readonly data: Record<string, unknown>;
  readonly steps?: Record<string, FlowStepContext>;
}

export interface FlowContext {
  readonly control: {
    readonly host: 'flow';
    readonly kind: 'flow';
    readonly name: string;
    readonly instanceId: string;
    /** Canonical CTX path reference, never a second copy of the step. */
    readonly currentStep: { readonly kind: 'pointer'; readonly value: string } | null;
    readonly status: FlowStepStatus;
  };
  readonly steps: Record<string, FlowStepContext>;
}

const ID = /^[A-Za-z_][A-Za-z0-9_]*$/;
const FLOW_PATH = 'ctx.flow';

function validateId(id: string): void {
  if (!ID.test(id) || id === '__proto__' || id === 'constructor' || id === 'prototype') {
    throw new Error(`Invalid Flow step identifier: ${id}`);
  }
}

/** Storage contract shared with the isolated historical Flow oracle. */
export interface FlowStorage {
  signedIn(): boolean;
  open(name: string, flowId: string, steps: readonly FlowStepDefinition[]): void;
  owns(flowId: string): boolean;
  hasStep(path: string): boolean;
  current(): string | null;
  transition(
    path: string,
    status: FlowStepStatus,
    error: string | null,
    current?: string | null,
  ): void;
  close(flowId: string): void;
}

/** Only the storage/access path changes for native CTX2; no raw Flow shadow. */
class NativeFlowStorage implements FlowStorage {
  private control: Ctx2Node | null = null;
  private readonly steps = new Map<string, Ctx2Node>();
  constructor(private readonly root: Ctx2UiRoot) {}
  signedIn(): boolean {
    return typeof this.root.context.getNode('$user.fields.id.value')?.getValue() === 'string';
  }
  owns(flowId: string): boolean {
    return (
      this.control !== null &&
      this.root.context.getNode(`${FLOW_PATH}.control`) === this.control &&
      this.control.getChild('instanceId')?.getValue() === flowId
    );
  }
  current(): string | null {
    if (!this.control || this.root.context.getNode(`${FLOW_PATH}.control`) !== this.control)
      return null;
    const pointer = this.control.getChild('currentStep')?.getValue();
    return pointer &&
      typeof pointer === 'object' &&
      'kind' in pointer &&
      pointer.kind === 'pointer' &&
      'value' in pointer &&
      typeof pointer.value === 'string'
      ? pointer.value
      : null;
  }
  hasStep(path: string): boolean {
    const step = this.steps.get(path);
    return Boolean(
      step &&
      this.root.context.getNode(path) === step &&
      this.control &&
      this.root.context.getNode(`${FLOW_PATH}.control`) === this.control,
    );
  }
  open(name: string, flowId: string, definitions: readonly FlowStepDefinition[]): void {
    if (!this.root.isReady) throw new Error('Native UI root is not ready for Flow');
    this.steps.clear();
    const native = this.root.context;
    try {
      native.mutate('consolidated', () => {
        const flow = this.root.host.createFlow(name, flowId);
        this.control = flow.getChild('control');
        if (!this.control) throw new Error('Flow control was not constructed');
        for (const definition of definitions) {
          const parent = this.root.host.createFlowStep(definition.id);
          this.steps.set(`${FLOW_PATH}.steps.${definition.id}`, parent);
          for (const id of definition.children ?? []) {
            const child = this.root.host.createFlowStep(id, parent);
            this.steps.set(`${FLOW_PATH}.steps.${definition.id}.steps.${id}`, child);
          }
        }
      });
      if (!this.owns(flowId) || [...this.steps].some(([path]) => !this.hasStep(path))) {
        throw new Error('Flow owner was retired during initial publication');
      }
    } catch (error) {
      // Consolidated publication is NOT ACID: clean up only our actual owner.
      if (this.owns(flowId)) this.root.host.closeFlow();
      this.control = null;
      this.steps.clear();
      throw error;
    }
  }
  transition(
    path: string,
    status: FlowStepStatus,
    error: string | null,
    current?: string | null,
  ): void {
    const control = this.control;
    if (!control || !this.hasStep(path)) return;
    const stepControl = this.steps.get(path)?.getChild('control');
    if (!stepControl) return;
    this.root.context.mutate('consolidated', () => {
      if (this.root.context.getNode(`${FLOW_PATH}.control`) !== control || !this.hasStep(path))
        return;
      if (current !== undefined) {
        control
          .getChild('currentStep')
          ?.setValue(current ? { kind: 'pointer', value: current } : null);
      }
      const leaf = (key: string) => stepControl.getChild(key);
      const started = leaf('startedAt')?.getValue() ?? null;
      leaf('status')?.setValue(status);
      leaf('startedAt')?.setValue(status === 'running' ? new Date().toISOString() : started);
      leaf('endedAt')?.setValue(
        ['completed', 'failed', 'cancelled'].includes(status) ? new Date().toISOString() : null,
      );
      leaf('error')?.setValue(error);
    });
  }
  close(flowId: string): void {
    if (this.owns(flowId)) this.root.host.closeFlow();
    this.control = null;
    this.steps.clear();
  }
}

/** Execution-local capability: Flow steps never own CTX root lifetime. */
export interface FlowSurfaceStep {
  readonly step: string;
  readonly run: (level: UiPopupLevel, levelPath: string) => void | Promise<void>;
}

export class FlowExecution {
  private readonly inFlight = new Set<Promise<unknown>>();
  private readonly activeChildren = new Set<string>();
  private readonly surfaceSubscriptions = new Set<() => void>();
  /** Last live activation, not a previously captured (possibly completed) sibling. */
  private readonly activations: string[] = [];
  private live = true;

  constructor(
    private readonly storage: FlowStorage,
    readonly flowId: string,
  ) {}

  get currentStepPath(): string | null {
    return this.storage.owns(this.flowId) ? this.storage.current() : null;
  }

  /** The Surface Manager consumes the exact step's association, not global currentStep. */
  surfaceFlow(stepPath: string, events: Readonly<Record<string, string>>) {
    return { flowId: this.flowId, stepPath, events };
  }

  stepPath(step: string, child?: string): string {
    validateId(step);
    if (child) validateId(child);
    return `${FLOW_PATH}.steps.${step}${child ? `.steps.${child}` : ''}`;
  }

  private enter(path: string): void {
    if (!this.live || !this.storage.owns(this.flowId) || !this.storage.hasStep(path))
      throw new Error(`Inactive Flow step: ${path}`);
    this.activations.push(path);
    try {
      this.storage.transition(path, 'running', null, path);
      // Notifications may synchronously delete/reoccupy the Flow or this step.
      // No business callback may run after its actual owner has been retired.
      if (!this.storage.owns(this.flowId) || !this.storage.hasStep(path)) {
        throw new Error(`Inactive Flow step after activation: ${path}`);
      }
    } catch (error) {
      const index = this.activations.lastIndexOf(path);
      if (index !== -1) this.activations.splice(index, 1);
      throw error;
    }
  }

  private finish(path: string, status: 'completed' | 'failed', error: string | null = null): void {
    const index = this.activations.lastIndexOf(path);
    if (index !== -1) this.activations.splice(index, 1);
    if (this.live && this.storage.owns(this.flowId)) {
      this.storage.transition(path, status, error, this.activations.at(-1) ?? null);
    }
  }

  /** Runner-internal sibling activation. */
  async execute(step: FlowStepDefinition): Promise<FlowStepOutcome | void> {
    const path = this.stepPath(step.id);
    this.enter(path);
    try {
      const result = await step.run(this);
      // A UI step can stay waiting until its surface's disposing notification.
      await this.drain();
      this.finish(path, 'completed');
      return result;
    } catch (error) {
      this.finish(path, 'failed', error instanceof Error ? error.message : String(error));
      throw error;
    }
  }

  wait(step: string): void {
    if (this.live && this.storage.owns(this.flowId))
      this.storage.transition(this.stepPath(step), 'waiting', null);
  }

  /** Concurrent children complete independently; currentStep always selects a LIVE activation. */
  runSubstep<T>(parent: string, child: string, work: () => T | Promise<T>): Promise<T> {
    const path = this.stepPath(parent, child);
    if (!this.live || !this.storage.owns(this.flowId) || !this.storage.hasStep(path))
      return Promise.reject(new Error(`Inactive Flow substep: ${path}`));
    if (this.activeChildren.has(path))
      return Promise.reject(new Error(`Flow substep already running: ${path}`));
    this.activeChildren.add(path);
    try {
      this.enter(path);
    } catch (error) {
      this.activeChildren.delete(path);
      return Promise.reject(error);
    }
    const task = (async () => {
      try {
        const result = await work();
        this.finish(path, 'completed');
        return result;
      } catch (error) {
        this.finish(path, 'failed', error instanceof Error ? error.message : String(error));
        throw error;
      } finally {
        this.activeChildren.delete(path);
      }
    })();
    this.inFlight.add(task);
    void task.then(
      () => this.inFlight.delete(task),
      () => this.inFlight.delete(task),
    );
    return task;
  }

  /** Generic caller-selected surface event -> registered Flow substep routing. */
  bindSurfaceEvents(
    surface: UiSurfaceHandle,
    parent: string,
    bindings: Readonly<Record<string, FlowSurfaceStep>>,
  ): () => void {
    if (!this.live) return () => {};
    const unsubscribe = surface.onEvent((eventName, levelPath, level) => {
      if (!this.live || !this.storage.owns(this.flowId)) return;
      const binding = bindings[eventName];
      if (!binding) return;
      void this.runSubstep(parent, binding.step, () => binding.run(level, levelPath)).catch(
        (error: unknown) => console.warn('Flow surface substep failed', binding.step, error),
      );
    });
    this.surfaceSubscriptions.add(unsubscribe);
    // The caller may release a closed Popup earlier; Flow disposal is the fallback.
    return () => {
      if (this.surfaceSubscriptions.delete(unsubscribe)) unsubscribe();
    };
  }

  async drain(): Promise<void> {
    while (this.inFlight.size) await Promise.allSettled([...this.inFlight]);
  }

  dispose(): void {
    this.live = false;
    let firstError: unknown;
    let failed = false;
    for (const unsubscribe of this.surfaceSubscriptions) {
      try {
        unsubscribe();
      } catch (error) {
        if (!failed) {
          firstError = error;
          failed = true;
        }
      }
    }
    this.surfaceSubscriptions.clear();
    this.activations.length = 0;
    if (failed) throw firstError;
  }
}

/** One business Flow algorithm; native and historical storage remain separate. */
export class FlowRunnerCore {
  private readonly factories = new Map<string, UiFlowFactory>();
  private readonly storage: FlowStorage;
  private running: Promise<void> | null = null;
  private sequence = 0;

  constructor(
    storage: FlowStorage,
    surfaces: UiSurfaceManager,
    api: ApiHandler,
    session: SessionHandler,
  ) {
    this.storage = storage;
    this.register(
      'auth.signin',
      () => new SignInFlow(() => this.storage.signedIn(), surfaces, api, session),
    );
    this.register(
      'auth.register',
      () => new RegisterFlow(() => this.storage.signedIn(), surfaces, api),
    );
    this.register('auth.changePassword', () => new ChangePasswordFlow(surfaces, api));
    this.register(
      'auth.resetPassword',
      (params) =>
        new ResetPasswordFlow(
          surfaces,
          api,
          typeof params['token'] === 'string' ? params['token'] : '',
        ),
    );
  }

  register(name: string, factory: UiFlowFactory): void {
    if (!name || this.factories.has(name)) throw new Error(`Duplicate or empty Flow name: ${name}`);
    this.factories.set(name, factory);
  }

  run(name: string, params: Readonly<Record<string, unknown>> = {}): Promise<void> {
    if (this.running) return this.running;
    const factory = this.factories.get(name);
    if (!factory) return Promise.reject(new Error(`Unknown Flow: ${name}`));

    // Reserve BEFORE user factory, CTX event publication or synchronous step callbacks.
    // A reentrant competing run receives this exact same Promise.
    let resolve!: () => void;
    let reject!: (reason: unknown) => void;
    const operation = new Promise<void>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    this.running = operation;
    const perform = async (): Promise<UiFlow> => {
      let execution: FlowExecution | null = null;
      let opened = false;
      let flowId = '';
      const flow = factory(params);
      try {
        const steps = flow.steps();
        const ids = new Set<string>();
        for (const step of steps) {
          validateId(step.id);
          if (ids.has(step.id)) throw new Error(`Duplicate Flow step: ${step.id}`);
          ids.add(step.id);
          const children = new Set<string>();
          for (const child of step.children ?? []) {
            validateId(child);
            if (children.has(child)) throw new Error(`Duplicate Flow substep: ${child}`);
            children.add(child);
          }
        }
        flowId = `${name}-${++this.sequence}`;
        this.storage.open(name, flowId, steps);
        opened = true;
        execution = new FlowExecution(this.storage, flowId);
        for (const step of steps) {
          const result = await execution.execute(step);
          if (result && result.stop) break;
        }
      } finally {
        // Cleanup errors must not skip retirement of the actual Flow owner.
        try {
          if (execution) {
            await execution.drain();
            execution.dispose();
          }
        } finally {
          if (opened) this.storage.close(flowId);
        }
      }
      return flow;
    };
    // Release ownership only after cleanup, but BEFORE settling the public Promise.
    // A .then/await continuation must be able to start a genuinely new Flow.
    void perform().then(
      (flow) => {
        if (this.running === operation) this.running = null;
        try {
          flow.afterCompletion?.();
          resolve();
        } catch (error) {
          reject(error);
        }
      },
      (error: unknown) => {
        if (this.running === operation) this.running = null;
        reject(error);
      },
    );
    return operation;
  }
}

/** Modern FlowRunner accepts only the actual native UI owner. */
export class FlowRunner extends FlowRunnerCore {
  constructor(
    root: Ctx2UiRoot,
    surfaces: UiSurfaceManager,
    api: ApiHandler,
    session: SessionHandler,
  ) {
    if (!(root instanceof Ctx2UiRoot)) throw new Error('FlowRunner requires native Ctx2UiRoot');
    super(new NativeFlowStorage(root), surfaces, api, session);
  }
}
