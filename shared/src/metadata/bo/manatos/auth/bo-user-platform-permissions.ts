import { MANATOS_COMPANY } from '../../../../domain/company-platform.js';
import type { ManatOSValueObjectMetadata, SysBOFieldMetadata } from '../../types.js';

const field = (
  key: string,
  type: SysBOFieldMetadata['type'],
  label: string,
  order: number,
): SysBOFieldMetadata => ({ key, type, label, order, persistent: false, readOnly: true });

/** A live API authorization projection, not a stored permission assignment. */
export const sysBOUserPlatformPermissionMetadata: ManatOSValueObjectMetadata<{
  platformName: string;
}> = {
  key: 'user-platform-permissions',
  name: 'sysUserPlatformPermissions',
  subsystem: 'auth',
  label: '@CM.PlatformPermissions',
  pluralLabel: '@CM.PlatformPermissions',
  primaryField: 'platformName',
  relationships: {
    user: {
      fields: ['userId'],
      references: { objectKey: 'sys-users', fields: ['id'] },
      cardinality: 'many-to-one',
    },
  },
  fieldDefinition: {
    id: field('id', 'string', '@CM.Platform', 10),
    userId: field('userId', 'reference', '@EN.manatos.auth.externalIdentities.label.User', 20),
    platformName: {
      ...field('platformName', 'string', '@CM.Platform', 30),
      optionItems: [
        { value: '@CM.PermissionCommon', label: '@CM.PermissionCommon' },
        ...MANATOS_COMPANY.platforms.map((platform) => ({
          value: platform.shortName,
          label: platform.shortName,
        })),
      ],
    },
    // Internal sort key: preserve registry order, independently of display language.
    platformOrder: field('platformOrder', 'number', '@CM.Platform', 35),
    execution: field('execution', 'boolean', '@CM.PermissionExecution', 40),
    inspection: field('inspection', 'boolean', '@CM.PermissionInspection', 50),
    modification: field('modification', 'boolean', '@CM.PermissionModification', 60),
    administration: {
      ...field('administration', 'enum', '@CM.PermissionAdministration', 70),
      enumItems: [
        { value: 'full', label: '@CM.PermissionFull', icon: 'check-circle', tone: 'success' },
        { value: 'read-only', label: '@CM.PermissionReadOnly', icon: 'eye', tone: 'info' },
        { value: 'scoped', label: '@CM.PermissionScoped', icon: 'filter', tone: 'warning' },
        { value: 'none', label: '@CM.PermissionNone', icon: 'dash-circle', tone: 'secondary' },
        {
          value: 'unavailable',
          label: '@CM.PermissionUnavailable',
          icon: 'question-circle',
          tone: 'secondary',
        },
      ],
    },
    principalsAndLicenses: {
      ...field('principalsAndLicenses', 'enum', '@CM.PermissionPrincipalsLicenses', 80),
      enumItems: [
        { value: 'all', label: '@CM.PermissionAll', icon: 'check-circle', tone: 'success' },
        { value: 'scoped', label: '@CM.PermissionScoped', icon: 'filter', tone: 'warning' },
        { value: 'none', label: '@CM.PermissionNone', icon: 'dash-circle', tone: 'secondary' },
        {
          value: 'unavailable',
          label: '@CM.PermissionUnavailable',
          icon: 'question-circle',
          tone: 'secondary',
        },
      ],
    },
  },
};

const operationField = (key: string, label: string, order: number): SysBOFieldMetadata => ({
  ...field(key, 'enum', label, order),
  enumItems: [
    { value: 'full', label: '@CM.PermissionFull', icon: 'check-circle', tone: 'success' },
    { value: 'scoped', label: '@CM.PermissionScoped', icon: 'filter', tone: 'warning' },
    { value: 'none', label: '@CM.PermissionNone', icon: 'dash-circle', tone: 'secondary' },
    // Presentation-only values; the API report still validates only full/scoped/none.
    { value: 'varies', label: '@CM.PermissionVaries', icon: 'diagram-3', tone: 'info' },
    {
      value: 'unavailable',
      label: '@CM.PermissionUnavailable',
      icon: 'question-circle',
      tone: 'secondary',
    },
  ],
});

/** Read-only rows of the existing session permission projection. */
export const sysBOUserEntityPermissionMetadata: ManatOSValueObjectMetadata<{
  entityName: string;
}> = {
  key: 'user-entity-permissions',
  name: 'sysUserEntityPermissions',
  subsystem: 'auth',
  label: '@CM.PermissionEntity',
  pluralLabel: '@CM.PlatformPermissions',
  primaryField: 'entityName',
  fieldDefinition: {
    id: field('id', 'string', '@CM.PermissionEntity', 10),
    entityName: field('entityName', 'string', '@CM.PermissionEntity', 20),
    read: operationField('read', '@CM.PermissionRead', 30),
    create: operationField('create', '@CM.Create', 40),
    update: operationField('update', '@CM.PermissionUpdate', 50),
    delete: operationField('delete', '@CM.PermissionDelete', 60),
  },
};
