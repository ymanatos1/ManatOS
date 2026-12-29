import {
  allManatOSObjectMetadata,
  allManatOSStoredObjectDeclarations,
  allManatOSSubsystemMetadata,
  relationshipForField,
  type SysBOFieldMetadata,
  type SysBOFieldType,
  type ManatOSSubsystemMetadata,
} from '@manatos/shared/modern';

export interface RdbmsDesiredColumn {
  name: string;
  fieldType: SysBOFieldType;
  required: boolean;
  maxLength?: number;
  /** Time values allow 1440 only for an explicitly admitted end boundary. */
  allowEndOfDay?: boolean;
  /** Canonical semantic uniqueness requirement; physical realization is adapter strategy. */
  unique?: boolean;
  /** Canonical referenced BO key; physical FK realization is adapter strategy. */
  referencedObjectKey?: string;
  /** Persisted calculation semantics remain adapter-neutral in the desired model. */
  calculation?: Readonly<{ expression: string; persisted: true }>;
}

export interface RdbmsDesiredTable {
  name: string;
  objectKey: string;
  columns: readonly RdbmsDesiredColumn[];
}

export interface RdbmsSchemaChange {
  kind: 'create-table' | 'add-column';
  table: string;
  column?: string;
  description: string;
}

export interface RdbmsSchemaInspection {
  ready: boolean;
  database: string;
  desiredVersion: number;
  changes: readonly RdbmsSchemaChange[];
  message: string;
}

export const MANATOS_RDBMS_SCHEMA_VERSION = 1;

const tableName = (key: string) => `m_${key.replace(/[^A-Za-z0-9]+/g, '_')}`;

function column(
  metadata: (typeof allManatOSObjectMetadata)[keyof typeof allManatOSObjectMetadata],
  field: SysBOFieldMetadata,
): RdbmsDesiredColumn {
  const relationship = relationshipForField(metadata, field.key);
  return {
    name: field.key,
    fieldType: field.type,
    required: field.required === true && field.nullable !== true,
    ...(field.type === 'weekdays'
      ? { maxLength: 7 }
      : typeof field.maxLength === 'number'
        ? { maxLength: field.maxLength }
        : {}),
    ...(field.type === 'time' ? { allowEndOfDay: field.allowEndOfDay === true } : {}),
    ...(field.unique === true ? { unique: true } : {}),
    ...(relationship
      ? { referencedObjectKey: relationship.relationship.references.objectKey }
      : {}),
    ...(field.calculation?.persisted === true
      ? { calculation: { expression: field.calculation.expression, persisted: true as const } }
      : {}),
  };
}

/**
 * Canonical relational semantic projection derived from BO metadata rather than
 * duplicated in SQL Server/MariaDB code. It describes required semantics (for
 * example uniqueness, references and persisted calculations), not a specific
 * physical mechanism. Adapter strategy decides whether those semantics become
 * native constraints/generated values or adapter-side behavior.
 */
export const desiredRdbmsSchema: readonly RdbmsDesiredTable[] = [
  ...Object.values(allManatOSStoredObjectDeclarations).map(({ metadata }) => ({
    name: tableName(metadata.key),
    objectKey: metadata.key,
    columns: Object.values(metadata.fieldDefinition)
      .filter(
        (field) =>
          field.persistent !== false &&
          (!field.calculation || field.calculation.persisted === true),
      )
      .map((field) => column(metadata, field))
      .sort((a, b) => a.name.localeCompare(b.name)),
  })),
  // An extension table has the canonical entity's same identity: no second BO.
  ...(Object.values(allManatOSSubsystemMetadata) as readonly ManatOSSubsystemMetadata[]).flatMap(
    (subsystem) =>
      Object.entries(subsystem.entityExtensions ?? {}).flatMap(([key, extension]) => {
        if (!extension.storage) return [];
        const metadata = allManatOSObjectMetadata[key as keyof typeof allManatOSObjectMetadata];
        if (!metadata) throw new Error(`Unknown extension entity: ${key}`);
        return [
          {
            name: extension.storage.collection,
            objectKey: key,
            columns: [
              {
                name: 'id',
                fieldType: 'guid' as const,
                required: true,
                unique: true,
                referencedObjectKey: key,
              },
              ...Object.values(extension.fieldDefinition).map((field) => column(metadata, field)),
            ].sort((a, b) => a.name.localeCompare(b.name)),
          },
        ];
      }),
  ),
].sort((a, b) => a.name.localeCompare(b.name));
