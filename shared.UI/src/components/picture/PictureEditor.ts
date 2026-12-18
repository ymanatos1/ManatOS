import {
  allSysBOUIMetadata,
  assertRecordSavingPictureValue,
  type SysBOFieldMetadata,
  type RecordSavingPictureUpload,
  type SysBOUIPictureEditorMetadata,
} from '@manatos/shared/modern';

export interface PictureEditorPolicy {
  readonly maxSourceBytes: number;
  readonly cropAspectRatio: number;
  readonly cropModes: readonly ('proportional' | 'free')[];
  readonly outputSize: number;
  readonly outputContentType: 'image/jpeg' | 'image/png' | 'image/webp';
  readonly outputQuality: number;
}
export interface PreparedPicture {
  readonly contentType: string;
  readonly dataBase64: string;
  readonly size: number;
}
export interface PendingPictureDescriptor {
  readonly revision: string;
  readonly id: string;
  readonly contentType: string;
  readonly size: number;
  readonly pending: true;
}

/** Metadata is the sole authority; the editor is not an entity-specific form. */
export function pictureEditorPolicy(
  entityKey: string,
  field: string,
  runtime?: Pick<import('../../runtime/ctx2-ui-root.js').Ctx2UiRoot, 'entityUIMetadata'>,
): PictureEditorPolicy {
  const entity = runtime
    ? runtime.entityUIMetadata(entityKey)
    : allSysBOUIMetadata[entityKey as keyof typeof allSysBOUIMetadata];
  const ui = entity?.uiViews?.[entity.defaultUIView ?? 'main']?.record;
  const overrides = (ui?.fieldOverrides?.[field] ?? entity?.record.fieldOverrides?.[field])
    ?.presentation?.pictureEditor as SysBOUIPictureEditorMetadata | undefined;
  const bound = (value: number | undefined, fallback: number, min: number, max: number) =>
    typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
      ? value
      : fallback;
  const cropModes = overrides?.cropModes?.filter(
    (mode) => mode === 'free' || mode === 'proportional',
  );
  return {
    maxSourceBytes: bound(overrides?.maxSourceBytes, 20_000_000, 1, 100_000_000),
    cropAspectRatio: bound(overrides?.cropAspectRatio, 1, 0.05, 20),
    cropModes: cropModes?.length ? cropModes : ['proportional', 'free'],
    outputSize: bound(overrides?.outputSize, 768, 64, 4096),
    outputContentType: overrides?.outputContentType ?? 'image/jpeg',
    outputQuality: bound(overrides?.outputQuality, 0.9, 0.01, 1),
  };
}

export function assertPictureSource(
  file: { size: number; type: string },
  policy: PictureEditorPolicy,
): void {
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type))
    throw new Error('Choose a JPEG, PNG, WebP or GIF picture.');
  if (!Number.isSafeInteger(file.size) || file.size <= 0 || file.size > policy.maxSourceBytes)
    throw new Error(`Picture must be at most ${Math.round(policy.maxSourceBytes / 1_000_000)} MB.`);
}

export function pendingPictureDescriptor(
  prepared: PreparedPicture,
  id: string,
): PendingPictureDescriptor {
  if (!/^pending:[0-9a-z-]+$/i.test(id)) throw new Error('Invalid pending picture identity.');
  return {
    id,
    revision: id,
    contentType: prepared.contentType,
    size: prepared.size,
    pending: true,
  };
}

/** Private bytes are intentionally excluded from semantic #data.current. */
export class PicturePendingResources {
  private readonly items = new Map<string, PreparedPicture>();
  add(descriptor: PendingPictureDescriptor, data: PreparedPicture): void {
    this.items.set(descriptor.id, data);
  }
  get(id: string): PreparedPicture | undefined {
    return this.items.get(id);
  }
  remove(id: string): void {
    this.items.delete(id);
  }
  ids(): readonly string[] {
    return [...this.items.keys()];
  }
  clear(): void {
    this.items.clear();
  }
}

/** The canonical record payload contains upload bytes or retained identities,
 * never client-side descriptor flags or temporary storage paths. */
export function savingPictureValue(
  field: SysBOFieldMetadata,
  value: unknown,
  resources: PicturePendingResources,
): unknown {
  const item = (
    descriptor: unknown,
    collection: boolean,
  ): RecordSavingPictureUpload | { id: string } => {
    if (!descriptor || typeof descriptor !== 'object')
      throw new Error('Invalid picture descriptor.');
    const picture = descriptor as Record<string, unknown>;
    if (picture.pending === true) {
      const prepared = typeof picture.id === 'string' ? resources.get(picture.id) : undefined;
      if (
        !prepared ||
        picture.revision !== picture.id ||
        picture.contentType !== prepared.contentType ||
        picture.size !== prepared.size
      )
        throw new Error('Pending picture content is unavailable.');
      return {
        contentType: prepared.contentType as RecordSavingPictureUpload['contentType'],
        dataBase64: prepared.dataBase64,
      };
    }
    if (collection && typeof picture.id === 'string') return { id: picture.id };
    throw new Error('Invalid picture change.');
  };
  const intent =
    field.type === 'pictures'
      ? Array.isArray(value)
        ? value.map((descriptor) => item(descriptor, true))
        : value
      : value === null
        ? null
        : item(value, false);
  assertRecordSavingPictureValue(field, intent);
  return intent;
}
