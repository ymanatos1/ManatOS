import {
  allSysBOUIMetadata,
  equivalentCalculatedValue,
  assertRecordSavingPictureValue,
  type SysBOFieldMetadata,
  type RecordSavingPictureUpload,
  type SysBOUIPictureEditorMetadata,
} from '@manatos/shared/modern';
import {
  assertUiRecoveryInvocation,
  equalUiRecoveryBlobs,
} from '../../runtime/surface/recovery.js';
import type {
  UiRecoveryRecord,
  UiSurfaceRecoveryCapability,
} from '../../runtime/surface/recovery.js';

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
  /** Snapshot only resources actually referenced by accepted Field values/history.
   * Base64 is already the canonical private byte representation. */
  recoveryResources(values: readonly unknown[]): Readonly<Record<string, PreparedPicture>> {
    const result: Record<string, PreparedPicture> = {};
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) {
        value.forEach(visit);
        return;
      }
      if (!value || typeof value !== 'object') return;
      const descriptor = value as Partial<PendingPictureDescriptor>;
      if (descriptor.pending !== true) return;
      const id = descriptor.id;
      const bytes = typeof id === 'string' ? this.get(id) : undefined;
      if (
        !bytes ||
        !id ||
        !/^pending:[0-9a-z-]+$/i.test(id) ||
        descriptor.revision !== id ||
        bytes.contentType !== descriptor.contentType ||
        bytes.size !== descriptor.size
      )
        throw new Error('Pending recovery picture unavailable');
      assertPreparedPictureRecoveryBytes(bytes);
      result[id] = {
        contentType: bytes.contentType,
        dataBase64: bytes.dataBase64,
        size: bytes.size,
      };
    };
    values.forEach(visit);
    return result;
  }
  restoreRecoveryResources(resources: Readonly<Record<string, PreparedPicture>>): void {
    for (const [id, bytes] of Object.entries(resources)) {
      const descriptor = pendingPictureDescriptor(bytes, id);
      assertPreparedPictureRecoveryBytes(bytes);
      this.add(descriptor, {
        contentType: bytes.contentType,
        dataBase64: bytes.dataBase64,
        size: bytes.size,
      });
    }
  }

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

/** Validate the same private encoded bytes for both accepted Entry resources
 * and an unfinished batch. Do not retain decoded images or object URLs. */
export function assertPreparedPictureRecoveryBytes(bytes: PreparedPicture): void {
  if (
    !bytes ||
    !['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(bytes.contentType) ||
    typeof bytes.dataBase64 !== 'string' ||
    !Number.isSafeInteger(bytes.size) ||
    bytes.size <= 0 ||
    atob(bytes.dataBase64).length !== bytes.size
  )
    throw new Error('Invalid recovery picture bytes');
}

export interface PictureRecoveryTransform {
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly imageWidth: number;
  readonly imageHeight: number;
  readonly scale: number;
  readonly origin: { readonly x: number; readonly y: number };
  readonly crop: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  } | null;
  readonly tool: 'move' | 'crop';
  readonly cropMode: 'proportional' | 'free';
  readonly edited: boolean;
}

/** Geometry is checked against the freshly decoded source and current policy
 * before the renderer applies it; there is no persisted canvas/document. */
export function assertPictureRecoveryTransform(
  value: PictureRecoveryTransform,
  policy: PictureEditorPolicy,
  current?: PictureRecoveryTransform,
): void {
  if (
    !value ||
    ![value.canvasWidth, value.canvasHeight, value.imageWidth, value.imageHeight].every(
      (n) => Number.isSafeInteger(n) && n > 0,
    ) ||
    !Number.isFinite(value.scale) ||
    !value.origin ||
    ![value.origin.x, value.origin.y].every(Number.isFinite) ||
    !['move', 'crop'].includes(value.tool) ||
    !policy.cropModes.includes(value.cropMode) ||
    typeof value.edited !== 'boolean'
  )
    throw new Error('Invalid recovery picture transform');
  const min = Math.max(
    value.canvasWidth / value.imageWidth,
    value.canvasHeight / value.imageHeight,
  );
  const epsilon = 1e-6;
  if (
    value.scale < min - epsilon ||
    value.scale > min * 3 + epsilon ||
    value.origin.x > epsilon ||
    value.origin.y > epsilon ||
    value.origin.x + value.imageWidth * value.scale < value.canvasWidth - epsilon ||
    value.origin.y + value.imageHeight * value.scale < value.canvasHeight - epsilon ||
    (current &&
      (value.canvasWidth !== current.canvasWidth ||
        value.canvasHeight !== current.canvasHeight ||
        value.imageWidth !== current.imageWidth ||
        value.imageHeight !== current.imageHeight))
  )
    throw new Error('Recovery picture geometry changed');
  const crop = value.crop;
  if (
    crop !== null &&
    (!crop ||
      ![crop.x, crop.y, crop.width, crop.height].every(Number.isFinite) ||
      crop.x < -epsilon ||
      crop.y < -epsilon ||
      crop.width < 3 ||
      crop.height < 3 ||
      crop.x + crop.width > value.canvasWidth + epsilon ||
      crop.y + crop.height > value.canvasHeight + epsilon)
  )
    throw new Error('Invalid recovery crop');
}

interface PictureRecoverySource {
  readonly name: string;
  readonly lastModified: number;
  readonly bytes: Blob;
}
interface PictureRecoveryPort {
  readonly field: string;
  readonly collection: boolean;
  readonly files: readonly File[];
  readonly policy: PictureEditorPolicy;
  live(): boolean;
  busy(): boolean;
  index(): number;
  prepared(): readonly (PreparedPicture | null)[];
  transform(): PictureRecoveryTransform;
  apply(
    index: number,
    prepared: readonly (PreparedPicture | null)[],
    transform: PictureRecoveryTransform,
  ): Promise<void>;
}

function pictureRecoverySources(
  state: UiRecoveryRecord,
  policy: PictureEditorPolicy,
): readonly PictureRecoverySource[] {
  const sources = state.sources as unknown as PictureRecoverySource[];
  if (!Array.isArray(sources) || !sources.length)
    throw new Error('Recovery picture sources unavailable');
  for (const source of sources) {
    if (
      !source ||
      typeof source.name !== 'string' ||
      !Number.isSafeInteger(source.lastModified) ||
      source.lastModified < 0 ||
      !(source.bytes instanceof Blob) ||
      Object.getPrototypeOf(source.bytes) !== Blob.prototype
    )
      throw new Error('Invalid recovery picture source');
    assertPictureSource(source.bytes, policy);
  }
  return sources;
}

/** WR-06 reconstructs the normal picture invocation with these private files. */
export function pictureRecoveryFiles(
  state: UiRecoveryRecord,
  policy: PictureEditorPolicy,
): readonly File[] {
  return pictureRecoverySources(state, policy).map(
    (source) =>
      new File([source.bytes], source.name, {
        type: source.bytes.type,
        lastModified: source.lastModified,
      }),
  );
}

/** One shared batch/resource contract. Hosts expose their own existing canvas
 * and staging state; replay never invokes the picture accept operation. */
export function pictureEditorRecoveryCapability(
  port: PictureRecoveryPort,
): UiSurfaceRecoveryCapability {
  const invocation = { kind: 'picture-editor', field: port.field, collection: port.collection };
  const read = () => {
    if (!port.live() || port.busy()) throw new Error('Picture recovery owner unavailable');
    const index = port.index();
    if (
      !port.files.length ||
      (!port.collection && port.files.length !== 1) ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index >= port.files.length
    )
      throw new Error('Invalid recovery picture batch');
    const prepared = port.prepared();
    if (prepared.length !== port.files.length) throw new Error('Incomplete recovery picture batch');
    for (const value of prepared) if (value !== null) assertPreparedPictureRecoveryBytes(value);
    const transform = port.transform();
    assertPictureRecoveryTransform(transform, port.policy);
    for (const file of port.files) assertPictureSource(file, port.policy);
    return { field: port.field, collection: port.collection, index, prepared, transform };
  };
  const expectedState = (state: UiRecoveryRecord) => {
    const sources = pictureRecoverySources(state, port.policy);
    const rest = { ...state };
    delete rest.sources;
    if (
      rest.field !== port.field ||
      rest.collection !== port.collection ||
      sources.length !== port.files.length ||
      typeof rest.index !== 'number' ||
      !Number.isSafeInteger(rest.index) ||
      rest.index < 0 ||
      rest.index >= sources.length ||
      !Array.isArray(rest.prepared) ||
      rest.prepared.length !== sources.length
    )
      throw new Error('Recovery picture invocation changed');
    const prepared = rest.prepared as unknown as (PreparedPicture | null)[];
    for (const value of prepared) if (value !== null) assertPreparedPictureRecoveryBytes(value);
    const transform = rest.transform as unknown as PictureRecoveryTransform;
    assertPictureRecoveryTransform(transform, port.policy);
    return { sources, rest, index: rest.index, prepared, transform };
  };
  const verifySources = async (sources: readonly PictureRecoverySource[]): Promise<void> => {
    for (let i = 0; i < sources.length; i++) {
      const source = sources[i]!,
        file = port.files[i]!;
      if (
        source.name !== file.name ||
        source.lastModified !== file.lastModified ||
        !(await equalUiRecoveryBlobs(file, source.bytes)) ||
        !port.live()
      )
        throw new Error('Recovery picture source changed');
    }
  };
  return {
    capture: () => {
      if (!port.live()) return { status: 'blocked', reason: 'not-ready' };
      if (port.busy()) return { status: 'blocked', reason: 'operation-in-progress' };
      try {
        const state = read();
        const sources = port.files.map((file) => ({
          name: file.name,
          lastModified: file.lastModified,
          bytes: new Blob([file], { type: file.type }),
        }));
        return {
          status: 'captured',
          snapshot: {
            invocation,
            state: { ...state, sources } as unknown as UiRecoveryRecord,
            hasChanges: true,
          },
        };
      } catch {
        return { status: 'blocked', reason: 'incomplete-state' };
      }
    },
    apply: async (state, opening) => {
      assertUiRecoveryInvocation(invocation, opening);
      if (!port.live() || port.busy()) throw new Error('Picture recovery owner unavailable');
      const expected = expectedState(state);
      await verifySources(expected.sources);
      if (!port.live() || port.busy()) throw new Error('Picture recovery owner unavailable');
      await port.apply(expected.index, expected.prepared, expected.transform);
    },
    verify: async (state) => {
      try {
        const expected = expectedState(state);
        await verifySources(expected.sources);
        return equivalentCalculatedValue(read(), expected.rest);
      } catch {
        return false;
      }
    },
  };
}
