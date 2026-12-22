import {
  allManatOSObjectMetadata,
  canonicalEnumMetadata,
  isPermissionExplanations,
  isPermissionExplanationNote,
  resolveMetadataText,
  type EntityOperationScope,
  type PermissionExplanation,
  type MetadataLanguage,
  type SysBOFieldMetadata,
} from '@manatos/shared/modern';
import type { UiRichTooltipSection } from '../../browser/rich-tooltip-content.js';

/** Localize the API's language-neutral explanation, never infer authority from a badge. */
export function permissionExplanationText(
  reason: PermissionExplanation,
  language: MetadataLanguage,
): string {
  const text = (code: string) => resolveMetadataText(`@CM.PermissionExplanation.${code}`, language);
  const scopeText = (scope: EntityOperationScope | undefined) =>
    scope === undefined
      ? text('unavailable')
      : resolveMetadataText(
          {
            full: '@CM.PermissionFull',
            scoped: '@CM.PermissionScoped',
            none: '@CM.PermissionNone',
          }[scope],
          language,
        );
  const parameters = {
    organization: reason.organizationName?.trim() || text('organizationFallback'),
    principal: scopeText(reason.principalScope),
    license: scopeText(reason.licenseScope),
  };
  const message = text(reason.code);
  if (message.startsWith('@CM.')) return '';
  const enumValues = (enumKey: string | undefined, values: readonly string[]) => {
    const items = Object.values(canonicalEnumMetadata(enumKey)?.values ?? {});
    return values
      .map((value) => {
        const item = items.find((option) => String(option.value) === value);
        return item?.label ? resolveMetadataText(item.label, language) : value;
      })
      .join(', ');
  };
  if (reason.field) {
    const metadata =
      allManatOSObjectMetadata[reason.field.entityKey as keyof typeof allManatOSObjectMetadata];
    const fields = metadata?.fieldDefinition as
      Readonly<Record<string, SysBOFieldMetadata>> | undefined;
    const field = fields?.[reason.field.fieldKey];
    if (!field || field.sensitive) return '';
    const values = reason.allowedValues?.length
      ? enumValues(reason.enumKey, reason.allowedValues)
      : text('noEligibleValues');
    const description = message.replace(/\{(field|values)\}/g, (_match, key: 'field' | 'values') =>
      key === 'field' ? resolveMetadataText(field.label, language) : values,
    );
    const condition = reason.field.condition;
    if (!condition) return description;
    const qualifier =
      condition.kind === 'delegatedUser'
        ? text(condition.matches ? 'conditionDelegatedUser' : 'conditionNotDelegatedUser')
        : text(
            condition.matches ? 'conditionPrincipalType' : 'conditionOtherPrincipalType',
          ).replace('{values}', () => enumValues('SysBOPrincipalType', condition.values));
    const roleQualifier =
      condition.kind === 'principalType' && condition.companyRole
        ? ` / ${text(condition.companyRole.matches ? 'conditionPrincipalType' : 'conditionOtherCompanyRole').replace('{values}', () => enumValues('CompanyRole', condition.companyRole!.values))}`
        : '';
    return `${qualifier}${roleQualifier} — ${description}`;
  }
  const description = message.replace(
    /\{(organization|principal|license)\}/g,
    (_match, key: keyof typeof parameters) => parameters[key],
  );
  if (!reason.allowedValues?.length) return description;
  // The explanation identifies the parameter's enum; values themselves are
  // supplied by the API, never derived from roles or platform policy in the UI.
  const { enumKey, label } =
    reason.code === 'panoptesUserCreate'
      ? { enumKey: 'SysBOUserRole', label: 'allowedRoles' }
      : reason.code === 'panoptesPrincipalCreate'
        ? { enumKey: 'SysBOPrincipalType', label: 'allowedPrincipalTypes' }
        : { enumKey: undefined, label: 'allowedValues' };
  const values = enumValues(reason.enumKey ?? enumKey, reason.allowedValues);
  return `${description} ${text(label).replace('{values}', () => values)}`;
}

/** One localized explanation projection for rich and plain consumers. Explicit
 * alternatives are supplied by the canonical composer, never inferred here. */
export function permissionExplanationPresentation(
  facts: unknown,
  language: MetadataLanguage,
): Pick<UiRichTooltipSection, 'bullets' | 'notes'> | null {
  if (!isPermissionExplanations(facts)) return null;
  const lines = facts.map((fact) => ({
    fact,
    text: permissionExplanationText(fact, language),
  }));
  if (lines.some((line) => !line.text)) return null;
  const text = (key: string) => resolveMetadataText(`@CM.${key}`, language);
  const unique = (values: readonly string[]) => [...new Set(values)];
  const main = lines.filter(({ fact }) => !isPermissionExplanationNote(fact.code));
  // The paths are bounded and validated in Shared before any rendering.
  const branch = (members: typeof main, depth: number): string[] => {
    const direct: string[] = [];
    const groups = new Map<number, typeof main>();
    for (const line of members) {
      const key = line.fact.alternativePath?.[depth];
      if (key === undefined) direct.push(line.text);
      else {
        const group = groups.get(key) ?? [];
        group.push(line);
        groups.set(key, group);
      }
    }
    if (groups.size) {
      const alternatives = [...groups.values()].map((group) => {
        const conditions = branch(group, depth + 1);
        return conditions.length === 1
          ? conditions[0]!
          : `(${conditions.join(` ${text('PermissionAnd')} `)})`;
      });
      const combined = alternatives.join(` ${text('PermissionOr')} `);
      direct.unshift(depth === 0 ? `${text('PermissionAnyOf')} ${combined}` : `(${combined})`);
    }
    return unique(direct);
  };
  return {
    bullets: branch(main, 0),
    notes: unique(
      lines.filter(({ fact }) => isPermissionExplanationNote(fact.code)).map(({ text }) => text),
    ),
  };
}
