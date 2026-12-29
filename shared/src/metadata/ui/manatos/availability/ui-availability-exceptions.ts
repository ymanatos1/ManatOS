import type { SysBOUIMetadata } from '../../types.js';
import { generalTab, standardAddAction } from '../../common.js';

/** Field and row presentation for the generic direct-child Collection Editor.
 * Creation, editing and removal are later admitted through the owned record,
 * never by an independent exception Entry or standalone Save. */
export const sysBOAvailabilityExceptionsUIMetadata: SysBOUIMetadata = {
  key: 'sys-availability-exceptions',
  list: {
    common: {
      visibleFields: ['validFrom', 'validUntil', 'available', 'description'],
      filterFields: [],
      sortableFields: [],
      addAction: { ...standardAddAction(), visible: false },
    },
    views: { main: { label: '@EN.manatos.availability.label.Exceptions' } },
  },
  record: {
    fieldOverrides: {},
    tabs: [
      generalTab([
        { kind: 'field', field: 'validFrom', span: 6 },
        { kind: 'field', field: 'validUntil', span: 6 },
        { kind: 'field', field: 'available', span: 12 },
        { kind: 'field', field: 'description', span: 12 },
      ]),
    ],
  },
};
