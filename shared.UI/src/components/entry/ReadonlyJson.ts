export type UiReadonlyJsonValue =
  | null
  | boolean
  | number
  | string
  | readonly UiReadonlyJsonValue[]
  | { readonly [key: string]: UiReadonlyJsonValue };

const rendered = new WeakMap<HTMLElement, string>();

function renderValue(
  document: Document,
  value: UiReadonlyJsonValue,
  key?: string,
  open = false,
): HTMLElement {
  const keyLabel = document.createElement('span');
  if (key !== undefined) {
    keyLabel.className = 'manatos-entry-json-key';
    keyLabel.textContent = `${JSON.stringify(key)}: `;
  }
  if (value === null || typeof value !== 'object') {
    const line = document.createElement('div');
    const literal = document.createElement('span');
    literal.className = `manatos-entry-json-${value === null ? 'null' : typeof value}`;
    literal.textContent = JSON.stringify(value);
    if (key !== undefined) line.append(keyLabel);
    line.append(literal);
    return line;
  }

  const array = Array.isArray(value);
  const entries = Object.entries(value) as [string, UiReadonlyJsonValue][];
  const opening = array ? '[' : '{';
  const closing = array ? ']' : '}';
  if (!entries.length) {
    const line = document.createElement('div');
    if (key !== undefined) line.append(keyLabel);
    line.append(opening + closing);
    return line;
  }

  const branch = document.createElement('details');
  const summary = document.createElement('summary');
  const preview = document.createElement('span');
  preview.className = 'manatos-entry-json-preview';
  preview.textContent = `…${closing}`;
  if (key !== undefined) summary.append(keyLabel);
  summary.append(opening, preview);
  branch.append(summary);
  const showChildren = () => {
    if (!branch.open) return;
    branch.removeEventListener('toggle', showChildren);
    const children = document.createElement('div');
    children.className = 'manatos-entry-json-children';
    for (const [childKey, child] of entries)
      children.append(renderValue(document, child, array ? undefined : childKey));
    branch.append(children, closing);
  };
  branch.open = open;
  if (open) showChildren();
  else branch.addEventListener('toggle', showChildren);
  return branch;
}

/** Each field occurrence owns its native disclosure state for the current value. */
export function updateUiReadonlyJson(
  host: HTMLElement,
  display: Readonly<{ text: string; json?: UiReadonlyJsonValue }>,
  label: string,
): void {
  host.setAttribute('aria-label', label);
  if (rendered.get(host) === display.text) return;
  const document = host.ownerDocument;
  if (display.json === undefined) {
    const fallback = document.createElement('pre');
    fallback.textContent = display.text;
    host.replaceChildren(fallback);
  } else {
    host.replaceChildren(renderValue(document, display.json, undefined, true));
  }
  rendered.set(host, display.text);
}
