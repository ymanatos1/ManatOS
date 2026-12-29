import type {
  IEvalEnvironment,
  EvalValueDescription,
  EvaluationReadGuard,
} from '../expressions/eval-environment.js';
import type { ExpressionVariableNode, ExpressionPathMember } from '../expressions/types.js';
import type {
  ExpressionResolutionPolicy,
  ResolvedExpressionVariable,
} from '../expressions/resolution-types.js';
import {
  resolveExpressionVariable,
  resolveExpressionVariableAsync,
} from '../expressions/resolver.js';
import { Ctx2Node } from './ctx2.js';
import { ExpressionEvaluationError } from '../expressions/diagnostics.js';
import { createRelatedFieldResolver } from '../metadata/bo/related-entry-resolution.js';
import type { SysBOMetadata } from '../metadata/bo/types.js';
import type { SysBOEntity } from '../domain/entities.js';
import type { MemberLookup } from '../values/structural-lookup.js';
import type { EvaluatedSemanticOperand } from '../expressions/operand-preparation.js';
import {
  prepareEnumEqualityOperands,
  type EnumCatalogueEntry,
} from '../expressions/enum-operand-preparation.js';

/**
 * CTX2 uses node identity, not the contents of a node's independent JS value,
 * for every structural expression traversal. The shared evaluator still owns
 * AST execution, operators and function invocation. No legacy CTX imports.
 */
function attachedRoot(node: Ctx2Node): Ctx2Node {
  let current = node;
  while (current.getParent()) current = current.getParent()!;
  // Deleted descendants have lost their parent and getPath() will throw.
  try {
    if (current.getPath() !== 'ctx') {
      throw new ExpressionEvaluationError('CTX2 evaluation node is detached or deleted');
    }
  } catch {
    throw new ExpressionEvaluationError('CTX2 evaluation node is detached or deleted');
  }
  return current;
}

function validate(root: unknown, scope: unknown): { root: Ctx2Node; scope: Ctx2Node } {
  if (!(root instanceof Ctx2Node) || !(scope instanceof Ctx2Node)) {
    throw new ExpressionEvaluationError('CTX2 evaluation requires a Ctx2Node root and scope');
  }
  if (root.getParent() !== null || attachedRoot(root) !== root) {
    throw new ExpressionEvaluationError('CTX2 evaluation root must be the owning root node');
  }
  if (attachedRoot(scope) !== root) {
    throw new ExpressionEvaluationError(
      'CTX2 evaluation scope belongs to a foreign or detached tree',
    );
  }
  return { root, scope };
}

/** The parser retains user spelling although it expands `$name` to `$.name`.
 * Rebind only this exact generic expansion for the CTX2 environment, leaving
 * the shared parser and every record/legacy consumer untouched. */
function canonicalAlias(variable: ExpressionVariableNode): ExpressionVariableNode {
  const match = /^\$[A-Za-z_][A-Za-z0-9_]*/.exec(variable.path);
  const alias = match?.[0];
  const member = variable.members[1];
  const optional =
    typeof member === 'object' &&
    member.kind === 'resolved-path' &&
    member.optional === true &&
    member.member === alias?.slice(1);
  if (!alias || variable.members[0] !== '$' || (member !== alias.slice(1) && !optional))
    return variable;
  const first: ExpressionPathMember = optional
    ? { kind: 'resolved-path', member: alias, optional: true }
    : alias;
  return { ...variable, absolute: false, members: [first, ...variable.members.slice(2)] };
}

/** Physical key route from node identities, never guessed from JS values.
 * Named ordinal addressing resolves to the actual named child key. */
function physicalPath(node: Ctx2Node): (string | number)[] {
  const result: (string | number)[] = [];
  for (let current: Ctx2Node | null = node; current?.getParent(); current = current.getParent()) {
    result.push(current.getName()!);
  }
  return result.reverse();
}

/**
 * Capture the structural children and contextual alias/selector selections
 * actually reached by ONE evaluation, including initially absent results.
 * Rechecking their final node identity detects rebinding without depending on
 * tree-wide revisions; unrelated mutations remain allowed. Terminal values
 * are compared by Object.is at completion, NOT by a mutation-history version:
 * changes undone before completion (ABA) are intentionally not detected.
 * Contextual functions also record reached children, ordering and leaf values.
 * Step10 owns reactive publication (composed with native evaluation by Step11);
 * this per-evaluation guard cannot protect against later mutations.
 */
/** Optional, strictly evaluation-local native-node authorization. API consumers
 * can supply an owner-bound policy without changing shared UIS semantics or
 * creating a second evaluator/resolver. The policy must also validate liveness. */
export type Ctx2NodeReadPolicy = (node: Ctx2Node) => boolean;

function requireReadAccess(node: Ctx2Node, access?: Ctx2NodeReadPolicy): void {
  if (access && !access(node)) {
    throw new ExpressionEvaluationError('API CTX read denied: node is outside the current request');
  }
}

function readGuard(
  root: Ctx2Node,
  scope: Ctx2Node,
  access?: Ctx2NodeReadPolicy,
): EvaluationReadGuard {
  const reads: { owner: Ctx2Node; key: string | number; child: Ctx2Node | null }[] = [];
  const firstReads: { owner: Ctx2Node; child: Ctx2Node | null }[] = [];
  const childOrders: { owner: Ctx2Node; children: readonly Ctx2Node[] }[] = [];
  const selections: { base: Ctx2Node; name: string; selected: Ctx2Node | null }[] = [];
  const resolvedNodes = new Set<Ctx2Node>();
  // Ctx2Node values are independent of structural children. Only terminal
  // values actually read by an expression participate in this check.
  const readValues = new Map<Ctx2Node, unknown>();
  const readShapes = new Map<Ctx2Node, ReturnType<Ctx2Node['getStructuralShape']>>();
  const assertOwned = (node: Ctx2Node): void => {
    if (attachedRoot(node) !== root) {
      throw new ExpressionEvaluationError('CTX2 evaluation read node was deleted or detached');
    }
    requireReadAccess(node, access);
  };
  const recordValue = (node: Ctx2Node, value: unknown): void => {
    assertOwned(node);
    if (!readValues.has(node)) {
      readValues.set(node, value);
      readShapes.set(node, node.getStructuralShape());
    }
  };
  const recordTree = (node: Ctx2Node): void => {
    recordValue(node, node.getValue());
    if (node.getStructuralShape() === undefined) return;
    const children = node.getChildren();
    childOrders.push({ owner: node, children });
    for (const child of children) recordTree(child);
  };
  return {
    recordMember(container, key, result) {
      if (!(container instanceof Ctx2Node)) return;
      if (result.found && !(result.value instanceof Ctx2Node)) {
        throw new ExpressionEvaluationError('CTX2 evaluation returned a non-node structural child');
      }
      assertOwned(container);
      if (result.found) assertOwned(result.value as Ctx2Node);
      reads.push({
        owner: container,
        key,
        child: result.found ? (result.value as Ctx2Node) : null,
      });
    },
    recordFirstChild(container, first) {
      if (!(container instanceof Ctx2Node) || (first !== null && !(first instanceof Ctx2Node))) {
        throw new ExpressionEvaluationError('Invalid CTX2 first-child selection');
      }
      assertOwned(container);
      if (first) assertOwned(first);
      firstReads.push({ owner: container, child: first });
    },
    recordChildren(container, children) {
      if (
        !(container instanceof Ctx2Node) ||
        !children.every((child) => child instanceof Ctx2Node)
      ) {
        throw new ExpressionEvaluationError(
          'CTX2 contextual collection returned non-node children',
        );
      }
      assertOwned(container);
      for (const child of children as readonly Ctx2Node[]) assertOwned(child);
      childOrders.push({ owner: container, children: children as readonly Ctx2Node[] });
    },
    recordValue(node, value) {
      if (node instanceof Ctx2Node) {
        recordValue(node, value);
      }
    },
    recordSelection(base, name, selected) {
      if (!(base instanceof Ctx2Node) || (selected !== null && !(selected instanceof Ctx2Node))) {
        throw new ExpressionEvaluationError('Invalid CTX2 alias or selector selection');
      }
      assertOwned(base);
      if (selected) assertOwned(selected);
      selections.push({ base, name, selected });
    },
    recordResolved(result, structuralOnly = false) {
      if (result.owner instanceof Ctx2Node) {
        assertOwned(result.owner);
        resolvedNodes.add(result.owner);
      }
      if (result.value instanceof Ctx2Node) {
        assertOwned(result.value);
        // A structural contextual function must not receive an unconstrained
        // global root or API request collection as a node capability.
        if (
          structuralOnly &&
          access &&
          (result.value === root || result.value === root.getChild('api'))
        ) {
          throw new ExpressionEvaluationError(
            'API CTX global root is not a request-scoped contextual argument',
          );
        }
        resolvedNodes.add(result.value);
        if (!structuralOnly) recordTree(result.value);
      }
    },
    validate() {
      validate(root, scope);
      assertOwned(scope); // Also invalidate literal-only async evaluations after owner teardown.
      for (const { owner, key, child } of reads) {
        assertOwned(owner);
        if (owner.getChild(key) !== child) {
          throw new ExpressionEvaluationError(
            'CTX2 evaluation structural read was replaced or rebound',
          );
        }
        if (child) assertOwned(child);
      }
      for (const { owner, child } of firstReads) {
        assertOwned(owner);
        if (owner.getFirstChild() !== child) {
          throw new ExpressionEvaluationError('CTX2 evaluation first child changed while awaiting');
        }
        if (child) assertOwned(child);
      }
      for (const { owner, children } of childOrders) {
        assertOwned(owner);
        const current = owner.getChildren();
        if (
          current.length !== children.length ||
          current.some((child, index) => child !== children[index])
        ) {
          throw new ExpressionEvaluationError(
            'CTX2 evaluation collection order or membership changed while awaiting',
          );
        }
      }
      for (const { base, name, selected } of selections) {
        assertOwned(base);
        // Resolve through CTX2's existing authority, not another alias table
        // or a duplicate Flow-step pointer traversal. An absent result is a
        // real observed selection: its later appearance must invalidate it.
        if (base.getNode(name) !== selected) {
          throw new ExpressionEvaluationError(
            'CTX2 evaluation alias or selector selection changed while awaiting',
          );
        }
      }
      for (const node of resolvedNodes) assertOwned(node);
      for (const [node, value] of readValues) {
        if (
          !Object.is(node.getValue(), value) ||
          node.getStructuralShape() !== readShapes.get(node)
        ) {
          throw new ExpressionEvaluationError('CTX2 evaluation read value changed while awaiting');
        }
      }
    },
  };
}

/**
 * Resolve one variable with a small local lifetime guard. Forward observed
 * reads to the enclosing async-evaluation guard, but validate only the new
 * reads here; the enclosing evaluator checks its full history at completion.
 * This avoids repeatedly scanning all prior reads for long expressions and
 * retains direct resolver safety even if a caller supplied a custom guard.
 */
function resolutionGuard(
  root: Ctx2Node,
  scope: Ctx2Node,
  enclosing?: EvaluationReadGuard,
  access?: Ctx2NodeReadPolicy,
): EvaluationReadGuard {
  const local = readGuard(root, scope, access);
  if (!enclosing) return local;
  return {
    recordMember(container, key, lookup) {
      local.recordMember(container, key, lookup);
      enclosing.recordMember(container, key, lookup);
    },
    recordFirstChild(container, first) {
      local.recordFirstChild?.(container, first);
      enclosing.recordFirstChild?.(container, first);
    },
    recordChildren(container, children) {
      local.recordChildren?.(container, children);
      enclosing.recordChildren?.(container, children);
    },
    recordValue(node, value) {
      local.recordValue?.(node, value);
      enclosing.recordValue?.(node, value);
    },
    recordSelection(base, name, selected) {
      local.recordSelection?.(base, name, selected);
      enclosing.recordSelection?.(base, name, selected);
    },
    recordResolved(result, structuralOnly) {
      local.recordResolved(result, structuralOnly);
      enclosing.recordResolved(result, structuralOnly);
    },
    validate() {
      local.validate();
    },
  };
}

function enrichResolution(result: ResolvedExpressionVariable): ResolvedExpressionVariable {
  if (!result.found || !(result.value instanceof Ctx2Node)) return result;
  // The member owner stays the true parent; ordinal and physical paths are
  // captured independently for Stage C's Type/Enum provenance.
  return { ...result, physicalRootPath: physicalPath(result.value) };
}

/** Optional lexical schema of one Entry record; never materializes CTX children. */
type Ctx2LocalFields = Readonly<{
  owner: Ctx2Node;
  definitions: Readonly<Record<string, Readonly<{ sensitive?: boolean }>>>;
}>;

function policy(
  root: Ctx2Node,
  guard: EvaluationReadGuard,
  access?: Ctx2NodeReadPolicy,
  localFields?: Ctx2LocalFields,
): ExpressionResolutionPolicy {
  const ensureAttached = (node: Ctx2Node): void => {
    if (attachedRoot(node) !== root) {
      throw new ExpressionEvaluationError('CTX2 evaluation encountered a foreign or detached node');
    }
  };
  return {
    allowTransparentValueFallback: false,
    // A nullish leaf node such as anonymous ctx.runtime.user is structurally
    // present but semantically null for optional traversal. Containers with
    // live children remain traversable regardless of their separate own value.
    isOptionalNullish(value) {
      if (!(value instanceof Ctx2Node)) return value === null || value === undefined;
      const own = value.getValue();
      // Optionality depends on the independent own value and child presence.
      // Retain both observations for async stale guards without scanning children.
      guard.recordValue?.(value, own);
      if ((own !== null && own !== undefined) || value.getStructuralShape() !== undefined)
        return false;
      const first = value.getFirstChild();
      guard.recordFirstChild?.(value, first);
      return first === null;
    },
    rootAliasName: 'ctx',
    lookupMember(container, key) {
      if (!(container instanceof Ctx2Node)) return { found: false };
      ensureAttached(container);
      const node = container.getChild(key);
      // Even an absent unowned API request key must not reveal existence
      // through a different missing-vs-denied result.
      if (access && container === root.getChild('api') && !node) {
        throw new ExpressionEvaluationError('API CTX read denied: outside the current request');
      }
      const lookup: MemberLookup = node === null ? { found: false } : { found: true, value: node };
      guard.recordMember(container, key, lookup);
      // Record the actual absent child for async stale-read validation. Only
      // the Entry's local lexical lookup may interpret a declared absence as null.
      if (
        container === localFields?.owner &&
        typeof key === 'string' &&
        Object.hasOwn(localFields.definitions, key)
      ) {
        if (localFields.definitions[key]?.sensitive)
          throw new ExpressionEvaluationError('Sensitive Entry Field is not available');
        if (!lookup.found) return { found: true, value: null };
      }
      return lookup;
    },
    ancestry(_root, scope) {
      if (!(scope instanceof Ctx2Node)) return null;
      ensureAttached(scope);
      const nodes: Ctx2Node[] = [];
      for (let current: Ctx2Node | null = scope; current; current = current.getParent()) {
        nodes.push(current);
        if (current === root) break;
      }
      return nodes.at(-1) === root ? nodes.reverse() : null;
    },
    lookupScope(name, _root, scope) {
      if (!(scope instanceof Ctx2Node)) return { found: false };
      ensureAttached(scope);
      // CTX2 is the sole alias/selector authority. All API request-specific
      // aliases must resolve from this request's lexical scope, not the root.
      const contextualApiAlias =
        root.getChild('api') &&
        (name === '$user' || name === '$runtime' || name === '$entities' || name === '$enums');
      const base = contextualApiAlias ? scope : name.startsWith('$') ? root : scope;
      const node = base.getNode(name);
      guard.recordSelection?.(base, name, node);
      return node ? { found: true, value: node } : { found: false };
    },
  };
}

/** Type provenance belongs to the ACTUAL reached live child. Never infer
 * an Enum from the operand's JS value, a raw parent snapshot or an alternate
 * alias with the same value. Stage B records this physical identity at lookup.
 */
function nativeEnumType(
  root: Ctx2Node,
  operand: EvaluatedSemanticOperand,
  cache?: Map<unknown, unknown>,
): string | undefined {
  const provenance = operand.provenance;
  if (
    !provenance ||
    provenance.kind !== 'member' ||
    !(provenance.owner instanceof Ctx2Node) ||
    !provenance.physicalRootPath
  )
    return undefined;
  if (cache?.has(provenance)) return cache.get(provenance) as string | undefined;
  const node = provenance.owner.getChild(provenance.member);
  if (!node || attachedRoot(node) !== root) return undefined;
  const physical = physicalPath(node);
  const expected = provenance.physicalRootPath;
  if (physical.length !== expected.length || physical.some((key, index) => key !== expected[index]))
    return undefined;
  const type = node.getType();
  const enumType = type.startsWith('enum.') ? type : undefined;
  cache?.set(provenance, enumType);
  return enumType;
}

/** Only live structural Enum children are definitions. A Ctx2Node's own JS
 * object value is independent of its children and must never stand in for them.
 * A missing root alias/catalogue simply means no name/code match.
 */
function nativeEnumValues(scope: Ctx2Node, type: string): Iterable<EnumCatalogueEntry> | null {
  const definition = scope.getNode('$enums')?.getChild(type.slice('enum.'.length));
  const values = definition?.getChild('values');
  if (!values) return null;
  return (function* (): Generator<EnumCatalogueEntry> {
    for (const entry of values.getChildren()) {
      // Actual registered entries are structural children, with live name/code
      // scalar nodes. Never inspect the entry's separate raw own JS value.
      const code = entry.getChild('value')?.getValue();
      const fallbackName = String(entry.getName());
      yield {
        value: code,
        name: () => {
          const name = entry.getChild('name')?.getValue();
          return typeof name === 'string' ? name : fallbackName;
        },
      };
    }
  })();
}

const describeNode = (value: unknown, access?: Ctx2NodeReadPolicy): EvalValueDescription =>
  value instanceof Ctx2Node
    ? {
        kind: 'stored',
        readValue: () => {
          // A structural value consumes its descendants; do not bypass scoped API authorization.
          const check = (node: Ctx2Node): void => {
            requireReadAccess(node, access);
            if (node.getStructuralShape() !== undefined)
              for (const child of node.getChildren()) check(child);
          };
          if (access) check(value);
          return value.snapshotValue();
        },
      }
    : { kind: 'ordinary', value };

/** Read-only CTX2 environment for the shared evaluator, including contextual
 * functions and direct node references. Step9/10 own reactive subscriptions
 * and publication; this environment performs no CTX writes. Typed Enum
 * operands share the same pair-aware algorithm with legacy CTX. */
export function createCtx2ReadScopedEnvironment(
  access?: Ctx2NodeReadPolicy,
  localFields?: Ctx2LocalFields,
): IEvalEnvironment {
  // Only an ordinary relative Field lookup in its owning calculation scope
  // receives the schema. Explicit CTX paths still observe actual children.
  const localSchema = (
    variable: ExpressionVariableNode,
    scope: Ctx2Node,
    relativeScopeOnly?: boolean,
  ): Ctx2LocalFields | undefined => {
    if (!localFields || !relativeScopeOnly || variable.absolute || scope !== localFields.owner)
      return undefined;
    const first = variable.members[0];
    const name = typeof first === 'object' && first.kind === 'resolved-path' ? first.member : first;
    return typeof name === 'string' && Object.hasOwn(localFields.definitions, name)
      ? localFields
      : undefined;
  };
  return {
    resolveRelatedField(value, origin, field, execution) {
      const { scope } = validate(execution.root, execution.scope);
      const catalogue = scope.getNode('$entities');
      if (!catalogue) throw new ExpressionEvaluationError('Entity catalogue unavailable.');
      requireReadAccess(catalogue, access);
      const entityNode = (key: string) =>
        catalogue.getChildren().find((node) => node.getChild('key')?.getValue() === key);
      const resolver = createRelatedFieldResolver(
        (member) => {
          const owner = member.owner;
          if (!(owner instanceof Ctx2Node) || typeof member.member !== 'string') return undefined;
          requireReadAccess(owner, access);
          const physicalField = owner.getChild(member.member);
          if (!physicalField || physicalField.getKind() !== 'field') return undefined;
          requireReadAccess(physicalField, access);
          const parent = owner.getParent();
          const isEntryData = (node: Ctx2Node | null | undefined) =>
            node?.getKind() === 'ui-data' && node.getParent()?.getKind() === 'ui-level';
          const itemOwner = parent?.getParent();
          const itemResources = itemOwner?.getParent();
          if (
            parent?.getName() === 'collectionItemDraft' &&
            (owner.getName() === 'current' || owner.getName() === 'original') &&
            (isEntryData(itemOwner) ||
              (itemResources?.getName() === 'ownedRecords' &&
                isEntryData(itemResources.getParent())))
          ) {
            // Inline item identity belongs to its exact root or owned scope.
            const key = parent.getChild('entityKey')?.getValue();
            return typeof key === 'string' ? key : undefined;
          }
          const ownedResources = parent?.getParent();
          if (
            ownedResources?.getName() === 'ownedRecords' &&
            ownedResources.getParent()?.getKind() === 'ui-data' &&
            ownedResources.getParent()?.getParent()?.getKind() === 'ui-level' &&
            (owner.getName() === 'current' || owner.getName() === 'original')
          ) {
            // The native host verified the relationship against the effective
            // catalogue before constructing these Fields.
            const key = parent?.getChild('entityKey')?.getValue();
            return typeof key === 'string' ? key : undefined;
          }
          const level = parent?.getParent();
          const entityName =
            parent?.getKind() === 'ui-data' && level?.getKind() === 'ui-level'
              ? level.getNode('.control.invocation.entityName')?.getValue()
              : owner.getName() === 'fields' && parent?.getName() === 'user'
                ? parent.getChild('entityName')?.getValue()
                : undefined;
          const key =
            typeof entityName === 'string'
              ? catalogue.getChild(entityName)?.getChild('key')?.getValue()
              : undefined;
          return typeof key === 'string' ? key : undefined;
        },
        (key) => {
          const node = entityNode(key);
          if (!node) return undefined;
          requireReadAccess(node, access);
          const metadata = node.getChild('metadata');
          if (!metadata) return undefined;
          return { ...(metadata.snapshotValue() as SysBOMetadata<SysBOEntity>), key };
        },
      );
      return resolver(value, origin, field, execution);
    },
    validateEvaluation(root, scope) {
      const nodes = validate(root, scope);
      requireReadAccess(nodes.scope, access);
    },
    createEvaluationGuard(root, scope) {
      const owned = validate(root, scope);
      return readGuard(owned.root, owned.scope, access);
    },
    retainContextNode(value) {
      if (!(value instanceof Ctx2Node)) return false;
      requireReadAccess(value, access);
      if (access && (value.getParent() === null || value === value.getNode('ctx.api'))) {
        throw new ExpressionEvaluationError(
          'API CTX global root is not a request-scoped contextual argument',
        );
      }
      return true;
    },
    createContextNavigation(root, scope, guard) {
      const owned = validate(root, scope);
      const live = (value: unknown): Ctx2Node | null => {
        if (!(value instanceof Ctx2Node)) return null;
        if (attachedRoot(value) !== owned.root) {
          throw new ExpressionEvaluationError(
            'CTX2 contextual function encountered a foreign or detached node',
          );
        }
        requireReadAccess(value, access);
        return value;
      };
      const lookup = (parent: Ctx2Node, key: string | number): Ctx2Node | null => {
        const child = parent.getChild(key);
        if (access && parent === owned.root.getChild('api') && !child) {
          throw new ExpressionEvaluationError('API CTX read denied: outside the current request');
        }
        if (child) requireReadAccess(child, access);
        guard?.recordMember(parent, key, child ? { found: true, value: child } : { found: false });
        return child;
      };
      return {
        first(node) {
          const parent = live(node);
          if (!parent) return null;
          const first = parent.getFirstChild();
          if (first) requireReadAccess(first, access);
          guard?.recordFirstChild?.(parent, first);
          return first;
        },
        children(node) {
          const parent = live(node);
          if (!parent) return [];
          const children = parent.getChildren();
          for (const child of children) requireReadAccess(child, access);
          guard?.recordChildren?.(parent, children);
          return children;
        },
        child(node, key) {
          const parent = live(node);
          if (!parent) return null;
          return lookup(parent, key);
        },
        keyedChild(node, id) {
          const parent = live(node);
          if (!parent) return null;
          const named = lookup(parent, id);
          if (named) return named;
          // Numeric child keys are distinct from named-collection ordinals.
          // The extra exact-key check prevents an absent ID `2` from selecting
          // the third unrelated row of a named collection.
          if (!/^(0|[1-9][0-9]*)$/.test(id)) return null;
          const numeric = Number(id);
          if (!Number.isSafeInteger(numeric)) return null;
          const candidate = lookup(parent, numeric);
          return candidate?.getName() === numeric ? candidate : null;
        },
        value(node) {
          const leaf = live(node);
          if (!leaf) return undefined;
          const value = leaf.getValue();
          guard?.recordValue?.(leaf, value);
          return value;
        },
      };
    },
    resolveVariable(variable, givenRoot, givenScope, options) {
      const { root, scope } = validate(givenRoot, givenScope);
      const guard = resolutionGuard(root, scope, options.evaluationGuard, access);
      const result = resolveExpressionVariable(
        canonicalAlias(variable),
        root,
        scope,
        options,
        policy(root, guard, access, localSchema(variable, scope, options.relativeScopeOnly)),
      );
      guard.recordResolved(result, options.structuralOnly === true);
      guard.validate();
      return enrichResolution(result);
    },
    async resolveVariableAsync(variable, givenRoot, givenScope, options) {
      const { root, scope } = validate(givenRoot, givenScope);
      const guard = resolutionGuard(root, scope, options.evaluationGuard, access);
      const result = await resolveExpressionVariableAsync(
        canonicalAlias(variable),
        root,
        scope,
        options,
        policy(root, guard, access, localSchema(variable, scope, options.relativeScopeOnly)),
      );
      // Revalidate the exact addresses read, not just the root/scope. In
      // particular, a deleted leaf has no reliable physicalRootPath to report.
      guard.recordResolved(result, options.structuralOnly === true);
      guard.validate();
      return enrichResolution(result);
    },
    prepareOperands(request) {
      // An explicit CTX2 environment must never borrow an unrelated root Type.
      const { root, scope } = validate(request.root, request.scope);
      return prepareEnumEqualityOperands(request, {
        enumTypeOf: (operand, cache) => nativeEnumType(root, operand, cache),
        enumValues: (type) => nativeEnumValues(scope, type),
      });
    },
    describeValue(value) {
      if (value instanceof Ctx2Node) requireReadAccess(value, access);
      return describeNode(value, access);
    },
    diagnosticPathOf(root, target) {
      if (!(root instanceof Ctx2Node) || !(target instanceof Ctx2Node)) return null;
      try {
        return attachedRoot(target) === root ? target.getPath() : null;
      } catch {
        return null;
      }
    },
  };
}

/** Unrestricted original environment, used by UIS and existing CTX2 consumers. */
export const ctx2EvalEnvironment: IEvalEnvironment = createCtx2ReadScopedEnvironment();
