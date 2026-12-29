import type { UiEmbeddedControlEvent } from '../../runtime/component.js';
import { uiPlatformImageUrl } from '../../browser/ui-platform-request.js';
import {
  type ManatOSObjectMetadata,
  type MetadataLanguage,
  type SysBOFieldMetadata,
  type SysBOFieldType,
  type SysBOUIFieldPresentationMetadata,
  type SysBOUIMetadata,
  type PreparedEntryRepresentation,
  type ResolvedEntryRepresentation,
  entryPhotoField,
  isCanonicalGuidFieldValue,
  isEmptyEntryFieldValue,
  fieldTextLengthIssues,
  normalizeMetadataFieldValues,
  resolveMetadataText,
  prepareEntryRepresentation,
} from '@manatos/shared/modern';

/** Canonical metadata is retained by reference, not copied into every List cell. */
export interface UiFieldMetadataContext {
  readonly entityKey: string;
  readonly fieldKey: string;
  readonly entity: ManatOSObjectMetadata<Record<string, unknown>>;
  readonly field: SysBOFieldMetadata;
  readonly ui: SysBOUIMetadata | null;
  /** Optional native owner: references/enum members come from its physical $runtime. */
  readonly runtime?: Pick<
    import('../../runtime/ctx2-ui-root.js').Ctx2UiRoot,
    'entityMetadata' | 'entityUIMetadata' | 'enumItems'
  >;
}

export type UiFieldReferences = Readonly<
  Record<string, readonly Readonly<Record<string, unknown>>[]>
>;

/** A display-only Link needs a reference admitted by the same API catalogue as real references. */
export function uiProjectedEntryLink(
  link: SysBOUIFieldPresentationMetadata['entryLink'],
  row: Readonly<Record<string, unknown>> | null | undefined,
  references?: UiFieldReferences,
): Readonly<{ entityKey: string; id: string }> | undefined {
  if (!link || !/^[a-z][a-z0-9-]*$/.test(link.entityKey)) return undefined;
  const id = row?.[link.idField];
  if (!isCanonicalGuidFieldValue(id)) return undefined;
  const resolved = references?.[link.entityKey]?.find(
    (target) => typeof target.id === 'string' && target.id.toLowerCase() === id.toLowerCase(),
  );
  return resolved && typeof resolved.id === 'string'
    ? { entityKey: link.entityKey, id: resolved.id }
    : undefined;
}

/**
 * Per-type Field contract used by semantic, NG and EJS components.
 * A new Field provides one registered behavior; no consumer adds a type switch.
 * Inputs are native facts, never DOM objects or mutations of #data.current.
 */
export interface UiFieldControlPart {
  readonly id: string;
  readonly kind: 'input' | 'value';
  readonly selector: string;
}

export interface UiFieldControlPolicy {
  /** Native control facts permitted for this kind. */
  readonly input: UiEmbeddedControlEvent['control'] | 'none';
  readonly semantic: boolean;
  /** Visible control DOM selector for debugger correlation when the input is hidden. */
  readonly presentationSelector?: string;
  readonly tools: readonly (
    | 'copy'
    | 'revert'
    | 'inspect-ctx'
    | 'trim'
    | 'clear'
    | 'zero'
    | 'today'
    | 'now'
    | 'duration-zero'
  )[];
  readonly icon: string;
  /** Relative selectors for constituent controls, owned by this Field kind. */
  readonly parts?: readonly UiFieldControlPart[];
}
export interface UiFieldOption {
  readonly value: string;
  readonly label: string;
  readonly icon?: string;
}
/** A Field's editing and validation policies; the Entry Surface remains the record owner. */
export interface UiFieldPolicy {
  /** Editing is opt-in; composite controls remain read-only until they supply an editor. */
  readonly editable: boolean;
  /** Field-local issues; aggregate record validation belongs to the Entry Surface. */
  validate(value: unknown, required: boolean, options: readonly UiFieldOption[]): readonly string[];
  /** Filter choices, if supported. List must not inspect concrete Field types. */
  filterOptions(language: MetadataLanguage): readonly UiFieldOption[];
}
export interface UiFieldBehavior extends UiFieldPolicy {
  readonly type: SysBOFieldType;
  readonly control: UiFieldControlPolicy;
  /** Return undefined for unsupported/invalid input; null is a deliberate clear. */
  decodeControl(event: UiEmbeddedControlEvent): unknown | undefined;
  /** Complete an edit with canonical metadata normalization, retaining invalid input. */
  completeEdit(value: unknown): unknown;
  /** A Field's own value-setting tools; undefined delegates to generic Entry actions. */
  toolValue(action: string, currentValue: unknown): unknown | undefined;
  /** Field-specific clipboard projection; common Entry knows no concrete types. */
  copyText(
    value: unknown,
    language: MetadataLanguage,
    display?: { readonly relatedName?: string; readonly options?: readonly UiFieldOption[] },
  ): string;
  readonly isPrimaryField: boolean;
  prepare(context: UiFieldMetadataContext): void;
  /** Plain text for editable/read-only form controls; never HTML. */
  formatText(value: unknown, language: MetadataLanguage): string;
  /** Plain localized display for compact read-only summaries; never markup. */
  formatDisplayText(value: unknown, language: MetadataLanguage): string;
  formatHtml(
    value: unknown,
    language: MetadataLanguage,
    row?: Readonly<Record<string, unknown>>,
    references?: UiFieldReferences,
    showAsLink?: boolean,
  ): string;
  /** Rich primary-record label for selectors, without a navigation anchor. */
  formatSelectorHtml(
    value: unknown,
    language: MetadataLanguage,
    row?: Readonly<Record<string, unknown>>,
    references?: UiFieldReferences,
  ): string;
}

export function escapeFieldHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Only safely declared Bootstrap icon keys can reach generated HTML. */
export function uiFieldIcon(icon: unknown): string {
  return typeof icon === 'string' && /^[a-z][a-z0-9-]*$/i.test(icon.replace(/^bi-/, ''))
    ? `<i class="bi bi-${escapeFieldHtml(icon.replace(/^bi-/, ''))}" aria-hidden="true"></i>`
    : '';
}

/** One metadata-resolved prefix for own-row and referenced Entry labels. */
export function uiEntryLabelPrefix(
  representation: ResolvedEntryRepresentation,
  entityKey: string,
  identity: unknown,
  photoField: string | null,
): string {
  const icons = representation.icons.map(uiFieldIcon).filter(Boolean).join(' ');
  const photo = representation.photo;
  const descriptor =
    photo && typeof photo === 'object' && !Array.isArray(photo)
      ? (photo as Readonly<Record<string, unknown>>)
      : null;
  const url = typeof photo === 'string' ? photo : descriptor?.url;
  const source =
    !photoField || descriptor?.pending === true
      ? null
      : typeof url === 'string' && url
        ? url
        : descriptor && isCanonicalGuidFieldValue(identity)
          ? `/_manatos/auth/resources/picture/${encodeURIComponent(entityKey)}/${encodeURIComponent(String(identity))}/${encodeURIComponent(photoField)}?variant=thumbnail&revision=${encodeURIComponent(String(descriptor.revision ?? ''))}`
          : null;
  const pictureUrl = source ? uiPlatformImageUrl(source) : null;
  const thumbnail =
    pictureUrl &&
    (/^https:\/\/[^\s<>"']+$/i.test(pictureUrl) || /^\/(?!\/)[^\s<>"']+$/.test(pictureUrl))
      ? `<img class="manatos-field-reference-photo" src="${escapeFieldHtml(pictureUrl)}" alt="" loading="lazy" />`
      : '';
  return `${icons ? `${icons} ` : ''}${thumbnail}`;
}

const fieldIssueTextKeys: Readonly<Record<string, string>> = {
  'Required value': 'FieldRequiredValue',
  'Invalid value': 'FieldInvalidValue',
  'Invalid telephone number': 'FieldInvalidTelephone',
  'Invalid option': 'FieldInvalidOption',
  'Unavailable declared enum': 'FieldUnavailableOptions',
  'Invalid duration': 'FieldInvalidDuration',
  'Invalid weekdays': 'FieldInvalidWeekdays',
  'Invalid time': 'FieldInvalidTime',
  'Invalid date': 'FieldInvalidDate',
  'Invalid or ambiguous date/time': 'FieldInvalidDateTime',
  'Fixed invocation value does not match': 'FieldFixedValueMismatch',
  'Reference is not eligible': 'FieldIneligibleReference',
};

/** Localize canonical Field issues at presentation time, never in validation state. */
export function localizeUiFieldIssue(
  issue: string,
  type: SysBOFieldType,
  language: MetadataLanguage,
): string {
  // The canonical normalizer retains its technical diagnostic in state.
  // Only the visible Field presentation uses the human-readable reason.
  if (/^Invalid normalization for Field '.+'\.$/.test(issue))
    return resolveMetadataText(
      type === 'email'
        ? '@CM.FieldInvalidEmail'
        : type === 'telephone'
          ? '@CM.FieldInvalidTelephone'
          : '@CM.FieldInvalidValue',
      language,
    );
  const key = fieldIssueTextKeys[issue];
  if (typeof key === 'string') return resolveMetadataText(`@CM.${key}`, language);
  const length = /^(Minimum|Maximum) (\d+) characters$/.exec(issue);
  if (length)
    return resolveMetadataText(`@CM.Field${length[1]}Length`, language).replace(
      '{count}',
      length[2]!,
    );
  return resolveMetadataText(issue, language);
}

/** Use the same normalizer as API Saving; never mutate the supplied record. */
export function normalizeUiFieldEditValue(field: SysBOFieldMetadata, value: unknown): unknown {
  if (!field.normalize && field.type !== 'telephone') return value;
  return normalizeMetadataFieldValues(
    { fieldDefinition: { [field.key]: field } },
    { [field.key]: value },
  )[field.key];
}

export abstract class UiSimpleFieldBehavior implements UiFieldBehavior {
  abstract readonly type: SysBOFieldType;
  /** Unsupported editors never become writable merely because metadata allows editing. */
  readonly editable: boolean = false;
  /** Reusable native-neutral validation; specialized Fields extend it. */
  validate(
    value: unknown,
    required: boolean,
    _options: readonly UiFieldOption[],
  ): readonly string[] {
    void _options;
    const issues: string[] = [];
    const spec = this.metadata?.field;
    let candidate = value;
    if (spec) {
      try {
        candidate = normalizeUiFieldEditValue(spec, value);
      } catch (error) {
        issues.push(error instanceof Error ? error.message : 'Invalid value');
      }
    }
    if (required && isEmptyEntryFieldValue(candidate)) issues.push('Required value');
    if (spec) issues.push(...fieldTextLengthIssues(spec, candidate));
    return issues;
  }
  /** Most Field types have no predefined filter choices. */
  filterOptions(_language: MetadataLanguage): readonly UiFieldOption[] {
    void _language;
    return [];
  }
  readonly control: UiFieldControlPolicy = {
    input: 'text',
    semantic: false,
    tools: ['copy', 'revert', 'inspect-ctx', 'clear'],
    icon: 'fonts',
  };

  /** Enforce the declared native input kind before the Surface receives an intent. */
  decodeControl(event: UiEmbeddedControlEvent): unknown | undefined {
    if (this.control.input === 'none' || event.control !== this.control.input) return undefined;
    return event.value;
  }

  completeEdit(value: unknown): unknown {
    try {
      return this.metadata ? normalizeUiFieldEditValue(this.metadata.field, value) : value;
    } catch {
      // Validation exposes the normalization error; keep the user's raw candidate.
      return value;
    }
  }

  toolValue(_action: string, _currentValue: unknown): unknown | undefined {
    void _action;
    void _currentValue;
    return undefined;
  }

  copyText(value: unknown, language: MetadataLanguage): string {
    return this.formatText(value, language);
  }

  protected metadata: UiFieldMetadataContext | null = null;
  private entryRepresentation: PreparedEntryRepresentation | null = null;
  private photoField: string | null = null;
  private primaryField = false;
  get isPrimaryField(): boolean {
    return this.primaryField;
  }

  /** A component prepares its behavior once; only actual record values vary. */
  prepare(context: UiFieldMetadataContext): void {
    if (context.field.type !== this.type)
      throw new Error(`Field behavior mismatch: ${context.entityKey}.${context.fieldKey}`);
    this.metadata = context;
    this.primaryField = context.fieldKey === context.entity.primaryField;
    this.entryRepresentation = this.isPrimaryField
      ? prepareEntryRepresentation(
          context.entity,
          context.ui,
          context.runtime?.enumItems.bind(context.runtime),
        )
      : null;
    this.photoField = this.isPrimaryField ? entryPhotoField(context.entity) : null;
  }

  formatText(value: unknown, language: MetadataLanguage): string {
    void language;
    if (value === null || value === undefined) return '';
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  }

  formatDisplayText(value: unknown, language: MetadataLanguage): string {
    return this.formatText(value, language);
  }

  /** Preserve the field's rich presentation and primary-record prefix without links. */
  formatSelectorHtml(
    value: unknown,
    language: MetadataLanguage,
    row?: Readonly<Record<string, unknown>>,
    references?: UiFieldReferences,
  ): string {
    return this.withPrimaryEntryPrefix(
      this.formatValueHtml(value, language, row, references, true),
      language,
      row,
    );
  }

  protected withPrimaryEntryPrefix(
    content: string,
    language: MetadataLanguage,
    row?: Readonly<Record<string, unknown>>,
  ): string {
    if (!this.metadata || !this.entryRepresentation) return content;
    const prefix = uiEntryLabelPrefix(
      this.entryRepresentation(row ?? {}, { language }),
      this.metadata.entityKey,
      row?.id,
      this.photoField,
    );
    return prefix ? `<span class="manatos-field-entry-label">${prefix}${content}</span>` : content;
  }

  /** List cells opt into opening the owning record; type-specific HTML remains the same. */
  formatHtml(
    value: unknown,
    language: MetadataLanguage,
    row?: Readonly<Record<string, unknown>>,
    references?: UiFieldReferences,
    showAsLink = false,
  ): string {
    const html = this.formatValueHtml(value, language, row, references, showAsLink);
    const recordId = row?.['id'];
    if (
      !showAsLink ||
      !this.metadata ||
      typeof recordId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(recordId) ||
      value === null ||
      value === undefined ||
      value === ''
    )
      return html;
    const href = `/bo/${encodeURIComponent(this.metadata.entityKey)}/${encodeURIComponent(recordId)}`;
    // A typed value might already have a link (e.g. mailto). Never nest anchors.
    const content = /<a\b/i.test(html) ? escapeFieldHtml(this.formatText(value, language)) : html;
    return `<a class="manatos-field-entry-name" data-uis-entry-own-link href="${href}">${this.withPrimaryEntryPrefix(content, language, row)}</a>`;
  }

  protected formatValueHtml(
    value: unknown,
    language: MetadataLanguage,
    _row?: Readonly<Record<string, unknown>>,
    _references?: UiFieldReferences,
    _showAsLink?: boolean,
  ): string {
    void language;
    void _row;
    void _references;
    void _showAsLink;
    if (value === null || value === undefined || value === '') return '—';
    return escapeFieldHtml(typeof value === 'object' ? JSON.stringify(value) : value);
  }
}
