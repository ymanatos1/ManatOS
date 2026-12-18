/** Historical Flow oracle only. Never import from modern production. */
import type { ContextTreeRuntime, ManatOSRuntimeRootContext } from '@manatos/shared';
import type { UiSurfaceManager } from '../runtime/surface/uiSurfaceManager.js';
import type { ApiHandler } from '../api/apiHandler.js';
import type { SessionHandler } from './auth/sessionHandler.js';
import {
  FlowRunnerCore,
  type FlowStorage,
  type FlowStepStatus,
  type FlowStepDefinition,
  type FlowStepContext,
  type FlowContext,
} from './flowRunner.js';
const FLOW_PATH = 'ctx.flow';
const ID = /^[A-Za-z_][A-Za-z0-9_]*$/;
function validateId(id: string): void {
  if (!ID.test(id) || id === '__proto__' || id === 'constructor' || id === 'prototype')
    throw new Error(`Invalid Flow step identifier: ${id}`);
}
function createStep(id: string, children: readonly string[] = []): FlowStepContext {
  validateId(id);
  const steps: Record<string, FlowStepContext> = Object.create(null);
  for (const child of children) {
    validateId(child);
    if (Object.hasOwn(steps, child)) throw new Error(`Duplicate Flow substep: ${child}`);
    steps[child] = createStep(child);
  }
  return {
    control: {
      host: 'flow',
      kind: 'step',
      id,
      status: 'pending',
      startedAt: null,
      endedAt: null,
      error: null,
    },
    data: {},
    ...(children.length ? { steps } : {}),
  };
}

/** Historical compatibility storage, isolated from modern callers. */
class LegacyFlowStorage implements FlowStorage {
  constructor(private readonly context: ContextTreeRuntime<ManatOSRuntimeRootContext>) {}
  signedIn(): boolean {
    return this.context.root().runtime.user !== null;
  }
  owns(flowId: string): boolean {
    return this.context.root().flow?.control.instanceId === flowId;
  }
  current(): string | null {
    return this.context.root().flow?.control.currentStep?.value ?? null;
  }
  hasStep(path: string): boolean {
    return Boolean(this.context.get(path));
  }
  open(name: string, flowId: string, steps: readonly FlowStepDefinition[]): void {
    const tree: Record<string, FlowStepContext> = Object.create(null);
    for (const step of steps) tree[step.id] = createStep(step.id, step.children);
    const flow: FlowContext = {
      control: {
        host: 'flow',
        kind: 'flow',
        name,
        instanceId: flowId,
        currentStep: null,
        status: 'running',
      },
      steps: tree,
    };
    this.context.set(FLOW_PATH, flow);
    this.context.registerSemanticKind(FLOW_PATH, 'flow');
    for (const step of steps) {
      const parent = `${FLOW_PATH}.steps.${step.id}`;
      this.context.registerSemanticKind(parent, 'flow-step');
      for (const child of step.children ?? [])
        this.context.registerSemanticKind(`${parent}.steps.${child}`, 'flow-step');
    }
  }
  transition(
    path: string,
    status: FlowStepStatus,
    error: string | null,
    current?: string | null,
  ): void {
    if (!this.context.root().flow) return;
    if (current !== undefined)
      this.context.set(
        `${FLOW_PATH}.control.currentStep`,
        current ? { kind: 'pointer', value: current } : null,
      );
    const control = this.context.get(`${path}.control`) as FlowStepContext['control'] | undefined;
    if (!control) return;
    this.context.setMembers(`${path}.control`, {
      status,
      startedAt: status === 'running' ? new Date().toISOString() : control.startedAt,
      endedAt: ['completed', 'failed', 'cancelled'].includes(status)
        ? new Date().toISOString()
        : null,
      error,
    });
  }
  close(flowId: string): void {
    if (this.owns(flowId)) this.context.set(FLOW_PATH, null);
  }
}

export class LegacyFlowRunner extends FlowRunnerCore {
  constructor(
    context: ContextTreeRuntime<ManatOSRuntimeRootContext>,
    surfaces: UiSurfaceManager,
    api: ApiHandler,
    session: SessionHandler,
  ) {
    super(new LegacyFlowStorage(context), surfaces, api, session);
  }
}
