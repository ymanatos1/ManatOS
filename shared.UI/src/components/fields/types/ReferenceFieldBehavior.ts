import {
  allSysBOMetadata,
  isCanonicalGuidFieldValue,
  relationshipForField,
  entryPhotoField,
  prepareEntryRepresentation,
  resolveMetadataText,
  type PreparedEntryRepresentation,
  type MetadataLanguage,
} from '@manatos/shared/modern';
import {
  UiSimpleFieldBehavior,
  escapeFieldHtml,
  uiEntryLabelPrefix,
  type UiFieldMetadataContext,
  type UiFieldReferences,
} from '../field-types.js';

/** A reference knows its target once, never looks up metadata for each row.
 * UIS FieldBehavior: Resolves target metadata and canonical Entry representation (name/icons/existing photo); native ReferenceField owns the visible child elements. Never relocate semantic child composition to this policy object. */
export class ReferenceFieldBehavior extends UiSimpleFieldBehavior {
  readonly type = 'reference' as const;
  override readonly editable = true;
  override readonly control = {
    input: 'select',
    semantic: false,
    presentationSelector: '.manatos-reference-selection-line',
    tools: ['copy', 'revert', 'inspect-ctx', 'clear'],
    icon: 'link-45deg',
    parts: [
      { id: 'icons', kind: 'value', selector: '[data-entry-reference-icons]' },
      { id: 'photo', kind: 'value', selector: '[data-entry-reference-photo]' },
      { id: 'name', kind: 'value', selector: '[data-entry-reference-name]' },
    ],
  } as const;
  override decodeControl(
    event: import('../../../runtime/component.js').UiEmbeddedControlEvent,
  ): unknown | undefined {
    if (event.control !== 'select' || !this.targetEntityKey) return undefined;
    return isCanonicalGuidFieldValue(event.value) ? event.value : undefined;
  }
  override copyText(
    _value: unknown,
    _language: MetadataLanguage,
    display?: { readonly relatedName?: string },
  ): string {
    return display?.relatedName ?? '';
  }

  private targetEntity: UiFieldMetadataContext['entity'] | null = null;
  private _targetEntityKey: string | null = null;
  private representation: PreparedEntryRepresentation | null = null;
  private targetPhotoField: string | null = null;
  get targetEntityKey(): string | null {
    return this._targetEntityKey;
  }

  override prepare(context: UiFieldMetadataContext): void {
    super.prepare(context);
    this.targetEntity = null;
    this._targetEntityKey = null;
    this.representation = null;
    this.targetPhotoField = null;
    const direct = relationshipForField(context.entity, context.fieldKey);
    const targetKey =
      direct?.relationship.references.objectKey ?? context.field.inverseRelationship?.objectKey;
    if (!targetKey) return;
    const target = context.runtime
      ? context.runtime.entityMetadata(targetKey)
      : allSysBOMetadata[targetKey as keyof typeof allSysBOMetadata];
    if (!target) return;
    this.targetEntity = target as unknown as UiFieldMetadataContext['entity'];
    this._targetEntityKey = targetKey;
    this.representation = prepareEntryRepresentation(
      this.targetEntity,
      null,
      context.runtime?.enumItems.bind(context.runtime),
    );
    this.targetPhotoField = entryPhotoField(this.targetEntity);
  }

  protected override formatValueHtml(
    value: unknown,
    language: MetadataLanguage,
    _row?: Readonly<Record<string, unknown>>,
    references?: UiFieldReferences,
    showAsLink = false,
  ): string {
    void _row;
    if (value === null || value === undefined || value === '') return '—';
    const id = String(value);
    const targetKey = this.targetEntityKey;
    const record = targetKey
      ? references?.[targetKey]?.find(
          (entry) => String(entry.id ?? '').toLowerCase() === id.toLowerCase(),
        )
      : undefined;
    if (!record || !this.representation) {
      const label = resolveMetadataText('@CM.Unknown', language);
      return `<span class="manatos-field-reference-unknown" title="${label}">${label}</span>`;
    }
    const representation = this.representation(record, { language });
    const caption = escapeFieldHtml(representation.name || String(record.name ?? id));
    const prefix = targetKey
      ? uiEntryLabelPrefix(representation, targetKey, record.id, this.targetPhotoField)
      : '';
    const html = `<span class="manatos-field-reference">${prefix}${caption}</span>`;
    return !showAsLink && targetKey && isCanonicalGuidFieldValue(id)
      ? `<a class="manatos-field-entry-name" href="/bo/${encodeURIComponent(targetKey)}/${encodeURIComponent(id)}">${html}</a>`
      : html;
  }
}
