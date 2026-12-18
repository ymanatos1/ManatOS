import { randomUUID } from 'node:crypto';
import {
  assertRecordSavingPictureValue,
  ValidationAppError,
  type SysBOPictureValue,
  type SysBOFieldMetadata,
  type RecordSavingPictureUpload,
  type RecordSavingPictureItem,
} from '@manatos/shared/modern';
import type { InMemoryDataStore } from '../../storage/in-memory-data-store.js';

const invalid = (): never => {
  throw new ValidationAppError('Invalid Record Saving picture state.');
};

/** Check the binary format and its basic container boundaries before journalling.
 * This is a format check, not a full pixel decoder. */
function matchesPictureContent(contentType: string, bytes: Buffer): boolean {
  switch (contentType) {
    case 'image/png':
      return (
        bytes.length >= 45 &&
        bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
        bytes.readUInt32BE(8) === 13 &&
        bytes.toString('ascii', 12, 16) === 'IHDR' &&
        bytes.readUInt32BE(16) > 0 &&
        bytes.readUInt32BE(20) > 0 &&
        bytes.subarray(-12).equals(Buffer.from('0000000049454e44ae426082', 'hex'))
      );
    case 'image/jpeg':
      return (
        bytes.length >= 16 &&
        bytes[0] === 0xff &&
        bytes[1] === 0xd8 &&
        bytes[2] === 0xff &&
        bytes[bytes.length - 2] === 0xff &&
        bytes[bytes.length - 1] === 0xd9
      );
    case 'image/gif':
      return (
        bytes.length >= 14 &&
        ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6)) &&
        bytes.readUInt16LE(6) > 0 &&
        bytes.readUInt16LE(8) > 0 &&
        bytes[bytes.length - 1] === 0x3b
      );
    case 'image/webp':
      return (
        bytes.length >= 20 &&
        bytes.toString('ascii', 0, 4) === 'RIFF' &&
        bytes.readUInt32LE(4) === bytes.length - 8 &&
        bytes.toString('ascii', 8, 12) === 'WEBP' &&
        ['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('ascii', 12, 16)) &&
        20 + bytes.readUInt32LE(16) <= bytes.length
      );
    default:
      return false;
  }
}

/** Only canonical stored descriptors may select existing physical resources. */
export function storedSavingPictures(
  field: SysBOFieldMetadata,
  value: unknown,
): SysBOPictureValue[] {
  if (value == null) return [];
  const items = field.type === 'pictures' ? value : [value];
  if (!Array.isArray(items)) return invalid();
  const ids = new Set<string>();
  for (const item of items) {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof item.revision !== 'string' ||
      !item.revision ||
      !['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(item.contentType) ||
      !Number.isSafeInteger(item.size) ||
      item.size <= 0 ||
      (field.type === 'pictures' && (typeof item.id !== 'string' || !item.id || ids.has(item.id)))
    )
      return invalid();
    if (item.id) ids.add(item.id);
  }
  return items as SysBOPictureValue[];
}

function deleteAction(
  store: InMemoryDataStore,
  entity: string,
  id: string,
  field: Pick<SysBOFieldMetadata, 'key' | 'type'>,
  picture: SysBOPictureValue,
) {
  return {
    description: `Remove ${field.key} picture resource`,
    execute: () =>
      field.type === 'pictures'
        ? store.deletePictureItem(entity, id, field.key, picture)
        : store.deletePicture(entity, id, field.key, picture),
  };
}

/** Shared physical resource write. Journal before touching a file so even a
 * partial write is compensated; standalone CRUD keeps its local cleanup. */
export async function writePictureResource(
  store: InMemoryDataStore,
  entity: string,
  id: string,
  field: Pick<SysBOFieldMetadata, 'key' | 'type'>,
  picture: SysBOPictureValue,
  bytes: Buffer,
): Promise<void> {
  const cleanup = deleteAction(store, entity, id, field, picture);
  const explicit = store.hasExplicitTransaction();
  if (explicit)
    store.registerExplicitTransactionActions(`Create ${field.key} picture resource`, {
      rollback: [cleanup],
    });
  try {
    if (field.type === 'pictures')
      await store.writePictureItem(
        entity,
        id,
        field.key,
        picture.id!,
        picture.contentType,
        bytes,
        picture.revision,
      );
    else
      await store.writePicture(entity, id, field.key, picture.contentType, bytes, picture.revision);
  } catch (error) {
    if (!explicit) await cleanup.execute();
    throw error;
  }
}

/** Retire superseded files at commit, or immediately after standalone CRUD. */
export async function retirePictureResources(
  store: InMemoryDataStore,
  entity: string,
  id: string,
  field: Pick<SysBOFieldMetadata, 'key' | 'type'>,
  pictures: readonly SysBOPictureValue[],
): Promise<void> {
  if (!pictures.length) return;
  const actions = pictures.map((picture) => deleteAction(store, entity, id, field, picture));
  if (store.hasExplicitTransaction())
    store.registerExplicitTransactionActions(`Remove ${field.key} resources`, { commit: actions });
  else await Promise.all(actions.map((action) => action.execute()));
}

/** Register cleanup, never remove a committed file before the record transaction succeeds. */
export function journalSavingPictureDeletion(
  store: InMemoryDataStore,
  entity: string,
  id: string,
  field: SysBOFieldMetadata,
  value: unknown,
): void {
  const pictures = storedSavingPictures(field, value);
  if (!pictures.length) return;
  if (!store.hasExplicitTransaction())
    throw new Error('Picture deletion requires the Save journal.');
  store.registerExplicitTransactionActions(`Remove ${field.key} resources`, {
    commit: pictures.map((picture) => deleteAction(store, entity, id, field, picture)),
  });
}

/** Reconcile ordered resource state. Retained descriptors and their files remain
 * unchanged. New files are journalled BEFORE writing, even if a partial write fails. */
export async function persistSavingPictureValue(
  store: InMemoryDataStore,
  entity: string,
  id: string,
  field: SysBOFieldMetadata,
  previous: unknown,
  value: unknown,
): Promise<SysBOPictureValue | SysBOPictureValue[] | null> {
  if (!store.hasExplicitTransaction()) throw new Error('Picture Saving requires the Save journal.');
  assertRecordSavingPictureValue(field, value);
  const old = storedSavingPictures(field, previous);
  const retained = new Set<SysBOPictureValue>();
  const next: SysBOPictureValue[] = [];
  const items = (
    value === null ? [] : field.type === 'pictures' ? value : [value]
  ) as readonly RecordSavingPictureItem[];
  // Resolve and validate the full input before writing any file.
  const prepared = items.map((item) => {
    if ('id' in item) {
      const picture = old.find((candidate) => candidate.id === item.id);
      if (!picture || retained.has(picture)) return invalid();
      retained.add(picture);
      return { picture };
    }
    const { contentType, dataBase64 } = item as RecordSavingPictureUpload;
    const bytes = Buffer.from(dataBase64, 'base64');
    // Buffer decoding is permissive: reject noncanonical/truncated encodings.
    if (bytes.toString('base64') !== dataBase64 || !matchesPictureContent(contentType, bytes))
      return invalid();
    return {
      bytes,
      picture: {
        contentType,
        size: bytes.length,
        revision: randomUUID(),
        ...(field.type === 'pictures' ? { id: randomUUID() } : {}),
      } satisfies SysBOPictureValue,
    };
  });
  for (const { picture, bytes } of prepared) {
    if (bytes) {
      await writePictureResource(store, entity, id, field, picture, bytes);
    } else {
      const existing = await store.readPictureItem(entity, id, field.key, picture);
      if (!existing || existing.length !== picture.size) return invalid();
    }
    next.push(picture);
  }
  const removed = old.filter((picture) => !retained.has(picture));
  await retirePictureResources(store, entity, id, field, removed);
  return field.type === 'pictures' ? next : (next[0] ?? null);
}
