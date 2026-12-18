import type { UiMultiViewSelection } from '../components/list/MultiViewExpandableList.js';

let nextGroup = 0;

/** One native radio presenter for both hosts. Reconcile keyed controls to preserve
 * focus on localization/refresh; no global event listeners or selected-mode store. */
export function mountUiMultiViewSelector(
  host: HTMLElement,
  onSelect: (key: string) => void,
): { update(model: UiMultiViewSelection | null): void; dispose(): void } {
  const groupName = `manatos-multi-view-${++nextGroup}`;
  const items = new Map<string, { label: HTMLLabelElement; input: HTMLInputElement; text: Text }>();
  let current: UiMultiViewSelection | null = null;
  let disposed = false;
  host.classList.add('manatos-multi-view-selector');
  host.setAttribute('role', 'radiogroup');
  host.hidden = true;

  function update(model: UiMultiViewSelection | null): void {
    if (disposed) return;
    const newOwner = model?.owner !== current?.owner;
    current = model;
    const focused = host.ownerDocument.activeElement;
    const focusOwned = host.contains(focused);
    const keys = new Set(model?.choices.map((mode) => mode.key) ?? []);
    for (const [key, item] of items) {
      if (!newOwner && keys.has(key)) continue;
      item.input.onchange = null;
      item.label.remove();
      items.delete(key);
    }
    host.hidden = !model;
    if (!model) {
      host.removeAttribute('aria-label');
      return;
    }
    host.setAttribute('aria-label', model.label);
    let next = host.firstChild;
    for (const mode of model.choices) {
      let item = items.get(mode.key);
      if (!item) {
        const label = host.ownerDocument.createElement('label');
        const input = host.ownerDocument.createElement('input');
        input.type = 'radio';
        input.name = groupName;
        input.value = mode.key;
        const text = host.ownerDocument.createTextNode('');
        label.append(input, text);
        item = { label, input, text };
        items.set(mode.key, item);
        input.onchange = () => {
          if (
            !disposed &&
            current &&
            !current.disabled &&
            input.checked &&
            host.isConnected &&
            !host.closest('[inert], [hidden]') &&
            items.get(mode.key)?.input === input &&
            current.selected !== mode.key
          )
            onSelect(mode.key);
        };
      }
      item.text.data = mode.label;
      item.input.disabled = model.disabled;
      item.input.checked = mode.key === model.selected;
      if (item.label !== next) host.insertBefore(item.label, next);
      next = item.label.nextSibling;
    }
    if (!newOwner && focusOwned && !host.contains(host.ownerDocument.activeElement) && !host.hidden)
      items.get(model.selected)?.input.focus({ preventScroll: true });
  }

  return {
    update,
    dispose() {
      if (disposed) return;
      update(null);
      disposed = true;
      host.removeAttribute('role');
      host.classList.remove('manatos-multi-view-selector');
    },
  };
}
