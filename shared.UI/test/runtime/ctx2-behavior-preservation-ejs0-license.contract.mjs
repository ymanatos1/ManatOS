/** All renderers consume the same canonical License record metadata. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allSysBOUIMetadata,
  allSysBOMetadata,
  allManatOSStoredObjectDeclarations,
  MANATOS_COMPANY,
  allManatOSObjectMetadata,
  permissionContextEntityKeys,
  objectSubsystemOwner,
  ownerCollectionPaths,
  permissionOperations,
  permissionContextSummaries,
  isPermissionReportRows,
  permissionExplanationCodes,
  isPermissionExplanationNote,
  isPermissionExplanations,
  resolveMetadataText,
} from '@manatos/shared/modern';
import {
  uiEntryTabs,
  uiEntryResolveLayout,
  uiEntryFieldPresentation,
  uiEntryReadOnlyRepresentation,
  uiEntryFieldTools,
} from '../../dist/components/entry/EntryMetadata.js';
import { Ctx2UiRoot } from '../../dist/runtime/ctx2-ui-root.js';
import {
  isUiRichTooltipContent,
  uiRichTooltipText,
} from '../../dist/browser/rich-tooltip-content.js';
import {
  createUiFieldBehavior,
  decorateUiRelatedCell,
  uiRelatedCellRichTooltip,
} from '../../dist/components/fields/registry.js';
import {
  uiEntryRelatedCollection,
  uiEntryRelatedViews,
  uiEntryRelatedListProjection,
  uiEntryRelatedCell,
  uiEntryRelatedLocalPage,
  uiNextRelatedSort,
} from '../../dist/components/entry/EntrySections.js';
import {
  uiNestedListRows,
  uiNestedListProjection,
} from '../../dist/components/list/ExpandableList.js';
import { projectPermissions } from '../../dist/components/list/PermissionsProjection.js';
import {
  permissionExplanationPresentation,
  permissionExplanationText,
} from '../../dist/components/fields/PermissionExplanationPresentation.js';
import { UiMultiViewExpandableList } from '../../dist/components/list/MultiViewExpandableList.js';
import { UiDelayedActivityPresentation } from '../../dist/runtime/ui-delayed-activity-presentation.js';

const LICENSE = 'sys-licenses';

test('EJS0, EJS1 and NG1 consume ordinary canonical License Fields from main view', () => {
  const ui = allSysBOUIMetadata[LICENSE];
  assert.equal(ui.defaultUIView, 'main');
  assert.equal(Object.hasOwn(ui.uiViews, 'canonical'), false);
  const declared = ui.record.tabs.find((item) => item.id === 'contents');
  assert.ok(declared);
  assert.deepEqual(
    declared.content.slice(0, 4).map((item) => item.kind),
    ['field', 'field', 'field', 'break'],
  );
  for (const language of ['EN', 'EL']) {
    for (const mode of ['view', 'edit', 'create']) {
      const contents = uiEntryTabs(LICENSE, language, {
        mode,
        viewKey: 'main',
        permissions: { read: true, update: true, create: true },
      }).find((tab) => tab.id === 'contents');
      assert.ok(contents);
      assert.deepEqual(
        contents.layout
          .slice(0, 4)
          .map((item) => [item.kind, item.kind === 'field' ? item.field : undefined]),
        [
          ['field', 'validFrom'],
          ['field', 'validityDuration'],
          ['field', 'validUntil'],
          ['break', undefined],
        ],
      );
      assert.deepEqual(contents.fields.slice(0, 3), [
        'validFrom',
        'validityDuration',
        'validUntil',
      ]);
      assert.deepEqual(
        contents.layout.slice(4).map((item) => item.field),
        ['licensedPlatformId', 'applicationId', 'rules'],
      );
    }
  }
});

test('generic layout never recognizes the retired composite', () => {
  const original = {
    kind: 'component',
    span: 12,
    component: {
      key: 'date-duration-range',
      readOnly: false,
      options: {
        startField: 'validFrom',
        durationField: 'validityDuration',
        endField: 'validUntil',
      },
    },
  };
  assert.throws(
    () =>
      uiEntryResolveLayout([original], allSysBOMetadata[LICENSE], {
        path: 'License.Contents',
        language: 'EN',
      }),
    /Unregistered Entry component/,
  );
});

test('all Entry System details include immutable platform origin', () => {
  const expected = ['id', 'platformId', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy'];
  for (const declaration of Object.values(allManatOSStoredObjectDeclarations)) {
    const field = declaration.metadata.fieldDefinition.platformId;
    assert.equal(field?.generated, true, declaration.key);
    assert.equal(field?.readOnly, true, declaration.key);
    assert.equal(field?.nullable, true, declaration.key);
    if (!declaration.uiMetadata?.record) continue;
    const sys = declaration.uiMetadata.record.tabs.find((tab) => tab.id === 'system');
    assert.ok(sys, declaration.key);
    assert.equal(sys.layout, 'summary', declaration.key);
    assert.deepEqual(
      sys.content.map((item) => item.field),
      expected,
      declaration.key,
    );
    if (declaration.kind !== 'entity') continue;
    const resolved = uiEntryTabs(declaration.key, 'EN', { mode: 'view', permissions: {} });
    assert.deepEqual(
      resolved.find((tab) => tab.id === 'system')?.fields,
      expected,
      declaration.key,
    );
  }
});

test('P2 System details show All only for explicitly empty platform ownership', () => {
  const root = new Ctx2UiRoot({ clientKind: 'test', clientVersion: '1', runtimeMode: 'test' });
  let occurrences = 0;
  try {
    for (const platform of [null, ...MANATOS_COMPANY.platforms.filter((item) => item.enabled)]) {
      root.selectPlatform(platform);
      for (const declaration of Object.values(allManatOSStoredObjectDeclarations)) {
        if (declaration.kind !== 'entity' || !declaration.uiMetadata?.record) continue;
        if (!root.entityMetadata(declaration.key)) continue;
        const entity = declaration.key;
        assert.equal(
          declaration.uiMetadata.record.fieldOverrides.platformId.presentation.emptyText,
          '—',
        );
        for (const viewKey of [undefined, ...Object.keys(declaration.uiMetadata.uiViews ?? {})]) {
          const layout = uiEntryTabs(entity, 'EN', {
            mode: 'view',
            permissions: { read: true },
            viewKey,
            runtime: root,
          }).find((tab) => tab.id === 'system')?.layout;
          const item = layout?.find(
            (field) => field.kind === 'field' && field.field === 'platformId',
          );
          if (!item) continue;
          assert.equal(item.representation, 'summary');
          occurrences++;
          for (const [language, caption] of [
            ['EN', 'All'],
            ['EL', 'Όλες'],
          ]) {
            const project = (raw, record) => {
              const model = uiEntryFieldPresentation(
                entity,
                'platformId',
                raw,
                language,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                viewKey,
                root,
              );
              assert.ok(model, entity);
              assert.equal(model.value, raw);
              return uiEntryReadOnlyRepresentation(
                model,
                item.representation,
                record,
                [],
                viewKey,
                undefined,
                undefined,
                undefined,
                root,
              );
            };
            for (const raw of [null, '']) {
              const record = Object.freeze({ platformId: raw });
              const display = project(raw, record);
              assert.equal(display.kind, 'badge');
              assert.equal(display.text, caption);
              assert.equal(display.navigation, undefined);
              assert.equal(record.platformId, raw);
            }
            for (const [raw, record] of [
              [undefined, {}],
              [undefined, { platformId: undefined }],
              [null, {}],
              [null, null],
              [null, { platformId: 'protocrm' }],
            ]) {
              assert.equal(project(raw, record).text, '—');
            }
            for (const assigned of MANATOS_COMPANY.platforms.filter((entry) => entry.enabled)) {
              const display = project(assigned.id, { platformId: assigned.id });
              assert.equal(display.kind, 'badge');
              assert.equal(display.text, resolveMetadataText(assigned.shortName, language));
              assert.equal(display.icon, assigned.icon?.replace(/^bi-/, ''));
            }
            assert.equal(
              project('unknown-platform', { platformId: 'unknown-platform' }).text,
              'unknown-platform',
            );
          }
        }
      }
    }
    assert.ok(occurrences > 20, `Only ${occurrences} system layouts checked`);
  } finally {
    root.dispose();
  }
});

test('P2 empty captions are generic summary metadata and do not replace unrelated values', () => {
  for (const language of ['EN', 'EL']) {
    for (const field of ['createdAt', 'createdBy', 'updatedAt', 'updatedBy', 'name']) {
      for (const raw of [null, '', undefined]) {
        const model = uiEntryFieldPresentation('sys-users', field, raw, language);
        assert.ok(model, field);
        assert.equal(uiEntryReadOnlyRepresentation(model, 'summary', { [field]: raw }).text, '—');
      }
    }
    const model = uiEntryFieldPresentation('sys-users', 'name', '', language);
    assert.equal(
      uiEntryReadOnlyRepresentation(model, 'summary', { name: '' }, [], undefined, undefined, {
        emptyText: 'Not supplied',
      }).text,
      'Not supplied',
    );
    assert.equal(
      uiEntryReadOnlyRepresentation(model, 'summary', {}, [], undefined, undefined, {
        emptyText: 'Not supplied',
      }).text,
      '—',
    );
  }
});

test('Account and User share read-only Permissions metadata without a stored object or row viewer', () => {
  const root = new Ctx2UiRoot({ clientKind: 'test', clientVersion: '1', runtimeMode: 'test' });
  try {
    for (const viewKey of ['main', 'quickView']) {
      const context = {
        mode: 'view',
        viewKey,
        permissions: { read: true, update: true },
        runtime: root,
      };
      const tabs = uiEntryTabs('sys-users', 'EN', context);
      assert.deepEqual(
        tabs.map((tab) => tab.id),
        ['general', 'authentication', 'permissions', 'system'],
      );
      assert.ok(
        !uiEntryTabs('sys-users', 'EN', { ...context, mode: 'create' }).some(
          (tab) => tab.id === 'permissions',
        ),
      );
      const collection = uiEntryRelatedCollection(
        'sys-users',
        'platformPermissions',
        viewKey,
        root,
      );
      assert.equal(Object.hasOwn(collection, 'rowViewVisible'), false);
      assert.equal(collection.entityKey, 'user-platform-permissions');
      assert.equal(uiEntryRelatedViews(collection, 'EL', root)[0].columns.length, 6);
      assert.equal(
        uiEntryRelatedCell(
          collection,
          { administration: 'read-only' },
          'administration',
          'EL',
          {},
          'administration',
          undefined,
          root,
        ),
        'Μόνο ανάγνωση',
      );
      assert.ok(
        Object.values(root.entityMetadata(collection.entityKey).fieldDefinition).every(
          (field) => field.readOnly && field.persistent === false,
        ),
      );
      assert.equal(Object.hasOwn(allManatOSStoredObjectDeclarations, collection.entityKey), false);
      const email = uiEntryFieldPresentation(
        'sys-users',
        'email',
        'test@example.test',
        'EN',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        viewKey,
        root,
      );
      assert.ok(uiEntryFieldTools(email, { inspectCtx: true }, root).length > 0);
      const accountEmail = uiEntryFieldPresentation(
        'sys-users',
        'email',
        'test@example.test',
        'EN',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        viewKey,
        root,
        false,
      );
      assert.equal(uiEntryFieldTools(accountEmail, { inspectCtx: true }, root).length, 0);
      if (viewKey === 'main')
        assert.equal(tabs[1].layout.find((item) => item.field === 'principalId').span, 6);
      else
        assert.equal(
          tabs[0].layout[0].content.find((item) => item.field === 'email').representation,
          'badge',
        );
    }
  } finally {
    root.dispose();
  }
});

test('Entry activity presents immediately on every opening and can reveal failure immediately', () => {
  const states = [];
  const activity = new UiDelayedActivityPresentation((state) => states.push(state), 0);
  for (let i = 0; i < 2; i++) {
    activity.setPending(true);
    assert.deepEqual(activity.snapshot, { visible: true, covering: true });
    activity.setPending(false, true);
    assert.deepEqual(activity.snapshot, { visible: false, covering: false });
  }
  activity.dispose();
  assert.equal(states.length, 4);
});

test('Permissions use canonical platform labels and decorated inline enum values in both languages', () => {
  const root = new Ctx2UiRoot({ clientKind: 'test', clientVersion: '1', runtimeMode: 'test' });
  const entityKey = 'user-platform-permissions';
  try {
    const name = createUiFieldBehavior(entityKey, 'platformName', root);
    const expected = {
      administration: [
        ['full', 'Full', 'Πλήρη', 'success', 'check-circle'],
        ['read-only', 'Read-only', 'Μόνο ανάγνωση', 'info', 'eye'],
        ['none', 'None', 'Κανένα', 'secondary', 'dash-circle'],
      ],
      principalsAndLicenses: [
        ['all', 'All', 'Όλα', 'success', 'check-circle'],
        ['scoped', 'Scoped', 'Περιορισμένα', 'warning', 'filter'],
        ['none', 'None', 'Κανένα', 'secondary', 'dash-circle'],
      ],
    };
    for (const language of ['EN', 'EL']) {
      assert.equal(
        name.formatText('@CM.PermissionCommon', language),
        resolveMetadataText('@CM.PermissionCommon', language),
      );
      for (const platform of MANATOS_COMPANY.platforms) {
        const label = resolveMetadataText(platform.shortName, language);
        assert.ok(!label.startsWith('@PL.'));
        assert.equal(name.formatText(platform.shortName, language), label);
        assert.equal(name.formatSelectorHtml(platform.shortName, language), label);
      }
      for (const [field, values] of Object.entries(expected)) {
        const behavior = createUiFieldBehavior(entityKey, field, root);
        for (const [value, en, el, tone, icon] of values) {
          const label = language === 'EN' ? en : el;
          assert.equal(behavior.formatText(value, language), label);
          const html = behavior.formatHtml(value, language);
          assert.ok(html.includes(`manatos-field-badge--${tone}`), html);
          assert.ok(html.includes(`bi-${icon}`), html);
          assert.ok(html.includes(label), html);
        }
      }
    }
  } finally {
    root.dispose();
  }
});

test('optional nested permissions reuse canonical localized fields and canonical operation scopes', () => {
  const root = new Ctx2UiRoot({ clientKind: 'test', clientVersion: '1', runtimeMode: 'test' });
  try {
    for (const language of ['EN', 'EL']) {
      for (const view of ['main', 'quickView']) {
        const collection = uiEntryRelatedCollection('sys-users', 'platformPermissions', view, root);
        assert.ok(collection.nestedRows);
        const definition = collection.nestedRows;
        assert.equal(definition.entityKey, 'user-entity-permissions');
        assert.equal(
          Object.hasOwn(allManatOSStoredObjectDeclarations, definition.entityKey),
          false,
        );
        const row = {
          id: 'panoptes',
          entities: [
            {
              id: 'sys-guards',
              entityName: '@CM.PermissionEntity',
              read: 'full',
              create: 'full',
              update: 'scoped',
              delete: 'none',
            },
          ],
        };
        assert.strictEqual(uiNestedListRows(definition, row), row.entities);
        assert.deepEqual(uiNestedListRows(definition, { id: 'common' }), []);
        const projected = uiNestedListProjection(definition, row, language, root);
        assert.deepEqual(
          projected.columns.map((column) => column.field),
          ['entityName', 'read', 'create', 'update', 'delete'],
        );
        assert.ok(projected.columns.every((column) => column.sortable === false));
        assert.equal(
          projected.rows[0].entityName,
          resolveMetadataText('@CM.PermissionEntity', language),
        );
        for (const field of ['read', 'create', 'update', 'delete']) {
          assert.equal(projected.rows[0][field], row.entities[0][field]);
          const html = createUiFieldBehavior(definition.entityKey, field, root).formatHtml(
            projected.rows[0][field],
            language,
          );
          assert.ok(
            html.includes(
              'manatos-field-badge--' +
                { full: 'success', scoped: 'warning', none: 'secondary' }[row.entities[0][field]],
            ),
          );
        }
        assert.equal(row.entities[0].entityName, '@CM.PermissionEntity');
      }
    }
  } finally {
    root.dispose();
  }
});

test('permission groups are localized, omit absent members and preserve exactly the supplied grants', () => {
  const root = new Ctx2UiRoot({ clientKind: 'test', clientVersion: '1', runtimeMode: 'test' });
  try {
    const definition = uiEntryRelatedCollection(
      'sys-users',
      'platformPermissions',
      'main',
      root,
    ).nestedRows;
    const entities = [
      { id: 'sys-users', entityName: 'Users', read: true },
      { id: 'sys-email-addresses', entityName: 'Email', read: true, create: false },
      { id: 'sys-principals', entityName: 'Principals', read: false },
      { id: 'sys-addresses', entityName: 'Address', read: false, create: true },
      { id: 'sys-principal-addresses', entityName: 'Principal address', read: true },
      { id: 'sys-configurations', entityName: 'Configurations', read: true },
      { id: 'sys-ext-auth-providers', entityName: 'Providers', read: false },
      { id: 'sys-licenses', entityName: 'Licenses', read: true },
    ];
    const parent = { id: 'common', entities };
    const before = structuredClone(parent);
    for (const language of ['EN', 'EL']) {
      const projected = uiNestedListProjection(definition, parent, language, root);
      assert.deepEqual(
        projected.rows.map((row) => row.id),
        [
          'sys-users',
          'group:contacts',
          'sys-principals',
          'group:principalContacts',
          'group:internals',
          'sys-licenses',
        ],
      );
      const heading = projected.rows[1];
      assert.equal(heading.entityName, resolveMetadataText('@CM.PermissionContacts', language));
      const leaves = [];
      for (const row of projected.rows) {
        const expansion = projected.rowDefinitions.get(row);
        if (expansion) {
          assert.equal(expansion.sortable, false);
          for (const grant of ['read', 'create', 'update', 'delete'])
            assert.equal(Object.hasOwn(row, grant), false);
          const children = uiNestedListProjection(expansion, row, language, root);
          assert.ok(children.columns.every((column) => column.sortable === false));
          if (row.id === 'group:internals')
            assert.deepEqual(
              children.rows.map((item) => item.id),
              ['sys-configurations', 'sys-ext-auth-providers'],
            );
          leaves.push(...children.rows);
        } else leaves.push(row);
      }
      assert.deepEqual(leaves.map((row) => row.id).sort(), entities.map((row) => row.id).sort());
      for (const row of leaves) {
        const original = entities.find((item) => item.id === row.id);
        for (const grant of ['read', 'create', 'update', 'delete'])
          assert.equal(row[grant], original[grant]);
      }
      assert.deepEqual(parent, before);
      const onlyUser = uiNestedListProjection(definition, { entities: [entities[0]] }, language);
      assert.equal(onlyUser.rows.length, 1);
      assert.equal(onlyUser.rowDefinitions.size, 0);
    }
  } finally {
    root.dispose();
  }
});

test('recursive nested rows compose with optional grouping and avoid colliding row identities', () => {
  const detail = {
    sourceKey: 'children',
    entityKey: 'user-entity-permissions',
    fields: { entityName: {} },
  };
  const definition = {
    ...detail,
    nestedRows: detail,
    grouping: {
      keyField: 'id',
      labelField: 'entityName',
      groups: {
        a: { label: 'Group A', members: ['member'] },
        b: { label: 'Group B', members: ['member'] },
      },
    },
  };
  const child = { id: 'child', entityName: 'Child' };
  const parent = {
    children: [
      { id: 'group:a', entityName: 'Real row' },
      { id: 'member', entityName: 'Member', children: [child] },
      { id: 'plain', entityName: 'Plain', children: [child] },
    ],
  };
  const first = uiNestedListProjection(definition, parent, 'EN');
  assert.equal(first.rows.length, 3);
  assert.equal(new Set(first.rows.map((row) => row.id)).size, 3);
  const heading = first.rows[1];
  const group = uiNestedListProjection(first.rowDefinitions.get(heading), heading, 'EN');
  assert.deepEqual(
    group.rows.map((row) => row.id),
    ['member'],
  );
  const member = group.rows[0];
  assert.deepEqual(uiNestedListProjection(group.rowDefinitions.get(member), member, 'EN').rows, [
    child,
  ]);
  const plain = first.rows[2];
  assert.deepEqual(uiNestedListProjection(first.rowDefinitions.get(plain), plain, 'EN').rows, [
    child,
  ]);
});

test('P3 every canonical permission explanation has a complete English and Greek tooltip', () => {
  const column = { field: 'read', caption: 'Read' };
  for (const code of permissionExplanationCodes) {
    const fieldFact = [
      'fieldLocked',
      'fieldRequired',
      'fieldOptional',
      'fieldAllowedValues',
      'fieldReferenceValues',
    ].includes(code);
    const reason = {
      code,
      ...(/^panoptes(?:Principal|User)(?:Read|Create|Update|Delete)$/.test(code)
        ? { organizationName: 'PHOENIX' }
        : {}),
      ...(code === 'principalLicenseSummary'
        ? { principalScope: 'scoped', licenseScope: 'none' }
        : {}),
      ...(fieldFact
        ? {
            field:
              code === 'fieldReferenceValues'
                ? { entityKey: 'sys-principals', fieldKey: 'userId' }
                : { entityKey: 'sys-users', fieldKey: 'role' },
          }
        : {}),
      ...(['fieldAllowedValues', 'fieldReferenceValues'].includes(code)
        ? { allowedValues: ['User'], enumKey: 'SysBOUserRole' }
        : {}),
    };
    const reasons = isPermissionExplanationNote(code) ? [{ code: 'full' }, reason] : [reason];
    assert.ok(isPermissionExplanations(reasons), `Invalid canonical explanation fixture: ${code}`);
    for (const language of ['EN', 'EL']) {
      const key = `@CM.PermissionExplanation.${code}`;
      assert.notEqual(resolveMetadataText(key, language), key);
      const html = decorateUiRelatedCell(
        column,
        '<span class="manatos-field-badge">Scoped</span>',
        { read: 'scoped', __fieldExplanations: { read: reasons } },
        language,
      );
      assert.match(html, /title="[^"\n]+/, `${code} (${language})`);
      assert.doesNotMatch(html, /@CM\.|\{(?:organization|principal|license|values)\}/);
      assert.equal((html.match(/class="manatos-field-badge"/g) ?? []).length, 1);
    }
  }
});

test('Principal and License permissions use the same terminology as their canonical entity labels', () => {
  const principal = allSysBOMetadata['sys-principals'];
  const license = allSysBOMetadata['sys-licenses'];
  const fact = {
    code: 'principalLicenseSummary',
    principalScope: 'scoped',
    licenseScope: 'scoped',
  };
  for (const language of ['EN', 'EL']) {
    const principals = resolveMetadataText(principal.pluralLabel, language);
    const licenses = resolveMetadataText(license.pluralLabel, language);
    assert.equal(
      resolveMetadataText('@CO.domain.companyPlatform.text.Principals', language),
      principals,
    );
    assert.equal(
      resolveMetadataText('@CO.domain.companyPlatform.text.Licenses', language),
      licenses,
    );
    const title = resolveMetadataText('@CM.PermissionPrincipalsLicenses', language);
    assert.equal(
      title,
      `${principals}${language === 'EL' ? ' και ' : ' and '}${licenses.toLowerCase()}`,
    );
    const summary = permissionExplanationText(fact, language);
    const scope = resolveMetadataText('@CM.PermissionScoped', language);
    assert.equal(
      summary,
      language === 'EL'
        ? `Πεδίο ανάγνωσης — ${principals}: ${scope}· ${licenses}: ${scope}.`
        : `Read scope — ${principals}: ${scope}; ${licenses}: ${scope}.`,
    );
    for (const code of ['organizationRead', 'panoptesPrincipalRead', 'panoptesPrincipalCreate']) {
      const description = permissionExplanationText(
        { code, organizationName: 'PHOENIX' },
        language,
      );
      assert.ok(description.includes(language === 'EL' ? 'οντοτήτων' : principals));
      assert.doesNotMatch(description, /συναλλασσ/i);
    }
  }
  assert.equal(resolveMetadataText(principal.pluralLabel, 'EL'), 'Οντότητες');
});

test('P3 real platform and nested Permission columns retain their badges and localized explanations', () => {
  const root = new Ctx2UiRoot({ clientKind: 'test', clientVersion: '1', runtimeMode: 'test' });
  try {
    const collection = uiEntryRelatedCollection('sys-users', 'platformPermissions', 'main', root);
    const row = {
      id: 'panoptes',
      platformName: '@PL.Panoptes.ShortName',
      execution: true,
      inspection: true,
      modification: true,
      administration: 'read-only',
      principalsAndLicenses: 'scoped',
      __fieldExplanations: {
        execution: [{ code: 'platformExecution' }],
        inspection: [{ code: 'platformInspection' }],
        modification: [{ code: 'platformModification' }],
        administration: [{ code: 'administrationReadOnly' }],
        principalsAndLicenses: [
          { code: 'principalLicenseSummary', principalScope: 'scoped', licenseScope: 'none' },
        ],
      },
      entities: [
        {
          id: 'sys-users',
          entityName: 'Users',
          read: 'scoped',
          create: 'scoped',
          update: 'scoped',
          delete: 'scoped',
          __fieldExplanations: {
            read: [{ code: 'selfRead' }, { code: 'panoptesUserRead', organizationName: 'PHOENIX' }],
            create: [
              { code: 'panoptesUserCreate', organizationName: 'PHOENIX', allowedValues: ['User'] },
            ],
            update: [
              { code: 'selfUpdate' },
              { code: 'panoptesUserUpdate', organizationName: 'PHOENIX' },
            ],
            delete: [{ code: 'allExceptSelf' }],
          },
        },
        {
          id: 'sys-principals',
          entityName: 'Principals',
          create: 'scoped',
          __fieldExplanations: {
            create: [
              {
                code: 'panoptesPrincipalCreate',
                organizationName: 'Pentagonaki',
                allowedValues: ['Person', 'Company', 'Group'],
              },
            ],
          },
        },
      ],
    };
    const original = JSON.stringify(row);
    for (const language of ['EN', 'EL']) {
      const platform = uiEntryRelatedListProjection(
        uiEntryRelatedViews(collection, language, root)[0],
        [row],
        language,
      );
      const entities = uiNestedListProjection(collection.nestedRows, row, language, root);
      const render = (projection, key, index, field) => {
        const record = projection.rows[index];
        const column = projection.columns.find((item) => item.field === field);
        const behavior = createUiFieldBehavior(key, field, root);
        const html = behavior.formatHtml(record[field], language, record);
        const decorated = decorateUiRelatedCell(column, html, record, language);
        assert.ok(decorated.endsWith(`${html}</span>`));
        assert.equal((decorated.match(/title="/g) ?? []).length, 1);
        return decorated;
      };
      for (const field of [
        'execution',
        'inspection',
        'modification',
        'administration',
        'principalsAndLicenses',
      ]) {
        render(platform, collection.entityKey, 0, field);
      }
      const summary = render(platform, collection.entityKey, 0, 'principalsAndLicenses');
      assert.ok(summary.includes(resolveMetadataText('@CM.PermissionScoped', language)));
      assert.ok(summary.includes(resolveMetadataText('@CM.PermissionNone', language)));
      const key = collection.nestedRows.entityKey;
      const createUser = render(entities, key, 0, 'create');
      assert.match(createUser, /PHOENIX/);
      assert.ok(
        createUser.includes(
          language === 'EN' ? 'Allowed User roles: User.' : 'Επιτρεπόμενοι ρόλοι χρηστών: Χρήστης.',
        ),
      );
      const createPrincipal = render(entities, key, 1, 'create');
      assert.match(createPrincipal, /Pentagonaki/);
      assert.ok(
        createPrincipal.includes(
          language === 'EN' ? 'Person, Company, Group' : 'Φυσικό πρόσωπο, Εταιρεία, Ομάδα',
        ),
      );
      const read = render(entities, key, 0, 'read');
      assert.ok(read.includes(resolveMetadataText('@CM.PermissionExplanation.selfRead', language)));
      assert.match(read, /PHOENIX/);
      render(entities, key, 0, 'update');
      assert.ok(
        render(entities, key, 0, 'delete').includes(
          resolveMetadataText('@CM.PermissionExplanation.allExceptSelf', language),
        ),
      );
    }
    assert.equal(JSON.stringify(row), original, 'localization never mutates canonical reasons');
  } finally {
    root.dispose();
  }
});

test('P3 missing or invalid explanations never invent authority; context parameters remain literal text', () => {
  const column = { field: 'create', caption: 'Create' };
  const badge = '<span class="manatos-field-badge">Scoped</span>';
  for (const row of [
    { create: 'scoped' },
    { create: 'scoped', __fieldExplanations: { create: [{ code: 'unknown' }] } },
    { create: 'scoped', __fieldExplanations: { create: [{ code: 'full', secret: 'private' }] } },
    { create: null, __fieldExplanations: { create: [{ code: 'full' }] } },
    { create: 'scoped', __fieldExplanations: { update: [{ code: 'full' }] } },
  ]) {
    assert.equal(decorateUiRelatedCell(column, badge, row, 'EN'), badge);
  }
  const makeRow = (organizationName) => ({
    create: 'scoped',
    __fieldExplanations: {
      create: [{ code: 'panoptesUserCreate', organizationName, allowedValues: ['User'] }],
    },
  });
  const redacted = decorateUiRelatedCell(column, badge, makeRow(undefined), 'EN');
  assert.match(redacted, /the authorized Company/);
  const malicious = decorateUiRelatedCell(
    column,
    badge,
    makeRow('A" <img src=x onerror=alert(1)> & {principal} @CM.PermissionFull'),
    'EN',
  );
  assert.match(malicious, /A&quot;/);
  assert.match(
    malicious,
    /&lt;img src=x onerror=alert\(1\)&gt; &amp; \{principal\} @CM\.PermissionFull/,
  );
  assert.doesNotMatch(malicious, /<img\b/);
  const decorated = decorateUiRelatedCell(
    { ...column, representation: 'badge' },
    'Scoped',
    makeRow('PHOENIX'),
    'EN',
  );
  assert.match(
    decorated,
    /^<span class="manatos-field-badge manatos-field-badge--secondary" title="/,
  );
});

test('PERM-05 concise caveats and contextual Field constraints use canonical localized facts', () => {
  const column = { field: 'update', caption: 'Update' };
  const badge = '<span class="manatos-field-badge">Scoped</span>';
  const reason = {
    code: 'fieldReferenceValues',
    field: {
      entityKey: 'sys-principals',
      fieldKey: 'parentId',
      condition: { kind: 'principalType', values: ['Company'], matches: true },
    },
    allowedValues: ['Company'],
    enumKey: 'SysBOPrincipalType',
  };
  const render = (reasons, language) =>
    decorateUiRelatedCell(
      column,
      badge,
      { update: 'scoped', __fieldExplanations: { update: reasons } },
      language,
    );
  for (const language of ['EN', 'EL']) {
    const html = render([{ code: 'full' }, reason, { code: 'proposedStateChecked' }], language);
    assert.ok(
      html.includes(
        resolveMetadataText('@CM.PermissionExplanation.proposedStateChecked', language),
      ),
    );
    assert.ok(!html.includes('{field}') && !html.includes('{values}'));
    assert.ok(!html.includes('Individual Fields, relationships'));
    assert.equal(render([{ code: 'proposedStateChecked' }], language), badge);
    assert.equal(
      render([{ ...reason, field: { ...reason.field, condition: { kind: 'unknown' } } }], language),
      badge,
    );
    assert.equal(
      render([{ code: 'full' }, { ...reason, enumKey: 'InvalidEnum' }], language),
      badge,
    );
    assert.equal(
      render([{ code: 'full' }, { ...reason, allowedValues: ['InvalidType'] }], language),
      badge,
    );
  }
});

test('PERM-07 related sorting defaults on and disabled sorting rejects stale intents', () => {
  const metadata = {
    entityKey: 'user-entity-permissions',
    label: 'Example',
    layout: 'table-list',
    fields: { entityName: { sourceField: 'caption' } },
  };
  const rows = [
    { id: 'b', caption: 'Zulu' },
    { id: 'a', caption: 'Alpha' },
    { id: 'c', caption: 'Middle' },
  ];
  const view = uiEntryRelatedViews(metadata, 'EN')[0];
  const before = structuredClone(rows);
  assert.equal(view.sortable, true);
  assert.ok(uiEntryRelatedListProjection(view, rows).columns.every((column) => column.sortable));
  const asc = uiNextRelatedSort(view, {}, 'entityName');
  const desc = uiNextRelatedSort(view, asc, 'entityName');
  assert.deepEqual(uiEntryRelatedLocalPage(rows, view, {}).rows, rows);
  assert.deepEqual(
    uiEntryRelatedLocalPage(rows, view, asc).rows.map((row) => row.id),
    ['a', 'c', 'b'],
  );
  assert.deepEqual(
    uiEntryRelatedLocalPage(rows, view, desc).rows.map((row) => row.id),
    ['b', 'c', 'a'],
  );
  assert.equal(uiNextRelatedSort(view, asc, 'caption'), null);
  const passive = uiEntryRelatedViews({ ...metadata, sortable: false }, 'EN')[0];
  assert.ok(
    uiEntryRelatedListProjection(passive, rows).columns.every((column) => !column.sortable),
  );
  assert.equal(uiNextRelatedSort(passive, {}, 'entityName'), null);
  assert.deepEqual(uiEntryRelatedLocalPage(rows, passive, desc).rows, rows);
  assert.deepEqual(rows, before);
});

test('PERM-07 nested sorting preserves grouping, identity and disabled descendants', () => {
  const detail = {
    sourceKey: 'children',
    entityKey: 'user-entity-permissions',
    fields: { entityName: { sourceField: 'caption' } },
  };
  const definition = {
    ...detail,
    nestedRows: detail,
    grouping: {
      keyField: 'id',
      labelField: 'entityName',
      groups: { group: { label: 'Group', members: ['member'] } },
    },
  };
  const parent = {
    children: [
      { id: 'z', caption: 'Zulu', children: [{ id: 'leaf', caption: 'Leaf' }] },
      { id: 'member', caption: 'Member' },
      { id: 'a', caption: 'Alpha' },
    ],
  };
  const before = structuredClone(parent);
  const initial = uiNestedListProjection(definition, parent, 'EN');
  assert.ok(initial.columns.every((column) => column.sortable));
  assert.deepEqual(
    initial.rows.map((row) => row.id),
    ['z', 'group:group', 'a'],
  );
  const sort = uiNextRelatedSort(initial, {}, 'entityName');
  const sorted = uiNestedListProjection(definition, parent, 'EN', undefined, sort);
  assert.deepEqual(
    sorted.rows.map((row) => row.id),
    ['a', 'group:group', 'z'],
  );
  for (const row of sorted.rows.slice(1)) assert.ok(sorted.rowDefinitions.has(row));
  const passive = uiNestedListProjection(
    { ...definition, sortable: false },
    parent,
    'EN',
    undefined,
    sort,
  );
  assert.deepEqual(
    passive.rows.map((row) => row.id),
    ['z', 'group:group', 'a'],
  );
  assert.equal(uiNextRelatedSort(passive, {}, 'entityName'), null);
  assert.ok(passive.columns.every((column) => !column.sortable));
  for (const [row, child] of passive.rowDefinitions) {
    assert.equal(child.sortable, false);
    assert.ok(uiNestedListProjection(child, row, 'EN').columns.every((column) => !column.sortable));
  }
  assert.deepEqual(parent, before);
});

test('PERM-07 Common N/A badges are localized and never convert missing or denied grants', () => {
  for (const key of ['main', 'quickView']) {
    const collection = uiEntryRelatedCollection('sys-users', 'platformPermissions', key);
    assert.equal(collection.sortable, false);
    assert.equal(collection.nestedRows.sortable, false);
    for (const language of ['EN', 'EL']) {
      const view = uiEntryRelatedViews(collection, language)[0];
      const row = { id: 'common', execution: null, inspection: null, modification: null };
      const projection = uiEntryRelatedListProjection(view, [row], language);
      assert.ok(projection.columns.every((column) => !column.sortable));
      for (const field of ['execution', 'inspection', 'modification']) {
        const column = projection.columns.find((item) => item.field === field);
        const behavior = createUiFieldBehavior(collection.entityKey, field);
        const decorate = (value) =>
          decorateUiRelatedCell(
            column,
            behavior.formatHtml(value, language),
            { [field]: value },
            language,
          );
        const badge = decorate(null);
        assert.match(badge, /manatos-field-badge--secondary/);
        assert.ok(badge.includes(resolveMetadataText('@CM.PermissionNotApplicable', language)));
        assert.ok(
          badge.includes(resolveMetadataText('@CM.PermissionCommonNotApplicable', language)),
        );
        assert.equal(decorate(undefined), '—');
        assert.equal(decorate(false), behavior.formatHtml(false, language));
        assert.equal(decorate(true), behavior.formatHtml(true, language));
        assert.equal(projection.rows[0][field], null);
      }
      assert.equal(
        decorateUiRelatedCell(
          projection.columns.find((item) => item.field === 'administration'),
          '—',
          { administration: null },
          language,
        ),
        '—',
      );
    }
  }
});

test('PERM-08 structured tooltip facts are bounded and preserve literal text', () => {
  const content = {
    title: 'Ελληνικά & "quoted"',
    badge: { label: 'Active', tone: 'success' },
    sections: [
      {
        heading: 'Details',
        bullets: [[{ text: '<img src=x>', emphasis: true }, { text: ' literal' }]],
        notes: ['Checked at execution.'],
      },
    ],
  };
  assert.equal(isUiRichTooltipContent(content), true);
  assert.equal(
    uiRichTooltipText(content),
    'Ελληνικά & "quoted"\nActive\nDetails\n<img src=x> literal\nChecked at execution.',
  );
  for (const malformed of [
    null,
    { sections: [] },
    { sections: [{ bullets: [null] }] },
    { ...content, badge: { label: 'Active', tone: 'other' } },
    { sections: [{ paragraphs: ['x'.repeat(2049)] }] },
    { sections: Array.from({ length: 33 }, () => ({ heading: 'x' })) },
    { sections: Array.from({ length: 18 }, () => ({ bullets: Array(32).fill('x') })) },
    {
      sections: [
        {
          get paragraphs() {
            throw Error('unavailable');
          },
        },
      ],
    },
  ])
    assert.equal(isUiRichTooltipContent(malformed), false);
});

test('PERM-08 generic Cell decoration opts in only with valid projected content', () => {
  const column = {
    field: 'status',
    caption: 'Status',
    representation: 'badge',
    nullBadge: { label: '@CM.PermissionNotApplicable', title: '@CM.PermissionCommonNotApplicable' },
  };
  const plain = { id: 'a', status: null };
  const content = { title: 'Info', sections: [{ paragraphs: ['Literal <b> text'] }] };
  const rich = { ...plain, __fieldTooltips: { status: content } };
  const malformed = { ...plain, __fieldTooltips: { status: { sections: [] } } };
  assert.match(decorateUiRelatedCell(column, '—', plain, 'EN'), /title=/);
  assert.equal(
    decorateUiRelatedCell(column, '—', malformed, 'EN'),
    decorateUiRelatedCell(column, '—', plain, 'EN'),
  );
  assert.doesNotMatch(decorateUiRelatedCell(column, '—', rich, 'EN'), /title=|Literal|<b>/);
  assert.equal(uiRelatedCellRichTooltip(column, rich)?.content, content);
  assert.equal(uiRelatedCellRichTooltip(column, malformed), null);
  assert.equal(uiRelatedCellRichTooltip({ field: 'other', caption: 'Other' }, rich), null);
  assert.notEqual(
    uiRelatedCellRichTooltip(column, rich)?.identity,
    uiRelatedCellRichTooltip(column, { ...rich, id: 'b' })?.identity,
  );
});

// PERM-09: an unrelated catalogue fixture, not permission-specific metadata or state.
function alternativeCatalogue(sortable = true) {
  const fields = { fullName: { label: '@CM.RelatedRowsExpand' } };
  const nested = { entityKey: 'sys-users', sourceKey: 'members', fields };
  return {
    entityKey: 'sys-users',
    label: 'Catalogue',
    sortable,
    nestedRows: nested,
    relatedListView: 'groups',
    relatedListViews: {
      groups: { label: 'Groups', layout: 'table-list', fields },
      members: { label: 'Members', layout: 'table-list', fields },
    },
    multiView: {
      label: '@CM.RelatedRowsExpand',
      defaultMode: 'members',
      modes: {
        groups: { label: '@CM.RelatedRowsCollapse', projection: 'source', view: 'groups' },
        members: {
          label: '@CM.RelatedRowsExpand',
          projection: 'children',
          sourceKey: 'members',
          view: 'members',
          nestedRows: { ...nested, sourceKey: 'details' },
        },
      },
    },
  };
}
function catalogueRows() {
  return [
    {
      id: 'same',
      fullName: 'Group',
      members: [
        {
          id: 'same',
          fullName: 'Zeta',
          details: [{ id: 'd', fullName: 'Detail' }],
          __fieldTooltips: {
            fullName: { title: 'Prepared details', sections: [{ bullets: ['Safe'] }] },
          },
        },
        { id: 'alpha', fullName: 'Alpha' },
        { id: 'middle', fullName: 'Middle' },
      ],
    },
  ];
}
function catalogueInput(collection = alternativeCatalogue(), rows = catalogueRows()) {
  return { collection, rows, owner: 'entry-one:collection', language: 'EN' };
}

test('PERM-09 default metadata selects only the declared local projection and preserves rich facts', () => {
  const owner = new UiMultiViewExpandableList();
  const input = catalogueInput();
  const before = JSON.stringify(input);
  const first = owner.update(input);
  assert.equal(first.selector.selected, 'members');
  assert.deepEqual(
    first.list.rows.map((row) => row.id),
    ['same', 'alpha', 'middle'],
  );
  assert.equal(first.nestedRows.sourceKey, 'details');
  assert.equal(first.list.rows[0].__fieldTooltips.fullName.title, 'Prepared details');
  const second = owner.select('groups');
  assert.equal(second.selector.selected, 'groups');
  assert.notEqual(second.identity, first.identity);
  assert.deepEqual(
    second.list.rows.map((row) => row.id),
    ['same'],
  );
  assert.equal(second.nestedRows.sourceKey, 'members');
  assert.equal(JSON.stringify(input), before);
});

test('PERM-09 local paging and sorting reuse existing transitions and never mutate canonical rows', () => {
  const owner = new UiMultiViewExpandableList();
  const input = catalogueInput();
  owner.update(input);
  assert.deepEqual(
    owner.page('sort', 'fullName').list.rows.map((row) => row.id),
    ['alpha', 'middle', 'same'],
  );
  assert.equal(owner.page('size', '2').paging.totalPages, 2);
  assert.deepEqual(
    owner.page('next').list.rows.map((row) => row.id),
    ['same'],
  );
  assert.equal(owner.presentation.state.page, 2);
  assert.equal(owner.select('groups').paging.page, 1);
  assert.deepEqual(owner.select('members').state, {});
  assert.deepEqual(
    input.rows[0].members.map((row) => row.id),
    ['same', 'alpha', 'middle'],
  );
});

test('PERM-09 compatible refresh and language retain selection while owner/configuration changes retire it', () => {
  const owner = new UiMultiViewExpandableList();
  const input = catalogueInput();
  owner.update(input);
  const groups = owner.select('groups');
  const localized = owner.update({ ...input, language: 'EL', rows: catalogueRows() });
  assert.equal(localized.identity, groups.identity);
  assert.equal(localized.selector.selected, 'groups');
  assert.notEqual(localized.selector.choices[0].label, groups.selector.choices[0].label);
  const changed = structuredClone(input.collection);
  changed.nestedRows.entityKey = 'sys-principals';
  assert.notEqual(owner.update({ ...input, collection: changed }).identity, groups.identity);
  assert.equal(
    owner.update({ ...input, owner: 'entry-two:collection' }).selector.selected,
    'members',
  );
  owner.dispose();
  assert.equal(owner.select('groups'), null);
  assert.equal(owner.page('next'), null);
});

test('PERM-09 rejects forged mode and sort intents and inherited sort opt-out', () => {
  const owner = new UiMultiViewExpandableList();
  const input = catalogueInput(alternativeCatalogue(false));
  const first = owner.update(input);
  assert.equal(
    first.list.columns.every((column) => column.sortable === false),
    true,
  );
  assert.equal(first.nestedRows.sortable, false);
  assert.equal(owner.page('sort', 'fullName'), first);
  assert.equal(owner.page('size', '9999'), first);
  assert.equal(owner.page('forged'), first);
  assert.equal(owner.select('constructor'), first);
  const blocked = owner.update({ ...input, loading: true });
  assert.equal(owner.select('groups'), blocked);
  assert.equal(owner.page('size', '2'), blocked);
});

test('PERM-09 malformed declarations and duplicate or malformed selected hierarchy rows fail closed', () => {
  const owner = new UiMultiViewExpandableList();
  const input = catalogueInput();
  owner.update(input);
  for (const mutate of [
    (definition) => {
      definition.multiView.defaultMode = 'missing';
    },
    (definition) => {
      definition.multiView.modes.groups.projection = 'constructor';
    },
    (definition) => {
      definition.multiView.modes.groups.view = 'missing';
    },
    (definition) => {
      definition.nestedRows.nestedRows = definition.nestedRows;
    },
    (definition) => {
      definition.multiView.modes.members.sourceKey = '';
    },
  ]) {
    const collection = alternativeCatalogue();
    mutate(collection);
    assert.equal(owner.update({ ...input, collection }), null);
    assert.equal(owner.presentation, null);
    assert.ok(owner.update(input));
  }
  const duplicate = catalogueRows();
  duplicate[0].members.push({ id: 'same' });
  assert.equal(owner.update({ ...input, rows: duplicate }), null);
  const invalidChild = catalogueRows();
  invalidChild[0].members[0].details = [null];
  assert.equal(owner.update({ ...input, rows: invalidChild }), null);
  assert.equal(owner.update({ ...input, rows: [{ id: 'g', members: 'bad' }] }), null);
  assert.ok(owner.update(input));
});

test('PERM-09 inactive data is not projected, and empty or incomplete resources remain truthful', () => {
  const owner = new UiMultiViewExpandableList();
  const collection = alternativeCatalogue();
  collection.multiView.defaultMode = 'groups';
  // The inactive projection would fail on a duplicate member across two different groups.
  const rows = [
    { id: 'g1', members: [{ id: 'shared' }] },
    { id: 'g2', members: [{ id: 'shared' }] },
  ];
  assert.equal(owner.update(catalogueInput(collection, rows)).list.rows.length, 2);
  assert.equal(owner.select('members'), null);
  const empty = owner.update({ ...catalogueInput(collection, []), complete: false });
  assert.equal(empty.paging.total, 0);
  assert.equal(empty.emptyText, resolveMetadataText('@CM.RelatedCollectionIncomplete', 'EN'));
});

// PERM-10: use the real public report validator and real component declaration.
// These explicit facts characterize presentation, not a second role policy.
function permissionReport(overrides = {}, missing = {}) {
  const contexts = [null, ...MANATOS_COMPANY.platforms.filter((platform) => platform.enabled)];
  return contexts.map((platform) => {
    const id = platform?.id ?? 'common';
    const keys = [...permissionContextEntityKeys(platform)].filter(
      (key) => !(missing[id] ?? []).includes(key),
    );
    const entities = keys.map((key) => {
      const decisions = Object.fromEntries(
        permissionOperations.map((operation) => {
          const decision = overrides[id]?.[key]?.[operation] ?? {
            scope: 'full',
            explanations: [{ code: 'full' }],
          };
          return [operation, decision];
        }),
      );
      const paths = (ownerCollectionPaths.get(key) ?? [])
        .filter(
          ({ binding }) => keys.includes(binding.source.key) && keys.includes(binding.target.key),
        )
        .map(({ collectionKey, binding }) => ({
          collectionKey,
          sourceEntityKey: binding.source.key,
          targetEntityKey: binding.target.key,
          resolveOrCreate: !!binding.policy.resolveOrCreate,
          read: {
            scope: 'full',
            explanations: [{ code: 'ownerCollectionRead' }, { code: 'full' }],
          },
          initial: {
            scope: 'none',
            explanations: [{ code: 'ownerCollectionInitial' }, { code: 'roleCreateDenied' }],
          },
          edit:
            id === 'panoptes'
              ? {
                  scope: 'none',
                  explanations: [
                    { code: 'ownerCollectionEdit' },
                    { code: 'ownerCollectionSupportingDenied' },
                  ],
                }
              : {
                  scope: 'scoped',
                  explanations: [
                    { code: 'ownerCollectionEdit' },
                    { code: 'creator' },
                    { code: 'sharedValueIndependent' },
                  ],
                },
        }));
      return {
        id: key,
        entityName:
          allManatOSObjectMetadata[key].pluralLabel ?? allManatOSObjectMetadata[key].label,
        ...Object.fromEntries(
          permissionOperations.map((action) => [action, decisions[action].scope]),
        ),
        __fieldExplanations: Object.fromEntries(
          permissionOperations.map((action) => [action, decisions[action].explanations]),
        ),
        ...(paths.length ? { __ownerCollectionPermissions: paths } : {}),
      };
    });
    const summary = permissionContextSummaries(
      Object.fromEntries(entities.map((entity) => [entity.id, entity])),
    );
    return {
      id,
      platformName: platform?.shortName ?? '@CM.PermissionCommon',
      execution: platform ? true : null,
      inspection: platform ? true : null,
      modification: platform ? true : null,
      administration: summary.administration,
      principalsAndLicenses: summary.principalsAndLicenses,
      entities,
      __fieldExplanations: {
        ...summary.explanations,
        ...(platform
          ? {
              execution: [{ code: 'platformExecution' }],
              inspection: [{ code: 'platformInspection' }],
              modification: [{ code: 'platformModification' }],
            }
          : {}),
      },
    };
  });
}
const permissionScope = (scope, ...explanations) => ({ scope, explanations });
const userEntity = (rows, context, key) =>
  rows.find((row) => row.id === context).entities.find((entity) => entity.id === key);

// Expand only the displayed context heading for comparison with the independent
// per-context projection. No canonical decisions or production grouping reused.
const sectionContexts = (section) => section.heading.split(' — ')[0].split(', ');
const sectionsForContext = (tooltip, label) =>
  tooltip.sections.filter((section) => sectionContexts(section).includes(label));
const sectionContextCount = (tooltip) =>
  tooltip.sections.reduce((count, section) => count + sectionContexts(section).length, 0);

test('PERM-10 actual metadata selects ownership by default and preserves canonical groups in both views', () => {
  const rows = permissionReport();
  const before = JSON.stringify(rows);
  assert.ok(isPermissionReportRows(rows));
  const main = uiEntryRelatedCollection('sys-users', 'platformPermissions', 'main');
  const account = uiEntryRelatedCollection('sys-users', 'platformPermissions', 'quickView');
  assert.deepEqual(main.multiView, account.multiView);
  assert.deepEqual(main.nestedRows, account.nestedRows);
  for (const collection of [main, account]) {
    const runtime = new UiMultiViewExpandableList();
    const input = { collection, rows, owner: 'saved-user', language: 'EN' };
    const ownership = runtime.update(input);
    assert.ok(ownership);
    assert.equal(ownership.selector.selected, 'ownership');
    assert.deepEqual(
      ownership.list.rows.map((row) => row.id),
      rows.map((row) => row.id),
    );
    const entityRows = (row) =>
      row.entities.flatMap((entity) => [
        entity,
        ...(entity.__permissionPaths ?? []).filter((path) =>
          Object.hasOwn(allManatOSObjectMetadata, path.id),
        ),
      ]);
    const allKeys = ownership.list.rows.flatMap((row) =>
      entityRows(row).map((entity) => entity.id),
    );
    assert.equal(new Set(allKeys).size, allKeys.length);
    assert.deepEqual(
      new Set(allKeys),
      new Set(rows.flatMap((row) => row.entities.map((entity) => entity.id))),
    );
    for (const row of ownership.list.rows) {
      for (const entity of entityRows(row)) {
        const owner = objectSubsystemOwner(entity.id);
        assert.equal(row.id, owner.kind === 'manatos' ? 'common' : owner.platformId);
      }
      assert.equal(row.execution, rows.find((item) => item.id === row.id).execution);
      assert.equal(row.administration, rows.find((item) => item.id === row.id).administration);
    }
    const common = ownership.list.rows[0];
    assert.equal(common.execution, null);
    assert.equal(common.__fieldTooltips.execution.badge.label, 'N/A');
    const nested = uiNestedListProjection(ownership.nestedRows, common, 'EN');
    assert.ok(nested.rows.some((row) => row.id === 'group:internals'));
    assert.ok(!nested.rows.some((row) => row.id === 'group:principalContacts'));
    const principal = nested.rows.find((row) => row.id === 'sys-principals');
    const principalChildren = uiNestedListProjection(
      nested.rowDefinitions.get(principal),
      principal,
      'EN',
    );
    assert.deepEqual(
      principalChildren.rows.map((row) => row.id),
      ownerCollectionPaths.get('sys-principals').map((path) => path.binding.source.key),
    );
    const internals = nested.rows.find((row) => row.id === 'group:internals');
    const children = uiNestedListProjection(nested.rowDefinitions.get(internals), internals, 'EN');
    assert.ok(children.rows.some((row) => row.id === 'sys-configurations'));
    assert.ok(children.rows.some((row) => row.id === 'sys-ext-auth-providers'));
    assert.ok(nested.columns.every((column) => column.sortable === false));
    assert.equal(runtime.page('sort', 'platformName'), ownership);
    const context = runtime.select('context');
    assert.notEqual(context.identity, ownership.identity);
    assert.ok(context.list.columns.every((column) => column.field !== '__relatedView'));
    assert.ok(
      uiNestedListProjection(context.nestedRows, context.list.rows[0], 'EN').rows.some(
        (row) => row.id === 'group:principalContacts',
      ),
    );
    for (const row of context.list.rows) {
      assert.deepEqual(
        row.entities.map((entity) => entity.id),
        rows.find((item) => item.id === row.id).entities.map((entity) => entity.id),
      );
    }
    assert.equal(runtime.update({ ...input, language: 'EL' }).selector.selected, 'context');
    assert.equal(runtime.presentation.identity, context.identity);
    assert.equal(runtime.presentation.list.rows[0].__fieldTooltips.execution.badge.label, 'Δ/Ε');
    assert.equal(
      runtime.update({ ...input, owner: 'another-user' }).selector.selected,
      'ownership',
    );
    runtime.dispose();
  }
  assert.equal(JSON.stringify(rows), before);
});

test('PERM-10 aggregation distinguishes proven equality, mixed authority and withheld scope', () => {
  const overrides = Object.fromEntries(
    [null, ...MANATOS_COMPANY.platforms.filter((p) => p.enabled)].map((p) => [
      p?.id ?? 'common',
      {
        'sys-users': {
          read: permissionScope('scoped', { code: 'selfRead' }, { code: 'recordScopeChecked' }),
          create:
            p?.id === 'panoptes'
              ? permissionScope('scoped', {
                  code: 'panoptesUserCreate',
                  organizationName: 'PHOENIX',
                  allowedValues: ['User'],
                  enumKey: 'SysBOUserRole',
                })
              : permissionScope('none', { code: 'roleCreateDenied' }),
          update: permissionScope('scoped', { code: 'creator' }),
          delete: permissionScope('none', { code: 'none' }),
        },
        'sys-principals': {
          read: permissionScope(
            'full',
            ...(p
              ? [{ code: 'recordScopeChecked' }, { code: 'full' }]
              : [{ code: 'full' }, { code: 'recordScopeChecked' }]),
          ),
          update: permissionScope(
            'scoped',
            { code: 'panoptesPrincipalUpdate', organizationName: 'Same display name' },
            { code: 'scopeDetailsWithheld' },
          ),
        },
      },
    ]),
  );
  const rows = permissionReport(overrides);
  const projected = projectPermissions(rows, true, 'EN');
  const users = userEntity(projected, 'common', 'sys-users');
  assert.equal(users.read, 'scoped');
  assert.equal(users.create, 'varies');
  assert.equal(users.update, 'varies');
  assert.equal(users.delete, 'none');
  assert.equal(users.__fieldTooltips.create.sections.length, 2);
  assert.equal(sectionContextCount(users.__fieldTooltips.create), rows.length);
  assert.equal(users.__fieldTooltips.read.sections.length, 1);
  assert.equal(users.__fieldTooltips.update.sections.length, 1);
  assert.equal(users.__fieldTooltips.delete.sections.length, 1);
  assert.ok(
    users.__fieldTooltips.update.notes.includes(
      resolveMetadataText('@CM.PermissionEquivalenceUnverified', 'EN'),
    ),
  );
  assert.match(uiRichTooltipText(users.__fieldTooltips.create), /PHOENIX/);
  assert.match(uiRichTooltipText(users.__fieldTooltips.create), /Common/);
  const principals = userEntity(projected, 'common', 'sys-principals');
  assert.equal(principals.read, 'full');
  assert.equal(principals.update, 'varies');
  assert.ok(principals.__fieldTooltips.update.notes.length);
  assert.equal(principals.__fieldTooltips.read.sections.length, 1);
  assert.equal(principals.__fieldTooltips.update.sections.length, rows.length);
  const actual = projectPermissions(rows, false, 'EN');
  assert.equal(userEntity(actual, 'common', 'sys-users').create, 'none');
  assert.equal(userEntity(actual, 'panoptes', 'sys-users').create, 'scoped');
  assert.equal(
    userEntity(actual, 'panoptes', 'sys-users').__fieldTooltips.create.sections.length,
    1,
  );
  for (const mode of [true, false]) {
    for (const language of ['EN', 'EL']) {
      for (const row of projectPermissions(rows, mode, language)) {
        for (const entity of row.entities) {
          for (const tooltip of Object.values(entity.__fieldTooltips))
            assert.ok(isUiRichTooltipContent(tooltip));
        }
      }
    }
  }
});

test('PERM-10 missing applicable data stays unavailable rather than becoming denied or disappearing', () => {
  const rows = permissionReport({}, { panoptes: ['sys-users', 'sys-configurations'] });
  const own = projectPermissions(rows, true, 'EN');
  assert.equal(userEntity(own, 'common', 'sys-users').read, 'unavailable');
  assert.equal(own.find((row) => row.id === 'panoptes').administration, 'unavailable');
  const actual = projectPermissions(rows, false, 'EN');
  assert.equal(userEntity(actual, 'panoptes', 'sys-users').create, 'unavailable');
  const accountOnly = projectPermissions([rows[0]], true, 'EN');
  assert.equal(accountOnly.length, 1);
  assert.ok(
    accountOnly[0].entities.every((entity) => objectSubsystemOwner(entity.id).kind === 'manatos'),
  );
  assert.deepEqual(projectPermissions([], true, 'EN'), []);
  assert.throws(() => projectPermissions([rows[0], rows[0]], false, 'EN'), /Invalid canonical/);
});

test('PERM-10 owner-mediated paths use actual read/edit/initial decisions separately from direct CRUD', () => {
  const rows = permissionReport({
    common: {
      'sys-email-addresses': { create: permissionScope('none', { code: 'roleCreateDenied' }) },
    },
  });
  const contexts = projectPermissions(rows, false, 'EN');
  const common = userEntity(contexts, 'common', 'sys-principals');
  assert.equal(common.__permissionPaths.length, ownerCollectionPaths.get('sys-principals').length);
  const path = common.__permissionPaths[0];
  assert.match(path.entityName, /Via master/);
  assert.equal(path.create, 'scoped');
  assert.equal(path.update, 'scoped');
  assert.equal(path.delete, 'scoped');
  assert.equal(path.__fieldTooltips.create.sections[0].badge.label, 'Scoped');
  assert.equal(path.__fieldTooltips.create.sections[1].badge.label, 'None');
  assert.match(path.__fieldTooltips.create.sections[1].heading, /Initial master creation/);
  assert.equal(userEntity(contexts, 'common', 'sys-email-addresses').create, 'none');
  assert.equal(
    userEntity(contexts, 'panoptes', 'sys-principals').__permissionPaths[0].create,
    'none',
  );
  const owned = userEntity(projectPermissions(rows, true, 'EN'), 'common', 'sys-principals')
    .__permissionPaths[0];
  assert.equal(owned.create, 'varies');
  assert.equal(owned.__fieldTooltips.create.sections.length, 4);
  assert.equal(sectionContextCount(owned.__fieldTooltips.create), rows.length * 3);
});

test('ownership folds junctions once and preserves every canonical decision and phase in both languages', () => {
  const master = 'sys-principals';
  const paths = ownerCollectionPaths.get(master);
  const rows = permissionReport({
    common: {
      'sys-principal-email-addresses': {
        create: permissionScope('none', { code: 'roleCreateDenied' }),
        update: permissionScope('scoped', { code: 'creator' }),
      },
    },
  });
  const before = structuredClone(rows);
  const facts = ({ badge, bullets, notes, paragraphs }) => ({ badge, bullets, notes, paragraphs });
  for (const language of ['EN', 'EL']) {
    const owned = projectPermissions(rows, true, language);
    const context = projectPermissions(rows, false, language);
    const combined = userEntity(owned, 'common', master).__permissionPaths;
    assert.equal(combined.length, 3);
    for (const path of paths) {
      const junction = path.binding.source.key;
      const row = combined.find((item) => item.id === junction);
      assert.equal(row.entityName, path.label);
      assert.equal(userEntity(owned, 'common', junction), undefined);
      assert.ok(userEntity(owned, 'common', path.binding.target.key));
      for (const action of permissionOperations) {
        const tooltip = row.__fieldTooltips[action];
        for (const ctx of context) {
          const inherited = userEntity(context, ctx.id, master).__permissionPaths.find(
            (item) => item.id === `path:${master}:${path.collectionKey}`,
          );
          const expected = [
            ...inherited.__fieldTooltips[action].sections,
            ...userEntity(context, ctx.id, junction).__fieldTooltips[action].sections,
          ];
          const actual = sectionsForContext(
            tooltip,
            resolveMetadataText(ctx.platformName, language),
          );
          const paths = [
            'PermissionViaMaster',
            ...(action === 'create' ? ['PermissionInitial'] : []),
            'PermissionDirectJunction',
          ];
          assert.equal(actual.length, paths.length);
          for (const [index, path] of paths.entries()) {
            const matches = actual.filter((section) =>
              section.heading.includes(resolveMetadataText(`@CM.${path}`, language)),
            );
            assert.equal(matches.length, 1);
            assert.deepEqual(facts(matches[0]), facts(expected[index]));
          }
        }
        assert.equal(sectionContextCount(tooltip), rows.length * (action === 'create' ? 3 : 2));
        assert.ok(tooltip.sections.length < sectionContextCount(tooltip));
        assert.ok(isUiRichTooltipContent(tooltip));
        if (action === 'create')
          assert.ok(
            tooltip.notes.includes(
              resolveMetadataText('@CM.PermissionCombinedCreateSummary', language),
            ),
          );
      }
      assert.equal(row.update, 'varies');
    }
  }
  assert.deepEqual(rows, before);
});

test('ownership preserves unavailable junction paths and separates initial creation from existing edits', () => {
  const master = 'sys-principals';
  const path = ownerCollectionPaths.get(master)[0];
  const junction = path.binding.source.key;
  for (const missingKey of [master, junction, path.binding.target.key]) {
    const rows = permissionReport({}, { panoptes: [missingKey] });
    const owned = userEntity(projectPermissions(rows, true, 'EN'), 'common', master);
    const combined = owned.__permissionPaths.find((item) => item.id === junction);
    for (const action of permissionOperations) assert.equal(combined[action], 'unavailable');
    const tooltip = combined.__fieldTooltips.create;
    assert.equal(sectionContextCount(tooltip), rows.length * 3);
    const unavailable = resolveMetadataText('@CM.PermissionExplanation.unavailable', 'EN');
    const missing = tooltip.sections.filter((section) => section.bullets?.includes(unavailable));
    assert.ok(missing.length);
    assert.ok(missing.every((section) => sectionContexts(section).length === 1));
  }
  const rows = permissionReport();
  for (const context of rows) {
    const entity = context.entities.find((item) => item.id === junction);
    const membership = context.entities
      .find((item) => item.id === master)
      .__ownerCollectionPermissions.find((item) => item.collectionKey === path.collectionKey);
    entity.create = 'none';
    entity.__fieldExplanations.create = [{ code: 'roleCreateDenied' }];
    membership.edit = permissionScope('none', { code: 'ownerCollectionSupportingDenied' });
    membership.initial = permissionScope('full', { code: 'ownerCollectionInitial' });
  }
  assert.ok(isPermissionReportRows(rows));
  const combined = userEntity(
    projectPermissions(rows, true, 'EN'),
    'common',
    master,
  ).__permissionPaths.find((item) => item.id === junction);
  assert.equal(combined.create, 'none');
  const sections = combined.__fieldTooltips.create.sections;
  assert.equal(sections.length, 3);
  assert.equal(sectionContextCount(combined.__fieldTooltips.create), rows.length * 3);
  const initial = sections.filter((section) => section.badge.label === 'Full');
  assert.equal(initial.length, 1);
  assert.equal(sectionContexts(initial[0]).length, rows.length);
  assert.ok(
    sections
      .filter((section) => section.badge.label === 'Full')
      .every((section) => section.heading.includes('Initial master creation')),
  );
});

test('PERM-10 explicit alternative semantics and localized italic notes use one shared formatter', () => {
  const facts = [
    { code: 'selfRead', alternativePath: [0] },
    { code: 'creator', alternativePath: [1] },
    { code: 'collectionReadDenied' },
    { code: 'recordScopeChecked' },
  ];
  for (const language of ['EN', 'EL']) {
    const section = permissionExplanationPresentation(facts, language);
    assert.equal(section.bullets.length, 2);
    assert.ok(section.bullets[0].startsWith(resolveMetadataText('@CM.PermissionAnyOf', language)));
    assert.ok(
      section.bullets[0].includes(
        resolveMetadataText('@CM.PermissionExplanation.selfRead', language),
      ),
    );
    assert.ok(
      section.bullets[0].includes(
        resolveMetadataText('@CM.PermissionExplanation.creator', language),
      ),
    );
    assert.equal(
      section.bullets[1],
      resolveMetadataText('@CM.PermissionExplanation.collectionReadDenied', language),
    );
    assert.deepEqual(section.notes, [
      resolveMetadataText('@CM.PermissionExplanation.recordScopeChecked', language),
    ]);
  }
  const organization = 'Literal <img src=x onerror=alert(1)> & "quoted"';
  const rows = permissionReport({
    panoptes: {
      'sys-users': {
        create: permissionScope('scoped', {
          code: 'panoptesUserCreate',
          organizationName: organization,
        }),
      },
    },
  });
  const tooltip = userEntity(projectPermissions(rows, true, 'EN'), 'common', 'sys-users')
    .__fieldTooltips.create;
  assert.ok(uiRichTooltipText(tooltip).includes(organization));
  assert.ok(isUiRichTooltipContent(tooltip));
  const column = { field: 'create', caption: 'Create' };
  const row = userEntity(projectPermissions(rows, true, 'EN'), 'common', 'sys-users');
  assert.equal(uiRelatedCellRichTooltip(column, row).content, row.__fieldTooltips.create);
  assert.equal(
    decorateUiRelatedCell(
      column,
      createUiFieldBehavior('user-entity-permissions', 'create').formatHtml(row.create, 'EN'),
      row,
      'EN',
    ).includes('<img'),
    false,
  );
});

test('P1 groups only equal public descriptions, retaining scopes, parameters and alternatives', () => {
  const alternatives = (order) => [
    { code: 'selfRead', alternativePath: [order] },
    { code: 'creator', alternativePath: [1 - order] },
  ];
  const rows = permissionReport({
    common: {
      'sys-users': {
        read: permissionScope('scoped', ...alternatives(0)),
        create: permissionScope('scoped', {
          code: 'panoptesUserCreate',
          organizationName: 'PENTAGON',
          allowedValues: ['User'],
        }),
        update: permissionScope('full', { code: 'full' }, { code: 'fieldEditabilityChecked' }),
        delete: permissionScope('scoped', { code: 'creator' }),
      },
    },
    protocrm: {
      'sys-users': {
        read: permissionScope('scoped', ...alternatives(1)),
        create: permissionScope('scoped', {
          code: 'panoptesUserCreate',
          organizationName: ' PENTAGON ',
          allowedValues: ['User'],
        }),
        update: permissionScope('full', { code: 'full' }),
        delete: permissionScope('scoped', { code: 'creator' }),
      },
    },
    panoptes: {
      'sys-users': {
        read: permissionScope('scoped', ...alternatives(0).reverse()),
        create: permissionScope('scoped', {
          code: 'panoptesUserCreate',
          organizationName: 'PENTAGON',
          allowedValues: ['User'],
        }),
        update: permissionScope('scoped', { code: 'creator' }, { code: 'fieldEditabilityChecked' }),
        delete: permissionScope('scoped', { code: 'creator' }),
      },
    },
  });
  assert.ok(isPermissionReportRows(rows));
  const before = structuredClone(rows);
  for (const language of ['EN', 'EL']) {
    const labels = rows.map((row) => resolveMetadataText(row.platformName, language));
    const user = userEntity(projectPermissions(rows, true, language), 'common', 'sys-users');
    const tooltips = user.__fieldTooltips;
    assert.equal(user.read, 'varies');
    assert.equal(user.create, 'varies');
    assert.equal(user.update, 'varies');
    assert.equal(user.delete, 'varies');
    for (const action of ['read', 'create']) {
      assert.deepEqual(tooltips[action].sections.map(sectionContexts), [
        [labels[0], labels[2]],
        [labels[1]],
      ]);
    }
    assert.deepEqual(tooltips.create.sections[0].bullets, tooltips.create.sections[1].bullets);
    assert.deepEqual(
      tooltips.update.sections.map(sectionContexts),
      labels.map((label) => [label]),
    );
    assert.deepEqual(tooltips.delete.sections.map(sectionContexts), [labels]);
    for (const action of ['read', 'create', 'delete'])
      assert.ok(
        tooltips[action].notes.includes(
          resolveMetadataText('@CM.PermissionEquivalenceUnverified', language),
        ),
      );
    for (const action of permissionOperations) {
      assert.equal(sectionContextCount(tooltips[action]), labels.length);
      assert.ok(isUiRichTooltipContent(tooltips[action]));
    }
  }
  assert.deepEqual(rows, before);
});

test('P1 keeps identical facts distinct across authorization paths and differing scopes', () => {
  const master = 'sys-principals';
  const path = ownerCollectionPaths.get(master)[0];
  const junction = path.binding.source.key;
  const rows = permissionReport();
  for (const context of rows) {
    const membership = context.entities
      .find((item) => item.id === master)
      .__ownerCollectionPermissions.find((item) => item.collectionKey === path.collectionKey);
    membership.edit = permissionScope(context.id === 'panoptes' ? 'scoped' : 'full', {
      code: 'full',
    });
    membership.initial = permissionScope('full', { code: 'full' });
  }
  assert.ok(isPermissionReportRows(rows));
  for (const language of ['EN', 'EL']) {
    const labels = rows.map((row) => resolveMetadataText(row.platformName, language));
    const row = userEntity(
      projectPermissions(rows, true, language),
      'common',
      master,
    ).__permissionPaths.find((item) => item.id === junction);
    const tooltip = row.__fieldTooltips.create;
    assert.equal(row.create, 'varies');
    assert.equal(tooltip.sections.length, 4);
    assert.equal(sectionContextCount(tooltip), labels.length * 3);
    const membership = tooltip.sections.filter((section) =>
      section.heading.includes(resolveMetadataText('@CM.PermissionViaMaster', language)),
    );
    assert.deepEqual(membership.map(sectionContexts), [labels.slice(0, 2), labels.slice(2)]);
    assert.notDeepEqual(membership[0].badge, membership[1].badge);
    assert.deepEqual(membership[0].bullets, membership[1].bullets);
    for (const path of ['PermissionInitial', 'PermissionDirectJunction']) {
      const matches = tooltip.sections.filter((section) =>
        section.heading.includes(resolveMetadataText(`@CM.${path}`, language)),
      );
      assert.equal(matches.length, 1);
      assert.deepEqual(sectionContexts(matches[0]), labels);
      assert.deepEqual(matches[0].bullets, membership[0].bullets);
    }
  }
});

test('P1 consolidates Admin self-deletion restrictions without changing the Scoped badge', () => {
  const rows = permissionReport(
    Object.fromEntries(
      [null, ...MANATOS_COMPANY.platforms.filter((platform) => platform.enabled)].map(
        (platform) => [
          platform?.id ?? 'common',
          {
            'sys-users': {
              delete: permissionScope(
                'scoped',
                { code: 'allExceptSelf' },
                { code: 'recordScopeChecked' },
                { code: 'dataIntegrityChecked' },
              ),
            },
          },
        ],
      ),
    ),
  );
  for (const language of ['EN', 'EL']) {
    const user = userEntity(projectPermissions(rows, true, language), 'common', 'sys-users');
    const tooltip = user.__fieldTooltips.delete;
    assert.equal(user.delete, 'scoped');
    assert.equal(tooltip.sections.length, 1);
    assert.deepEqual(
      sectionContexts(tooltip.sections[0]),
      rows.map((row) => resolveMetadataText(row.platformName, language)),
    );
    assert.deepEqual(tooltip.sections[0].badge, tooltip.badge);
    assert.equal(tooltip.notes, undefined);
    assert.deepEqual(tooltip.sections[0].notes, [
      resolveMetadataText('@CM.PermissionExplanation.recordScopeChecked', language),
      resolveMetadataText('@CM.PermissionExplanation.dataIntegrityChecked', language),
    ]);
  }
});
