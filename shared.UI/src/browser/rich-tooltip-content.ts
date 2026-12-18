/** Read-only, already localized presentation facts. No markup or actions are admitted. */
export interface UiRichTooltipRun {
  readonly text: string;
  readonly emphasis?: boolean;
}
export type UiRichTooltipText = string | readonly UiRichTooltipRun[];
export interface UiRichTooltipBadge {
  readonly label: string;
  readonly tone: 'success' | 'warning' | 'danger' | 'info' | 'primary' | 'secondary';
}
export interface UiRichTooltipSection {
  readonly heading?: string;
  readonly badge?: UiRichTooltipBadge;
  readonly paragraphs?: readonly UiRichTooltipText[];
  readonly bullets?: readonly UiRichTooltipText[];
  readonly notes?: readonly UiRichTooltipText[];
}
export interface UiRichTooltipContent {
  readonly title?: string;
  readonly badge?: UiRichTooltipBadge;
  readonly sections: readonly UiRichTooltipSection[];
  readonly notes?: readonly UiRichTooltipText[];
}
export interface UiRichTooltipBinding {
  readonly content: UiRichTooltipContent;
  /** Stable presentation identity; a successor must not inherit an open tooltip. */
  readonly identity?: unknown;
}

const tones = new Set(['success', 'warning', 'danger', 'info', 'primary', 'secondary']);

/** Bound the amount of work and text before either host admits a rich presentation. */
export function isUiRichTooltipContent(value: unknown): value is UiRichTooltipContent {
  let remaining = 16_384;
  let items = 512;
  const object = (item: unknown): item is Record<string, unknown> =>
    !!item && typeof item === 'object' && !Array.isArray(item);
  const text = (item: unknown, allowSpace = false): item is string => {
    if (
      typeof item !== 'string' ||
      !item.length ||
      (!allowSpace && !item.trim()) ||
      item.length > 2048
    )
      return false;
    remaining -= item.length;
    return remaining >= 0 && --items >= 0;
  };
  const runs = (item: unknown): boolean =>
    typeof item === 'string'
      ? text(item)
      : Array.isArray(item) &&
        item.length > 0 &&
        item.length <= 16 &&
        Array.from(item).every(
          (run: unknown) =>
            object(run) &&
            text(run['text'], true) &&
            (run['emphasis'] === undefined || typeof run['emphasis'] === 'boolean'),
        );
  const lines = (item: unknown): boolean =>
    item === undefined ||
    (Array.isArray(item) && item.length <= 32 && Array.from(item).every(runs));
  const badge = (item: unknown): boolean =>
    item === undefined ||
    (object(item) &&
      text(item['label']) &&
      typeof item['tone'] === 'string' &&
      tones.has(item['tone']));
  try {
    return (
      object(value) &&
      (value['title'] === undefined || text(value['title'])) &&
      badge(value['badge']) &&
      Array.isArray(value['sections']) &&
      value['sections'].length <= 32 &&
      Array.from(value['sections']).every(
        (section: unknown) =>
          object(section) &&
          (section['heading'] === undefined || text(section['heading'])) &&
          badge(section['badge']) &&
          lines(section['paragraphs']) &&
          lines(section['bullets']) &&
          lines(section['notes']),
      ) &&
      lines(value['notes']) &&
      remaining < 16_384
    );
  } catch {
    return false;
  }
}

/** The same content order for accessible/plain-text consumers, without HTML decoding. */
export function uiRichTooltipText(content: UiRichTooltipContent): string {
  const lines: string[] = [];
  const append = (value: UiRichTooltipText | undefined): void => {
    if (value !== undefined)
      lines.push(typeof value === 'string' ? value : value.map((run) => run.text).join(''));
  };
  append(content.title);
  append(content.badge?.label);
  for (const section of content.sections) {
    append(section.heading);
    append(section.badge?.label);
    for (const line of [
      ...(section.paragraphs ?? []),
      ...(section.bullets ?? []),
      ...(section.notes ?? []),
    ])
      append(line);
  }
  for (const line of content.notes ?? []) append(line);
  return lines.join('\n');
}
