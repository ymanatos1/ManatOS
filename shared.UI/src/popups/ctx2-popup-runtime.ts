/**
 * Step 15G2B — the existing Popup definitions/business policies on ONE physical
 * CTX2 Page/Popup owner. The original semantic components and Step10 watcher
 * remain the action/layout/rule authorities. This does not mount EJS1 or NG1.
 * A renderer snapshot is built on demand; no legacy CTX or mutable mirror exists.
 */
import { type Ctx2Node, type CtxValue } from '@manatos/shared/context2';
import { appendContextPathMember } from '@manatos/shared/modern';
import { Ctx2UiRoot } from '../runtime/ctx2-ui-root.js';
import { Ctx2UiSurfaceRuntime } from '../runtime/surface/ctx2-surface-runtime.js';
import { Ctx2UiEmbeddedRuntime } from '../runtime/surface/ctx2-embedded-runtime.js';
import { Ctx2UiReactivityRuntime } from '../runtime/ctx2-reactivity.js';
import { createUiSemanticLayoutNode } from '../runtime/layout/node.js';
import {
  createUiSurfaceInvocation,
  createUiSurfaceResult,
  type UiSurfaceCloseReason,
  type UiSurfaceOpenOptions,
  type UiSurfaceResult,
} from '../runtime/surface/invocation.js';
import type { UiSurfaceEventListener } from '../runtime/surface/events.js';
import {
  popupViews,
  type UiPopupDefinition,
  type UiPopupTabDefinition,
  type UiPopupFieldDefinition,
} from './popup-definition.js';
import { popupReactiveExpressions } from './popup-reactivity.js';
import { createPopupEmbeddedRegistry } from './embedded/registry.js';
import { popupSelector } from './embedded/PopupComponents.js';
import type { UiPopupRootDefinition } from './embedded/PopupRoot.js';
import type {
  UiPopupActionListener,
  UiPopupFieldState,
  UiPopupLevel,
  UiPopupSensitiveFacts,
} from './popup-contracts.js';

let nextId = 0;
const physical = (node: Ctx2Node, path: string): Ctx2Node => {
  const result = node.getNode('.' + path);
  if (!result) throw new Error('Missing native Popup node: ' + path);
  return result;
};
const view = (node: Ctx2Node): unknown => {
  const children = node.getChildren();
  if (children.length) {
    const result: Record<string, unknown> = Object.create(null);
    for (const child of children) result[String(child.getName())] = view(child);
    return result;
  }
  const value = node.getValue();
  return value === undefined ? undefined : structuredClone(value);
};
const fact = (field: UiPopupFieldDefinition): UiPopupFieldState => ({
  ...field,
  ...(!field.sensitive ? { originalValue: field.initialValue ?? '' } : {}),
  ...(field.sensitive
    ? {
        valid: false,
        present: false,
        length: 0,
        lengthValid: false,
        hasAlpha: false,
        hasNumber: false,
        hasSymbol: false,
        matches: false,
      }
    : { valid: Boolean(field.initialValue), value: field.initialValue ?? '' }),
});
const safeFacts = (facts: UiPopupSensitiveFacts): UiPopupSensitiveFacts => ({
  valid: facts.valid === true,
  present: facts.present === true,
  length: facts.length ?? 0,
  lengthValid: facts.lengthValid === true,
  hasAlpha: facts.hasAlpha === true,
  hasNumber: facts.hasNumber === true,
  hasSymbol: facts.hasSymbol === true,
  matches: facts.matches === true,
});

/** Validates a Popup definition BEFORE any CTX2 mutation or semantic component mount. */
function preflight(definition: UiPopupDefinition): readonly UiPopupTabDefinition[] {
  const views = popupViews(definition);
  const names = new Set(views.map((tab) => tab.id));
  if (
    names.size !== views.length ||
    (views.length > 1 && !names.has(definition.initialTab ?? '')) ||
    (views.length === 1 &&
      definition.initialTab !== undefined &&
      definition.initialTab !== views[0]?.id)
  )
    throw new Error('Popup has invalid tab identities or initial selection.');
  for (const route of definition.navigation ?? [])
    if (!names.has(route.from) || !names.has(route.to) || !route.actionId)
      throw new Error('Popup declares an invalid navigation route.');
  const fields = new Set(definition.fields.map((field) => field.id));
  if (fields.size !== definition.fields.length)
    throw new Error('Popup has duplicate field identities.');
  for (const tab of views)
    for (const id of tab.invalidateOn ?? [])
      if (!fields.has(id)) throw new Error(`Tab '${tab.id}' invalidates undeclared field '${id}'.`);
  return views;
}

export interface Ctx2UiPopupOptions {
  readonly parent?: Ctx2UiSurfaceRuntime | null;
  readonly invocation?: UiSurfaceOpenOptions;
}

export class Ctx2UiPopupRuntime {
  readonly definition: UiPopupDefinition;
  readonly views: readonly UiPopupTabDefinition[];
  readonly hasTabs: boolean;
  readonly instanceId: string;
  readonly surface: Ctx2UiSurfaceRuntime;
  readonly embedded: Ctx2UiEmbeddedRuntime;
  readonly #root: Ctx2UiRoot;
  readonly #fields: ReadonlyMap<string, UiPopupFieldDefinition>;
  readonly #invalidates: ReadonlyMap<string, readonly string[]>;
  readonly #actions = new Set<UiPopupActionListener>();
  #stop: () => void = () => {};
  #shown = false;
  #disposing = false;
  #disposed = false;
  #reconciling = false;

  constructor(root: Ctx2UiRoot, definition: UiPopupDefinition, options: Ctx2UiPopupOptions = {}) {
    const views = preflight(definition);
    this.definition = definition;
    this.views = views;
    this.hasTabs = views.length > 1;
    this.instanceId = `native-popup-${++nextId}`;
    this.#root = root;
    this.#fields = new Map(definition.fields.map((field) => [field.id, field]));
    const invalidations = new Map<string, string[]>();
    for (const tab of views)
      for (const field of tab.invalidateOn ?? [])
        invalidations.set(field, [...(invalidations.get(field) ?? []), tab.id]);
    this.#invalidates = invalidations;
    let embedded: Ctx2UiEmbeddedRuntime | null = null;
    let reactive: Ctx2UiReactivityRuntime | null = null;
    const invocation = createUiSurfaceInvocation(options.invocation);
    const flow = options.invocation?.flow;
    const surface = new Ctx2UiSurfaceRuntime(
      root,
      { host: 'popup', kind: definition.id, instanceId: this.instanceId },
      (nodes) => {
        const owner = nodes.control.addChild('invocation', undefined, null, 'ui-invocation');
        owner.populate(invocation);
        if (flow) nodes.control.addChild('flow', undefined, null, 'ui-flow').populate(flow);
        nodes.control
          .addChild('result', undefined, null, 'ui-result')
          .populate(createUiSurfaceResult());
        const state = nodes.state;
        if (views.length > 1) state.addChild('tab', definition.initialTab);
        state.addChild('busy', false);
        state.addChild('notice', null);
        state.addChild('noticeTone', 'info');
        for (const group of [
          'rules',
          'actions',
          'visibleActions',
          'visibleTabs',
          'enabledTabs',
          'requiredTabs',
          'invalidatedTabs',
        ])
          state.addChild(group, undefined, null, 'ui-popup-state-group');
        state.addChild('expressionErrors', {});
        state.addChild('embeddedErrors', {});
        const data = nodes.data;
        data.addChild('content', structuredClone(invocation.params) as CtxValue);
        const selection = data.addChild('selection', undefined, null, 'ui-selection');
        selection.addChild('externalProviderId', null);
        const fields = data.addChild('fields', undefined, null, 'ui-popup-fields');
        const current = data.addChild('current', undefined, null, 'ui-popup-current');
        const original = data.addChild('original', undefined, null, 'ui-popup-original');
        for (const definition of this.definition.fields) {
          const initial = fact(definition);
          const field = fields.addChild(definition.id, undefined, null, 'field');
          for (const [key, value] of Object.entries(initial))
            field.addChild(key, value as CtxValue);
          current.addChild(
            definition.id,
            (definition.sensitive
              ? {
                  valid: false,
                  present: false,
                  length: 0,
                  lengthValid: false,
                  hasAlpha: false,
                  hasNumber: false,
                  hasSymbol: false,
                  matches: false,
                }
              : (definition.initialValue ?? '')) as CtxValue,
          );
          original.addChild(
            definition.id,
            (definition.sensitive
              ? {
                  valid: false,
                  present: false,
                  length: 0,
                  lengthValid: false,
                  hasAlpha: false,
                  hasNumber: false,
                  hasSymbol: false,
                  matches: false,
                }
              : (definition.initialValue ?? '')) as CtxValue,
          );
        }
        // Declarative output identities are physically allocated BEFORE Step10 attaches.
        const expressions = popupReactiveExpressions(this.definition, nodes.level.getPath());
        for (const item of expressions) {
          const relative = item.outputPath.slice(nodes.level.getPath().length + 1).split('.');
          if (relative.length !== 3 || relative[0] !== 'state')
            throw new Error('Popup declared an invalid native reactive output');
          const container = physical(state, relative[1]);
          if (container.getChild(relative[2])) throw new Error('Duplicate Popup reactive output');
          container.addChild(relative[2], false);
        }
        for (const tab of views) state.getChild('invalidatedTabs')!.addChild(tab.id, false);
        embedded = new Ctx2UiEmbeddedRuntime(root.context, nodes, createPopupEmbeddedRegistry(), {
          createNode: (kind, id, elementId, field) =>
            createUiSemanticLayoutNode(
              kind,
              id,
              `popup:${id}`,
              // Writer.add accepts either an authored CSS selector or a plain
              // popup layout ID. Preserve full selectors; wrap only IDs.
              // Double-wrapping selectors breaks Auth columns/title/body,
              // while leaving raw IDs breaks provider-list/field targets.
              /^[A-Za-z0-9_-]+$/.test(elementId) ? popupSelector(elementId) : elementId,
              {},
              field,
            ),
          errorsNode: state.getChild('embeddedErrors')!,
          tabId: (path) => this.#tabFromLayout(path, nodes.level.getPath()),
        });
        embedded.mountRoot(
          {
            id: 'layout',
            kind: 'popup-root',
            views,
            actions: definition.actions,
            titleTools: [
              ...(definition.showLanguageSelection ? ['language' as const] : []),
              ...(definition.allowFontScale ? ['fontScale' as const] : []),
              ...(definition.allowDebugger ? ['debugger' as const] : []),
              ...(definition.allowDebugger && flow?.stepPath ? ['flowDebugger' as const] : []),
              ...(invocation.allowXClosure ? ['close' as const] : []),
            ],
          } as UiPopupRootDefinition,
          createUiSemanticLayoutNode(
            'component',
            'layout',
            'popup:layout',
            popupSelector('layout'),
            {},
            undefined,
            true,
          ),
        );
      },
      options.parent ?? null,
      () => {
        this.#disposed = true;
        this.#stop();
        this.#actions.clear();
        try {
          reactive?.dispose();
        } finally {
          embedded?.dispose();
        }
      },
      definition.recovery ?? 'unclassified',
    );
    this.surface = surface;
    const mounted = embedded as Ctx2UiEmbeddedRuntime | null;
    if (!mounted) {
      surface.dispose();
      throw new Error('Native Popup embedded publication incomplete');
    }
    this.embedded = mounted;
    try {
      mounted.attach(surface);
      reactive = new Ctx2UiReactivityRuntime(
        root.context,
        surface.level,
        popupReactiveExpressions(definition, surface.levelPath),
        surface.nodes.state.getChild('expressionErrors'),
      );
      this.#stop = surface.subscribe(
        () => this.#reconcileActiveTab(),
        `${this.instanceId}:popup-tabs`,
      );
      this.#reconcileActiveTab();
      // A report is a sanitized snapshot, not a live authorization projection.
      // Retire that existing snapshot when the underlying session grants change.
      if (definition.presentation?.content === 'change-report') {
        surface.onRecordCommitted(
          () => {},
          () => {
            if (!surface.level.delete()) throw new Error('Revoked report could not be retired');
          },
        );
      }
    } catch (error) {
      surface.dispose();
      throw error;
    }
  }
  get levelPath(): string {
    return this.surface.levelPath;
  }
  get isActive(): boolean {
    return !this.#disposed && !this.#disposing && this.surface.isActive;
  }
  #active(): void {
    if (!this.isActive) throw new Error('Native Popup owner retired or disposed');
  }
  #node(relative: string): Ctx2Node {
    return physical(this.surface.level, relative);
  }
  #read<T>(relative: string): T {
    return view(this.#node(relative)) as T;
  }
  /** Synchronous level projection for EJS/NG presentation only. No CTX mirror. */
  #presentationLevel(level: Ctx2Node): UiPopupLevel {
    const read = <T>(path: string): T => view(physical(level, path)) as T;
    const control = physical(level, 'control');
    return {
      control: {
        host: 'popup',
        kind: this.definition.id,
        instanceId: this.instanceId,
        invocation: read<UiPopupLevel['control']['invocation']>('control.invocation'),
        ...(control.getChild('flow')
          ? { flow: read<NonNullable<UiPopupLevel['control']['flow']>>('control.flow') }
          : {}),
        result: read<UiPopupLevel['control']['result']>('control.result'),
      },
      state: read<UiPopupLevel['state']>('state'),
      layout: read<UiPopupLevel['layout']>('layout'),
      data: read<UiPopupLevel['data']>('data'),
    };
  }
  get level(): UiPopupLevel {
    this.#active();
    return this.#presentationLevel(this.surface.level);
  }
  /**
   * Renderer/Flow event compatibility: listeners see the *physical* level
   * synchronously projected into the existing UiPopupLevel contract. This
   * deliberately remains valid for `disposing`, after the public active guard
   * has closed but BEFORE native nodes are torn down. Never retain as live state.
   */
  onPresentationEvent(listener: UiSurfaceEventListener<UiPopupLevel>): () => void {
    this.#active();
    return this.surface.onEvent((event, path, level) =>
      listener(event, path, this.#presentationLevel(level)),
    );
  }
  get activeTab(): UiPopupTabDefinition {
    const id = this.hasTabs ? this.#read<string>('state.tab') : this.views[0]?.id;
    const tab = this.views.find((item) => item.id === id);
    if (!tab) throw new Error('Unknown Popup tab: ' + id);
    return tab;
  }
  read(relative: string): unknown {
    return this.#read(relative);
  }
  subscribe(listener: () => void): () => void {
    this.#active();
    return this.surface.subscribe(() => listener(), `${this.instanceId}:renderer`);
  }
  onSurfaceEvent(listener: UiSurfaceEventListener<Ctx2Node>): () => void {
    this.#active();
    return this.surface.onEvent(listener);
  }
  onAction(listener: UiPopupActionListener): () => void {
    this.#active();
    this.#actions.add(listener);
    return () => this.#actions.delete(listener);
  }
  #field(id: string): UiPopupFieldDefinition {
    const definition = this.#fields.get(id);
    if (!definition) throw new Error('Unknown Popup field: ' + id);
    return definition;
  }
  setFieldValue(id: string, value: string, valid: boolean): void {
    this.#active();
    if (this.#field(id).sensitive)
      throw new Error(`Sensitive field '${id}' cannot store raw values in CTX.`);
    const node = this.#node('data.fields.' + id);
    const prior = node.getChild('value')?.getValue();
    if (prior === value && node.getChild('valid')?.getValue() === valid) return;
    this.#node('data.current.' + id).setValue(value);
    node.getChild('value')!.setValue(value);
    node.getChild('valid')!.setValue(valid);
    if (prior !== value) this.#invalidate(id);
  }
  setSensitiveFacts(id: string, facts: UiPopupSensitiveFacts): void {
    this.#active();
    if (!this.#field(id).sensitive) throw new Error(`Field '${id}' is not sensitive.`);
    if (Object.hasOwn(facts, 'value'))
      throw new Error('Sensitive CTX projections cannot contain values.');
    const safe = safeFacts(facts);
    const node = this.#node('data.fields.' + id);
    if (
      Object.entries(safe).every(([key, value]) => Object.is(node.getChild(key)?.getValue(), value))
    )
      return;
    this.#node('data.current.' + id).setValue(safe as CtxValue);
    for (const [key, value] of Object.entries(safe))
      node.getChild(key)!.setValue(value as CtxValue);
    this.#invalidate(id);
  }
  #invalidate(id: string): void {
    for (const tab of this.#invalidates.get(id) ?? [])
      if (!this.tabInvalidated(tab)) this.#node('state.invalidatedTabs.' + tab).setValue(true);
  }
  commitBaseline(): void {
    this.#active();
    for (const field of this.definition.fields) {
      const value = this.#node('data.current.' + field.id).getValue();
      this.#node('data.original.' + field.id).setValue(structuredClone(value) as CtxValue);
      if (!field.sensitive) {
        const node = this.#node('data.fields.' + field.id);
        node.getChild('originalValue')!.setValue(typeof value === 'string' ? value : '');
      }
    }
    for (const tab of this.views) this.acknowledgeTab(tab.id);
  }
  tabVisible(id: string): boolean {
    return (
      this.views.some((tab) => tab.id === id) &&
      this.#read<boolean>('state.visibleTabs.' + id) !== false
    );
  }
  tabEnabled(id: string): boolean {
    return (
      this.views.some((tab) => tab.id === id) &&
      this.#read<boolean>('state.enabledTabs.' + id) !== false
    );
  }
  tabRequired(id: string): boolean {
    return (
      this.views.some((tab) => tab.id === id) &&
      this.#read<boolean>('state.requiredTabs.' + id) === true
    );
  }
  tabInvalidated(id: string): boolean {
    return this.#read<boolean>('state.invalidatedTabs.' + id) === true;
  }
  acknowledgeTab(id: string): void {
    this.#active();
    if (!this.views.some((tab) => tab.id === id)) throw new Error('Unknown Popup tab: ' + id);
    if (this.tabInvalidated(id)) this.#node('state.invalidatedTabs.' + id).setValue(false);
  }
  canSelectTab(id: string): boolean {
    return this.tabVisible(id) && this.tabEnabled(id);
  }
  #reconcileActiveTab(): void {
    if (
      !this.isActive ||
      this.#reconciling ||
      !this.hasTabs ||
      this.canSelectTab(this.#read('state.tab'))
    )
      return;
    const fallback = this.views.find((tab) => this.canSelectTab(tab.id));
    if (!fallback) return;
    this.#reconciling = true;
    try {
      this.#node('state.tab').setValue(fallback.id);
    } finally {
      this.#reconciling = false;
    }
  }
  selectTab(id: string): void {
    this.#active();
    if (!this.views.some((tab) => tab.id === id)) throw new Error('Unknown Popup tab: ' + id);
    if (!this.canSelectTab(id) || !this.hasTabs) return;
    if (this.#read('state.tab') !== id) this.#node('state.tab').setValue(id);
  }
  #tabFromLayout(path: string, level: string): string {
    if (
      !this.hasTabs &&
      (path === level + '.layout.content' ||
        path.startsWith(level + '.layout.content.') ||
        path.startsWith(level + '.layout.content['))
    )
      return this.views[0]!.id;
    const tab = this.views.find((tab) => {
      const base = level + '.layout.tabs.' + tab.id;
      return path === base || path.startsWith(base + '.') || path.startsWith(base + '[');
    });
    if (tab) return tab.id;
    if (
      path === level + '.layout' ||
      path.startsWith(level + '.layout.title') ||
      path.startsWith(level + '.layout.actions') ||
      path === level + '.layout.tabs'
    )
      return '';
    throw new Error('Embedded layout is not within a declared Popup tab: ' + path);
  }
  /** Revisit static semantic layout on the owned tab without remounting. */
  reconcileTabLayout(id: string): void {
    this.#active();
    if (!this.views.some((tab) => tab.id === id)) throw new Error('Unknown Popup tab: ' + id);
    const path = this.hasTabs
      ? appendContextPathMember(this.levelPath + '.layout.tabs', id)
      : this.levelPath + '.layout.content';
    this.embedded.reconcile(path + '.');
  }
  setBusy(busy: boolean): void {
    this.#active();
    if (this.#read('state.busy') !== busy) this.#node('state.busy').setValue(busy);
  }
  setNotice(notice: string | null, tone: 'info' | 'danger' = 'info'): void {
    this.#active();
    if (this.#read('state.noticeTone') !== tone) this.#node('state.noticeTone').setValue(tone);
    if (this.#read('state.notice') !== notice) this.#node('state.notice').setValue(notice);
  }
  setResource(name: string, value: unknown): void {
    this.#active();
    const node = this.surface.nodes.data.getNode('.resources.runtime.' + name);
    if (!node) throw new Error('Unknown or undeclared native Popup resource: ' + name);
    node.setValue(structuredClone(value) as CtxValue);
  }
  setResourceStatus(
    name: string,
    status: 'idle' | 'loading' | 'ready' | 'error',
    error: string | null = null,
  ): void {
    this.#active();
    const node = this.surface.nodes.state.getChild(name);
    if (!node || !node.getChild('status') || !node.getChild('error'))
      throw new Error('Unknown or undeclared native Popup resource status: ' + name);
    node.getChild('status')!.setValue(status);
    node.getChild('error')!.setValue(error);
  }
  #result(
    reason: UiSurfaceResult['reason'],
    actionId: string | null = null,
    value: string | null = null,
  ): void {
    const node = this.#node('control.result');
    this.#root.context.mutate('consolidated', () => {
      node.getChild('reason')!.setValue(reason);
      node.getChild('actionId')!.setValue(actionId);
      node.getChild('value')!.setValue(value);
    });
  }
  requestAction(actionId: string): void {
    this.#active();
    const nav = this.definition.navigation?.find(
      (route) => route.from === this.activeTab.id && route.actionId === actionId,
    );
    if (nav) {
      if (!this.#read<boolean>('state.busy') && this.canSelectTab(nav.to)) this.selectTab(nav.to);
      return;
    }
    const candidate = (this.definition.actions ?? this.activeTab.actions).find(
      (action) => action.id === actionId,
    );
    if (!candidate) throw new Error(`Action '${actionId}' is not available on this tab.`);
    if (
      this.#read<boolean>('state.busy') ||
      !this.#read<boolean>('state.actions.' + actionId) ||
      this.#read<boolean>('state.visibleActions.' + actionId) === false
    )
      return;
    const path = this.definition.actions
      ? '.layout.actions'
      : this.hasTabs
        ? '.layout.tabs.' + this.activeTab.id + '.actions'
        : '.layout.content.actions';
    const effects = this.embedded.dispatchEvent(this.levelPath + path, {
      type: 'action',
      action: actionId,
    }).effects;
    const intent = effects.find((effect) => effect.type === 'popup-action' && 'actionId' in effect);
    if (!intent || !('actionId' in intent) || intent.actionId !== actionId)
      throw new Error('Unowned native Popup action: ' + actionId);
    if ('targetTab' in intent && typeof intent.targetTab === 'string') {
      this.selectTab(intent.targetTab);
      return;
    }
    this.#result('action', actionId);
    const control = this.level.control;
    const event = control.flow?.events[actionId] ?? control.invocation.events[actionId];
    if (event) this.surface.emit(event);
    if (!this.isActive) return;
    const request = { popupId: this.definition.id, actionId, activeTab: this.activeTab.id };
    for (const listener of [...this.#actions]) listener(request);
  }
  requestSurfaceAction(actionId: string, value: string | null = null): void {
    this.#active();
    if (this.#read<boolean>('state.busy')) return;
    const control = this.level.control;
    const event = control.flow?.events[actionId] ?? control.invocation.events[actionId];
    if (!event) return;
    if (actionId === 'externalProvider')
      this.#node('data.selection.externalProviderId').setValue(value);
    this.#result('action', actionId, value);
    this.surface.emit(event);
  }
  setClosingResult(reason: UiSurfaceCloseReason, actionId: string | null = null): void {
    this.#active();
    this.#result(reason, actionId);
  }
  notifyShown(): void {
    this.#active();
    if (this.#shown) return;
    this.#shown = true;
    this.surface.emit('shown');
  }
  dispose(): void {
    if (this.#disposed || this.#disposing) return;
    if (!this.surface.isActive) {
      this.#disposed = true;
      return;
    }
    this.surface.assertCloseAllowed();
    if (this.surface.hasChild()) throw new Error('Cannot dispose Popup while nested child is open');
    this.#disposing = true;
    let failure: unknown;
    try {
      const result = this.#read<UiSurfaceResult>('control.result');
      if (result.reason === null || result.reason === 'action') this.#result('host');
      this.surface.emit('disposing');
    } catch (error) {
      failure = error;
    } finally {
      // A renderer/Flow observer exception cannot leave credential facts or
      // native subscriptions attached. Keep the original exception if both fail.
      try {
        this.surface.dispose();
      } catch (error) {
        failure ??= error;
      }
      this.#disposing = false;
    }
    if (failure !== undefined) throw failure;
  }
}
