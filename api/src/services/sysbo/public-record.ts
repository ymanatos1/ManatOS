import {
  ownedRecordForeignKeys,
  sysBOUsersMetadata,
  projectCalculatedRecord,
  evaluateExpressionScoped as evaluateExpression,
  recordEvalEnvironment,
  type SysBOEntity,
  type SysBOMetadata,
  type SysBOUser,
} from '@manatos/shared/modern';
import { apiContextRuntime } from '../../context/api-context-runtime.js';

/**
 * Converts an internal persisted entity into an API-safe representation.
 *
 * Sensitive metadata fields, such as SysBOUser.passwordHash, are never
 * returned to API callers.
 *
 * SysBOUser exposes only:
 *
 *   hasPassword: boolean
 *
 * rather than the hash itself.
 */
export function sanitize<T extends SysBOEntity>(
  item: T,
  metadata: SysBOMetadata<T>,
  omitPictures = false,
): Record<string, unknown> {
  const source = item as unknown as Record<string, unknown>;

  const result: Record<string, unknown> = {};

  // Physical request-scoped effective schema, not a second static registry.
  const scope = apiContextRuntime.currentLevel();
  const fieldsNode = scope
    ? apiContextRuntime
        .getContext()
        .getNode('$entities', scope)
        ?.getChild(metadata.name)
        ?.getChild('metadata')
        ?.getChild('fieldDefinition')
    : null;
  const fields = fieldsNode
    ? fieldsNode
        .getChildren()
        .map((node) => ({
          key: String(node.getChild('key')?.getValue() ?? node.getName()),
          order: Number(node.getChild('order')?.getValue() ?? 0),
          sensitive: node.getChild('sensitive')?.getValue() === true,
          type: String(node.getChild('type')?.getValue() ?? ''),
        }))
        .sort((left, right) => left.order - right.order)
    : Object.values(metadata.fieldDefinition).sort((left, right) => left.order - right.order);

  // Private endpoints are lifecycle infrastructure, not public Field values.
  // Their authorized projection is carried separately by Rich Entry loading.
  const ownedFields = ownedRecordForeignKeys(metadata);
  for (const field of fields) {
    if (
      field.sensitive ||
      ownedFields.has(field.key) ||
      (omitPictures && field.type === 'pictures')
    ) {
      continue;
    }

    result[field.key] = source[field.key];
  }

  /*
   * Password existence is useful account information,
   * whereas passwordHash is security-sensitive internal data.
   */
  if (metadata.key === 'sys-users') {
    result.hasPassword = Boolean(source.passwordHash);
  }

  if (metadata.key === 'sys-ext-auth-providers') {
    const hasClientSecret = Boolean(source.clientSecretEncrypted);
    result.hasClientSecret = hasClientSecret;
  }

  return result;
}

/** The canonical public User projection for authentication and command responses. */
export function publicUser(user: SysBOUser): Record<string, unknown> {
  return sanitize(user, sysBOUsersMetadata);
}

/** The authenticated Account contains only canonical public Fields, including
 * its display calculations. Never use raw persisted User data as UI context. */
export function projectPublicAccount(user: SysBOUser): Promise<Record<string, unknown>> {
  return projectCalculatedRecord(
    publicUser(user),
    Object.values(sysBOUsersMetadata.fieldDefinition).filter((field) => !field.sensitive),
    (expression, step) => {
      const scope = { ...step.record, mode: 'view' };
      return evaluateExpression(
        expression,
        scope,
        scope,
        { source: 'other', purpose: 'project authenticated Account' },
        { environment: recordEvalEnvironment },
      );
    },
  );
}
