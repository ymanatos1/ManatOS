import type { UiListColumn } from './ListMetadata.js';
import type { UiFieldReferences } from '../fields/field-types.js';

/** A presentation-only, bounded estimate of visible Cell demand. No DOM measurement,
 * runtime state, timer or second layout owner is required: CSS fr tracks distribute
 * available width and preserve the same column alignment across every Row.
 */
export interface UiListColumnLayout {
  readonly tracks: string;
  readonly minimumWidth: string;
}

const MAX_SAMPLED_ROWS = 48;
const GUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

function displayText(value: unknown, referenceLabels: ReadonlyMap<string, string>): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'object') {
    if (Array.isArray(value)) return String(value.length);
    const item = value as Record<string, unknown>;
    for (const key of ['displayName', 'fullName', 'name', 'label', 'title']) {
      if (typeof item[key] === 'string') return item[key];
    }
    return '';
  }
  const text = String(value);
  // A UUID is an identifier, not the typically shorter visible reference caption.
  return GUID.test(text) ? (referenceLabels.get(text.toLowerCase()) ?? '') : text;
}

function estimatedTextWidth(value: string): number {
  let width = 0;
  for (const char of value.slice(0, 80)) {
    if (/\s/.test(char)) width += 3;
    else if (/[ilI1.,:;'|!]/.test(char)) width += 3.5;
    else if (/[MW@#%]/.test(char)) width += 10;
    else width += 6.8;
  }
  return width;
}

/** UI metadata + currently displayed rows are the only inputs. The result is stable
 * across container resizes: the browser distributes fr space without JS observers.
 * Narrow containers scroll only when the sum of accessible column minima requires it.
 */
export function uiListColumnLayout(
  columns: readonly UiListColumn[],
  rows: readonly Readonly<Record<string, unknown>>[],
  references?: UiFieldReferences,
): UiListColumnLayout {
  if (columns.length === 0) return { tracks: 'none', minimumWidth: '0px' };
  const sampledRows = rows.slice(0, MAX_SAMPLED_ROWS);
  const referenceLabels = new Map<string, string>();
  if (references) {
    const needed = new Set<string>();
    for (const column of columns) {
      for (const row of sampledRows) {
        const value = row[column.field];
        if (typeof value === 'string' && GUID.test(value)) needed.add(value.toLowerCase());
      }
    }
    if (needed.size) {
      for (const entries of Object.values(references)) {
        for (const entry of entries) {
          const id = entry['id'];
          if (typeof id !== 'string' || !needed.has(id.toLowerCase())) continue;
          const label = displayText(entry, referenceLabels);
          if (label) referenceLabels.set(id.toLowerCase(), label);
        }
      }
    }
  }
  const minima: number[] = [];
  // Compact status and action tracks need not consume the surplus width when
  // there are actual content columns available to use it.
  const hasFlexibleContent = columns.some(
    (column) =>
      column.sizing !== 'action' &&
      column.sizing !== 'compact' &&
      column.representation !== 'badge',
  );
  const tracks = columns.map((column) => {
    const action = column.sizing === 'action';
    const badge = column.sizing === 'compact' || column.representation === 'badge';
    const caption = estimatedTextWidth(column.caption);
    const heading = caption + (column.sortable ? 40 : 24);
    const widths = sampledRows.map((row) =>
      estimatedTextWidth(displayText(row[column.field], referenceLabels)),
    );
    widths.sort((a, b) => a - b);
    const typical = widths.length ? widths[Math.floor((widths.length - 1) * 0.85)]! : 0;
    const minimum = action
      ? 82
      : badge
        ? 96
        : Math.round(Math.max(104, Math.min(146, heading * 0.65)));
    const preferred = action
      ? 86
      : Math.max(minimum, Math.min(310, Math.max(heading, typical + (badge ? 44 : 39))));
    minima.push(minimum);
    if (hasFlexibleContent && (action || badge)) {
      const maximum = action ? 94 : Math.max(minimum, Math.min(164, preferred));
      return `minmax(calc(${minimum}px * var(--manatos-font-scale, 1)), calc(${maximum}px * var(--manatos-font-scale, 1)))`;
    }
    const share = (preferred / 110).toFixed(2);
    return `minmax(calc(${minimum}px * var(--manatos-font-scale, 1)), ${share}fr)`;
  });
  return {
    tracks: tracks.join(' '),
    minimumWidth: `${minima.reduce((sum, width) => sum + width, 0)}px`,
  };
}
