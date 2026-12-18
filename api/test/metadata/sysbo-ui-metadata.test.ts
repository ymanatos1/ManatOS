import { describe, expect, it } from 'vitest';
import {
  sysBOApplicationsMetadata,
  sysBOLicensesMetadata,
  sysBOExtAuthProvidersMetadata,
  sysBOPrincipalsMetadata,
  sysBOUsersMetadata,
  sysBOUsersUIMetadata,
  tabContentKeys,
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

  it('gives every metadata-driven entry form the same icon-bearing General tab', () => {
    const entries = Object.values(allSysBOUIMetadata);
    expect(entries.length).toBeGreaterThan(0);

    for (const metadata of entries) {
      const general = metadata.record.tabs.find((tab) => tab.id === 'general');
      expect(general, `${metadata.key} should declare a General tab`).toBeDefined();
      // UI metadata declares a language-independent catalogue reference;
      // presentation resolves it in the selected language.
      expect(general?.label).toBe('@CM.AccountGeneral');
      expect(general?.icon).toBe('info-circle');
      expect(general?.layout).toBe('form');
    }
  });

  it('places Enabled second when declared in a General tab', () => {
    for (const metadata of Object.values(allSysBOUIMetadata)) {
      const general = metadata.record.tabs.find((tab) => tab.id === 'general');
      expect(general, `${metadata.key} should declare General`).toBeDefined();
      const fields = tabContentKeys(general?.content);
      // Minimal entity forms need not expose the inherited Enabled field.
      if (!fields.includes('enabled')) continue;

      expect(fields[1], `${metadata.key} should place Enabled second`).toBe('enabled');

      if (general?.content?.length) {
        const fieldContent = general.content.filter((content) => content.kind === 'field');
        expect(fieldContent[0]).toMatchObject({
          kind: 'field',
          field:
            metadata.key === 'sys-ext-auth-providers'
              ? 'provider'
              : metadata.key === 'sys-principals'
                ? 'principalType'
                : 'name',
        });
        expect(fieldContent[1]).toMatchObject({ kind: 'field', field: 'enabled' });
      }
    }
  });

  it('keeps the User General tab identity/state/photo first, then Email and Telephone before a dedicated Description row', () => {
    const user = allSysBOUIMetadata['sys-users'];
    const general = user.record.tabs.find((tab) => tab.id === 'general');

    expect(tabContentKeys(general?.content).slice(0, 6)).toEqual([
      'name',
      'enabled',
      'photo',
      'email',
      'telephoneNumber',
      'description',
    ]);
    const userGeneralFields = tabContentKeys(general?.content);
    expect(userGeneralFields.indexOf('description')).toBeLessThan(
      userGeneralFields.indexOf('firstName'),
    );
    expect(general?.content?.slice(0, 7)).toEqual([
      { kind: 'field', field: 'name', span: 6 },
      { kind: 'field', field: 'enabled', span: 2 },
      { kind: 'field', field: 'photo', span: 4 },
      { kind: 'field', field: 'email', span: 6 },
      { kind: 'field', field: 'telephoneNumber', span: 6 },
      { kind: 'break' },
      { kind: 'field', field: 'description', span: 12 },
    ]);
  });

  it('lets form metadata reserve grid space and aligns Principal root/parent on one row', () => {
    const principal = allSysBOUIMetadata['sys-principals'];
    const general = principal.record.tabs.find((tab) => tab.id === 'general');

    expect(tabContentKeys(general?.content)).toEqual([
      'principalType',
      'enabled',
      'photo',
      'firstName',
      'lastName',
      'name',
      'companyRole',
      'userId',
      'description',
      'parentId',
      'rootId',
    ]);
    expect(sysBOPrincipalsMetadata.fieldDefinition.principalType?.createDefaultValue).toBe(
      'Person',
    );
    expect(general?.content).toEqual([
      { kind: 'field', field: 'principalType', span: 5 },
      { kind: 'field', field: 'enabled', span: 3 },
      { kind: 'field', field: 'photo', span: 4 },
      { kind: 'field', field: 'firstName', span: 6 },
      { kind: 'field', field: 'lastName', span: 6 },
      { kind: 'field', field: 'name', span: 6 },
      { kind: 'field', field: 'companyRole', span: 6, optional: true },
      { kind: 'field', field: 'userId', span: 6 },
      { kind: 'field', field: 'description', span: 12 },
      { kind: 'field', field: 'parentId', span: 6 },
      { kind: 'field', field: 'rootId', span: 6 },
    ]);
  });

  it('keeps Application identity simple and gives Full name/Description dedicated rows', () => {
    const application = allSysBOUIMetadata['sys-applications'];
    const general = application.record.tabs.find((tab) => tab.id === 'general');

    expect(application.list.common.visibleFields).toEqual([
      'name',
      'fullName',
      'version',
      'enabled',
    ]);
    expect(application.list.common.filterFields).toEqual(['name', 'fullName']);
    expect(sysBOApplicationsMetadata.fieldDefinition.version).toMatchObject({
      type: 'version',
      versionFormat: 'semver',
    });
    expect(tabContentKeys(general?.content)).toEqual([
      'name',
      'enabled',
      'fullName',
      'description',
      'version',
    ]);
    expect(general?.content).toEqual([
      { kind: 'field', field: 'name', span: 6 },
      { kind: 'field', field: 'enabled', span: 6 },
      { kind: 'field', field: 'fullName', span: 12 },
      { kind: 'field', field: 'description', span: 12 },
      { kind: 'field', field: 'version', span: 6 },
    ]);

    const details = application.record.tabs.find((tab) => tab.id === 'details');
    expect(tabContentKeys(details?.content)).toEqual(['details', 'pictures']);
    expect(details?.content).toEqual([
      { kind: 'field', field: 'details', span: 12 },
      { kind: 'field', field: 'pictures', span: 12 },
    ]);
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
      label: '@EN.manatos.auth.users.label.VerifyEmail',
      icon: 'envelope-check',
      tone: 'success',
      emphasis: 'solid',
    });
  });

  it('provides safe create defaults for Applications and Licenses without entity-specific renderer logic', () => {
    const applications = allSysBOUIMetadata['sys-applications'];
    const licenses = allSysBOUIMetadata['sys-licenses'];

    expect(sysBOApplicationsMetadata.fieldDefinition.enabled?.createDefaultValue).toBe(true);
    expect(licenses.record.fieldOverrides.name?.label).toBe(
      '@EN.manatos.licensing.licenses.label.LicenseName',
    );
    expect(sysBOLicensesMetadata.fieldDefinition.licensedPlatformId?.createDefaultValue).toEqual({
      expression: "FirstCtx($enums.SysPlatform.values, 'value')",
    });
    expect(
      enumItemsForField(sysBOLicensesMetadata.fieldDefinition.licensedPlatformId)[0],
    ).toMatchObject({
      value: expect.any(String),
      label: { EN: 'protoCRM', EL: 'protoCRM' },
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
    const general = licenses.record.tabs.find((tab) => tab.id === 'general');
    const contents = licenses.record.tabs.find((tab) => tab.id === 'contents');
    // Date and Duration are ordinary fields, ordered declaratively. The break
    // keeps following fields on the next row for all UI implementations.
    expect(contents?.content?.slice(0, 4)).toEqual([
      { kind: 'field', field: 'validFrom', span: 6 },
      { kind: 'field', field: 'validityDuration', span: 6 },
      { kind: 'field', field: 'validUntil', span: 6 },
      { kind: 'break' },
    ]);
    expect(general?.content).not.toContainEqual({
      kind: 'field',
      field: 'validityDuration',
      span: 6,
    });
    expect(general?.content).toContainEqual({ kind: 'field', field: 'description', span: 12 });
    expect(sysBOLicensesMetadata.fieldDefinition.quantity?.createDefaultValue).toBe(1);
    expect(sysBOLicensesMetadata.fieldDefinition.enabled?.createDefaultValue).toBe(true);

    expect(contents).toMatchObject({
      label: 'Contents',
      order: 20,
      icon: 'box-seam',
      layout: 'form',
    });
    expect(tabContentKeys(contents?.content)).toEqual([
      'validFrom',
      'validityDuration',
      'validUntil',
      'licensedPlatformId',
      'applicationId',
      'rules',
    ]);
    expect(licenses.list.common.filterFields).toEqual([
      'name',
      'principalId',
      'licensedPlatformId',
      'applicationId',
      'status',
      'enabled',
    ]);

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
    const general = providers.record.tabs.find((tab) => tab.id === 'general');
    const secrets = providers.record.tabs.find((tab) => tab.id === 'secrets');

    expect(general?.content).toContainEqual({
      kind: 'component',
      span: 12,
      component: {
        key: 'contextual-help',
        readOnly: true,
        bindings: { selectedKey: { expression: 'provider' } },
        options: {
          itemsDataKey: 'providerDefinitions',
          itemKey: 'provider',
          contentKey: 'generalHelp',
          collapsible: true,
          initiallyCollapsed: true,
        },
      },
    });
    expect(secrets?.layout).toBe('form');
    // The original semantic component remains the EJS0 contract; modern UIS
    // may add elementary composition without changing its key or read-only policy.
    expect(secrets?.content?.[0]).toMatchObject({
      kind: 'component',
      span: 12,
      component: {
        key: 'provider-credentials',
        readOnly: false,
        composition: [
          {
            kind: 'component',
            component: {
              key: 'information-panel',
              readOnly: true,
              bindings: { state: { expression: expect.any(String) } },
              options: {
                states: {
                  verified: { tone: 'success' },
                  stored: { tone: 'warning' },
                  empty: { tone: 'info' },
                },
              },
            },
          },
          {
            kind: 'component',
            component: {
              key: 'workflow-input',
              options: { name: 'clientId', type: 'text' },
            },
          },
          {
            kind: 'component',
            component: {
              key: 'workflow-input',
              options: { name: 'clientSecret', type: 'password', autocomplete: 'new-password' },
            },
          },
          {
            kind: 'inline',
            content: [
              { kind: 'action', action: 'changeCredentials' },
              { kind: 'action', action: 'verifyCredentials' },
              { kind: 'action', action: 'removeCredentials' },
              { kind: 'field', field: 'credentialsVerified', representation: 'badge' },
            ],
          },
        ],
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
      },
    });
    expect(secrets?.content).toContainEqual({
      kind: 'component',
      span: 12,
      component: {
        key: 'contextual-help',
        readOnly: true,
        bindings: { selectedKey: { expression: 'provider' } },
        options: {
          itemsDataKey: 'providerDefinitions',
          itemKey: 'provider',
          contentKey: 'secretsHelp',
          collapsible: true,
          initiallyCollapsed: true,
        },
      },
    });
    expect(providers.record.fieldOverrides.callbackPath?.helpText).toContain('PUBLIC_BASE_URL');
    expect(sysBOExtAuthProvidersMetadata.fieldDefinition.enabled?.createDefaultValue).toBe(true);
  });

  it('declares the User photo as a canonical picture field in the General tab', () => {
    expect(sysBOUsersMetadata.fieldDefinition.photo?.type).toBe('picture');
    expect(sysBOUsersMetadata.fieldDefinition.photo?.applicationManaged).toBe(true);
    const general = sysBOUsersUIMetadata.record.tabs.find((tab) => tab.id === 'general');
    expect(tabContentKeys(general?.content)).toContain('photo');
    expect(
      sysBOUsersUIMetadata.record.fieldOverrides.photo?.presentation?.pictureEditor,
    ).toMatchObject({
      maxSourceBytes: 20_000_000,
      cropAspectRatio: 1,
      outputSize: 768,
      outputContentType: 'image/jpeg',
    });
    expect(general?.content).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'field', field: 'photo' })]),
    );
  });
});
