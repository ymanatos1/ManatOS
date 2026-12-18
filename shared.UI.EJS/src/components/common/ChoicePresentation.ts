/** Reconcile the direct children of an existing native choice control by value.
 * The owning Field remains responsible for authorization, labels and events. */
export function reconcileChoiceItems<T>(
  parent: HTMLElement,
  items: readonly T[],
  key: (item: T) => string,
  paint: (item: T, previous?: HTMLElement) => HTMLElement,
): void {
  const focused = parent.ownerDocument.activeElement;
  const restoreFocus = focused instanceof HTMLElement && parent.contains(focused);
  const previous = new Map(
    Array.from(parent.children).map((child) => [
      (child as HTMLElement).dataset['choiceKey'],
      child as HTMLElement,
    ]),
  );
  const retained = new Set<HTMLElement>();
  for (const [index, item] of items.entries()) {
    const id = key(item);
    const node = paint(item, previous.get(id));
    node.dataset['choiceKey'] = id;
    retained.add(node);
    const anchor = parent.children[index] ?? null;
    if (node !== anchor) parent.insertBefore(node, anchor);
  }
  for (const child of Array.from(parent.children) as HTMLElement[])
    if (!retained.has(child)) child.remove();
  if (
    restoreFocus &&
    focused.isConnected &&
    parent.contains(focused) &&
    parent.ownerDocument.activeElement !== focused
  )
    focused.focus({ preventScroll: true });
}

export function updateNativeSelectChoices(
  select: HTMLSelectElement,
  items: readonly { value: string; label: string; disabled?: boolean }[],
): void {
  reconcileChoiceItems(
    select,
    items,
    (item) => item.value,
    (item, previous) => {
      const option =
        (previous as HTMLOptionElement | undefined) ?? select.ownerDocument.createElement('option');
      if (option.value !== item.value) option.value = item.value;
      if (option.textContent !== item.label) option.textContent = item.label;
      option.disabled = item.disabled === true;
      return option;
    },
  );
}

const deferredChoiceLabels = new WeakMap<HTMLElement, string>();

/** Existing closed menus retain their labels until revealed; new items and
 * current eligibility/check states are still reconciled by their owner. */
export function updateChoiceLabel(label: HTMLElement, text: string, visible: boolean): void {
  if (visible) {
    if (label.textContent !== text) label.textContent = text;
    deferredChoiceLabels.delete(label);
  } else if (label.textContent !== text) deferredChoiceLabels.set(label, text);
  else deferredChoiceLabels.delete(label);
}

export function revealChoiceLabels(menu: HTMLElement): void {
  for (const label of menu.querySelectorAll<HTMLElement>('span')) {
    const text = deferredChoiceLabels.get(label);
    if (text !== undefined) updateChoiceLabel(label, text, true);
  }
}
