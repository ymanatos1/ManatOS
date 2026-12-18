import type { SysBOUIComponentMetadata } from '@manatos/shared/modern';
import type { UiEntryPresentationExpressionContext } from './EntryMetadata.js';

/** API-owned content only. No provider-specific strings or secret material in UIS metadata. */
export interface UiEntryHelpSection {
  readonly title: string;
  readonly steps: readonly string[];
}
export interface UiEntryHelpContent {
  readonly title: string;
  readonly introduction?: string;
  readonly steps?: readonly string[];
  readonly configuredRule?: string;
  readonly sections?: readonly UiEntryHelpSection[];
  readonly warning?: string;
}

export function uiEntryContextualHelp(
  component: Readonly<SysBOUIComponentMetadata>,
  record: Readonly<Record<string, unknown>> | null | undefined,
  providers: readonly Readonly<Record<string, unknown>>[],
  expressionContext: UiEntryPresentationExpressionContext | null,
): UiEntryHelpContent | null {
  if (component.key !== 'contextual-help' || !record) return null;
  const source = component.options?.['itemsDataKey'];
  const itemKey = component.options?.['itemKey'];
  const contentKey = component.options?.['contentKey'];
  if (
    source !== 'providerDefinitions' ||
    typeof itemKey !== 'string' ||
    typeof contentKey !== 'string' ||
    !expressionContext
  )
    return null;
  const binding = component.bindings?.['selectedKey'];
  if (binding == null) return null;
  let selected: unknown;
  try {
    selected =
      typeof binding === 'object' && 'expression' in binding
        ? expressionContext.evaluateExpression(binding.expression, record, {
            source: 'renderer',
            sourcePath: 'entry.component.contextual-help.bindings.selectedKey',
            purpose: 'resolve selected contextual help item',
          })
        : binding;
  } catch {
    return null;
  }
  if (typeof selected !== 'string' || !selected) return null;
  const candidate = providers.find((item) => item[itemKey] === selected)?.[contentKey];
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
  const sourceHelp = candidate as Record<string, unknown>;
  if (typeof sourceHelp['title'] !== 'string') return null;
  const strings = (value: unknown): readonly string[] | undefined =>
    Array.isArray(value) && value.every((part) => typeof part === 'string')
      ? (value as string[])
      : undefined;
  const sections = Array.isArray(sourceHelp['sections'])
    ? sourceHelp['sections'].flatMap((section: unknown) => {
        if (!section || typeof section !== 'object' || Array.isArray(section)) return [];
        const value = section as Record<string, unknown>;
        const steps = strings(value['steps']);
        return typeof value['title'] === 'string' && steps
          ? [{ title: value['title'], steps }]
          : [];
      })
    : undefined;
  const text = (key: string): string | undefined =>
    typeof sourceHelp[key] === 'string' ? (sourceHelp[key] as string) : undefined;
  return {
    title: sourceHelp['title'],
    ...(text('introduction') ? { introduction: text('introduction') } : {}),
    ...(strings(sourceHelp['steps']) ? { steps: strings(sourceHelp['steps']) } : {}),
    ...(text('configuredRule') ? { configuredRule: text('configuredRule') } : {}),
    ...(sections ? { sections } : {}),
    ...(text('warning') ? { warning: text('warning') } : {}),
  };
}
