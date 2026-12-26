import { describe, expect, it } from 'vitest';
import {
  sysBOApplicationsMetadata,
  sysBOLicensesMetadata,
  sysBOExtAuthProvidersMetadata,
  sysBOPrincipalsMetadata,
  sysBOUsersMetadata,
  sysBOUsersUIMetadata,
  type SysBOUITabContentMetadata,
  enumItemsForField,
  resolveSysBOUIView,
} from '@manatos/shared';

import { allSysBOUIMetadata } from '../../src/metadata/sysbo-ui-registry.js';

describe('metadata-driven SysBO UI conventions', () => {
  it('uses the same Admin-only policy on both sides of the User–Principal identity link', () => {
    const userMain = resolveSysBOUIView(sysBOUsersUIMetadata).metadata;
    const principalMain = resolveSysBOUIView(allSysBOUIMetadata['sys-principals']).metadata;
    expect(userMain.record.fieldOverrides.principalId?.editable).toEqual({
      expression: "$user.permissions.userRole === 'Admin'",
    });
    expect(principalMain.record.fieldOverrides.userId?.editable).toEqual({
      expression: "$user.permissions.userRole === 'Admin'",
    });
  });

  it('declares Principal defaults and Application version and rich-text field semantics', () => {
    expect(sysBOPrincipalsMetadata.fieldDefinition.principalType?.createDefaultValue).toBe(
      'Person',
    );
    expect(sysBOApplicationsMetadata.fieldDefinition.version).toMatchObject({
      type: 'version',
      versionFormat: 'semver',
    });
    expect(sysBOApplicationsMetadata.fieldDefinition.details).toMatchObject({
      type: 'richText',
      nullable: true,
    });
  });

  it('gives every metadata-driven entry form the same standard Save/Delete lifecycle actions', () => {
    const entries = Object.values(allSysBOUIMetadata);
    expect(entries.length).toBeGreaterThan(0);

    for (const metadata of entries) {
      const actions = Object.values(metadata.record.entryActions || {});
      expect(
        actions.some((action) => action.kind === 'save'),
        `${metadata.key} should expose the standard Save action`,
      ).toBe(true);
      expect(
        actions.some((action) => action.kind === 'delete'),
        `${metadata.key} should expose the standard Delete action`,
      ).toBe(true);
    }
  });

  it('keeps standard entry and list lifecycle authorization declarative in evaluator-backed metadata', () => {
    for (const metadata of Object.values(allSysBOUIMetadata)) {
      const deleteAction = Object.values(metadata.record.entryActions || {}).find(
        (action) => action.kind === 'delete',
      );
      const saveAction = Object.values(metadata.record.entryActions || {}).find(
        (action) => action.kind === 'save',
      );

      expect(deleteAction?.visible).toEqual({
        expression: "mode !== 'create' && permissions.delete === true",
      });
      expect(saveAction?.visible).toEqual({
        expression:
          "mode !== 'view' && (permissions.create === true || permissions.update === true)",
      });
      expect(metadata.list.common.addAction.visible).toEqual({
        expression: 'permissions.create === true',
      });
    }
  });

  it('keeps common action placement generic and lets SysUser own-record delete policy stay declarative', () => {
    for (const metadata of Object.values(allSysBOUIMetadata)) {
      const deleteAction = Object.values(metadata.record.entryActions || {}).find(
        (action) => action.kind === 'delete',
      );
      const saveAction = Object.values(metadata.record.entryActions || {}).find(
        (action) => action.kind === 'save',
      );

      expect(
        deleteAction?.placement,
        `${metadata.key} Delete should use the common leading footer region`,
      ).toBe('footer-leading');
      expect(
        saveAction?.placement,
        `${metadata.key} Save should use the common trailing footer region`,
      ).toBe('footer-trailing');
    }

    const sysUser = allSysBOUIMetadata['sys-users'];
    expect(sysUser.record.entryActions?.delete?.enabled).toEqual({
      expression: 'id !== $user.fields.id.value',
    });
    expect(sysUser.record.entryActions?.delete?.disabledReason).toEqual({
      expression:
        "id === $user.fields.id.value ? 'You cannot delete your own user account.' : null",
    });
    expect(sysUser.record.entryActions?.verifyEmail).toMatchObject({
      kind: 'command',
      command: 'verify-email',
      placement: 'footer-leading',
    });
  });

  it('provides safe create defaults for Applications and Licenses without entity-specific renderer logic', () => {
    const applications = allSysBOUIMetadata['sys-applications'];

    expect(sysBOApplicationsMetadata.fieldDefinition.enabled?.createDefaultValue).toBe(true);
    expect(sysBOLicensesMetadata.fieldDefinition.licensedPlatformId?.createDefaultValue).toEqual({
      expression: "FirstCtx($enums.SysPlatform.values, 'value')",
    });
    expect(
      enumItemsForField(sysBOLicensesMetadata.fieldDefinition.licensedPlatformId)[0],
    ).toMatchObject({
      value: expect.any(String),
    });
    expect(sysBOLicensesMetadata.fieldDefinition.status?.createDefaultValue).toBe('Active');
    expect(sysBOLicensesMetadata.fieldDefinition.validFrom?.createDefaultValue).toEqual({
      expression: 'CurrentDay()',
    });
    expect(sysBOLicensesMetadata.fieldDefinition.validFrom?.type).toBe('date');
    expect(sysBOLicensesMetadata.fieldDefinition.validUntil?.type).toBe('date');
    expect(sysBOLicensesMetadata.fieldDefinition.validityDuration).toMatchObject({
      type: 'duration',
      nullable: true,
      durationUnits: ['years', 'months', 'days'],
      calculation: {
        expression:
          'validFrom == null || validUntil == null ? null : CalendarDurationBetween(validFrom, validUntil)',
      },
    });
    expect(sysBOLicensesMetadata.fieldDefinition.validUntil?.calculation).toEqual({
      expression:
        'validFrom == null || validityDuration == null ? null : CalendarAddDuration(validFrom, validityDuration)',
    });
    expect(sysBOLicensesMetadata.fieldDefinition.quantity?.createDefaultValue).toBe(1);
    expect(sysBOLicensesMetadata.fieldDefinition.enabled?.createDefaultValue).toBe(true);

    const principalLicenses =
      allSysBOUIMetadata['sys-principals'].record.relatedCollections?.licenses;
    const applicationLicenses = applications.record.relatedCollections?.licenses;
    expect(principalLicenses).toMatchObject({
      entityKey: 'sys-licenses',
      relatedListView: 'default',
      source: { kind: 'entity-query', filterField: 'principalId', currentField: 'id' },
      relatedListViews: {
        default: {
          layout: 'table-list',
          rowHref: '/bo/sys-licenses/{id}',
        },
      },
    });
    expect(applicationLicenses).toMatchObject({
      entityKey: 'sys-licenses',
      relatedListView: 'default',
      source: { kind: 'entity-query', filterField: 'applicationId', currentField: 'id' },
      relatedListViews: {
        default: {
          layout: 'table-list',
          rowHref: '/bo/sys-licenses/{id}',
        },
      },
    });
  });

  it('declares provider help and credential workflow as reusable tab content components', () => {
    const providers = allSysBOUIMetadata['sys-ext-auth-providers'];
    const components = function collect(
      items: readonly SysBOUITabContentMetadata[],
    ): Array<Extract<SysBOUITabContentMetadata, { kind: 'component' }>['component']> {
      return items.flatMap((item) => {
        if (item.kind === 'component') return [item.component];
        if (item.kind === 'column' || item.kind === 'inline') return collect(item.content);
        return [];
      });
    };
    const declared = providers.record.tabs.flatMap((tab) => components(tab.content ?? []));
    for (const contentKey of ['generalHelp', 'secretsHelp']) {
      expect(declared).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            key: 'contextual-help',
            readOnly: true,
            bindings: { selectedKey: { expression: 'provider' } },
            options: expect.objectContaining({
              itemsDataKey: 'providerDefinitions',
              itemKey: 'provider',
              contentKey,
            }),
          }),
        ]),
      );
    }
    const credentials = declared.find((component) => component.key === 'provider-credentials');
    expect(credentials).toMatchObject({
      readOnly: false,
      actions: {
        changeCredentials: {
          kind: 'flow',
          visible: true,
          enabled: { expression: expect.any(String) },
        },
        verifyCredentials: {
          kind: 'flow',
          visible: true,
          enabled: { expression: expect.any(String) },
        },
        removeCredentials: {
          kind: 'flow',
          visible: true,
          enabled: { expression: expect.any(String) },
        },
      },
    });
    const children = components(credentials?.composition ?? []);
    expect(children).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'information-panel',
          readOnly: true,
          bindings: { state: { expression: expect.any(String) } },
        }),
        expect.objectContaining({
          key: 'workflow-input',
          options: expect.objectContaining({ name: 'clientId', type: 'text' }),
        }),
        expect.objectContaining({
          key: 'workflow-input',
          options: expect.objectContaining({
            name: 'clientSecret',
            type: 'password',
            autocomplete: 'new-password',
          }),
        }),
      ]),
    );
    expect(sysBOExtAuthProvidersMetadata.fieldDefinition.enabled?.createDefaultValue).toBe(true);
  });

  it('declares the User photo as an application-managed picture field', () => {
    expect(sysBOUsersMetadata.fieldDefinition.photo?.type).toBe('picture');
    expect(sysBOUsersMetadata.fieldDefinition.photo?.applicationManaged).toBe(true);
    expect(
      sysBOUsersUIMetadata.record.fieldOverrides.photo?.presentation?.pictureEditor,
    ).toMatchObject({
      maxSourceBytes: 20_000_000,
      cropAspectRatio: 1,
      outputSize: 768,
      outputContentType: 'image/jpeg',
    });
  });
});
