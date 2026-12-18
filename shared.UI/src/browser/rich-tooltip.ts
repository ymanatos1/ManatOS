import { uiNativeElementInteractive } from './native-component-events.js';
import {
  isUiRichTooltipContent,
  uiRichTooltipText,
  type UiRichTooltipBinding,
  type UiRichTooltipContent,
  type UiRichTooltipBadge,
  type UiRichTooltipText,
} from './rich-tooltip-content.js';

function appendText(parent: HTMLElement, value: UiRichTooltipText): void {
  const document = parent.ownerDocument;
  if (typeof value === 'string') parent.append(document.createTextNode(value));
  else
    for (const run of value) {
      if (run.emphasis) {
        const strong = document.createElement('strong');
        strong.textContent = run.text;
        parent.append(strong);
      } else parent.append(document.createTextNode(run.text));
    }
}

/** A single text-only renderer for both native hosts. */
function renderUiRichTooltip(root: HTMLElement, content: UiRichTooltipContent): void {
  const document = root.ownerDocument;
  const fragment = document.createDocumentFragment();
  const header = (
    parent: HTMLElement | DocumentFragment,
    heading?: string,
    badge?: UiRichTooltipBadge,
  ): void => {
    if (!heading && !badge) return;
    const line = document.createElement('div');
    line.className = 'manatos-rich-tooltip-heading';
    if (heading) {
      const label = document.createElement('strong');
      label.textContent = heading;
      line.append(label);
    }
    if (badge) {
      const label = document.createElement('span');
      label.className = `manatos-field-badge manatos-field-badge--${badge.tone}`;
      label.textContent = badge.label;
      line.append(label);
    }
    parent.append(line);
  };
  const lines = (
    parent: HTMLElement | DocumentFragment,
    items: readonly UiRichTooltipText[],
    kind: 'p' | 'note' | 'bullets',
  ): void => {
    if (!items.length) return;
    const list = kind === 'bullets' ? document.createElement('ul') : null;
    for (const item of items) {
      const element = document.createElement(list ? 'li' : 'p');
      if (kind === 'note') element.className = 'manatos-rich-tooltip-note';
      appendText(element, item);
      (list ?? parent).append(element);
    }
    if (list) parent.append(list);
  };
  header(fragment, content.title, content.badge);
  for (const section of content.sections) {
    const body = document.createElement('section');
    body.className = 'manatos-rich-tooltip-section';
    header(body, section.heading, section.badge);
    lines(body, section.paragraphs ?? [], 'p');
    lines(body, section.bullets ?? [], 'bullets');
    lines(body, section.notes ?? [], 'note');
    fragment.append(body);
  }
  lines(fragment, content.notes ?? [], 'note');
  root.replaceChildren(fragment);
  root.setAttribute('aria-label', uiRichTooltipText(content));
}

interface Registration {
  binding: UiRichTooltipBinding;
  dispose: () => void;
  addedTabIndex: boolean;
}
interface ActiveTooltip {
  anchor: HTMLElement;
  element: HTMLElement;
  update: (content: UiRichTooltipContent) => void;
  close: () => void;
  deferClose: () => void;
  cancelClose: () => void;
  describeFocus: () => void;
}
const registrations = new WeakMap<HTMLElement, Registration>();
const active = new WeakMap<Document, ActiveTooltip>();
const suspended = new WeakSet<Document>();
let nextId = 0;

function viewport(view: Window): { left: number; top: number; right: number; bottom: number } {
  const visual = view.visualViewport;
  const useVisual = visual && visual.width > 0 && visual.height > 0;
  const left = useVisual ? visual.offsetLeft : 0;
  const top = useVisual ? visual.offsetTop : 0;
  return {
    left,
    top,
    right: left + (useVisual ? visual.width : view.innerWidth),
    bottom: top + (useVisual ? visual.height : view.innerHeight),
  };
}

function containsNode(root: HTMLElement, target: EventTarget | null): boolean {
  return !!target && typeof (target as Node).nodeType === 'number' && root.contains(target as Node);
}

function visible(anchor: HTMLElement): boolean {
  if (!uiNativeElementInteractive(anchor) || anchor.closest('[aria-hidden="true"]')) return false;
  const view = anchor.ownerDocument.defaultView;
  if (!view) return false;
  const visibility = view.getComputedStyle(anchor).visibility;
  if (visibility === 'hidden' || visibility === 'collapse') return false;
  const rect = anchor.getBoundingClientRect();
  const bounds = viewport(view);
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.bottom > bounds.top &&
    rect.right > bounds.left &&
    rect.top < bounds.bottom &&
    rect.left < bounds.right
  );
}

function open(anchor: HTMLElement): void {
  const registration = registrations.get(anchor);
  const document = anchor.ownerDocument;
  const view = document.defaultView;
  if (!registration || !view || suspended.has(document) || !visible(anchor)) return;
  const previous = active.get(document);
  if (previous?.anchor === anchor) {
    previous.cancelClose();
    previous.describeFocus();
    return;
  }
  previous?.close();
  const element = document.createElement('div');
  element.className = 'manatos-rich-tooltip';
  do element.id = `manatos-rich-tooltip-${++nextId}`;
  while (document.getElementById(element.id));
  element.setAttribute('role', 'tooltip');
  const controller = new (view.AbortController ?? AbortController)();
  const options = { signal: controller.signal };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const suppressedTitles = new Map<Element, string | null>();
  const restoreTitle = (target: Element, title: string | null): void => {
    if (target.getAttribute('title') !== '') return;
    if (title === null) target.removeAttribute('title');
    else target.setAttribute('title', title);
  };
  const suppressNativeTitles = (): void => {
    for (const [target, title] of suppressedTitles) {
      if (anchor.contains(target)) continue;
      restoreTitle(target, title);
      suppressedTitles.delete(target);
    }
    // An empty title also prevents inheritance from an ancestor. Preserve
    // unrelated native titles and any newer localized value on close.
    for (const target of [anchor, ...anchor.querySelectorAll('[title]')]) {
      const title = target.getAttribute('title');
      if (title === '') continue;
      suppressedTitles.set(target, title);
      target.setAttribute('title', '');
    }
  };
  const restoreNativeTitles = (): void => {
    for (const [target, title] of suppressedTitles) restoreTitle(target, title);
    suppressedTitles.clear();
  };
  const cancelClose = (): void => {
    clearTimeout(timer);
    timer = undefined;
  };
  // The actual focused descendant (e.g. a native link) receives the same
  // accessible description, without adding another keyboard tab stop.
  let described: HTMLElement = anchor;
  const removeDescription = (target: HTMLElement): void => {
    const remaining = (target.getAttribute('aria-describedby') ?? '')
      .split(/\s+/)
      .filter((id) => id && id !== element.id);
    if (remaining.length) target.setAttribute('aria-describedby', remaining.join(' '));
    else target.removeAttribute('aria-describedby');
  };
  const describeFocus = (): void => {
    const focus = document.activeElement;
    const target = focus instanceof view.HTMLElement && anchor.contains(focus) ? focus : anchor;
    if (described !== target) removeDescription(described);
    described = target;
    const ids = (target.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
    if (!ids.includes(element.id))
      target.setAttribute('aria-describedby', [...ids, element.id].join(' '));
  };
  const close = (): void => {
    cancelClose();
    controller.abort();
    observer.disconnect();
    element.remove();
    restoreNativeTitles();
    removeDescription(described);
    if (active.get(document)?.element === element) active.delete(document);
  };
  const deferClose = (): void => {
    cancelClose();
    timer = setTimeout(close, 120);
  };
  const position = (): void => {
    if (!visible(anchor)) {
      close();
      return;
    }
    const margin = 8;
    const screen = viewport(view);
    const width = `${Math.max(1, Math.min(440, screen.right - screen.left - 2 * margin))}px`;
    const height = `${Math.max(1, screen.bottom - screen.top - 2 * margin)}px`;
    if (element.style.maxWidth !== width) element.style.maxWidth = width;
    if (element.style.maxHeight !== height) element.style.maxHeight = height;
    const scale =
      view.getComputedStyle(anchor).getPropertyValue('--manatos-font-scale').trim() || '1';
    if (element.style.getPropertyValue('--manatos-font-scale') !== scale)
      element.style.setProperty('--manatos-font-scale', scale);
    const rect = anchor.getBoundingClientRect();
    const bounds = element.getBoundingClientRect();
    const left = Math.max(
      screen.left + margin,
      Math.min(rect.left, screen.right - bounds.width - margin),
    );
    const below = rect.bottom + 5;
    const above = rect.top - bounds.height - 5;
    const top =
      below + bounds.height + margin <= screen.bottom
        ? below
        : above >= screen.top + margin
          ? above
          : Math.max(screen.top + margin, screen.bottom - bounds.height - margin);
    const x = `${Math.round(left)}px`;
    const y = `${Math.round(top)}px`;
    if (element.style.left !== x) element.style.left = x;
    if (element.style.top !== y) element.style.top = y;
  };
  const update = (content: UiRichTooltipContent): void => {
    if (!visible(anchor) || !isUiRichTooltipContent(content)) {
      close();
      return;
    }
    try {
      renderUiRichTooltip(element, content);
      suppressNativeTitles();
      position();
    } catch {
      // Optional presentation cannot retain an invalid or partially rendered overlay.
      close();
    }
  };
  // Observe only while visible. Existing workspace inert/hidden transitions and
  // native owner removal also retire body-mounted tooltips.
  const observer = new view.MutationObserver(() => {
    if (!element.isConnected) close();
    else {
      suppressNativeTitles();
      position();
    }
  });
  const inside = (target: EventTarget | null): boolean =>
    target instanceof view.Node && (anchor.contains(target) || element.contains(target));
  element.addEventListener('pointerenter', cancelClose, options);
  element.addEventListener(
    'pointerleave',
    (event) => {
      if (!inside(event.relatedTarget) && !anchor.contains(document.activeElement)) deferClose();
    },
    options,
  );
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (!inside(event.target)) close();
    },
    { ...options, capture: true },
  );
  // Window capture runs before the existing modal document Escape handlers.
  view.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape') return;
      const ownsKey = inside(event.target) && !event.isComposing;
      close();
      if (ownsKey) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    { ...options, capture: true },
  );
  document.addEventListener(
    'scroll',
    (event) => {
      if (!(event.target instanceof view.Node) || !element.contains(event.target)) close();
    },
    { ...options, capture: true, passive: true },
  );
  document.addEventListener(
    'focusin',
    (event) => {
      if (!inside(event.target)) close();
    },
    options,
  );
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden) close();
    },
    options,
  );
  view.addEventListener('blur', close, options);
  view.addEventListener('pagehide', close, options);
  view.addEventListener('resize', close, options);
  view.addEventListener('manatos:transient-menu-open', close, options);
  view.addEventListener('manatos:navigation-menu-open', close, options);
  view.visualViewport?.addEventListener?.('resize', close, options);
  view.visualViewport?.addEventListener?.('scroll', close, options);
  document.body.append(element);
  active.set(document, { anchor, element, update, close, deferClose, cancelClose, describeFocus });
  describeFocus();
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['hidden', 'inert', 'aria-hidden', 'style', 'class', 'title'],
  });
  update(registration.binding.content);
}

/** Mount/update one anchor; no detached element is retained by a document-wide registry. */
export function bindUiRichTooltip(anchor: HTMLElement, binding: UiRichTooltipBinding | null): void {
  const previous = registrations.get(anchor);
  if (!binding || !isUiRichTooltipContent(binding.content)) {
    previous?.dispose();
    return;
  }
  if (previous) {
    const current = active.get(anchor.ownerDocument);
    const changedOwner = previous.binding.identity !== binding.identity;
    const changedContent = previous.binding.content !== binding.content;
    previous.binding = binding;
    if (current?.anchor === anchor) {
      if (changedOwner) current.close();
      else if (changedContent) current.update(binding.content);
    }
    return;
  }
  const view = anchor.ownerDocument.defaultView;
  // Template documents can lack a browsing context until their nodes are adopted.
  const controller = new (view?.AbortController ?? AbortController)();
  const options = { signal: controller.signal };
  const addedTabIndex =
    !anchor.hasAttribute('tabindex') &&
    anchor.tabIndex < 0 &&
    !anchor.querySelector('a[href], button, input, select, textarea, [tabindex]');
  if (addedTabIndex) anchor.tabIndex = 0;
  const current = (): ActiveTooltip | undefined => {
    const tooltip = active.get(anchor.ownerDocument);
    return tooltip?.anchor === anchor ? tooltip : undefined;
  };
  anchor.addEventListener(
    'pointerenter',
    (event) => {
      if (event.pointerType !== 'touch') open(anchor);
    },
    options,
  );
  anchor.addEventListener(
    'pointerleave',
    (event) => {
      const tooltip = current();
      if (
        tooltip &&
        !containsNode(tooltip.element, event.relatedTarget) &&
        !anchor.contains(anchor.ownerDocument.activeElement)
      )
        tooltip.deferClose();
    },
    options,
  );
  anchor.addEventListener('focusin', () => open(anchor), options);
  anchor.addEventListener(
    'focusout',
    (event) => {
      if (!containsNode(anchor, event.relatedTarget)) current()?.close();
    },
    options,
  );
  anchor.addEventListener(
    'pointerdown',
    (event) => {
      if (event.pointerType === 'touch') open(anchor);
    },
    options,
  );
  registrations.set(anchor, {
    binding,
    addedTabIndex,
    dispose: () => {
      current()?.close();
      controller.abort();
      if (addedTabIndex && anchor.getAttribute('tabindex') === '0')
        anchor.removeAttribute('tabindex');
      registrations.delete(anchor);
    },
  });
}

/** Native keyed reconcilers must not treat controller-owned attributes as data changes. */
export function uiRichTooltipOwnsAttribute(anchor: Element, attribute: string): boolean {
  const registration = registrations.get(anchor as HTMLElement);
  if (attribute === 'tabindex') return registration?.addedTabIndex === true;
  const current = active.get(anchor.ownerDocument);
  return (
    attribute === 'aria-describedby' &&
    !!current &&
    current.anchor.contains(anchor) &&
    (anchor.getAttribute('aria-describedby') ?? '').split(/\s+/).includes(current.element.id)
  );
}

/** Existing browser session owners call this when the retained workspace is suspended. */
export function setUiRichTooltipsSuspended(document: Document, value: boolean): void {
  if (value) {
    suspended.add(document);
    active.get(document)?.close();
  } else suspended.delete(document);
}
