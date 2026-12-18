import {
  allManatOSObjectDeclarations,
  allManatOSEntityDeclarations,
} from '../subsystems/object-catalogue.js';
import type {
  CanonicalObjectMetadata,
  CanonicalEntityMetadata,
} from '../subsystems/object-catalogue.js';
import { resolveRelationshipDefinitions, validateRelationshipMetadata } from './relationships.js';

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

export const allManatOSRelationshipDefinitions =
  resolveRelationshipDefinitions(allManatOSObjectMetadata);
