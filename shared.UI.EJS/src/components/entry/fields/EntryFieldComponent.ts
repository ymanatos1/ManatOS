import { equivalentCalculatedValue } from '@manatos/shared/modern';
import { dispatchUiNativeComponentEvent, uiNativeFieldInteraction } from '@manatos/shared-ui';
import { mountFieldToolsMenu, disposeFieldToolsMenu } from './FieldToolsMenu.js';
import {
  createUiFieldBehavior,
  type UiFieldBehavior,
  type UiRuntimeCatalogue,
  type UiEntryFieldPresentation,
  type UiEntryFieldHistory,
  type UiEmbeddedInteractionEvent,
  type UiEmbeddedDispatchResult,
} from '@manatos/shared-ui';

/**
 * EJS typed Field renderer and native-input boundary.
 * Mounted Fields own their DOM listeners and prepared behavior; the Entry
 * Surface owns semantic effects and #data.current mutations.
 */
export type EjsFieldControlDispatch = (
  field: string,
  event: UiEmbeddedInteractionEvent,
  layoutId?: string,
  tabIndex?: number,
) => UiEmbeddedDispatchResult;

/** Shared EJS Field mount, normalizer and cleanup. Concrete Fields select and
 * update their controls; the concrete Field templates explicitly own the
 * FieldTools slot. FormField owns only the label and outer layout. */
export abstract class EntryFieldComponent {
  abstract readonly templateName: string;
  protected behavior: UiFieldBehavior | null = null;
  protected runtimeCatalogue: UiRuntimeCatalogue | undefined;
  private behaviorKey = '';
  private field: UiEntryFieldPresentation | null = null;
  private dispatcher: EjsFieldControlDispatch | null = null;
  private hasProjection = false;
  private projectedValue: unknown;
  private readonly localEdits = new Map<
    HTMLInputElement,
    { value: unknown; valid: boolean; recovered?: true }
  >();
  private composing: HTMLInputElement | null = null;
  private deferredAuthoritativeInput: HTMLInputElement | null = null;
  private reconciliationRefresh: ReturnType<typeof setTimeout> | null = null;
  protected constructor(protected readonly root: HTMLElement) {}

  /** Each typed instance owns one metadata-prepared Behavior; no per-render lookup. */
  prepare(field: UiEntryFieldPresentation, runtime?: UiRuntimeCatalogue): void {
    this.field = field;
    this.runtimeCatalogue = runtime;
    // Render the child once inside this concrete Field's declared HTML slot.
    // FormField never creates tools or owns their state.
    const slot =
      field.presentation?.toolsPlacement === 'label-end'
        ? this.root
            .closest<HTMLElement>('.manatos-form-field')
            ?.querySelector<HTMLElement>(
              '.manatos-form-field-heading [data-entry-field-tools-slot]',
            )
        : this.root.querySelector<HTMLElement>('[data-entry-field-tools-slot]');
    if (slot && !field.filterUsage) mountFieldToolsMenu(slot, field, runtime);
    const key = `${field.entityKey}.${field.field}`;
    if (this.behaviorKey !== key) {
      this.behavior = createUiFieldBehavior(field.entityKey, field.field, runtime);
      this.behaviorKey = key;
    }
  }

  protected displayText(field: UiEntryFieldPresentation): string {
    return this.behavior?.formatText(field.value, field.language) ?? field.text;
  }

  mount(): void {
    const template = document.querySelector<HTMLTemplateElement>(
      `template[data-manatos-field-template="${this.templateName}"]`,
    );
    if (!template) throw new Error(`Missing EJS Field template: ${this.templateName}`);
    this.root.appendChild(template.content.cloneNode(true));
  }

  abstract update(field: UiEntryFieldPresentation): void;

  /** Only the Field writes its native value. Preserve provisional spelling and
   * caret while editing; an authoritative canonical change still wins (Undo,
   * external mutation, calculated result). */
  protected reconcileInput(
    input: HTMLInputElement,
    value: string,
    field: UiEntryFieldPresentation,
  ): void {
    if (field.placeholder) input.placeholder = field.placeholder;
    else if (input.hasAttribute('placeholder')) input.removeAttribute('placeholder');
    if (input.value === value) {
      if (this.composing !== input) this.deferredAuthoritativeInput = null;
      if (this.localEdits.get(input)?.recovered) this.localEdits.delete(input);
      return;
    }
    if (
      field.filterUsage &&
      input === input.ownerDocument.activeElement &&
      this.hasProjection &&
      Object.is(field.value, this.projectedValue)
    )
      return;
    const edit = this.localEdits.get(input);
    if (!field.readOnly && this.composing === input) {
      if (
        (!edit || !edit.valid || !Object.is(field.value, edit.value)) &&
        (!this.hasProjection || !Object.is(field.value, this.projectedValue))
      )
        this.deferredAuthoritativeInput = input;
      return;
    }
    const requiresAuthoritativeSync =
      this.deferredAuthoritativeInput === input &&
      !(edit?.valid && Object.is(field.value, edit.value));
    this.deferredAuthoritativeInput = null;
    if (
      !field.readOnly &&
      !requiresAuthoritativeSync &&
      edit &&
      // A reopened parent may immediately lose focus to the next recovered
      // child. Preserve each readable native draft until its canonical value
      // changes or the user edits that control again.
      ((edit.recovered &&
        this.hasProjection &&
        equivalentCalculatedValue(field.value, this.projectedValue)) ||
        (input.ownerDocument.activeElement === input &&
          ((this.hasProjection && Object.is(field.value, this.projectedValue)) ||
            (edit.valid && Object.is(field.value, edit.value)))))
    )
      return;
    input.value = value;
    this.localEdits.delete(input);
  }

  /** Resume native reconciliation without synthesizing input or a new edit.
   * IME pre-edit text resumes as ordinary provisional text. */
  retainRecoveredInput(target: HTMLInputElement): void {
    if (!this.field || this.field.readOnly || !this.root.contains(target))
      throw new Error('Entry Field no longer owns recovered input');
    this.localEdits.set(target, { value: undefined, valid: false, recovered: true });
  }

  /** Complete a concrete projection atomically, after its native writes. */
  updateProjection(field: UiEntryFieldPresentation): void {
    this.update(field);
    this.projectedValue = field.value;
    this.hasProjection = true;
  }

  /** The Entry runtime owns history; concrete Fields own their action controls. */
  updateHistory(_history: UiEntryFieldHistory | undefined): void {
    // Future typed fields may opt in without duplicating CTX history.
    void _history;
  }

  /** A composite Field can project a single canonical event from native parts. */
  protected nativeInteraction(native: Event): UiEmbeddedInteractionEvent | null {
    return uiNativeFieldInteraction(native);
  }

  /** Listen within this Field only; parents never decode field-type input. */
  attachControl(dispatch: EjsFieldControlDispatch): void {
    if (this.dispatcher) throw new Error('EJS Field input listener already attached.');
    this.dispatcher = dispatch;
    this.root.addEventListener('input', this.onInput);
    this.root.addEventListener('change', this.onInput);
    this.root.addEventListener('compositionstart', this.onCompositionStart);
    this.root.addEventListener('compositionend', this.onCompositionEnd);
    for (const name of [
      'keydown',
      'keyup',
      'click',
      'focusin',
      'focusout',
      'pointerdown',
      'pointerup',
    ])
      this.root.addEventListener(name, this.onInput);
  }

  private readonly onCompositionStart = (event: Event): void => {
    if (event.target instanceof HTMLInputElement) this.composing = event.target;
  };

  private scheduleReconciliation(): void {
    if (this.reconciliationRefresh !== null) clearTimeout(this.reconciliationRefresh);
    this.reconciliationRefresh = setTimeout(() => {
      this.reconciliationRefresh = null;
      // A focusout may precede the final native change event. Reconcile after
      // the event sequence, but never interrupt an unfinished IME composition.
      if (this.composing) return;
      for (const [target, edit] of this.localEdits)
        if (!edit.recovered && target.ownerDocument.activeElement !== target)
          this.localEdits.delete(target);
      if (this.field && this.root.isConnected) this.updateProjection(this.field);
    }, 0);
  }

  private readonly onCompositionEnd = (): void => {
    this.composing = null;
    // The final native input/change may follow compositionend.
    this.scheduleReconciliation();
  };

  private readonly onInput = (native: Event): void => {
    const field = this.field;
    if (!field || !this.dispatcher) return;
    if (
      native.type === 'focusout' &&
      native.target instanceof HTMLInputElement &&
      (this.localEdits.has(native.target) || this.deferredAuthoritativeInput === native.target)
    )
      this.scheduleReconciliation();
    const facts = this.nativeInteraction(native);
    if (
      (native.type === 'input' ||
        (native.type === 'change' && !this.localEdits.has(native.target as HTMLInputElement))) &&
      native.target instanceof HTMLInputElement &&
      !native.target.readOnly &&
      !native.target.disabled &&
      !field.readOnly
    ) {
      const value =
        facts?.type === 'control-input' && facts.control && facts.value !== undefined
          ? this.behavior?.decodeControl({
              type: 'control-input',
              control: facts.control,
              value: facts.value,
              ...(facts.checked === undefined ? {} : { checked: facts.checked }),
            })
          : undefined;
      for (const [target, edit] of this.localEdits)
        if (!edit.recovered) this.localEdits.delete(target);
      this.localEdits.set(native.target, { value, valid: value !== undefined });
    }
    // Date-like native controls may emit change after focusout, without input.
    if (
      native.type === 'change' &&
      native.target instanceof HTMLInputElement &&
      this.localEdits.has(native.target) &&
      native.target.ownerDocument.activeElement !== native.target
    )
      this.scheduleReconciliation();
    if (!facts || (facts.type === 'control-input' && field.readOnly)) return;
    const tab = this.root.closest<HTMLElement>('[data-entry-tab-index]');
    const index = tab ? Number(tab.dataset['entryTabIndex']) : NaN;
    dispatchUiNativeComponentEvent(
      native,
      field.field,
      facts,
      (_target, event) =>
        this.dispatcher?.(
          field.field,
          event,
          field.layoutId,
          Number.isInteger(index) && index >= 0 ? index : undefined,
        ) ?? {
          handled: false,
          consumed: false,
          preventDefault: false,
          effects: [],
        },
    );
  };

  dispose(): void {
    this.root.removeEventListener('input', this.onInput);
    this.root.removeEventListener('change', this.onInput);
    this.root.removeEventListener('compositionstart', this.onCompositionStart);
    this.root.removeEventListener('compositionend', this.onCompositionEnd);
    for (const name of [
      'keydown',
      'keyup',
      'click',
      'focusin',
      'focusout',
      'pointerdown',
      'pointerup',
    ])
      this.root.removeEventListener(name, this.onInput);
    const slot =
      this.field?.presentation?.toolsPlacement === 'label-end'
        ? this.root
            .closest<HTMLElement>('.manatos-form-field')
            ?.querySelector<HTMLElement>(
              '.manatos-form-field-heading [data-entry-field-tools-slot]',
            )
        : this.root.querySelector<HTMLElement>('[data-entry-field-tools-slot]');
    if (slot) disposeFieldToolsMenu(slot);
    if (this.reconciliationRefresh !== null) clearTimeout(this.reconciliationRefresh);
    this.reconciliationRefresh = null;
    this.localEdits.clear();
    this.composing = null;
    this.deferredAuthoritativeInput = null;
    this.projectedValue = undefined;
    this.hasProjection = false;
    this.dispatcher = null;
    this.field = null;
    this.behavior = null;
    this.behaviorKey = '';
  }
}
