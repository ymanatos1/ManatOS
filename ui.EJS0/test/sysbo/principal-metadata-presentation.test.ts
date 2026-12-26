import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { sourceWithoutWhitespace } from '../support/source-contract.js';

const testDirectory = dirname(fileURLToPath(import.meta.url));

const uiSource = (relativePath: string) =>
  readFile(resolve(testDirectory, '..', '..', relativePath), 'utf8');
const apiSource = (relativePath: string) =>
  readFile(resolve(testDirectory, '..', '..', '..', 'api', relativePath), 'utf8');
const sharedSource = (relativePath: string) =>
  readFile(resolve(testDirectory, '..', '..', '..', 'shared', relativePath), 'utf8');

describe('metadata-driven Principal presentation', () => {
  it('uses canonical enum-item icons/traits and evaluator-driven Parent principal editability', async () => {
    const canonical = await sharedSource('src/metadata/bo/manatos/principals/bo-principals.ts');
    const principalSubsystem = await sharedSource('src/metadata/subsystems/manatos/principals.ts');
    const uiMetadata = await sharedSource('src/metadata/ui/manatos/principals/ui-principals.ts');
    const entry = await uiSource('views/components/sysbo/entry/fields/enum-select.ejs');
    const runtime = await uiSource('public/js/sysbo/entry/form-runtime.js');
    const expressionRuntime = await uiSource('public/js/sysbo/entry/expression-runtime.js');
    const ctxRuntime = await uiSource('public/js/runtime/context-runtime.js');
    const entryInitialization = await uiSource('src/routes/sysbo/entry/initialization.ts');
    const definitions = await uiSource('src/sysbo/definitions.ts');

    expect(definitions).toContain("icon: 'bi-diagram-3-fill'");
    expect(canonical).toContain("enum: 'SysBOPrincipalType'");
    expect(canonical).not.toContain('enumItems:');
    expect(principalSubsystem).toContain('isContainer: false');
    expect(principalSubsystem).toContain('canHaveParent: true');
    expect(principalSubsystem).toContain("canBeOrganizationRoot: { expression: 'isContainer' }");
    expect(principalSubsystem).toContain(
      "canStandAloneOrganization: { expression: '!isContainer' }",
    );
    const boMetadata = await sharedSource('src/metadata/bo/manatos/principals/bo-principals.ts');
    expect(boMetadata).toContain("createDefaultValue: 'Person'");
    expect(uiMetadata).toContain("visible: { expression: 'principalType != null' }");
    expect(uiMetadata).toContain("principalType != null && principalType !== 'Person'");
    expect(uiMetadata).toContain('principalType.option.canHaveParent === true');
    expect(uiMetadata).toContain('readOnlyValue: null');
    expect(canonical).toContain(
      "filterEnumItemTrait: { field: 'principalType', trait: 'isContainer' }",
    );
    expect(canonical).toContain('excludeCurrent: true');
    expect(canonical).toContain("principalType: { allowedEnumItemTrait: 'isContainer' }");
    expect(canonical).toContain('rootId: {');
    expect(canonical).toContain('persisted: true');
    expect(canonical).toContain(
      "parentId == null ? null : TraverseEntity(parentId, 'sys-principals', 'parentId', 'id')",
    );
    expect(entry).toContain('data-enum-items');
    expect(entry).toContain('data-enum-selected-icon');
    expect(entry).toContain('data-enum-item');
    const fieldRuntime = await uiSource('public/js/sysbo/entry/field-runtime.js');
    expect(ctxRuntime).toContain('Array.isArray(field.options)');
    expect(ctxRuntime).toContain('field.options.find(');
    expect(runtime).not.toContain('window.ManatOS?.fieldComponents?.getFieldOption?.(control)');
    expect(runtime).not.toContain('selectedEnumItem');
    expect(runtime).not.toContain('dataset.enumItems');
    expect(fieldRuntime).not.toContain('const getFieldOption = (control) =>');
    expect(fieldRuntime).not.toContain('const getFieldOptions = (control) =>');
    expect(fieldRuntime).not.toContain('const raw = option.dataset?.enumItem;');
    expect(fieldRuntime).toContain('selectedOption?.dataset.enumItem');
    expect(expressionRuntime).not.toContain('resolveLocalFieldVariable');
    expect(expressionRuntime).toContain('Normal entry expressions resolve against the real CTX');
    expect(expressionRuntime).toContain("firstMember === 'value'");
    expect(ctxRuntime).toContain('const updateField =');
    expect(ctxRuntime).toContain('entry');
    expect(entryInitialization).toContain('Object.entries(runtimeValues).filter');
    expect(runtime).toContain('expressionDependencyPaths');
    expect(expressionRuntime).toContain('runtime.resolveVariableWithPath(node');
    expect(ctxRuntime).toContain('const resolveVariableWithPath =');
    expect(ctxRuntime).toContain('relatedPaths');
  });

  it('uses the reusable scalar picture contract for an independent Principal photo', async () => {
    const canonical = await sharedSource('src/metadata/bo/manatos/principals/bo-principals.ts');
    const uiMetadata = await sharedSource('src/metadata/ui/manatos/principals/ui-principals.ts');

    expect(canonical).toMatch(
      /photo:\s*\{[\s\S]*?type: 'picture',[\s\S]*?applicationManaged: true/,
    );
    expect(uiMetadata).toContain("cropModes: ['proportional', 'free']");
    expect(uiMetadata).toContain("{ kind: 'field', field: 'photo', span: 4 }");
    expect(uiMetadata).not.toContain('syncPrincipalPhoto');
    expect(uiMetadata).not.toContain('syncUserPhoto');
  });

  it('places Name before Parent and Root principal while preserving Name as the generic clickable primary field', async () => {
    const uiMetadata = await sharedSource('src/metadata/ui/manatos/principals/ui-principals.ts');
    const list = await uiSource('views/components/runtime/entity-list.ejs');
    const rowCells = await uiSource('views/components/sysbo/list/list-row-cells.ejs');

    expect(uiMetadata).toContain(
      "visibleFields: ['name', 'parentId', 'rootId', 'principalType', 'enabled']",
    );
    //expect(uiMetadata).toContain("filterFields: ['name', 'principalType', 'parentId', 'rootId']");
    expect(list).toContain("include('../sysbo/list/list-row-cells'");
    expect(rowCells).toContain('key === metadata.primaryField');
    expect(rowCells).toContain("field.type === 'reference'");
    expect(rowCells).toContain('rowReferenceName(reference, item[key])');
    const referenceSelect = await uiSource(
      'views/components/sysbo/entry/fields/reference-select.ejs',
    );
    const dataAccess = await uiSource('src/routes/sysbo/shared/data-access.ts');
    expect(dataAccess).toContain('__entryIcons: representation.icons');
    const pageRenderer = await uiSource('src/presentation/page/render-page.ts');
    expect(pageRenderer).toContain('const projectedReferenceRepresentation =');
    expect(pageRenderer).toContain('typeof row.__entryName');
    expect(rowCells).not.toContain('entry?.__entryIcons');
    expect(referenceSelect).toContain('projectedReferenceRepresentation(reference');
    expect(referenceSelect).toContain('metadata-entry-icon-<%= iconIndex %>');
  });

  it('lays out Contact as a metadata grid so reusable contact collections can share rows', async () => {
    const uiMetadata = await sharedSource('src/metadata/ui/manatos/principals/ui-principals.ts');
    const renderer = await uiSource('views/components/runtime/entity-entry.ejs');
    const tabContent = await uiSource('views/components/sysbo/entry/shell/entry-tab-content.ejs');

    expect(uiMetadata).toContain("tab('contact', 'Contact', 20, {");
    expect(uiMetadata).toContain("layout: 'form'");
    expect(uiMetadata).toMatch(
      /sourceKey: 'emailAddresses'[\s\S]*?span: 6|span: 6[\s\S]*?sourceKey: 'emailAddresses'/,
    );
    expect(uiMetadata).toMatch(
      /sourceKey: 'telephoneNumbers'[\s\S]*?span: 6|span: 6[\s\S]*?sourceKey: 'telephoneNumbers'/,
    );
    expect(uiMetadata).toContain("itemEntityKey: 'sys-telephone-numbers'");
    expect(uiMetadata).toContain("relationshipEntityKey: 'sys-principal-telephone-numbers'");
    expect(uiMetadata).toContain("identityFields: ['countryCode', 'number']");
    expect(uiMetadata).toContain("key: 'collection-editor'");
    expect(tabContent).toContain('class="col-md-<%= resolveContentSpan(12) %>"');
    const metadataComponentHost = await uiSource(
      'views/components/sysbo/entry/shell/metadata-component.ejs',
    );
    expect(tabContent).toContain("include('./metadata-component'");
    expect(metadataComponentHost).toContain(
      'data-metadata-content-component="<%= resolvedComponentKey %>"',
    );
    expect(renderer).not.toContain("definition.key === 'sys-principals'");
  });

  it('declares the reusable CTX-driven Organization visualization without Principal-specific component code', async () => {
    const uiMetadata = await sharedSource('src/metadata/ui/manatos/principals/ui-principals.ts');
    const component = await uiSource('public/js/sysbo/hierarchy/hierarchy-tree.js');
    const recordRenderer = await uiSource('src/routes/sysbo/entry/renderer.ts');
    const hierarchyData = await uiSource('src/routes/sysbo/hierarchy/data.ts');
    const renderer = await uiSource('views/components/runtime/entity-entry.ejs');
    const tabContent = await uiSource('views/components/sysbo/entry/shell/entry-tab-content.ejs');

    //expect(uiMetadata).toContain("tab('organization', 'Organization'");
    expect(uiMetadata).toMatch(/tab\(\s*'organization'\s*,/);
    expect(uiMetadata).toContain("key: 'hierarchy-tree'");
    expect(uiMetadata).toContain("dataSource: 'resources.organization.entries'");
    expect(uiMetadata).toContain("currentSource: 'entry.current'");
    expect(uiMetadata).toContain("rootField: 'rootId'");
    expect(uiMetadata).toContain("viewModes: 'tree,chart'");
    expect(uiMetadata).toContain("defaultView: 'chart'");
    expect(uiMetadata).toMatch(/tab\('licenses',\s*'[^']+',\s*800,\s*\{/);
    expect(uiMetadata).toContain("licenses: relatedLicensesCollection('principalId')");
    expect(component).toContain('options.parentField');
    expect(component).toContain('options.rootField');
    expect(component).toContain("['entry', 'list', 'resources'].includes(semanticRoot)");
    expect(component).toContain('`data.${source}`');
    expect(component).toContain('projectedRows');
    expect(component).toContain('data-hierarchy-view-mode');
    expect(component).toContain('justify-content-start');
    const uiCss = await uiSource('public/css/ui.css');
    expect(uiCss).toContain('.metadata-hierarchy-toolbar .btn');
    expect(uiCss).toContain('min-width: 2.5rem');
    expect(sourceWithoutWhitespace(uiCss)).toContain(
      sourceWithoutWhitespace(
        '.metadata-hierarchy-children > .metadata-hierarchy-node:first-child::before',
      ),
    );
    expect(sourceWithoutWhitespace(uiCss)).toContain(
      sourceWithoutWhitespace(
        '.metadata-hierarchy-children > .metadata-hierarchy-node:last-child::before',
      ),
    );
    expect(uiCss).not.toContain(
      '.metadata-hierarchy-view-chart .metadata-hierarchy-children::before',
    );
    expect(component).toContain("aria-label=\"${mode === 'chart' ? 'Chart' : 'Tree'}\"");
    expect(component).not.toContain('<span class="ms-1">');
    expect(component).toContain('resolveSourcePath');
    expect(component).toContain('component.dataset.ctxScopePath');
    expect(recordRenderer).toContain('resources: surfaceResources');
    expect(recordRenderer).toContain('loadMetadataHierarchySnapshot');
    expect(hierarchyData).toContain('Load the complete connected hierarchy');
    expect(hierarchyData).not.toContain('sys-principals');
    expect(component).not.toContain('sys-principals');
    expect(component).not.toContain("'parentId'");
    expect(component).not.toContain("'rootId'");
    const metadataComponentHost = await uiSource(
      'views/components/sysbo/entry/shell/metadata-component.ejs',
    );
    expect(tabContent).toContain("include('./metadata-component'");
    expect(metadataComponentHost).toContain(
      'data-metadata-content-component="<%= resolvedComponentKey %>"',
    );
    expect(renderer).not.toContain("componentKey === 'hierarchy-tree'");
  });

  it('keeps Principals on the single metadata-driven SysBO engine after #16 cleanup', async () => {
    const definitions = await uiSource('src/sysbo/definitions.ts');
    const routes = await uiSource('src/routes/sysbo/index.ts');
    const configuration = await apiSource('src/services/sysbo/configuration-service.ts');

    expect(definitions).toContain('boMetadata: sysBOPrincipalsMetadata');
    expect(definitions).not.toContain('DISPOSABLE LEGACY PRINCIPAL EJS');
    expect(routes).not.toContain('sysBOUiImplementation');
    expect(routes).not.toContain('UI_SYSBO_PRINCIPALS_VIEW_MODE');
    // Retired configuration names remain in the ignore set so stale persisted
    // rows cannot reactivate any removed UI-selection behavior.
    expect(configuration).toContain("'UI_SYSBO_PRINCIPALS_VIEW_MODE'");
  });

  it('declares Principal Organization as the first consumer of the generic hierarchy workspace', async () => {
    const uiMetadata = await sharedSource('src/metadata/ui/manatos/principals/ui-principals.ts');
    const routes = await uiSource('src/routes/sysbo/index.ts');
    const hierarchyRenderer = await uiSource('src/routes/sysbo/hierarchy/renderer.ts');
    const uiHostRuntime = await uiSource('public/js/runtime/ui-host-runtime.js');
    const workspace = await uiSource('views/components/sysbo/hierarchy/hierarchy-workspace.ejs');
    const hierarchyRuntime = await uiSource('public/js/sysbo/hierarchy/hierarchy-tree.js');
    const hierarchyModel = await uiSource('src/presentation/metadata/hierarchy-workspace.ts');

    expect(uiMetadata).toContain(
      "label: '@EN.manatos.principals.principals.label.AddOrganization'",
    );
    expect(uiMetadata).toMatch(/addOrganization:[\s\S]*?emphasis: 'solid'/);
    expect(uiMetadata).toMatch(
      /organization:[\s\S]*?label: '@EN\.manatos\.contacts\.addresses\.label\.Organization'[\s\S]*?emphasis: 'outline'/,
    );
    expect(uiMetadata).toContain("href: '/bo/sys-principals/hierarchy/new'");
    expect(uiMetadata).toContain("href: '/bo/sys-principals/{id}/hierarchy'");
    expect(uiMetadata).toContain("workspaceKey: 'organization'");
    expect(uiMetadata).toContain("workspaceLabel: 'Organization'");
    expect(uiMetadata).toContain("containerTrait: 'isContainer'");
    expect(uiMetadata).toContain("canHaveParentTrait: 'canHaveParent'");
    expect(uiMetadata).toContain("rootEligibleTrait: 'canBeOrganizationRoot'");
    expect(uiMetadata).toContain("standAloneEligibleTrait: 'canStandAloneOrganization'");

    expect(routes).toContain("router.get('/:key/hierarchy/new'");
    expect(routes).toContain("router.get('/:key/:id/hierarchy'");
    expect(routes).toContain('renderMetadataDrivenHierarchyWorkspace');
    expect(routes).toContain("from './hierarchy/renderer.js'");
    expect(hierarchyRenderer).toContain("purpose: 'manage-entity-hierarchy'");
    expect(hierarchyRenderer).toContain('originalEntries: hierarchyRuntime.entriesOriginal');
    expect(uiHostRuntime).toContain("case 'manage-entity-hierarchy'");
    expect(uiHostRuntime).toContain("kind: 'hierarchy'");
    expect(hierarchyRenderer).toContain('loadMetadataHierarchySnapshot');
    expect(hierarchyRenderer).toContain('focusedMemberId: focusedId');
    expect(hierarchyRenderer).not.toContain('pageCollectionRuntimeContext');
    expect(hierarchyRenderer).not.toContain('renderPrincipalOrganizationWorkspace');
    expect(hierarchyRenderer).not.toContain('sys-principals');

    expect(hierarchyModel).toContain('metadataHierarchyWorkspaceDescriptor');
    expect(hierarchyModel).toContain('keyedHierarchySnapshot');
    expect(hierarchyModel).toContain('hierarchyRootIdForMember');
    expect(workspace).toContain('data-metadata-hierarchy-workspace');
    expect(workspace).toContain("dataSource: 'list.entries'");
    expect(workspace).toContain("focusSource: 'resources.workspace.focusedMemberId'");
    expect(workspace).toContain("interactionMode: 'workspace'");
    expect(workspace).not.toContain('data-hierarchy-save-close');
    expect(hierarchyRuntime).toContain('const collectionRows =');
    expect(hierarchyRuntime).toContain('focusSource');
    expect(hierarchyRuntime).toContain('data-hierarchy-empty-add');
    expect(hierarchyRuntime).toContain("String(options.interactionMode || '') === 'workspace'");
    expect(hierarchyRuntime).not.toContain('sys-principals');
  });
  it('orders Principal identity fields by type and presents Person names declaratively', async () => {
    const canonical = await sharedSource('src/metadata/bo/manatos/principals/bo-principals.ts');
    const uiMetadata = await sharedSource('src/metadata/ui/manatos/principals/ui-principals.ts');

    expect(canonical).toContain("label: '@EN.manatos.auth.users.label.FullName'");
    expect(canonical).toContain("key: 'firstName'");
    expect(canonical).toContain("key: 'lastName'");
    expect(canonical).not.toContain('triggeredBy');
    expect(canonical).toContain('persisted: true');
    expect(canonical).toContain("description: { field: 'name' }");
    expect(canonical).toContain("key: 'userId'");
    expect(canonical).toContain("fields: ['userId']");
    expect(canonical).toContain("references: { objectKey: 'sys-users', fields: ['id'] }");

    expect(uiMetadata).toMatch(
      /field: 'principalType', span: 5[\s\S]*?field: 'enabled', span: 3[\s\S]*?field: 'photo', span: 4[\s\S]*?field: 'firstName', span: 6[\s\S]*?field: 'lastName', span: 6[\s\S]*?field: 'name', span: 6[\s\S]*?field: 'userId', span: 6[\s\S]*?field: 'description', span: 12[\s\S]*?field: 'parentId', span: 6[\s\S]*?field: 'rootId', span: 6/,
    );
    expect(uiMetadata).toMatch(/firstName:[\s\S]*?principalType === 'Person'/);
    expect(uiMetadata).toMatch(/lastName:[\s\S]*?principalType === 'Person'/);
    expect(uiMetadata).toMatch(/name:[\s\S]*?principalType !== 'Person'/);
    expect(uiMetadata).toMatch(/userId:[\s\S]*?principalType === 'Person'/);
  });
});
