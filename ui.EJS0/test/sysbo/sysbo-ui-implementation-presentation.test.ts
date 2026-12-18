import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const testDirectory = dirname(fileURLToPath(import.meta.url));
const source = (relativePath: string) =>
  readFile(resolve(testDirectory, '..', '..', relativePath), 'utf8');

describe('#16 metadata-driven SysBO UI closure', () => {
  it('uses metadata-driven list/record routes exclusively and removes the temporary engine selector', async () => {
    const routes = await source('src/routes/sysbo/index.ts');
    const shell = await source('views/layout/shell.ejs');
    const definitions = await source('src/sysbo/definitions.ts');
    const types = await source('src/sysbo/types.ts');
    const configuration = await source('../api/src/services/sysbo/configuration-service.ts');

    expect(routes).toContain('renderMetadataDrivenList');
    expect(routes).toContain('renderMetadataDrivenRecord');
    expect(routes).not.toContain("router.post('/:key/ui-implementation'");
    expect(routes).not.toContain('CURRENT_SYSBO_UI');
    expect(routes).not.toContain('METADATA_SYSBO_UI');
    expect(routes).not.toContain('persistSysBOUiImplementation');
    expect(shell).not.toContain('sysbo-ui-implementation-selector');
    expect(definitions).not.toContain('listViewModel');
    expect(definitions).not.toContain('editViewModel');
    expect(types).not.toContain('CurrentEJSSysBOUIMetadata');

    // Retired settings may remain named only in the hidden ignore set for persisted stale rows.
    expect(configuration).toContain("'UI_SYSBO_EXT_AUTH_PROVIDERS_VIEW_MODE'");
    expect(configuration).not.toMatch(/name:\s*'UI_SYSBO_EXT_AUTH_PROVIDERS_VIEW_MODE'/);
  });

  it('loads canonical BO and UI metadata for every generic list/record page', async () => {
    const dataAccess = await source('src/routes/sysbo/shared/data-access.ts');
    const listRenderer = await source('src/routes/sysbo/list/renderer.ts');
    const recordRenderer = await source('src/routes/sysbo/entry/renderer.ts');
    const list = await source('views/components/runtime/entity-list.ejs');
    const edit = await source('views/components/runtime/entity-entry.ejs');
    const tabContent = await source('views/components/sysbo/entry/shell/entry-tab-content.ejs');
    const related = await source('views/components/sysbo/entry/content/related-collections.ejs');

    expect(listRenderer).toContain('canonicalSysBOMetadata');
    expect(listRenderer).toContain('canonicalSysBOUIMetadata');
    expect(recordRenderer).toContain('canonicalSysBOMetadata');
    expect(recordRenderer).toContain('canonicalSysBOUIMetadata');
    expect(dataAccess).toContain('/$metadata');
    expect(dataAccess).toContain('/$metadata-ui');
    expect(list).toContain('listMetadata.visibleFields');
    expect(list).toContain('listMetadata.filterFields');
    expect(list).toContain('clientAddAction');
    expect(list).toContain('manatosListActionMetadata');
    expect(listRenderer).toContain('listMetadata,');
    expect(listRenderer).not.toContain('evaluateUIExpression');
    expect(edit).toContain('projectedPresentation');
    expect(edit).toContain('projectedTabs');
    expect(edit).toContain('metadataUI.record.fieldOverrides');
    expect(edit).toContain("include('../sysbo/entry/fields/entity-field', {");
    expect(tabContent).toContain('tab.content');
    expect(tabContent).toContain('metadataComponentPartialFor');
    expect(related).toContain("collection.layout === 'table-list'");
    expect(edit).not.toContain("definition.key === 'sys-ext-auth-providers'");
  });

  it('keeps External Authentication Providers entirely declarative after #16 closure', async () => {
    const metadata = await source(
      '../shared/src/metadata/ui/manatos/auth/ui-ext-auth-providers.ts',
    );
    const registry = await source('src/presentation/metadata/component-registry.ts');

    expect(metadata).toContain("key: 'sys-ext-auth-providers'");
    expect(metadata).toContain("key: 'contextual-help'");
    expect(metadata).toMatch(
      /component:\s*\{\s*key:\s*'provider-credentials',\s*readOnly:\s*false,/,
    );
    expect(metadata).toContain('disableWhenAllEnumValuesExistForField');
    expect(metadata).toContain('One configuration record per provider.');
    expect(registry).toContain("'contextual-help': '../../../presentation/contextual-help'");
    expect(registry).toContain("'provider-credentials': '../content/provider-credentials'");
  });

  it('keeps framework-neutral UI metadata as the only presentation contract', async () => {
    const contracts = await source('../shared/src/metadata/ui/types.ts');
    const applicationMetadata = await source(
      '../shared/src/metadata/ui/platforms/protocrm/applications/ui-applications.ts',
    );
    const licenseMetadata = await source(
      '../shared/src/metadata/ui/manatos/licensing/ui-licenses.ts',
    );

    expect(contracts).toContain('interface SysBOUIMetadata');
    expect(contracts).toContain('interface SysBOUIComponentMetadata');
    expect(contracts).toContain('bindings?:');
    expect(contracts).toContain('relatedCollections');
    expect(contracts).toContain('entryActions');
    expect(applicationMetadata).toContain("href: '/bo/sys-applications/{id}/play'");
    expect(licenseMetadata).toContain("{ kind: 'field', field: 'validityDuration', span: 6 }");
    expect(licenseMetadata).toContain("{ kind: 'break' }");
    expect(licenseMetadata).not.toContain("key: 'date-duration-range'");
  });

  it('uses global runtime paging configuration while metadata selects query fields', async () => {
    const listQuery = await source('src/routes/sysbo/list/query.ts');
    const list = await source('views/components/runtime/entity-list.ejs');
    const tableHeader = await source('views/components/sysbo/list/list-table-header.ejs');

    expect(listQuery).toContain('uiBootstrapState().ui');
    expect(list).toContain('listMetadata.filterFields');
    expect(list).toContain("include('../sysbo/list/list-table-header'");
    expect(tableHeader).toContain('listMetadata.sortableFields');
  });

  it('renders browse-list filter collapse attributes as real Bootstrap attributes while selectors keep local behavior', async () => {
    const toolbar = await source('views/components/sysbo/list/list-toolbar.ejs');

    expect(toolbar).toContain('data-selector-filters-toggle');
    expect(toolbar).toContain('data-bs-toggle="collapse"');
    expect(toolbar).toContain('data-bs-target="#<%= filterCollapseId %>"');
    expect(toolbar).not.toContain(
      '`data-bs-toggle="collapse" data-bs-target="#${filterCollapseId}"`',
    );
    expect(toolbar).toContain('data-surface-tools-anchor');
    expect(toolbar).toContain('data-surface-tools-kind="list"');
    expect(toolbar).not.toContain('ui-view-tools-menu');
    expect(toolbar).not.toContain('ui-view-tools-submenu');
    expect(toolbar).not.toContain('ui-view-tools-view-menu');
  });
});
