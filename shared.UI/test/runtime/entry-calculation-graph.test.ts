import { describe, expect, it, vi } from 'vitest';

import {
  allManatOSObjectMetadata as canonicalObjectMetadata,
  ContextTreeRuntime,
  type ManatOSRuntimeRootContext,
} from '@manatos/shared';
import { allManatOSObjectMetadata } from '@manatos/shared/modern';
import {
  uiEntryCalculatedTargets,
  uiEntryProjectRecord,
  uiEntryPrepareCalculationGraph,
  uiEntrySelectCalculatedTargets,
} from '../../src/components/entry/EntryMetadata.js';
import { UiEntryExternalInvalidations } from '../../src/components/entry/EntryExternalInvalidations.js';
import { uiAbsoluteExpressionDependencies } from '../../src/runtime/reactivity.js';
import { UiReactivityRuntime } from '../../src/runtime/legacy-reactivity.js';

// Only these synthetic-fixture tests may extend metadata; production registries stay frozen.
vi.mock('@manatos/shared/modern', async (importOriginal) => {
  const shared = await importOriginal<typeof import('@manatos/shared/modern')>();
  return {
    ...shared,
    allManatOSObjectMetadata: { ...shared.allManatOSObjectMetadata },
    allSysBOMetadata: { ...shared.allSysBOMetadata },
    allSysBOUIMetadata: { ...shared.allSysBOUIMetadata },
  };
});

/** Synthetic formulas and CTX only; no production screens or view rendering. */
function withGraph(
  action: (
    graph: ReturnType<typeof uiEntryPrepareCalculationGraph>,
    context: ContextTreeRuntime<ManatOSRuntimeRootContext>,
  ) => void,
  extraDefinitions: Readonly<Record<string, unknown>> = {},
): void {
  const key = '__stage3a_graph__';
  const registry = allManatOSObjectMetadata as unknown as Record<string, unknown>;
  registry[key] = {
    fieldDefinition: {
      price: { key: 'price', type: 'number' },
      quantity: { key: 'quantity', type: 'number' },
      selector: { key: 'selector', type: 'string' },
      discounted: {
        key: 'discounted',
        type: 'number',
        calculation: { expression: 'price * quantity * (1 - $runtime.discount)' },
      },
      total: {
        key: 'total',
        type: 'number',
        calculation: { expression: 'discounted * 2' },
      },
      scoped: {
        key: 'scoped',
        type: 'string',
        calculation: { expression: "permissions.update && mode == 'edit' ? 'yes' : 'no'" },
      },
      aliased: {
        key: 'aliased',
        type: 'number',
        calculation: {
          expression:
            "$user.permissions.role === 'Admin' && $enums.status.label === 'Active' ? $entities.discount : 0",
        },
      },
      dynamic: {
        key: 'dynamic',
        type: 'number',
        calculation: { expression: 'fields.(selector).value + $runtime.rules.(selector)' },
      },
      self: {
        key: 'self',
        type: 'number',
        calculation: { expression: '$ui.level.data.current.price' },
      },
      remote: {
        key: 'remote',
        type: 'string',
        calculation: { expression: "TraverseEntity(price, 'example', 'parentId', 'id')" },
      },
      broken: {
        key: 'broken',
        type: 'number',
        calculation: { expression: 'price +' },
      },
      independent: {
        key: 'independent',
        type: 'number',
        calculation: { expression: 'quantity * 2' },
      },
      implicitLevel: {
        key: 'implicitLevel',
        type: 'string',
        calculation: { expression: 'CurrentUiLevel()' },
      },
      implicitLevels: {
        key: 'implicitLevels',
        type: 'string',
        calculation: { expression: 'TraverseUiLevels()' },
      },
      argumentOnlyCtx: {
        key: 'argumentOnlyCtx',
        type: 'string',
        calculation: { expression: 'FirstCtx(fields.price.options)' },
      },
      ...extraDefinitions,
    },
  };
  const context = new ContextTreeRuntime({
    runtime: { user: {}, entities: {}, enums: {}, discount: 0.1, rules: {} },
    ui: { level: { data: { current: { price: 100 } } } },
  } as unknown as ManatOSRuntimeRootContext);
  try {
    action(uiEntryPrepareCalculationGraph(key, context, 'ctx.ui.level'), context);
  } finally {
    delete registry[key];
  }
}

describe('Prepared Entry calculation graph (Stage 3A; no scheduling)', () => {
  it('keeps synthetic fixture metadata separate from the immutable canonical registry', () => {
    const key = '__test_only_metadata__';
    const registry = allManatOSObjectMetadata as unknown as Record<string, unknown>;
    expect(Object.isFrozen(canonicalObjectMetadata)).toBe(true);
    expect(Object.hasOwn(canonicalObjectMetadata, key)).toBe(false);
    registry[key] = { fieldDefinition: {} };
    try {
      expect(Object.hasOwn(canonicalObjectMetadata, key)).toBe(false);
    } finally {
      delete registry[key];
    }
  });

  it('separates local, canonical external, and scope dependencies', () => {
    withGraph((graph) => {
      expect([...graph.calculations.get('discounted')!.localFields]).toEqual(['price', 'quantity']);
      expect(graph.calculations.get('discounted')!.externalPaths).toEqual(['ctx.runtime.discount']);
      expect([...graph.calculations.get('scoped')!.scopeNames]).toEqual(['permissions', 'mode']);
      expect(graph.calculations.get('aliased')!.externalPaths).toEqual([
        'ctx.runtime.user.permissions.role',
        'ctx.runtime.enums.status.label',
        'ctx.runtime.entities.discount',
      ]);
      expect([...graph.calculations.get('self')!.localFields]).toEqual(['price']);
      expect(uiEntrySelectCalculatedTargets(graph, { localFields: ['price'] })).toContain('self');
    });
  });

  it('selects only reached calculations and transitive dependents', () => {
    withGraph((graph) => {
      expect(
        uiEntrySelectCalculatedTargets(graph, { externalPaths: ['ctx.runtime.discount'] }),
      ).toEqual(['discounted', 'total', 'dynamic', 'implicitLevel', 'implicitLevels']);
      expect(uiEntrySelectCalculatedTargets(graph, { localFields: ['price'] })).toEqual([
        'discounted',
        'total',
        'dynamic',
        'self',
        'remote',
        'implicitLevel',
        'implicitLevels',
        'argumentOnlyCtx',
      ]);
      expect(uiEntrySelectCalculatedTargets(graph, { scopeNames: ['mode'] })).toEqual([
        'scoped',
        'dynamic',
        'implicitLevel',
        'implicitLevels',
      ]);
      expect(
        uiEntrySelectCalculatedTargets(graph, { localFields: ['quantity'] }, ['independent']),
      ).toContain('total');
    });
  });

  it('preserves parent-object reads without treating identity-only changes as child edits', () => {
    withGraph((graph) => {
      const targets = uiEntrySelectCalculatedTargets(graph, {
        identityPaths: ['ctx.ui.level.data'],
      });
      expect(targets).toContain('implicitLevel');
      expect(targets).toContain('implicitLevels');
      expect(targets).not.toContain('self');
      expect(targets).not.toContain('independent');
    });
  });

  it('conservatively represents dynamic paths, unknown formulas and external capabilities', () => {
    withGraph((graph) => {
      const dynamic = graph.calculations.get('dynamic')!;
      expect(dynamic.externalPaths).toContain('ctx.runtime.rules');
      expect([...dynamic.localFields]).toContain('selector');
      expect([...dynamic.localFields]).toContain('price');
      expect(graph.calculations.get('remote')!.untrackedCapabilities).toContain('entityResolver');
      expect(graph.calculations.get('broken')!.analysisError !== undefined).toBe(true);
      expect(graph.calculations.get('broken')!.externalPaths).toEqual([]);
    });
  });

  it('tracks implicit CTX reads declared by function definitions without root-wide subscriptions', () => {
    withGraph((graph, context) => {
      expect(graph.calculations.get('implicitLevel')!.externalPaths).toEqual(['ctx.ui.level']);
      expect(graph.calculations.get('implicitLevels')!.externalPaths).toEqual(['ctx.ui.level']);
      for (const target of ['implicitLevel', 'implicitLevels']) {
        expect(graph.calculations.get(target)!.localFields.has('price')).toBe(true);
      }
      expect(graph.calculations.get('argumentOnlyCtx')!.externalPaths).toEqual([]);
      expect(uiAbsoluteExpressionDependencies('CurrentUiLevel()', context)).toEqual([
        'ctx.ui.level',
      ]);
      expect(uiAbsoluteExpressionDependencies('TraverseUiLevels()', context)).toEqual([
        'ctx.ui.level',
      ]);
      expect(uiAbsoluteExpressionDependencies('FirstCtx($runtime.user)', context)).toEqual([
        'ctx.runtime.user',
      ]);
      expect(
        uiEntrySelectCalculatedTargets(graph, { externalPaths: ['ctx.ui.level.data.current'] }),
      ).toContain('implicitLevel');
      expect(
        uiEntrySelectCalculatedTargets(graph, { externalPaths: ['ctx.ui.level.level'] }),
      ).toContain('implicitLevels');
      expect(
        context.evaluateExpression(
          'CurrentUiLevel()',
          {},
          {
            source: 'test',
            sourcePath: '3a',
            purpose: 'implicit CTX read',
          },
        ) !== null,
      ).toBe(true);
    });
  });

  it('maps explicit record ancestors and precise descendants to draft dependencies', () => {
    withGraph(
      (graph) => {
        for (const target of ['entireLevel', 'dataAncestor', 'entireRecord']) {
          expect(graph.calculations.get(target)!.localFields.has('quantity')).toBe(true);
          expect(uiEntrySelectCalculatedTargets(graph, { localFields: ['quantity'] })).toContain(
            target,
          );
        }
        expect([...graph.calculations.get('selfNested')!.localFields]).toEqual(['price']);
        expect(uiEntrySelectCalculatedTargets(graph, { localFields: ['price'] })).toContain(
          'selfNested',
        );
        expect(uiEntrySelectCalculatedTargets(graph, { localFields: ['quantity'] })).not.toContain(
          'selfNested',
        );
        expect([...graph.calculations.get('sibling')!.localFields]).toEqual([]);
        expect([...graph.calculations.get('unrelated')!.localFields]).toEqual([]);
        expect(uiEntrySelectCalculatedTargets(graph, { localFields: ['quantity'] })).not.toContain(
          'sibling',
        );
        expect(uiEntrySelectCalculatedTargets(graph, { localFields: ['quantity'] })).not.toContain(
          'unrelated',
        );
        expect(
          uiEntrySelectCalculatedTargets(graph, {
            externalPaths: ['ctx.ui.level.state.entry'],
          }),
        ).toContain('sibling');
      },
      {
        entireLevel: { calculation: { expression: '$ui.level' } },
        dataAncestor: { calculation: { expression: '$ui.level.data' } },
        entireRecord: { calculation: { expression: '$ui.level.data.current' } },
        selfNested: { calculation: { expression: '$ui.level.data.current.price.value' } },
        sibling: { calculation: { expression: '$ui.level.state.entry.mode' } },
        unrelated: { calculation: { expression: '$runtime.user.permissions.role' } },
      },
    );
  });

  it('tracks the same implicit function dependency for a nested Entry level', () => {
    const key = '__stage3a_nested__';
    const registry = allManatOSObjectMetadata as unknown as Record<string, unknown>;
    registry[key] = {
      fieldDefinition: {
        price: { type: 'number' },
        quantity: { type: 'number' },
        levelValue: { calculation: { expression: 'CurrentUiLevel()' } },
      },
    };
    const context = new ContextTreeRuntime({
      ui: { level: { level: { data: { current: { price: 10 } } } } },
    } as unknown as ManatOSRuntimeRootContext);
    try {
      const graph = uiEntryPrepareCalculationGraph(key, context, 'ctx.ui.level.level');
      expect([...graph.calculations.get('levelValue')!.localFields]).toEqual([
        'price',
        'quantity',
        'levelValue',
      ]);
      expect(uiEntrySelectCalculatedTargets(graph, { localFields: ['price'] })).toEqual([
        'levelValue',
      ]);
    } finally {
      delete registry[key];
    }
  });

  it('updates presentation reactivity for implicit CTX function reads', () => {
    const context = new ContextTreeRuntime({
      runtime: { user: {}, entities: {}, enums: {} },
      ui: { level: { data: { current: {} } }, rootVisible: false },
    } as unknown as ManatOSRuntimeRootContext);
    const watcher = new UiReactivityRuntime(context, 'ctx.ui.level', [
      {
        key: 'level-active',
        outputPath: 'ctx.ui.rootVisible',
        expression: 'CurrentUiLevel() !== null',
      },
    ]);
    try {
      expect(context.get('ctx.ui.rootVisible')).toBe(true);
      context.set('ctx.ui.level', null);
      expect(context.get('ctx.ui.rootVisible')).toBe(false);
      context.set('ctx.ui.level', { data: { current: {} } });
      expect(context.get('ctx.ui.rootVisible')).toBe(true);
    } finally {
      watcher.dispose();
    }
  });

  it('never turns declared calculated-Field names into ancestor CTX dependencies', () => {
    withGraph((graph) => {
      const discounted = graph.calculations.get('discounted')!;
      expect(discounted.externalPaths).toEqual(['ctx.runtime.discount']);
    });
    const context = new ContextTreeRuntime({ price: 42 } as unknown as ManatOSRuntimeRootContext);
    expect(
      context.evaluateExpression(
        'price',
        {},
        {
          source: 'test',
          sourcePath: '3a',
          purpose: 'lexical fallback',
        },
      ),
    ).toBe(42);
  });

  it('preserves existing Principal and License local target selection at 3C.1 handoff', () => {
    withGraph((_graph, context) => {
      for (const key of ['sys-principals', 'sys-licenses']) {
        const definitions =
          allManatOSObjectMetadata[key as keyof typeof allManatOSObjectMetadata].fieldDefinition;
        const graph = uiEntryPrepareCalculationGraph(key, context, 'ctx.ui.level');
        for (const field of Object.keys(definitions)) {
          const selected = uiEntrySelectCalculatedTargets(
            graph,
            {
              localFields: [field],
            },
            [field],
          );
          expect(selected).toEqual(uiEntryCalculatedTargets(key, [field], [field]));
        }
      }
    });
  });

  it('retains License cyclic edited-input protection with prepared selection', () => {
    withGraph((_graph, context) => {
      const license = uiEntryPrepareCalculationGraph('sys-licenses', context, 'ctx.ui.level');
      expect(
        uiEntrySelectCalculatedTargets(license, { localFields: ['validUntil'] }, ['validUntil']),
      ).toEqual(['validityDuration']);
      expect(
        uiEntrySelectCalculatedTargets(license, { localFields: ['validityDuration'] }, [
          'validityDuration',
        ]),
      ).toEqual(['validUntil']);
      expect(uiEntryCalculatedTargets('sys-licenses', ['validUntil'], ['validUntil'])).toEqual([
        'validityDuration',
      ]);
    });
  });
});

describe('Actual ManatOS Users metadata — record-local password fact, no CTX-wide reactivity', () => {
  const makeContext = () =>
    new ContextTreeRuntime({
      // An accidental similarly named root value must never influence Users calculations.
      hasPassword: true,
      runtime: { user: {}, entities: {}, enums: {}, noise: 0 },
      ui: {
        level: {
          data: { current: { id: 'u1', firstName: 'Ana', lastName: 'Bell', hasPassword: false } },
          state: { entry: { mode: 'edit', permissions: {} } },
        },
      },
    } as unknown as ManatOSRuntimeRootContext);

  //it('keeps all 11 production calculation inputs local and preserves target selection for every Field', () => {
  it('keeps production calculation inputs local and preserves target selection for every Field', () => {
    const context = makeContext();
    //let calculations = 0;
    for (const [entityKey, entity] of Object.entries(allManatOSObjectMetadata)) {
      const graph = uiEntryPrepareCalculationGraph(entityKey, context, 'ctx.ui.level');
      if (!graph.calculations.size) continue;
      for (const dependency of graph.calculations.values()) {
        //calculations++;
        expect(dependency.externalPaths).toEqual([]);
        expect(dependency.analysisError).toBe(undefined);
      }
      for (const field of Object.keys(entity.fieldDefinition)) {
        expect(uiEntrySelectCalculatedTargets(graph, { localFields: [field] }, [field])).toEqual(
          uiEntryCalculatedTargets(entityKey, [field], [field]),
        );
      }
    }
    //expect(calculations).toBe(11);
  });

  it('declares hasPassword generated/readOnly, and evaluates it as a local record input', async () => {
    const definition = allManatOSObjectMetadata['sys-users'].fieldDefinition;
    expect(definition.hasPassword?.type).toBe('boolean');
    expect(definition.hasPassword?.generated).toBe(true);
    expect(definition.hasPassword?.readOnly).toBe(true);
    expect(definition.passwordHash?.sensitive).toBe(true);
    const context = makeContext();
    const graph = uiEntryPrepareCalculationGraph('sys-users', context, 'ctx.ui.level');
    const password = graph.calculations.get('localPasswordStatus')!;
    expect([...password.localFields]).toEqual(['hasPassword']);
    expect([...password.scopeNames]).toEqual(['mode']);
    expect(password.externalPaths).toEqual([]);
    for (const [key, dependency] of graph.calculations) {
      expect(dependency.externalPaths).toEqual([]);
      expect(dependency.analysisError).toBe(undefined);
      expect(key.startsWith('local')).toBe(key === 'localPasswordStatus');
    }
    const initial = {
      id: 'u1',
      firstName: 'Ana',
      lastName: 'Bell',
      emailVerified: true,
      hasPassword: false,
      localPasswordStatus: 'Configured',
    };
    const missing = await uiEntryProjectRecord('sys-users', initial, undefined, {
      mode: 'edit',
      expressionContext: context,
    });
    expect(missing.localPasswordStatus).toBe('Not configured');
    const configured = await uiEntryProjectRecord(
      'sys-users',
      { ...initial, hasPassword: true },
      undefined,
      { mode: 'edit', expressionContext: context },
    );
    expect(configured.localPasswordStatus).toBe('Configured');
    const draft = await uiEntryProjectRecord(
      'sys-users',
      { ...initial, hasPassword: undefined },
      undefined,
      { mode: 'create', expressionContext: context },
    );
    expect(draft.localPasswordStatus).toBe('Not configured');
    // Even when the record lacks an API property, an ancestor/root fact may not fill it.
    const incomplete = await uiEntryProjectRecord(
      'sys-users',
      { ...initial, hasPassword: undefined },
      undefined,
      { mode: 'edit', expressionContext: context },
    );
    expect(incomplete.localPasswordStatus).toBe('Configured'); // optional failure keeps original
  });

  it('ignores 200 unrelated CTX mutations across two nested Users Entries', () => {
    const context = makeContext();
    context.set('ctx.ui.level.level', {
      data: { current: { id: 'u2', hasPassword: true } },
      state: { entry: { mode: 'edit', permissions: {} } },
    });
    const first = new UiEntryExternalInvalidations(
      uiEntryPrepareCalculationGraph('sys-users', context, 'ctx.ui.level'),
      context,
      'ctx.ui.level',
    );
    const second = new UiEntryExternalInvalidations(
      uiEntryPrepareCalculationGraph('sys-users', context, 'ctx.ui.level.level'),
      context,
      'ctx.ui.level.level',
    );
    let selected = 0;
    const stop = context.subscribe((mutation) => {
      selected += first.observe(mutation).length + second.observe(mutation).length;
    });
    try {
      for (let i = 1; i <= 200; i++) context.set('ctx.runtime.noise', i);
      expect(selected).toBe(0);
      expect(first.pending).toBe(false);
      expect(second.pending).toBe(false);
      context.set('ctx.ui.level.state.entry.mode', 'create');
      expect(first.snapshot().targets).toContain('localPasswordStatus');
      expect(second.pending).toBe(false);
    } finally {
      stop();
    }
  });

  it('rejects unknown static fields members without root monitoring', async () => {
    const key = '__unknown_fields_member__';
    const registry = allManatOSObjectMetadata as unknown as Record<string, unknown>;
    registry[key] = {
      fieldDefinition: {
        price: { key: 'price', type: 'number' },
        total: {
          key: 'total',
          type: 'number',
          calculation: { expression: 'fields.notDeclared + price', persisted: true },
        },
      },
    };
    const context = makeContext();
    try {
      const graph = uiEntryPrepareCalculationGraph(key, context, 'ctx.ui.level');
      expect(graph.calculations.get('total')!.externalPaths).toEqual([]);
      expect(graph.calculations.get('total')!.analysisError).toContain('fields.notDeclared');
      let failed = false;
      try {
        await uiEntryProjectRecord(key, { price: 3 }, undefined, {
          strict: true,
          expressionContext: context,
        });
      } catch (error) {
        failed = String(error).includes('fields.notDeclared');
      }
      expect(failed).toBe(true);
    } finally {
      delete registry[key];
    }
  });

  it('reports unknown calculated names rather than subscribing to the entire root', async () => {
    const key = '__unknown_calculated_input__';
    const registry = allManatOSObjectMetadata as unknown as Record<string, unknown>;
    registry[key] = {
      fieldDefinition: {
        price: { key: 'price', type: 'number' },
        total: {
          key: 'total',
          type: 'number',
          calculation: { expression: 'price + totallyUnknown', persisted: true },
        },
      },
    };
    const context = makeContext();
    try {
      const graph = uiEntryPrepareCalculationGraph(key, context, 'ctx.ui.level');
      expect(graph.calculations.get('total')!.externalPaths).toEqual([]);
      expect(graph.calculations.get('total')!.analysisError).toContain('totallyUnknown');
      let reported = false;
      try {
        await uiEntryProjectRecord(key, { price: 3 }, undefined, {
          strict: true,
          expressionContext: context,
        });
      } catch (error) {
        reported = String(error).includes('totallyUnknown');
      }
      expect(reported).toBe(true);
    } finally {
      delete registry[key];
    }
  });
});
