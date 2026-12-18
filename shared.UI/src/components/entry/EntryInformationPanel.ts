import {
  allSysBOMetadata,
  type MetadataLanguage,
  type SysBOUIComponentMetadata,
} from '@manatos/shared/modern';
import type { UiRuntimeCatalogue } from '../../runtime/ctx2-ui-root.js';
import type { UiEntryPresentationExpressionContext } from './EntryMetadata.js';
import { entryEvaluationScope } from './EntryEditState.js';
import { uiLocalTemporalText } from '../fields/temporal-display.js';

/** Read-only metadata panel: state and content belong to the declaration, not the owning entity. */
export interface UiEntryInformationPanel {
  readonly title: string;
  readonly text: string;
  readonly tone: 'success' | 'warning' | 'info' | 'danger' | 'secondary';
  readonly icon?: string;
}

export function uiEntryInformationPanel(
  component: Readonly<SysBOUIComponentMetadata>,
  record: Readonly<Record<string, unknown>> | null | undefined,
  language: MetadataLanguage,
  expressionContext: UiEntryPresentationExpressionContext | null,
  mode: string,
  permissions: Readonly<Record<string, boolean>>,
  entityKey?: string,
  runtime?: UiRuntimeCatalogue,
): UiEntryInformationPanel | null {
  if (component.key !== 'information-panel' || !record || !expressionContext) return null;
  const fieldDefinition = entityKey
    ? (runtime
        ? runtime.entityMetadata(entityKey)
        : allSysBOMetadata[entityKey as keyof typeof allSysBOMetadata]
      )?.fieldDefinition
    : undefined;
  const binding = component.bindings?.['state'];
  if (binding === undefined) return null;
  let state: unknown;
  try {
    state =
      binding && typeof binding === 'object' && 'expression' in binding
        ? expressionContext.evaluateExpression(
            binding.expression,
            entryEvaluationScope(record, mode, permissions, {}, fieldDefinition),
            {
              source: 'renderer',
              sourcePath: 'entry.component.information-panel.bindings.state',
              purpose: 'resolve information-panel state',
            },
          )
        : binding;
  } catch {
    return null;
  }
  if (typeof state !== 'string' || !state) return null;
  const states = component.options?.['states'];
  if (!states || typeof states !== 'object' || Array.isArray(states)) return null;
  const selected = (states as Readonly<Record<string, unknown>>)[state];
  if (!selected || typeof selected !== 'object' || Array.isArray(selected)) return null;
  const properties = selected as Readonly<Record<string, unknown>>;
  const tone = properties['tone'];
  const title = properties['title'];
  if (
    typeof title !== 'string' ||
    !['success', 'warning', 'info', 'danger', 'secondary'].includes(String(tone))
  )
    return null;
  const source = properties['text'];
  const fragments = Array.isArray(source) ? source : [source];
  const text = fragments
    .map((part): string => {
      if (typeof part === 'string') return part;
      if (!part || typeof part !== 'object' || Array.isArray(part)) return '';
      const fragment = part as Readonly<Record<string, unknown>>;
      const field = fragment['field'];
      if (
        typeof field !== 'string' ||
        fieldDefinition?.[field]?.sensitive ||
        !Object.hasOwn(record, field)
      )
        return '';
      const value = record[field];
      if (value === null || value === undefined || value === '') return '';
      const format = fragment['format'];
      const shown =
        format === 'datetime-elapsed'
          ? uiLocalTemporalText(value, 'datetime-elapsed', language)
          : String(value);
      if (shown === '—') return '';
      return `${typeof fragment['prefix'] === 'string' ? fragment['prefix'] : ''}${shown}`;
    })
    .join('');
  const icon = properties['icon'];
  return {
    title,
    text,
    tone: tone as UiEntryInformationPanel['tone'],
    ...(typeof icon === 'string' && /^[a-z][a-z0-9-]*$/.test(icon) ? { icon } : {}),
  };
}
