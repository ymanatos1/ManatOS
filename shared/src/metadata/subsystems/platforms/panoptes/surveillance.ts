import type { ManatOSSubsystemMetadata } from '../../types.js';

/** Canonical subsystem contributed exclusively by the Panoptes platform. */
export const PANOPTES_SURVEILLANCE_SUBSYSTEM = {
  key: 'surveillance',
  name: 'surveillance',
  label: '@SS.platforms.panoptes.label.Surveillance' /* Surveillance */,
  description:
    '@SS.platforms.panoptes.description.SurveillanceOperations' /* Panoptes surveillance operations and their guard, project and post entities. */,
  owner: { kind: 'platform', platformId: 'panoptes' },
  enums: {
    GuardSchedulingGrantStatus: {
      key: 'GuardSchedulingGrantStatus',
      name: 'GuardSchedulingGrantStatus',
      label: '@SS.platforms.panoptes.enum.GuardSchedulingGrantStatus',
      values: {
        Granted: {
          value: 'Granted',
          label: '@SS.platforms.panoptes.enum.GuardSchedulingGrantStatus.Granted',
          icon: 'check-circle-fill',
        },
        Revoked: {
          value: 'Revoked',
          label: '@SS.platforms.panoptes.enum.GuardSchedulingGrantStatus.Revoked',
          icon: 'x-circle-fill',
        },
      },
    },
    GuardShiftAssignmentStatus: {
      key: 'GuardShiftAssignmentStatus',
      name: 'GuardShiftAssignmentStatus',
      label: '@SS.platforms.panoptes.enum.GuardShiftAssignmentStatus',
      values: {
        Planned: {
          value: 'Planned',
          label: '@SS.platforms.panoptes.enum.GuardShiftAssignmentStatus.Planned',
          icon: 'calendar-week',
        },
        Cancelled: {
          value: 'Cancelled',
          label: '@SS.platforms.panoptes.enum.GuardShiftAssignmentStatus.Cancelled',
          icon: 'x-circle-fill',
        },
        Completed: {
          value: 'Completed',
          label: '@SS.platforms.panoptes.enum.GuardShiftAssignmentStatus.Completed',
          icon: 'check-circle-fill',
        },
      },
    },
    GuardShiftExceptionType: {
      key: 'GuardShiftExceptionType',
      name: 'GuardShiftExceptionType',
      label: '@SS.platforms.panoptes.enum.GuardShiftExceptionType',
      values: {
        Cancelled: {
          value: 'Cancelled',
          label: '@SS.platforms.panoptes.enum.GuardShiftExceptionType.Cancelled',
          icon: 'x-circle-fill',
        },
        Rescheduled: {
          value: 'Rescheduled',
          label: '@SS.platforms.panoptes.enum.GuardShiftExceptionType.Rescheduled',
          icon: 'arrow-repeat',
        },
        Replacement: {
          value: 'Replacement',
          label: '@SS.platforms.panoptes.enum.GuardShiftExceptionType.Replacement',
          icon: 'arrow-left-right',
        },
      },
    },
    CompanyRole: {
      key: 'CompanyRole',
      name: 'CompanyRole',
      label: '@SS.platforms.panoptes.label.CompanyRole' /* Company role */,
      values: {
        EndCustomer: {
          value: 'EndCustomer',
          label: '@SS.platforms.panoptes.enum.CompanyRole.EndCustomer',
          icon: 'person-check',
        },
        Contractor: {
          value: 'Contractor',
          label: '@SS.platforms.panoptes.enum.CompanyRole.Contractor',
          icon: 'briefcase',
        },
        GuardSupplier: {
          value: 'GuardSupplier',
          label: '@SS.platforms.panoptes.enum.CompanyRole.GuardSupplier',
          icon: 'shield-check',
        },
        GuardSupplierAffiliate: {
          value: 'GuardSupplierAffiliate',
          label: '@SS.platforms.panoptes.enum.CompanyRole.GuardSupplierAffiliate',
          icon: 'diagram-3',
        },
      },
    },
  },
  enumValueOverrides: {
    SysBOPrincipalType: { Company: { canHaveParent: true, allowedParentTypes: ['Company'] } },
  },
  entityExtensions: {
    'sys-principals': {
      fieldDefinition: {
        companyRoleLocked: {
          key: 'companyRoleLocked',
          label: '@EN.platforms.panoptes.principals.label.CompanyRole',
          type: 'boolean',
          order: 23,
          persistent: false,
          readOnly: true,
        },
        companyRole: {
          key: 'companyRole',
          label: '@EN.platforms.panoptes.principals.label.CompanyRole' /* Company role */,
          type: 'enum',
          enum: 'CompanyRole',
          order: 22,
          nullable: true,
        },
      },
      storage: { collection: 'principals_panoptes', optional: true },
    },
  },
} as const satisfies ManatOSSubsystemMetadata;
