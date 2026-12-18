import { resolveMetadataText, type MetadataLanguage } from '@manatos/shared/modern';
import { UiSimpleFieldBehavior, type UiFieldOption } from '../field-types.js';

/** Shared collection caption; native renderers own the thumbnail controls. */
export function uiPictureCollectionCount(count: number, language: MetadataLanguage): string {
  return resolveMetadataText(
    count === 1 ? '@UIS.PictureCollectionCountOne' : '@UIS.PictureCollectionCountMany',
    language,
  ).replace('{count}', String(count));
}

/** Behavior display skeleton for EJS0's canonical pictures field component.
 * UIS FieldBehavior: Defines multi-picture field presentation and semantic parts; native PicturesField renders the ordered image collection. Never relocate semantic child composition to this policy object. */
export class PicturesFieldBehavior extends UiSimpleFieldBehavior {
  readonly type = 'pictures' as const;
  override readonly control = {
    input: 'none',
    semantic: true,
    tools: ['inspect-ctx'],
    icon: 'images',
  } as const;
  override readonly editable = true;
  override validate(
    value: unknown,
    required: boolean,
    options: readonly UiFieldOption[],
  ): readonly string[] {
    return super.validate(
      Array.isArray(value) && value.length === 0 ? null : value,
      required,
      options,
    );
  }
  override formatText(value: unknown, language: MetadataLanguage): string {
    return value && (!Array.isArray(value) || value.length > 0)
      ? resolveMetadataText('@CM.Pictures', language)
      : '';
  }
  protected override formatValueHtml(value: unknown, language: MetadataLanguage): string {
    return value && (!Array.isArray(value) || value.length > 0)
      ? resolveMetadataText('@CM.Picture', language)
      : '—';
  }
}
