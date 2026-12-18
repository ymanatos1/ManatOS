/**
 * ManatOS-specific construction and lifecycle for CTX2 roots, UI levels and
 * Flows. CTX2 and Ctx2Node remain generic; existing consumers use legacy CTX.
 */
import { MANATOS_COMPANY, resolvePlatform } from '../domain/company-platform.js';
import {
  createCompanyContext,
  createEffectiveRuntimeContext,
  createHostSystemContext,
  createRuntimeCompanyContext,
  createRuntimeSemanticContext,
  createSystemContext,
  type SystemContextOptions,
} from '../context/root-context.js';
import {
  Ctx2,
  type Ctx2Node,
  type CtxKey,
  type CtxValue,
  type Ctx2NotificationMode,
} from './ctx2.js';

export interface Ctx2Selector {
  readonly name: string;
  readonly description: string;
}

/** Shared, immutable selector metadata for evaluator and CLI help. */
const CTX2_SELECTORS: readonly Ctx2Selector[] = Object.freeze(
  [
    { name: '#', description: 'Nearest enclosing UI level (same as #level)' },
    { name: '#level', description: 'Nearest enclosing UI level' },
    { name: '#control', description: 'Nearest UI level control' },
    { name: '#state', description: 'Nearest UI level state' },
    { name: '#layout', description: 'Nearest UI level layout' },
    { name: '#data', description: 'Nearest UI level data' },
    { name: '#flow', description: 'Active Flow root' },
    { name: '#flowstep', description: 'Enclosing or active Flow step' },
    { name: '#api', description: 'Owning HTTP request level (never nested API operation)' },
  ].map((definition) => Object.freeze(definition)),
);

export interface Ctx2UiControl {
  readonly host: 'page' | 'popup' | 'embedded';
  readonly kind: string;
  readonly instanceId?: string;
}

const STEP_ID = /^[A-Za-z_][A-Za-z0-9_]*$/;

function validStepId(id: string): boolean {
  return STEP_ID.test(id) && id !== '__proto__' && id !== 'constructor' && id !== 'prototype';
}

/**
 * Host-only construction/lifetime rules, deliberately separate from generic
 * Ctx2/Ctx2Node navigation and notifications. No evaluator or UI dependency.
 */
export class Ctx2Host {
  readonly #context: Ctx2;
  // One host-owned lifecycle transition at a time, including publication/rollback.
  #flowTransition = false;
  // Root initialization also protects its dependent host factories. UI level
  // construction reserves only the UI chain; Flow and ordinary data stay independent.
  #construction: 'root' | 'ui' | null = null;

  #construct<T>(scope: 'root' | 'ui', work: () => T): T {
    if (this.#construction) throw new Error('CTX2 host construction in progress');
    this.#construction = scope;
    try {
      return this.#context.mutate('consolidated', work);
    } finally {
      this.#construction = null;
    }
  }

  constructor(context: Ctx2 = new Ctx2()) {
    context.attachHost(this);
    this.#context = context;
  }

  getContext(): Ctx2 {
    return this.#context;
  }
  getRoot(): Ctx2Node {
    return this.#context.getRoot();
  }

  getSelectors(): readonly Ctx2Selector[] {
    return CTX2_SELECTORS;
  }

  /** Compatibility facade: generic projection is owned by the node. */
  populate(
    target: Ctx2Node,
    source: CtxValue,
    replace = false,
    mode?: Ctx2NotificationMode,
    nameField?: string,
  ): Ctx2Node {
    let owner: Ctx2Node | null = target;
    while (owner?.getParent()) owner = owner.getParent();
    if (owner !== this.getRoot()) throw new Error('Node belongs to another CTX2 tree');
    return target.populate(source, replace, mode, nameField);
  }

  /** Existing factory convenience wrapper, now using the single population path. */
  #addProjection(parent: Ctx2Node, key: CtxKey, value: CtxValue): Ctx2Node {
    const child = parent.addChild(key, value);
    return child.populate(value, false);
  }

  /**
   * Resolve a contextual selector from the calling node, never from the
   * globally deepest UI level. Parent links find its actual owner surface.
   */
  resolveSelector(selector: string, from: Ctx2Node): Ctx2Node | null {
    const root = this.getRoot();
    let owner: Ctx2Node | null = from;
    while (owner?.getParent()) owner = owner.getParent();
    if (owner !== root) return null;

    const ui = root.getChild('ui');
    const flow = root.getChild('flow');
    if (selector === '#api') {
      const api = root.getChild('api');
      if (!api) return null;
      // A request is the direct child of ctx.api; nested operation levels
      // retain their real parent hierarchy. No process-global active pointer.
      for (let node: Ctx2Node | null = from; node?.getParent(); node = node.getParent()) {
        if (node.getParent() === api) {
          return node.getChild('control')?.getChild('kind')?.getValue() === 'request' ? node : null;
        }
      }
      return null;
    }
    // `#` and `#level` are UI-only and locate the calling node's nearest
    // actual enclosing surface. Unlike those, `#flow` names the active Flow
    // root; `#flowstep` names the lexical (or explicitly pointed-to) step.
    // None of these selectors means the immediate parent node.
    if (selector === '#flow') return flow?.getChild('control') ? flow : null;
    for (let node: Ctx2Node | null = from; node; node = node.getParent()) {
      if (ui && node.getKind() === 'ui-level' && this.#isUiLevel(node, ui)) {
        if (selector === '#' || selector === '#level') return node;
        if (
          selector === '#control' ||
          selector === '#state' ||
          selector === '#layout' ||
          selector === '#data'
        ) {
          return node.getChild(selector.slice(1));
        }
      }
      if (flow && node.getKind() === 'flow-step' && this.#isFlowStep(node, flow)) {
        if (selector === '#flowstep') return node;
      }
    }
    if (selector !== '#flowstep') return null;
    // Flow-hosted UI callbacks may refer to the executing step explicitly.
    const pointer = flow?.getChild('control')?.getChild('currentStep')?.getValue();
    if (
      !pointer ||
      typeof pointer !== 'object' ||
      !('kind' in pointer) ||
      pointer.kind !== 'pointer' ||
      !('value' in pointer) ||
      typeof pointer.value !== 'string'
    )
      return null;
    const selected = this.#context.getNode(pointer.value);
    return selected && flow && this.#isFlowStep(selected, flow) ? selected : null;
  }

  /** Modern UI root: system/company/runtime, inactive Flow, lazy UI branch. */
  initializeUiRoot(options: SystemContextOptions): Ctx2Node {
    return this.#construct('root', () => {
      this.#requireEmptyRoot();
      const company = options.company ?? MANATOS_COMPANY;
      const platform =
        options.currentPlatform === undefined ? resolvePlatform(company) : options.currentPlatform;
      const system = createHostSystemContext(options);
      const companyContext = createRuntimeCompanyContext(company, platform);
      const runtime = createEffectiveRuntimeContext(
        company,
        platform,
        null,
        createRuntimeSemanticContext(company, platform),
      );
      return this.#initializeUiRoot(system, companyContext, runtime);
    });
  }

  /**
   * UI roles are assigned at node construction, never registered by path later.
   * The API root deliberately continues using the generic constructor. Values
   * supplied by root factories are initial projections; their physical children
   * are authoritative for all subsequent native UI reads and writes.
   */
  #initializeUiRoot(
    system: CtxValue,
    company: CtxValue,
    runtime: ReturnType<typeof createEffectiveRuntimeContext>,
  ): Ctx2Node {
    const root = this.getRoot();
    const created: Ctx2Node[] = [];
    try {
      const add = (key: string, value: CtxValue, kind: string): Ctx2Node => {
        const node = root.addChild(key, value, null, kind);
        created.push(node);
        return node;
      };
      add('system', system, 'system-context').populate(system, false);
      add('company', company, 'company-context').populate(company, false);
      const runtimeNode = add('runtime', runtime, 'runtime-context');
      for (const [key, role, childRole] of [
        ['subsystems', 'subsystems-context', 'subsystem'],
        ['entities', 'entities-context', 'entity'],
        ['enums', 'enums-context', 'enum'],
      ] as const) {
        const values = runtime[key];
        const collection = runtimeNode.addChild(key, values, null, role);
        for (const [name, value] of Object.entries(values)) {
          collection.addChild(name, value, null, childRole).populate(value, false);
        }
      }
      runtimeNode.addChild('user', null, null, 'user-context');
      add('flow', null, 'flow-context');
      return root;
    } catch (error) {
      for (const node of created) node.delete();
      throw error;
    }
  }

  /** API-specific system/company branches with the shared canonical CTX2 runtime. */
  initializeApiRoot(options: SystemContextOptions): Ctx2Node {
    return this.#construct('root', () => {
      this.#requireEmptyRoot();
      const company = options.company ?? MANATOS_COMPANY;
      const platform =
        options.currentPlatform === undefined ? resolvePlatform(company) : options.currentPlatform;
      const system = createSystemContext(options);
      const companyContext = createCompanyContext(company, platform);
      // API runtimes are selected lazily by the owning HTTP request.
      return this.#initialize([
        ['system', system],
        ['company', companyContext],
        ['api', {}],
      ]);
    });
  }

  #requireEmptyRoot(): void {
    if (this.getRoot().getChildren().length) throw new Error('CTX2 root is already initialized');
  }

  /** Construct under the caller's reservation; rollback only owned branches. */
  #initialize(branches: readonly (readonly [string, CtxValue])[]): Ctx2Node {
    const root = this.getRoot();
    const created: Ctx2Node[] = [];
    try {
      for (const [key, value] of branches) {
        const child = root.addChild(key, value);
        created.push(child);
        child.populate(value, false);
      }
    } catch (error) {
      for (const child of created) child.delete();
      throw error;
    }
    return root;
  }

  /** Publish a complete level and its four namespaces, including the lazy UI branch. */
  createUiLevel(control: Ctx2UiControl, parent?: Ctx2Node): Ctx2Node {
    return this.#construct('ui', () => {
      const { host, kind, instanceId } = control;
      if (
        !['page', 'popup', 'embedded'].includes(host) ||
        typeof kind !== 'string' ||
        !kind.trim() ||
        (instanceId !== undefined && typeof instanceId !== 'string')
      ) {
        throw new Error('Invalid UI level control');
      }
      const root = this.getRoot();
      if (!root.getChild('runtime')) throw new Error('UI root is not initialized');
      const existingUi = root.getChild('ui');
      if (
        parent &&
        (!existingUi || (parent !== existingUi && !this.#isUiLevel(parent, existingUi)))
      ) {
        throw new Error('UI level parent must belong to the active UI chain');
      }
      let createdUi: Ctx2Node | null = null;
      let level: Ctx2Node | null = null;
      try {
        const ui = existingUi ?? (createdUi = root.addChild('ui'));
        const owner = parent ?? ui;
        if (owner.getChild('level')) throw new Error('UI level already active under parent');
        level = owner.addChild('level', undefined, null, 'ui-level');
        const controls = level.addChild('control', undefined, null, 'ui-control');
        this.#addProjection(controls, 'host', host);
        this.#addProjection(controls, 'kind', kind);
        if (instanceId !== undefined) this.#addProjection(controls, 'instanceId', instanceId);
        level.addChild('state', undefined, null, 'ui-state');
        level.addChild('layout', undefined, null, 'ui-layout');
        level.addChild('data', undefined, null, 'ui-data');
        return level;
      } catch (error) {
        if (createdUi) createdUi.delete();
        else level?.delete();
        throw error;
      }
    });
  }

  /** A parent UI level must not close while its nested level is active. */
  closeUiLevel(level: Ctx2Node): boolean {
    if (this.#construction) return false;
    const ui = this.getRoot().getChild('ui');
    if (!ui || !this.#isUiLevel(level, ui)) return false;
    if (level.getChild('level')) throw new Error('Close the nested UI level first');
    return level.delete();
  }

  #isUiLevel(node: Ctx2Node, ui: Ctx2Node): boolean {
    let current: Ctx2Node | null = node;
    if (current.getName() !== 'level' || current.getKind() !== 'ui-level') return false;
    while (current !== ui && current?.getName() === 'level' && current.getKind() === 'ui-level') {
      current = current.getParent();
    }
    return current === ui;
  }

  /** Publish a complete active Flow in one consolidated mutation scope. */
  createFlow(name: string, instanceId: string): Ctx2Node {
    if (!name.trim() || !instanceId.trim()) throw new Error('Flow name/id is required');
    if (this.#construction === 'root') throw new Error('CTX2 host construction in progress');
    if (this.#flowTransition) throw new Error('Flow lifecycle transition in progress');
    const root = this.getRoot();
    const flow = root.getChild('flow');
    if (!flow) throw new Error('UI Flow root is not initialized');
    if (flow.getChild('control')) throw new Error('Flow is already active');
    if (flow.getValue() !== null || flow.getChildren().length) {
      throw new Error('Flow root is not inactive');
    }
    this.#flowTransition = true;
    try {
      return this.#context.mutate('consolidated', () => {
        // The atomic value API checks the immutable origin before committing.
        // Never construct an active Flow if its activation write is suppressed.
        if (!this.#context.setMembers(root, { flow: undefined })) {
          throw new Error('Flow activation rejected by CTX2 origin protection');
        }
        try {
          const control = flow.addChild('control', undefined, null, 'flow-control');
          for (const [key, value] of Object.entries({
            host: 'flow',
            kind: 'flow',
            name,
            instanceId,
            status: 'running',
            currentStep: null,
          }))
            this.#addProjection(control, key, value);
          flow.addChild('steps');
        } catch (error) {
          // The reservation is held through rollback notifications. No other
          // host execution can claim this persistent root in the meantime.
          flow.resetChildren(null, 'steps');
          throw error;
        }
        return flow;
      });
    } finally {
      this.#flowTransition = false;
    }
  }

  /** Register a complete Flow step, optionally nested under another step. */
  createFlowStep(id: string, parent?: Ctx2Node): Ctx2Node {
    if (!validStepId(id)) throw new Error(`Invalid Flow step identifier: ${id}`);
    if (this.#construction === 'root') throw new Error('CTX2 host construction in progress');
    if (this.#flowTransition) throw new Error('Flow lifecycle transition in progress');
    const flow = this.getRoot().getChild('flow');
    if (!flow?.getChild('control')) throw new Error('No active Flow');
    const owner = parent ?? flow;
    if (owner !== flow && !this.#isFlowStep(owner, flow)) {
      throw new Error('Flow step parent does not belong to this Flow');
    }
    const existing = owner.getChild('steps');
    if (existing?.getChild(id)) throw new Error(`Duplicate Flow step: ${id}`);
    this.#flowTransition = true;
    try {
      return this.#context.mutate('consolidated', () => {
        let steps = existing;
        let step: Ctx2Node | null = null;
        try {
          steps ??= owner.addChild('steps');
          step = steps.addChild(id, undefined, null, 'flow-step');
          const control = step.addChild('control', undefined, null, 'flow-control');
          for (const [key, value] of Object.entries({
            host: 'flow',
            kind: 'step',
            id,
            status: 'pending',
            startedAt: null,
            endedAt: null,
            error: null,
          }))
            this.#addProjection(control, key, value);
          step.addChild('data');
          return step;
        } catch (error) {
          // Only undo structure created by this operation, never a sibling.
          if (!existing) steps?.delete();
          else step?.delete();
          throw error;
        }
      });
    } finally {
      this.#flowTransition = false;
    }
  }

  /** Remove this step and its nested steps, without affecting other steps. */
  deleteFlowStep(step: Ctx2Node): boolean {
    if (this.#construction === 'root' || this.#flowTransition) return false;
    const flow = this.getRoot().getChild('flow');
    if (!flow || !this.#isFlowStep(step, flow)) return false;
    // A single-node deletion already protects overlapping subtrees. Allow
    // safe sibling operations and completed-deletion callbacks to close Flow.
    return step.delete();
  }

  #isFlowStep(node: Ctx2Node, flow: Ctx2Node): boolean {
    if (node.getKind() !== 'flow-step') return false;
    let current: Ctx2Node | null = node;
    while (current !== flow) {
      const steps: Ctx2Node | null = current.getParent();
      if (!steps || steps.getName() !== 'steps') return false;
      current = steps.getParent();
      if (!current || (current !== flow && current.getKind() !== 'flow-step')) return false;
    }
    return true;
  }

  /** End the active Flow and restore the persistent null root slot. */
  closeFlow(): boolean {
    if (this.#construction === 'root' || this.#flowTransition) return false;
    const flow = this.getRoot().getChild('flow');
    if (!flow?.getChild('control')) return false;
    // Tear down steps before the control, so #flow remains available while
    // step deletion notifications are delivered.
    this.#flowTransition = true;
    try {
      return flow.resetChildren(null, 'steps');
    } finally {
      this.#flowTransition = false;
    }
  }
}
