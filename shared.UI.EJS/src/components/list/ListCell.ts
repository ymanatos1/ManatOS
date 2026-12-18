import { resolveMetadataText } from '@manatos/shared/modern';
import { renderNativeComponent } from '../native-template.js';
import type { MetadataLanguage } from '@manatos/shared/modern';
import {
  escapeFieldHtml,
  bindUiRichTooltip,
  uiRichTooltipOwnsAttribute,
  decorateUiRelatedCell,
  type UiListColumn,
  UI_ENTRY_RELATED_VIEW_ACTION_FIELD,
  type UiFieldBehavior,
  type UiFieldReferences,
} from '@manatos/shared-ui';
/** Behavior canonical field presentation. HTML is escaped inside each field class.
 * UIS ownership: one column value within a specific indexed row; the field formatter supplies the value markup. */
export function renderListCell(
  behavior: UiFieldBehavior | undefined,
  field: string,
  value: unknown,
  index: number,
  language: MetadataLanguage,
  row?: Readonly<Record<string, unknown>>,
  references?: UiFieldReferences,
  column?: UiListColumn,
  selectorPrimary = false,
): string {
  const html =
    field === UI_ENTRY_RELATED_VIEW_ACTION_FIELD
      ? `<button type="button" class="manatos-list-btn" data-entry-related-view-row>${resolveMetadataText('@UIS.ListView', language)}</button>`
      : selectorPrimary && behavior
        ? behavior.formatSelectorHtml(value, language, row, references)
        : (behavior?.formatHtml(value, language, row, references, behavior.isPrimaryField) ??
          escapeFieldHtml(value ?? '—'));
  // Selector labels are explicitly formatted by their Field; never infer semantics from HTML.
  const valueHtml = selectorPrimary
    ? `<strong class="manatos-list-selector-name">${html}</strong>`
    : html;
  return renderNativeComponent(
    'ListCell',
    { Index: index, Field: field },
    { Value: row ? decorateUiRelatedCell(column ?? null, valueHtml, row, language) : valueHtml },
  );
}

/** A Cell reconciles its own native subtree. Keep live controls when only text
 * changes; replace the Cell when attributes, actions or structure change. */
export function reconcileListCell(
  current: HTMLElement,
  incoming: HTMLElement,
  decoration?: HTMLElement,
): void {
  if (current.outerHTML === incoming.outerHTML) return;
  const changes: Array<{ node: Node; value: string | null }> = [];
  const attributeChanges: Array<{ node: Element; name: string; value: string | null }> = [];
  const localized = new Set(['title', 'aria-label', 'alt', 'placeholder']);
  const sameStructure = (before: Node, after: Node): boolean => {
    if (before.nodeType !== after.nodeType) return false;
    if (before instanceof Element && after instanceof Element) {
      if (before.tagName !== after.tagName) return false;
      const names = new Set([
        ...Array.from(before.attributes, (attribute) => attribute.name),
        ...Array.from(after.attributes, (attribute) => attribute.name),
      ]);
      for (const name of names) {
        if (uiRichTooltipOwnsAttribute(before, name) && !after.hasAttribute(name)) continue;
        const value = after.getAttribute(name);
        if (before.getAttribute(name) === value) continue;
        if (!localized.has(name)) return false;
        attributeChanges.push({ node: before, name, value });
      }
    } else if (before.nodeType === Node.TEXT_NODE) {
      if (before.nodeValue !== after.nodeValue)
        changes.push({ node: before, value: after.nodeValue });
    } else if (before.nodeValue !== after.nodeValue) return false;
    const children =
      decoration && before === current
        ? Array.from(before.childNodes).filter((child) => child !== decoration)
        : before.childNodes;
    if (children.length !== after.childNodes.length) return false;
    for (let index = 0; index < children.length; index++)
      if (!sameStructure(children[index]!, after.childNodes[index]!)) return false;
    return true;
  };
  if (!sameStructure(current, incoming)) {
    const anchor = current.querySelector<HTMLElement>(':scope > [data-list-cell-value]');
    if (anchor) bindUiRichTooltip(anchor, null);
    if (decoration) incoming.prepend(decoration);
    current.replaceWith(incoming);
    return;
  }
  for (const change of changes) change.node.nodeValue = change.value;
  for (const { node, name, value } of attributeChanges) {
    if (value === null) node.removeAttribute(name);
    else node.setAttribute(name, value);
  }
}
