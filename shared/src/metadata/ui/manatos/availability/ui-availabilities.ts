import type { SysBOUIRecordTabMetadata, SysBOUIMetadata } from '../../types.js';
import { generalTab, relatedCollectionSource, standardAddAction, tab } from '../../common.js';
import { sysBOAvailabilityExceptionsMetadata } from '../../../bo/manatos/availability/bo-availability-exceptions.js';

/** Reusable opt-in for a consumer declaring the canonical `availability`
 * owned relationship. The tab also works in a new, unsaved Entry. Legacy
 * clients and an inactive subsystem do not acquire a nonfunctional editor.
 * Visibility is presentation only; the API still admits the owning path.
 */
export const availabilityTab = (): SysBOUIRecordTabMetadata =>
  tab('availability', '@EN.manatos.availability.label.Availability', 20, {
    icon: 'calendar-week',
    layout: 'component',
    visible: {
      expression:
        "$system.client.kind !== 'web-ejs' && $runtime.subsystems.availability?.selected === true",
    },
    component: { key: 'availability', options: { relationship: 'availability' } },
  });

/** Scoped presentation inside an owning Entry. The BO's internal exposure
 * still excludes standalone navigation and CRUD. This is ordinary metadata,
 * not a second Availability-specific Fields or collection implementation. */
export const sysBOAvailabilitiesUIMetadata: SysBOUIMetadata = {
  key: 'sys-availabilities',
  list: {
    common: {
      visibleFields: ['validFrom', 'validUntil', 'weekdays', 'startTime', 'endTime'],
      filterFields: [],
      sortableFields: [],
      addAction: { ...standardAddAction(), visible: false },
    },
    views: { main: { label: '@EN.manatos.availability.label.Availability' } },
  },
  record: {
    fieldOverrides: {},
    tabs: [
      generalTab([
        { kind: 'field', field: 'validFrom', span: 6 },
        { kind: 'field', field: 'validUntil', span: 6 },
        { kind: 'field', field: 'weekdays', span: 12 },
        { kind: 'field', field: 'startTime', span: 6 },
        { kind: 'field', field: 'endTime', span: 6 },
        {
          kind: 'component',
          span: 12,
          component: {
            key: 'collection-editor',
            options: {
              sourceKey: 'exceptions',
              label: '@EN.manatos.availability.label.Exceptions',
              collapsible: false,
            },
          },
        },
      ]),
    ],
    relatedCollections: {
      exceptions: {
        label: '@EN.manatos.availability.label.Exceptions',
        entityKey: 'sys-availability-exceptions',
        source: {
          ...relatedCollectionSource(sysBOAvailabilityExceptionsMetadata, 'availability'),
          sort: 'validFrom',
          direction: 'asc',
        },
        layout: 'table-list',
        fields: { validFrom: {}, validUntil: {}, available: {}, description: {} },
      },
    },
  },
};
