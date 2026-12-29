import { createUiFieldBehavior } from '../fields/registry.js';
import type { UiRuntimeCatalogue } from '../../runtime/ctx2-ui-root.js';
import type { UiFieldOption } from '../fields/field-types.js';
import { uiEntryFieldPresentation, type UiEntryFieldPresentation } from '../entry/EntryMetadata.js';
import type { UiListPageLevel } from './ListContentRuntime.js';
import { uiListSuperFilterGroups } from './ListSuperFilters.js';
import { uiInvocationEntityKey } from '../../runtime/surface/invocation.js';
import {
  allSysBOMetadata,
  allSysBOUIMetadata,
  listFilterValueAllowed,
  resolveMetadataText,
  resolveSysBOUIListView,
  type MetadataLanguage,
  type SysBOUIMetadata,
  type SysBOUIListNoticeMetadata,
} from '@manatos/shared/modern';

/** One localized count caption for every List surface. */
export function uiListCountLabel(count: number, language: MetadataLanguage): string {
  return resolveMetadataText(count === 1 ? '@CM.EntryCountOne' : '@CM.EntryCountMany', language);
}

/** A List view can explicitly suppress Add while the entity retains its normal creation policy. */
export function uiListAllowsAddAction(
  level: UiListPageLevel,
  runtime?: UiRuntimeCatalogue,
): boolean {
  const key = uiInvocationEntityKey(level.control.invocation.entityName);
  if (!key) return false;
  const metadata = runtime?.entityUIMetadata(key) ?? allSysBOUIMetadata[key];
  return (
    !metadata ||
    resolveSysBOUIListView(metadata, level.state.list.view).metadata.addAction.visible !== false
  );
}

export interface UiListColumn {
  readonly field: string;
  readonly caption: string;
  readonly sortable?: boolean;
  readonly filterable?: boolean;
  readonly representation?: 'badge';
  readonly nullBadge?: Readonly<{ label: string; title: string }>;
  /** Optional presentation-only width role; does not affect canonical field semantics. */
  readonly sizing?: 'action' | 'compact';
  readonly toneExpression?: string;
  readonly icon?: string;
}

interface FieldSpec {
  readonly label: string;
  readonly type: string;
  readonly maxLength?: number;
}
interface EntitySpec {
  readonly pluralLabel?: string;
  readonly label: string;
  readonly fieldDefinition: Readonly<Record<string, FieldSpec>>;
}
interface UiEntitySpec {
  readonly list: {
    readonly common: {
      readonly visibleFields: readonly string[];
      readonly sortableFields: readonly string[];
      readonly filterFields: readonly string[];
    };
    readonly views: Readonly<Record<string, { readonly label: string }>>;
  };
}

/** Resolved List columns reuse canonical entity and view metadata. */
export function uiListResolvedColumns(
  entityKey: string,
  view = 'main',
  language: MetadataLanguage = 'EN',
  runtime?: UiRuntimeCatalogue,
): UiListColumn[] {
  const entity = (
    runtime
      ? runtime.entityMetadata(entityKey)
      : (allSysBOMetadata as unknown as Readonly<Record<string, EntitySpec>>)[entityKey]
  ) as EntitySpec | null;
  const ui = runtime
    ? runtime.entityUIMetadata(entityKey)
    : (allSysBOUIMetadata as unknown as Readonly<Record<string, UiEntitySpec>>)[entityKey];
  if (!entity || !ui) return [];
  const uiMetadata = ui as unknown as SysBOUIMetadata;
  const viewMetadata = resolveSysBOUIListView(uiMetadata, view).metadata;
  return viewMetadata.visibleFields
    .filter((field) => !!entity.fieldDefinition[field])
    .map((field) => {
      const presentation = uiMetadata.record?.fieldOverrides?.[field]?.presentation;
      const tone = presentation?.tone;
      const icon = presentation?.icon;
      return {
        field,
        caption: resolveMetadataText(entity.fieldDefinition[field]!.label, language),
        sortable: viewMetadata.sortableFields.includes(field),
        filterable: viewMetadata.filterFields.includes(field),
        ...(entity.fieldDefinition[field]!.type === 'string' && tone
          ? { representation: 'badge' as const }
          : {}),
        ...(typeof tone === 'object' && tone && 'expression' in tone
          ? { toneExpression: tone.expression }
          : {}),
        ...(typeof icon === 'string' ? { icon } : {}),
      };
    });
}

/** Canonical, metadata-driven filters shared by Page and Popup presentations. */
export interface UiListFilterField {
  readonly field: string;
  readonly caption: string;
  readonly type: string;
  readonly options: readonly UiFieldOption[];
  readonly referenceRulesFrom?: string;
  readonly maxLength?: number;
  readonly longText?: boolean;
}
export function uiListFilterFields(
  entityKey: string,
  language: MetadataLanguage = 'EN',
  view = 'main',
  runtime?: UiRuntimeCatalogue,
): UiListFilterField[] {
  const entity = (
    runtime
      ? runtime.entityMetadata(entityKey)
      : (allSysBOMetadata as unknown as Readonly<Record<string, EntitySpec>>)[entityKey]
  ) as EntitySpec | null;
  const ui = runtime
    ? runtime.entityUIMetadata(entityKey)
    : (allSysBOUIMetadata as unknown as Readonly<Record<string, UiEntitySpec>>)[entityKey];
  if (!entity || !ui) return [];
  const viewMetadata = resolveSysBOUIListView(ui as unknown as SysBOUIMetadata, view).metadata;
  const superFilterFields = uiListSupersededFilterFields(entityKey, runtime);
  return viewMetadata.filterFields
    .filter((field) => !!entity.fieldDefinition[field] && !superFilterFields.has(field))
    .map((field) => {
      const spec = entity.fieldDefinition[field]!;
      // Preserve every declared option capability (including icons), not only native select labels.
      const options = createUiFieldBehavior(entityKey, field, runtime).filterOptions(language);
      const referenceRulesFrom =
        spec.type === 'reference' ? viewMetadata.referenceFilterRulesFrom?.[field] : undefined;
      return {
        field,
        caption: resolveMetadataText(spec.label, language),
        type: spec.type,
        options,
        ...(referenceRulesFrom ? { referenceRulesFrom } : {}),
        ...(spec.type === 'string' && !options.length
          ? {
              maxLength: Math.min(spec.maxLength ?? 512, 512),
              longText: (spec.maxLength ?? 0) >= 512,
            }
          : {}),
      };
    });
}

export function uiListSupersededFilterFields(entityKey: string, runtime?: UiRuntimeCatalogue) {
  return new Set(
    uiListSuperFilterGroups(entityKey, runtime)
      .filter((group) => group.id !== 'platform')
      .map((group) => group.field),
  );
}

export function uiListFilterNativeKind(
  filter: UiListFilterField,
): 'string' | 'enum' | 'reference' | null {
  if (filter.type === 'string') return filter.options.length ? 'enum' : 'string';
  return filter.type === 'enum' || filter.type === 'reference' ? filter.type : null;
}

export const uiListFilterValueAllowed = listFilterValueAllowed;

export function uiListFilterSizing(filter: UiListFilterField): string {
  const kind = uiListFilterNativeKind(filter);
  if (kind === 'enum' || kind === 'reference') return kind;
  return filter.longText ? 'long-text' : 'text';
}

/** Project a List-owned value into the existing typed Field renderers. */
export function uiListFilterPresentation(
  entityKey: string,
  filter: UiListFilterField,
  level: UiListPageLevel,
  language: MetadataLanguage,
  runtime?: UiRuntimeCatalogue,
): UiEntryFieldPresentation | null {
  const type = uiListFilterNativeKind(filter);
  if (!type) return null;
  const value = level.data.filters[filter.field] || null;
  const field = uiEntryFieldPresentation(
    entityKey,
    filter.field,
    value,
    language,
    filter.caption,
    undefined,
    level.data.references,
    undefined,
    filter.options,
    undefined,
    undefined,
    runtime,
    false,
  );
  if (!field) return null;
  return {
    ...field,
    type,
    filterUsage: true,
    required: false,
    readOnly:
      !!field.relatedEntityKey &&
      runtime?.entityCapabilitiesFor?.(field.relatedEntityKey).read !== true,
    maxLength: filter.maxLength,
    placeholder: type === 'string' ? undefined : resolveMetadataText('@UIS.ListAll', language),
    relatedName: field.relatedName || (type === 'reference' ? (value ?? undefined) : undefined),
  };
}

/** Present all resolved fields: no demonstration column limit. */
export function uiListColumns(
  entityKey: string,
  language: MetadataLanguage,
  view = 'main',
  runtime?: UiRuntimeCatalogue,
) {
  return uiListResolvedColumns(entityKey, view, language, runtime);
}

export function uiListAvailableViews(
  entityKey: string,
  language: MetadataLanguage,
  runtime?: UiRuntimeCatalogue,
): Array<{ key: string; label: string }> {
  const ui = runtime ? runtime.entityUIMetadata(entityKey) : allSysBOUIMetadata[entityKey];
  if (!ui) return [];
  return Object.keys(ui.list.views).map((key) => ({
    key,
    label: resolveMetadataText(resolveSysBOUIListView(ui, key).label, language),
  }));
}

export function uiListEntityLabel(
  entityKey: string,
  language: MetadataLanguage,
  runtime?: UiRuntimeCatalogue,
): string {
  const entity = (
    runtime
      ? runtime.entityMetadata(entityKey)
      : (allSysBOMetadata as unknown as Readonly<Record<string, EntitySpec>>)[entityKey]
  ) as EntitySpec | null;
  return entity ? resolveMetadataText(entity.pluralLabel ?? entity.label, language) : entityKey;
}

/** Pure List helper projection from the effective, supplied entity UI metadata. */
export function uiListNotice(
  metadata: Readonly<SysBOUIMetadata> | null | undefined,
  view: string,
  language: MetadataLanguage,
): Readonly<SysBOUIListNoticeMetadata> | null {
  if (!metadata) return null;
  const notice = resolveSysBOUIListView(metadata, view).metadata.notice;
  return notice
    ? {
        ...notice,
        title: notice.title ? resolveMetadataText(notice.title, language) : undefined,
        text: resolveMetadataText(notice.text, language),
      }
    : null;
}
