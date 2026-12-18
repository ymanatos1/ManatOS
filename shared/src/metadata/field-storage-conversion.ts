import { isCalendarDate } from '../expressions/functions/registry.js';
import type { SysBOFieldMetadata } from './bo/types.js';
import { isCanonicalDateFieldValue } from './field-normalization.js';

/** Map typed Field values at the persistence boundary; other types retain their values. */
export function convertMetadataStorageFields(
  metadata: Readonly<{ fieldDefinition: Readonly<Record<string, SysBOFieldMetadata>> }>,
  record: Record<string, unknown>,
  direction: 'to-storage' | 'from-storage',
): void {
  for (const [name, field] of Object.entries(metadata.fieldDefinition)) {
    if (!Object.prototype.hasOwnProperty.call(record, name)) continue;
    const value = record[name];
    if (value == null || field.type !== 'date') continue;
    // yyyy-mm-dd is the default Date Field format. More formats require their
    // own explicit metadata contract, not a second persistence mechanism.
    if ((field.dateFormat ?? 'yyyy-mm-dd') !== 'yyyy-mm-dd') {
      throw new Error(`Unsupported Date Field format for ${name}.`);
    }
    if (direction === 'to-storage') {
      if (isCanonicalDateFieldValue(value)) record[name] = `${value}T00:00:00.000Z`;
    } else if (typeof value === 'string' && isCalendarDate(value)) {
      // Calendar-day values are not timezone instants: retain the recorded day.
      record[name] = value.slice(0, 10);
    }
  }
}
