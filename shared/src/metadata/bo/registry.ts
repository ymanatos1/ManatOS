import {
  allManatOSObjectDeclarations,
  allManatOSEntityDeclarations,
} from '../subsystems/object-catalogue.js';
import type {
  CanonicalObjectMetadata,
  CanonicalEntityMetadata,
} from '../subsystems/object-catalogue.js';
import { resolveRelationshipDefinitions, validateRelationshipMetadata } from './relationships.js';
import { validateOwnedRecordDeclarations } from '../owned-record.js';

/** Compatibility registry projected from the subsystem-owned canonical declarations. */
export const allSysBOMetadata: Readonly<Record<string, CanonicalEntityMetadata>> = Object.freeze(
  Object.fromEntries(
    Object.entries(allManatOSEntityDeclarations).map(([key, declaration]) => [
      key,
      declaration.metadata,
    ]),
  ),
);

/** Canonical related/value-object definitions, not public generic CRUD. */
export const allManatOSValueObjectMetadata: Readonly<Record<string, CanonicalObjectMetadata>> =
  Object.freeze(
    Object.fromEntries(
      Object.entries(allManatOSObjectDeclarations)
        .filter(([, declaration]) => declaration.kind === 'value-object')
        .map(([key, declaration]) => [key, declaration.metadata]),
    ),
  );

/** Complete canonical object registry, including value objects. */
export const allManatOSObjectMetadata: Readonly<Record<string, CanonicalObjectMetadata>> =
  Object.freeze(
    Object.fromEntries(
      Object.entries(allManatOSObjectDeclarations).map(([key, declaration]) => [
        key,
        declaration.metadata,
      ]),
    ),
  );

for (const metadata of Object.values(allManatOSObjectMetadata)) {
  const entryImage = metadata.entry?.image?.field;
  if (entryImage) {
    const imageField = metadata.fieldDefinition[entryImage];
    if (imageField?.type !== 'picture' || imageField.sensitive)
      throw new Error(`Entry image ${metadata.key}.${entryImage} is not a readable picture field`);
  }
  for (const field of Object.values(metadata.fieldDefinition)) {
    if (field.allowEndOfDay !== undefined && field.type !== 'time')
      throw new Error(`Field ${metadata.key}.${field.key}: allowEndOfDay requires a Time Field`);
  }
  validateRelationshipMetadata(metadata);
  for (const [relationshipKey, relationship] of Object.entries(metadata.relationships ?? {})) {
    const target = allManatOSObjectMetadata[relationship.references.objectKey];
    if (!target) {
      throw new Error(
        `Relationship ${metadata.key}.${relationshipKey} targets unknown object ${relationship.references.objectKey}`,
      );
    }
    relationship.fields.forEach((sourceFieldKey, index) => {
      const targetFieldKey = relationship.references.fields[index];
      const sourceField = metadata.fieldDefinition[sourceFieldKey];
      const targetField = targetFieldKey ? target.fieldDefinition[targetFieldKey] : undefined;
      if (!sourceField || !targetField) {
        throw new Error(
          `Relationship ${metadata.key}.${relationshipKey} maps an unknown source/target field`,
        );
      }
      const compatibleTypes =
        sourceField.type === targetField.type ||
        (sourceField.type === 'reference' && targetField.type === 'guid') ||
        (sourceField.type === 'string' && targetField.type === 'enum') ||
        (sourceField.type === 'enum' && targetField.type === 'string');
      if (!compatibleTypes) {
        throw new Error(
          `Relationship ${metadata.key}.${relationshipKey} maps incompatible field types ${sourceField.type}/${targetField.type}`,
        );
      }
    });
  }
}

validateOwnedRecordDeclarations(allManatOSObjectMetadata, allSysBOMetadata);

export const allManatOSRelationshipDefinitions =
  resolveRelationshipDefinitions(allManatOSObjectMetadata);

// Ownership means access through an owning Entry, not generic public
// resource routes or arbitrary EntityResolver lookups. Derive this once
// from the physical declaration catalogue, independent of active subsystems.
const privateOwnedRecordEntities = new Set(
  allManatOSRelationshipDefinitions.flatMap((definition) => {
    const policy = definition.relationship.policies;
    return [
      ...(policy?.ownedRecord === true ? [definition.targetObjectKey] : []),
      ...(policy?.collectionWrite?.kind === 'children' &&
      policy.collectionWrite.authority === 'owner'
        ? [definition.sourceObjectKey]
        : []),
    ];
  }),
);
for (const key of privateOwnedRecordEntities) {
  if (allManatOSEntityDeclarations[key]?.apiResource !== 'dedicated')
    throw new Error(
      `Private owned Entity '${key}' cannot expose generic CRUD or workspace Commit.`,
    );
}

export function isPrivateOwnedRecordEntity(key: string): boolean {
  return privateOwnedRecordEntities.has(key);
}
