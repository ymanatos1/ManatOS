import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MANATOS_COMPANY,
  PANOPTES_PLATFORM,
  allManatOSEntityDeclarations,
  createRuntimeSemanticContext,
  effectiveEntityKeys,
  effectiveObjectKeys,
  apiPathFor,
  resolveMetadataText,
  resolveRelationshipDefinitions,
  relationshipBindingForField,
} from '../dist/modern.js';
import { METADATA_TEXT } from '../dist/multilingual/metadata/index.js';
import { PANOPTES_EN_TEXT } from '../dist/multilingual/metadata/platforms/panoptes/en.js';
import { PANOPTES_PL_TEXT } from '../dist/multilingual/metadata/platforms/panoptes/pl.js';
import { PANOPTES_SS_TEXT } from '../dist/multilingual/metadata/platforms/panoptes/ss.js';

const entityKeys = [
  'sys-projects',
  'sys-project-locations',
  'sys-posts',
  'sys-guards',
  'sys-guard-scheduling-availabilities',
  'sys-guard-shift-assignments',
  'sys-guard-shift-exceptions',
];
const runtime = createRuntimeSemanticContext(MANATOS_COMPANY, PANOPTES_PLATFORM);
const entities = Object.fromEntries(
  entityKeys.map((key) => [key, allManatOSEntityDeclarations[key]]),
);
const meta = Object.fromEntries(
  Object.entries(allManatOSEntityDeclarations).map(([key, declaration]) => [
    key,
    declaration.metadata,
  ]),
);
const relationships = resolveRelationshipDefinitions(meta);

function checkLabels(value, path) {
  if (typeof value === 'string') {
    if (value.startsWith('@')) {
      for (const language of ['EN', 'EL']) {
        const translated = resolveMetadataText(value, language);
        assert.ok(
          translated && !translated.startsWith('@'),
          `Unresolved ${language} ${path}: ${value}`,
        );
      }
    }
    return;
  }
  if (Array.isArray(value)) return value.forEach((v, i) => checkLabels(v, `${path}[${i}]`));
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (['label', 'pluralLabel', 'text', 'tooltip', 'title', 'emptyText'].includes(k))
        checkLabels(v, `${path}.${k}`);
      else if (typeof v === 'object' && v !== null) checkLabels(v, `${path}.${k}`);
    }
  }
}

test('seven Panoptes Entities are discovered only in Panoptes', () => {
  const panoptes = effectiveEntityKeys(MANATOS_COMPANY, PANOPTES_PLATFORM);
  const protocrm = effectiveEntityKeys(
    MANATOS_COMPANY,
    MANATOS_COMPANY.platforms.find((p) => p.id === 'protocrm'),
  );
  assert.deepEqual(
    entityKeys.filter((key) => panoptes.has(key)),
    entityKeys,
  );
  for (const key of entityKeys) {
    assert.equal(protocrm.has(key), false, key);
    assert.equal(entities[key].kind, 'entity');
    assert.equal(entities[key].metadata.subsystem, 'surveillance');
    assert.equal(entities[key].uiMetadata.key, key);
    assert.ok(runtime.entities[entities[key].metadata.name]);
    assert.equal(
      apiPathFor(key),
      entities[key].metadata.name[0].toUpperCase() + entities[key].metadata.name.slice(1),
    );
  }
  assert.equal(Object.keys(entities).length, 7);
});

test('all reference fields resolve to canonical relationships with registered inverse direction', () => {
  for (const [key, declaration] of Object.entries(entities)) {
    for (const [fieldKey, field] of Object.entries(declaration.metadata.fieldDefinition)) {
      if (field.type !== 'reference') continue;
      const binding = relationshipBindingForField(relationships, declaration.metadata, fieldKey);
      assert.ok(binding, `${key}.${fieldKey}`);
      assert.equal(binding.direction, 'forward');
      assert.equal(binding.definition.relationship.fields[0], fieldKey);
      assert.ok(meta[binding.definition.targetObjectKey], `${key}.${fieldKey} unknown target`);
      assert.equal(meta[binding.definition.targetObjectKey].fieldDefinition.id.type, 'guid');
    }
  }
  assert.equal(
    entities['sys-project-locations'].metadata.relationships.project.references.objectKey,
    'sys-projects',
  );
  assert.equal(
    entities['sys-posts'].metadata.relationships.location.references.objectKey,
    'sys-project-locations',
  );
  assert.equal(
    entities['sys-guard-shift-exceptions'].metadata.relationships.assignment.references.objectKey,
    'sys-guard-shift-assignments',
  );
});

test('standard metadata-driven List, Entry, QuickView and inverse related collections are complete', () => {
  for (const [key, declaration] of Object.entries(entities)) {
    const fields = declaration.metadata.fieldDefinition;
    const ui = declaration.uiMetadata;
    assert.equal(ui.defaultUIView, 'main');
    assert.equal(ui.uiViews.quickView.record.readOnly, true);
    assert.ok(ui.record.entryActions?.save && ui.record.entryActions?.delete); // existing standard commands
    for (const fieldKey of ui.list.common.visibleFields)
      assert.ok(fields[fieldKey], `${key} list ${fieldKey}`);
    for (const tab of ui.record.tabs) {
      for (const item of tab.content ?? []) {
        if (item.kind === 'field')
          assert.ok(fields[item.field], `${key} tab ${tab.id} ${item.field}`);
        if (item.kind === 'collection')
          assert.ok(
            ui.record.relatedCollections?.[item.collection],
            `${key} collection ${item.collection}`,
          );
      }
    }
    for (const [collectionKey, collection] of Object.entries(ui.record.relatedCollections ?? {})) {
      const child = entities[collection.entityKey];
      assert.ok(child, `${key} ${collectionKey} missing target`);
      assert.equal(collection.source.kind, 'entity-query');
      assert.ok(child.metadata.relationships[collection.source.relationshipKey]);
      assert.equal(
        child.metadata.relationships[collection.source.relationshipKey].references.objectKey,
        key,
      );
      for (const field of Object.keys(collection.fields ?? {}))
        assert.ok(child.metadata.fieldDefinition[field]);
    }
  }
});

test('Projects and Project locations use the requested form rows', () => {
  const project = entities['sys-projects'];
  assert.equal(project.metadata.fieldDefinition.instructions.type, 'string');
  assert.equal(project.metadata.fieldDefinition.instructions.nullable, true);
  const layout = (entity, tabId = 'general') =>
    entity.uiMetadata.record.tabs
      .find((tab) => tab.id === tabId)
      .content.map((item) => (item.kind === 'field' ? [item.field, item.span ?? 6] : item.kind));
  assert.deepEqual(layout(project), [
    ['name', 8],
    ['enabled', 4],
    ['description', 12],
    ['instructions', 12],
    ['contractorCompanyId', 6],
    ['customerCompanyId', 6],
    ['assignedToCompanyId', 6],
    'break',
    ['validFrom', 6],
    ['validUntil', 6],
  ]);
  assert.deepEqual(layout(entities['sys-project-locations']), [
    ['name', 8],
    ['enabled', 4],
    ['projectId', 6],
    'break',
    ['description', 12],
  ]);
  assert.deepEqual(layout(entities['sys-project-locations'], 'address'), [
    ['addressLine', 12],
    ['city', 6],
    ['postalCode', 6],
    ['country', 6],
    ['timeZone', 6],
  ]);
});

test('bilingual Panoptes catalogues are independent and every declaration caption resolves', () => {
  for (const [namespace, data] of Object.entries({
    EN: PANOPTES_EN_TEXT,
    PL: PANOPTES_PL_TEXT,
    SS: PANOPTES_SS_TEXT,
  })) {
    for (const [key, literal] of Object.entries(data)) {
      assert.notEqual(key.split('.')[2], 'surveillance', key);
      assert.deepEqual(METADATA_TEXT[namespace][key], literal);
      for (const language of ['EN', 'EL'])
        assert.ok(literal[language], `${namespace}.${key}.${language}`);
    }
  }
  for (const [key, declaration] of Object.entries(entities)) {
    checkLabels(declaration.metadata, key);
    checkLabels(declaration.uiMetadata, `${key}.ui`);
    assert.equal(declaration.metadata.label.startsWith('@EN.platforms.panoptes.'), true);
  }
  checkLabels(PANOPTES_PLATFORM.navigation, 'panoptes.navigation');
  for (const name of [
    'GuardSchedulingGrantStatus',
    'GuardShiftAssignmentStatus',
    'GuardShiftExceptionType',
  ]) {
    assert.ok(runtime.enums[name]);
    checkLabels(runtime.enums[name], `runtime.enums.${name}`);
  }
});

test('Panoptes registry, runtime and navigation preserve the same operational Entity order', () => {
  const isSurveillanceEntity = (key) => entityKeys.includes(key);
  assert.deepEqual(
    Object.keys(allManatOSEntityDeclarations).filter(isSurveillanceEntity),
    entityKeys,
  );
  assert.deepEqual(
    [...effectiveObjectKeys(MANATOS_COMPANY, PANOPTES_PLATFORM)].filter(isSurveillanceEntity),
    entityKeys,
  );
  assert.deepEqual(
    [...effectiveEntityKeys(MANATOS_COMPANY, PANOPTES_PLATFORM)].filter(isSurveillanceEntity),
    entityKeys,
  );
  assert.deepEqual(
    Object.values(runtime.entities)
      .map(({ key }) => key)
      .filter(isSurveillanceEntity),
    entityKeys,
  );
  assert.deepEqual(runtime.subsystems.surveillance.entities, entityKeys);
  const links = PANOPTES_PLATFORM.navigation.filter(({ entityKey }) =>
    isSurveillanceEntity(entityKey),
  );
  assert.deepEqual(
    links.map(({ entityKey }) => entityKey),
    entityKeys,
  );
  assert.deepEqual(
    [...links].sort((a, b) => a.order - b.order).map(({ entityKey }) => entityKey),
    entityKeys,
  );
  const administration = MANATOS_COMPANY.navigation.filter(
    ({ parentId }) => parentId === 'administration',
  );
  assert.deepEqual(
    [...administration, ...links]
      .sort((a, b) => a.order - b.order)
      .map(({ entityKey }) => entityKey),
    ['sys-users', 'sys-principals', ...entityKeys, 'sys-licenses'],
  );
  assert.deepEqual(
    PANOPTES_PLATFORM.workspaceNavigation
      .map(({ navigationId }) => navigationId)
      .filter((id) => links.some((link) => link.id === id)),
    links.map(({ id }) => id),
  );
  for (const key of entityKeys) {
    const matches = links.filter((n) => n.entityKey === key);
    assert.equal(matches.length, 1, key);
    assert.ok(matches[0].visible?.expression);
    assert.ok(PANOPTES_PLATFORM.workspaceNavigation.some((n) => n.navigationId === matches[0].id));
  }
});
