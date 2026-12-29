import {
  compileExpression,
  evaluateCompiledExpressionScoped,
  expressionCapabilities,
  expressionVariables,
  listEnumSuperFilterGroups,
  listSuperFilterSelectionsIssue,
  recordEvalEnvironment,
  type ExpressionNode,
  type SysBOUISuperFilterCondition,
  resolveMetadataText,
  type CompiledExpression,
  type MetadataLanguage,
  type MultilingualLiteral,
  type FavoredListFilterPreset,
} from '@manatos/shared/modern';
import type { UiRuntimeCatalogue } from '../../runtime/ctx2-ui-root.js';

export interface UiListSuperFilterOption {
  readonly value: string | number | boolean;
  readonly label: string | MultilingualLiteral;
  readonly icon?: string;
  readonly selected?: boolean;
  readonly available?: boolean;
  readonly disabled?: boolean;
}

/** Declarative, Field-based groups. Options can be static or resolved from canonical metadata. */
export interface UiListSuperFilterDefinition {
  readonly id: string;
  readonly field: string;
  readonly entityKeys?: readonly string[];
  readonly options:
    | readonly UiListSuperFilterOption[]
    | ((runtime: UiRuntimeCatalogue) => readonly UiListSuperFilterOption[]);
  readonly keepEmpty?: boolean;
  /** Keep an automatic scope when the available options cover only part of the catalogue. */
  readonly restrictToOptions?: boolean;
  readonly minimumButtons?: number;
  readonly activeWhen?: SysBOUISuperFilterCondition;
}

export interface UiListSuperFilterGroup {
  readonly id: string;
  readonly field: string;
  readonly label: string | MultilingualLiteral;
  readonly keepEmpty: boolean;
  readonly restrictToOptions: boolean;
  readonly visible: boolean;
  readonly activeWhen?: SysBOUISuperFilterCondition;
  readonly options: readonly (UiListSuperFilterOption & {
    readonly selected: boolean;
    readonly initialSelected?: boolean;
  })[];
}

export function uiListPlatformOptions(runtime: UiRuntimeCatalogue, selectAll = false) {
  const allowed = runtime.allowedPlatformIds ?? [];
  return (runtime.enumItems('SysPlatform') ?? []).map((item) => ({
    value: item.value,
    label: item.pluralLabel ?? item.label ?? String(item.value),
    ...(item.icon ? { icon: item.icon } : {}),
    available: typeof item.value === 'string' && allowed.includes(item.value),
    selected:
      selectAll ||
      allowed.length === 1 ||
      runtime.currentPlatformId == null ||
      item.value === runtime.currentPlatformId,
  }));
}

const platformDefinitions: readonly UiListSuperFilterDefinition[] = [
  {
    id: 'platform',
    field: 'platformId',
    options: (runtime) => uiListPlatformOptions(runtime),
    keepEmpty: true,
    restrictToOptions: true,
    minimumButtons: 2,
  },
];

/** Infer only independent, pure, single-Field conjuncts. A mixed-field OR
 * cannot restrict an individual group. The complete invocation stays authoritative. */
function conjuncts(node: ExpressionNode): ExpressionNode[] {
  if (node.kind === 'group') return conjuncts(node.expression);
  return node.kind === 'binary' && node.operator === '&&'
    ? [...conjuncts(node.left), ...conjuncts(node.right)]
    : [node];
}

function applyInvocationFilter(
  group: UiListSuperFilterGroup,
  filter?: CompiledExpression,
): UiListSuperFilterGroup {
  if (!filter) return group;
  const predicates = conjuncts(filter.ast)
    .map((ast) => ({ ...filter, ast, requiredCapabilities: expressionCapabilities(ast) }))
    .filter((predicate) => {
      const variables = expressionVariables(predicate);
      return (
        predicate.requiredCapabilities.every((capability) => capability === 'pure') &&
        variables.length > 0 &&
        variables.every(
          (variable) =>
            !variable.absolute &&
            variable.members.length === 1 &&
            variable.members[0] === group.field,
        )
      );
    });
  if (!predicates.length) return group;
  const allowed: UiListSuperFilterGroup['options'][number][] = [];
  try {
    for (const option of group.options) {
      const record = { [group.field]: option.value };
      const results = predicates.map((predicate) =>
        evaluateCompiledExpressionScoped(
          predicate,
          record,
          record,
          { source: 'other', purpose: 'derive invocation super-filter options' },
          { environment: recordEvalEnvironment },
        ),
      );
      if (results.some((value) => typeof value !== 'boolean')) return group;
      if (results.every((value) => value === true)) allowed.push(option);
    }
  } catch {
    // Inference is presentation only; an unevaluable predicate must not
    // prevent the authoritative API from executing the original query.
    return group;
  }
  if (allowed.length > 1 && allowed.length === group.options.length) return group;
  return {
    ...group,
    options: group.options.map((option) => ({
      ...option,
      selected: allowed.includes(option),
      disabled: !allowed.includes(option) || allowed.length === 1,
    })),
  };
}

/** Dependencies refer to an earlier group, so visibility has no cycles or
 * independent state. Hidden dependent groups retain selections but do not filter. */
function updateDependentGroups(
  groups: readonly UiListSuperFilterGroup[],
): readonly UiListSuperFilterGroup[] {
  const resolved: UiListSuperFilterGroup[] = [];
  for (const group of groups) {
    const condition = group.activeWhen;
    if (!condition) {
      resolved.push(group);
      continue;
    }
    const parent = resolved.find((item) => item.field === condition.field);
    const selected = parent?.options.filter((option) => option.selected) ?? [];
    resolved.push({
      ...group,
      visible:
        !!parent &&
        (!parent.activeWhen || parent.visible) &&
        selected.length === 1 &&
        selected[0]?.value === condition.value,
    });
  }
  return resolved;
}

/** Resolve once per List owner, from its effective metadata and authorized session. */
export function uiListSuperFilterGroups(
  entityKey: string,
  runtime?: UiRuntimeCatalogue,
  declarations?: readonly UiListSuperFilterDefinition[],
  invocationFilter?: string,
): readonly UiListSuperFilterGroup[] {
  const entity = runtime?.entityMetadata(entityKey);
  if (!runtime || !entity) return [];
  const ui = runtime.entityUIMetadata(entityKey);
  // The platform group retains its session-specific defaults and entitlement scope.
  // Entity groups use effective Enum metadata and start with every option selected.
  const effectiveDeclarations = declarations ?? [
    ...platformDefinitions.map((definition) =>
      ui?.platformSuperFilterDefault === 'all'
        ? {
            ...definition,
            restrictToOptions: false,
            options: (catalogue: UiRuntimeCatalogue) => uiListPlatformOptions(catalogue, true),
          }
        : definition,
    ),
    ...listEnumSuperFilterGroups(
      entity.fieldDefinition,
      ui?.superFilters,
      (key) => runtime.enumItems(key) ?? [],
    ).map((group) => ({
      ...group,
      options: group.options.map((item) => ({
        value: item.value,
        label: item.pluralLabel ?? item.label ?? String(item.value),
        ...(item.icon ? { icon: item.icon } : {}),
      })),
    })),
  ];
  const filter = invocationFilter ? compileExpression(invocationFilter) : undefined;
  const groups = effectiveDeclarations.flatMap((definition: UiListSuperFilterDefinition) => {
    const field = entity.fieldDefinition[definition.field];
    if (
      !field ||
      field.sensitive ||
      field.persistent === false ||
      field.inverseRelationship ||
      !/^[A-Za-z_][A-Za-z0-9_]*$/.test(definition.field) ||
      (definition.entityKeys && !definition.entityKeys.includes(entityKey))
    )
      return [];
    const catalogue =
      typeof definition.options === 'function' ? definition.options(runtime) : definition.options;
    const options = catalogue.filter((option) => option.available !== false);
    if (!options.length) return [];
    return [
      {
        id: definition.id,
        field: definition.field,
        label: field.label,
        keepEmpty: definition.keepEmpty === true,
        restrictToOptions:
          definition.restrictToOptions === true &&
          (options.length === 1 || options.length < catalogue.length),
        visible: options.length >= (definition.minimumButtons ?? 1),
        ...(definition.activeWhen ? { activeWhen: definition.activeWhen } : {}),
        options: options.map((option) => ({
          value: option.value,
          label: option.label,
          ...(option.icon ? { icon: option.icon } : {}),
          selected: option.selected !== false,
          ...(option.disabled ? { disabled: true } : {}),
        })),
      },
    ];
  });
  return updateDependentGroups(
    groups.map((group) => {
      const scoped = applyInvocationFilter(group, filter);
      return {
        ...scoped,
        options: scoped.options.map((option) => ({ ...option, initialSelected: option.selected })),
      };
    }),
  );
}

/** Only user selections are persisted. Recalculate visibility and predicates
 * from fresh metadata and authorization, never trust old disabled flags. */
export function captureUiListSuperFilterSelections(groups: readonly UiListSuperFilterGroup[]) {
  return groups.map((group) => ({
    id: group.id,
    selected: group.options.filter((option) => option.selected).map((option) => option.value),
  }));
}

export function restoreUiListSuperFilterSelections(
  groups: readonly UiListSuperFilterGroup[],
  selections: FavoredListFilterPreset['superFilters'],
  preserveLocked = false,
): readonly UiListSuperFilterGroup[] {
  const issue = listSuperFilterSelectionsIssue(groups, selections);
  if (issue === 'group') throw new Error('List recovery filter metadata changed');
  if (issue === 'option') throw new Error('List recovery filter option is unavailable');
  return updateDependentGroups(
    groups.map((group) => {
      const saved = selections.find((item) => item.id === group.id);
      if (!saved) return group;
      return {
        ...group,
        options: group.options.map((option) => {
          if (option.disabled && preserveLocked) return option;
          const selected = saved.selected.includes(option.value);
          if (option.disabled && selected !== option.selected)
            throw new Error('List recovery filter is restricted');
          return { ...option, selected };
        }),
      };
    }),
  );
}

/** True means EXCLUDE. OR exclusion predicates implement AND between groups. */
export function uiListSuperFilterExceptions(
  groups: readonly UiListSuperFilterGroup[],
  base?: CompiledExpression,
): CompiledExpression | undefined {
  const exclusions = groups.flatMap((group) => {
    if (group.activeWhen && !group.visible) return [];
    const selected = group.options.filter((option) => option.selected);
    const available = group.options.filter((option) => !option.disabled || option.selected);
    if (!group.restrictToOptions && selected.length === available.length) return [];
    const allowed = selected.map((option) => JSON.stringify(option.value));
    const notSelected = allowed.length ? `!(${group.field} IN [${allowed.join(', ')}])` : 'true';
    return [
      group.keepEmpty
        ? `(${group.field} != null && ${group.field} !== "" && ${notSelected})`
        : `(${notSelected})`,
    ];
  });
  if (!exclusions.length) return base;
  if (base) exclusions.unshift(`(${base.source})`);
  return compileExpression(exclusions.join(' || '));
}

/** The Reference selector has a mandatory active-platform scope, unlike an ordinary List. */
function referencePlatformScope(entityKey: string, runtime?: UiRuntimeCatalogue): string | null {
  const field = runtime?.entityMetadata(entityKey)?.fieldDefinition.platformId;
  return field && !field.sensitive && field.persistent !== false && !field.inverseRelationship
    ? (runtime?.currentPlatformId ?? null)
    : null;
}

export function uiReferencePlatformExceptions(
  entityKey: string,
  runtime?: UiRuntimeCatalogue,
  base?: CompiledExpression,
): CompiledExpression | undefined {
  const selected = referencePlatformScope(entityKey, runtime);
  if (selected === null) return base;
  return uiListSuperFilterExceptions(
    [
      {
        id: 'platform',
        field: 'platformId',
        label: '',
        keepEmpty: true,
        restrictToOptions: true,
        visible: false,
        options: [{ value: selected, label: selected, selected: true }],
      },
    ],
    base,
  );
}

/** Existing selected records remain displayable; only new candidate admission is scoped. */
export function uiReferencePlatformMatches(
  entityKey: string,
  record: Readonly<Record<string, unknown>>,
  runtime?: UiRuntimeCatalogue,
): boolean {
  const selected = referencePlatformScope(entityKey, runtime);
  const value = record.platformId;
  return selected === null || value == null || value === '' || value === selected;
}

/** The runtime, not a native renderer, validates and changes selection. */
export function toggleUiListSuperFilter(
  groups: readonly UiListSuperFilterGroup[],
  groupId: string,
  index: number,
): readonly UiListSuperFilterGroup[] | null {
  const group = groups.find((candidate) => candidate.id === groupId && candidate.visible);
  if (
    !group ||
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index >= group.options.length ||
    group.options[index]?.disabled
  )
    return null;
  return updateDependentGroups(
    groups.map((candidate) =>
      candidate === group
        ? {
            ...group,
            options: group.options.map((option, i) =>
              i === index ? { ...option, selected: !option.selected } : option,
            ),
          }
        : candidate,
    ),
  );
}

/** One localized presentation projection for both modern hosts. */
export function uiListSuperFilterPresentation(
  groups: readonly UiListSuperFilterGroup[],
  language: MetadataLanguage,
) {
  return groups
    .filter((group) => group.visible)
    .map((group) => ({
      id: group.id,
      label: resolveMetadataText(
        group.id === 'platform' ? '@UIS.ListSuperFilterPlatform' : group.label,
        language,
      ),
      showOptionLabels:
        group.id === 'platform' ||
        group.options.some((option) => !option.icon || !/^[a-z][a-z0-9-]*$/.test(option.icon)) ||
        new Set(group.options.map((option) => option.icon)).size < group.options.length,
      options: group.options.map((option, index) => ({
        action: `${group.id}:${index}`,
        label: resolveMetadataText(option.label, language),
        icon:
          option.icon && /^[a-z][a-z0-9-]*$/.test(option.icon)
            ? `bi bi-${option.icon}`
            : 'bi bi-funnel',
        selected: option.selected,
        disabled: !group.visible || option.disabled === true,
      })),
    }));
}

export function uiListSuperFiltersHelp(
  visibleGroups: readonly Pick<UiListSuperFilterGroup, 'id'>[],
  language: MetadataLanguage,
): string {
  return resolveMetadataText(
    visibleGroups.some((group) => group.id === 'platform')
      ? '@UIS.ListSuperFiltersHelpWithPlatforms'
      : '@UIS.ListSuperFiltersHelp',
    language,
  );
}

/** Native group controls shared by DOM List renderers and the bookmark selector. */
export function renderUiListSuperFilterGroups(
  document: Document,
  groups: ReturnType<typeof uiListSuperFilterPresentation>,
  helpText: string,
  bind: (button: HTMLButtonElement, groupId: string, index: number, action: string) => void,
): HTMLElement[] {
  const help = document.createElement('p');
  help.className = 'manatos-list-panel-help';
  help.textContent = helpText;
  return [
    help,
    ...groups.map((group) => {
      const container = document.createElement('div');
      container.className = 'manatos-list-super-filter-group';
      container.dataset['listSuperFilterGroup'] = group.id;
      container.setAttribute('role', 'group');
      container.setAttribute('aria-label', group.label);
      const label = document.createElement('span');
      label.className = 'manatos-list-super-filter-label';
      label.textContent = group.label;
      container.append(label);
      group.options.forEach((option, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'manatos-list-btn manatos-list-super-filter';
        button.title = option.label;
        button.setAttribute('aria-label', option.label);
        button.setAttribute('aria-pressed', String(option.selected));
        button.disabled = option.disabled;
        const icon = document.createElement('i');
        icon.className = option.icon;
        icon.setAttribute('aria-hidden', 'true');
        button.append(icon);
        if (group.showOptionLabels) {
          const caption = document.createElement('span');
          caption.textContent = option.label;
          button.append(caption);
        }
        bind(button, group.id, index, option.action);
        container.append(button);
      });
      return container;
    }),
  ];
}

export function uiListHasActiveSuperFilters(groups: readonly UiListSuperFilterGroup[]): boolean {
  return groups.some(
    (group) =>
      group.visible &&
      group.options.some(
        (option) => !option.disabled && option.selected !== (option.initialSelected ?? true),
      ),
  );
}
