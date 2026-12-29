import {
  evaluateExpressionScoped as evaluateExpression,
  recordEvalEnvironment,
  allManatOSObjectMetadata,
  allSysBOUIMetadata,
  resolveMetadataText,
  type MetadataLanguage,
  type SysBOFieldType,
} from '@manatos/shared/modern';
import {
  escapeFieldHtml,
  type UiFieldBehavior,
  type UiFieldMetadataContext,
  type UiFieldReferences,
} from './field-types.js';
import type { UiListColumn } from '../list/ListMetadata.js';
import {
  isUiRichTooltipContent,
  uiRichTooltipText,
  type UiRichTooltipBinding,
} from '../../browser/rich-tooltip-content.js';
import { permissionExplanationPresentation } from './PermissionExplanationPresentation.js';
import { uiStatusToneIcon } from './StatusPresentation.js';
import { GuidFieldBehavior } from './types/GuidFieldBehavior.js';
import { TextFieldBehavior } from './types/TextFieldBehavior.js';
import { EmailFieldBehavior } from './types/EmailFieldBehavior.js';
import { TelephoneFieldBehavior } from './types/TelephoneFieldBehavior.js';
import { BooleanFieldBehavior } from './types/BooleanFieldBehavior.js';
import { NumberFieldBehavior } from './types/NumberFieldBehavior.js';
import { DateFieldBehavior } from './types/DateFieldBehavior.js';
import { DatetimeFieldBehavior } from './types/DatetimeFieldBehavior.js';
import { WeekdaysFieldBehavior } from './types/WeekdaysFieldBehavior.js';
import { TimeFieldBehavior } from './types/TimeFieldBehavior.js';
import { DurationFieldBehavior } from './types/DurationFieldBehavior.js';
import { VersionFieldBehavior } from './types/VersionFieldBehavior.js';
import { EnumFieldBehavior } from './types/EnumFieldBehavior.js';
import { ReferenceFieldBehavior } from './types/ReferenceFieldBehavior.js';
import { PictureFieldBehavior } from './types/PictureFieldBehavior.js';
import { PicturesFieldBehavior } from './types/PicturesFieldBehavior.js';
import { RichTextFieldBehavior } from './types/RichTextFieldBehavior.js';

/** Canonical Field kinds retain distinct semantic behavior classes. */
export const uiFieldBehavior: ReadonlyMap<SysBOFieldType, new () => UiFieldBehavior> = new Map<
  SysBOFieldType,
  new () => UiFieldBehavior
>([
  ['guid', GuidFieldBehavior],
  ['string', TextFieldBehavior],
  ['email', EmailFieldBehavior],
  ['telephone', TelephoneFieldBehavior],
  ['boolean', BooleanFieldBehavior],
  ['number', NumberFieldBehavior],
  ['date', DateFieldBehavior],
  ['datetime', DatetimeFieldBehavior],
  ['duration', DurationFieldBehavior],
  ['weekdays', WeekdaysFieldBehavior],
  ['time', TimeFieldBehavior],
  ['version', VersionFieldBehavior],
  ['enum', EnumFieldBehavior],
  ['reference', ReferenceFieldBehavior],
  ['picture', PictureFieldBehavior],
  ['pictures', PicturesFieldBehavior],
  ['richText', RichTextFieldBehavior],
]);

/** No global instance/cache: the real Surface component owns the prepared behavior. */
export function createUiFieldBehavior(
  entityKey: string,
  fieldKey: string,
  runtime?: Pick<
    import('../../runtime/ctx2-ui-root.js').Ctx2UiRoot,
    'entityMetadata' | 'entityUIMetadata' | 'enumItems'
  >,
): UiFieldBehavior {
  const entity = runtime
    ? runtime.entityMetadata(entityKey)
    : allManatOSObjectMetadata[entityKey as keyof typeof allManatOSObjectMetadata];
  const field = entity?.fieldDefinition[fieldKey];
  if (!entity || !field || field.sensitive) throw new Error('Unknown or unavailable Field.');
  const constructor = uiFieldBehavior.get(field.type);
  if (!constructor) throw new Error(`Unsupported Field type: ${field.type}`);
  const instance = new constructor();
  const context: UiFieldMetadataContext = {
    entityKey,
    fieldKey,
    entity: entity as unknown as UiFieldMetadataContext['entity'],
    field,
    ui: runtime
      ? runtime.entityUIMetadata(entityKey)
      : (allSysBOUIMetadata[entityKey as keyof typeof allSysBOUIMetadata] ?? null),
    ...(runtime ? { runtime } : {}),
  };
  instance.prepare(context);
  return instance;
}

/** Compatibility entry point for non-component callers; List/Entry use prepared instances. */
export function formatUiListFieldHtml(
  entityKey: string,
  field: string,
  value: unknown,
  language: MetadataLanguage,
  row?: Readonly<Record<string, unknown>>,
  references?: UiFieldReferences,
): string {
  const behavior = createUiFieldBehavior(entityKey, field);
  return behavior.formatHtml(value, language, row, references, behavior.isPrimaryField);
}

function permissionExplanationTitle(
  column: UiListColumn,
  row: Readonly<Record<string, unknown>>,
  language: MetadataLanguage,
): string {
  const source = row['__fieldExplanations'];
  if (
    row[column.field] == null ||
    !source ||
    typeof source !== 'object' ||
    Array.isArray(source) ||
    !Object.hasOwn(source, column.field)
  )
    return '';
  const reasons = (source as Record<string, unknown>)[column.field];
  const section = permissionExplanationPresentation(reasons, language);
  return section ? uiRichTooltipText({ sections: [section] }) : '';
}

/** Generic presentation facts supplied by the prepared row projection, never by a renderer. */
export function uiRelatedCellRichTooltip(
  column: UiListColumn | null,
  row: Readonly<Record<string, unknown>>,
): UiRichTooltipBinding | null {
  if (!column) return null;
  try {
    const source = row['__fieldTooltips'];
    if (
      !source ||
      typeof source !== 'object' ||
      Array.isArray(source) ||
      !Object.hasOwn(source, column.field)
    )
      return null;
    const content = (source as Record<string, unknown>)[column.field];
    if (!isUiRichTooltipContent(content)) return null;
    const id = row['__relationshipId'] ?? row['id'];
    return { content, identity: typeof id === 'string' ? JSON.stringify([column.field, id]) : row };
  } catch {
    return null;
  }
}

/** Metadata-driven decoration of an ordinary List Cell, reused for embedded collections. */
export function decorateUiRelatedCell(
  column: UiListColumn | null,
  formatted: string,
  row: Readonly<Record<string, unknown>>,
  language: MetadataLanguage = 'EN',
): string {
  if (!column) return formatted;
  const rich = uiRelatedCellRichTooltip(column, row) !== null;
  if (column.nullBadge && row[column.field] === null) {
    const label = escapeFieldHtml(resolveMetadataText(column.nullBadge.label, language));
    const explanation = escapeFieldHtml(resolveMetadataText(column.nullBadge.title, language));
    return `<span class="manatos-field-badge manatos-field-badge--secondary"${rich ? '' : ` title="${explanation}"`}>${label}</span>`;
  }
  const title = rich ? '' : permissionExplanationTitle(column, row, language);
  const tooltip = title ? ` title="${escapeFieldHtml(title)}"` : '';
  // Enum and Boolean Fields already own their badge markup. Do not wrap them
  // in another styled badge merely to attach an explanation.
  if (column.representation !== 'badge')
    return tooltip ? `<span${tooltip}>${formatted}</span>` : formatted;
  let tone = 'secondary';
  const fieldTones = row['__fieldTones'];
  const serverTone =
    fieldTones && typeof fieldTones === 'object' && !Array.isArray(fieldTones)
      ? (fieldTones as Record<string, unknown>)[column.field]
      : undefined;
  if (
    typeof serverTone === 'string' &&
    ['success', 'warning', 'danger', 'primary', 'secondary', 'info'].includes(serverTone)
  ) {
    tone = serverTone;
  } else if (column.toneExpression) {
    try {
      const value = evaluateExpression(
        column.toneExpression,
        row,
        row,
        {
          source: 'renderer',
          sourcePath: `list.${column.field}`,
          purpose: 'related cell tone',
        },
        { environment: recordEvalEnvironment },
      );
      if (
        typeof value === 'string' &&
        ['success', 'warning', 'danger', 'primary', 'secondary', 'info'].includes(value)
      )
        tone = value;
    } catch {
      // Decoration failures never alter the record or expose an expression trace.
    }
  }
  const iconName =
    column.icon && /^[a-z][a-z0-9-]*$/.test(column.icon)
      ? column.icon
      : typeof serverTone === 'string' || column.toneExpression
        ? uiStatusToneIcon(tone)
        : undefined;
  const icon = iconName ? `<i class="bi bi-${iconName}" aria-hidden="true"></i> ` : '';
  return `<span class="manatos-field-badge manatos-field-badge--${tone}"${tooltip}>${icon}${formatted}</span>`;
}
