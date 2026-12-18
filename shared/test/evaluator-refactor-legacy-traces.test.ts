import { describe, expect, it } from 'vitest';
import {
  ContextTreeRuntime,
  CtxEvalEnvironment,
  MODERN_CTX_ALIASES,
  compileExpression,
  evaluateCompiledExpression,
  evaluateCompiledExpressionAsync,
  evaluateExpression,
  evaluateExpressionAsync,
  recordEvalEnvironment,
  type EvaluatedSemanticOperand,
  type OperandPreparationRequest,
} from '../src/index.js';
import { validateOperandPreparationResult } from '../src/expressions/operand-preparation-runtime.js';

/**
 * Permanent synthetic characterization of results and mutation traces collected
 * during the evaluator refactor. Expectations were checked against the real
 * pre-refactor runtime, not a second implementation of CTX event routing.
 *
 * This file NEVER changes production CTX mutation/alias behavior. Cases which
 * superseded by approved architecture changes use positive current-contract
 * tests; deliberately pending 04C integration is characterized separately.
 */
const caller = {
  source: 'test' as const,
  purpose: 'evaluator refactor historical trace contracts',
};
const execution = (root: unknown, scope: unknown) => ({
  owner: 'legacy-trace-test',
  root,
  scope,
  capabilities: [] as const,
});

const mutationCases = [
  ['ctx.rows[0]', ['ctx.rows*', 'ctx.rows[0]', 'ctx.rows[0]*', 'ctx.rows[0].status*']],
  ['ctx.rows["0"]', ['ctx.rows*', 'ctx.rows["0"]', 'ctx.rows["0"]*']],
  ['ctx.rows[1]', ['ctx.rows*', 'ctx.rows[1]', 'ctx.rows[1]*', 'ctx.rows[1].status*']],
  ['ctx.rows["1"]', ['ctx.rows*', 'ctx.rows["1"]', 'ctx.rows["1"]*']],
  ['ctx.rows[9]', ['ctx.rows*']],
  ['ctx.rows["9"]', ['ctx.rows*']],
  ['ctx.settings.a', ['ctx.settings*', 'ctx.settings.a', 'ctx.settings.a*']],
  ['ctx.settings["a"]', ['ctx.settings*', 'ctx.settings.a', 'ctx.settings.a*']],
  ['ctx.settings.missing', ['ctx.settings*']],
  [
    'ctx.groups[0].children[0]',
    [
      'ctx.groups*',
      'ctx.groups[0].children*',
      'ctx.groups[0].children[0]',
      'ctx.groups[0].children[0]*',
    ],
  ],
] as const;

const observedPaths = [
  'ctx.rows',
  'ctx.rows[0]',
  'ctx.rows["0"]',
  'ctx.rows[0].status',
  'ctx.rows[1]',
  'ctx.rows[1].status',
  'ctx.rows["1"]',
  'ctx.rows[2]',
  'ctx.settings',
  'ctx.settings.a',
  'ctx.groups',
  'ctx.groups[0].children',
  'ctx.groups[0].children[0]',
] as const;

describe('permanent source-baseline CTX read/write/event trace characterization', () => {
  it('preserves all 20 historical delete-subscription traces including an inherited origin', async () => {
    for (const [path, expectedObservers] of mutationCases)
      for (const inherited of [false, true]) {
        const root = {
          rows: [{ status: 'A' }, { status: 'B' }, { status: 'C' }],
          settings: { a: 1, b: 2 },
          groups: [{ children: [{ v: 1 }, { v: 2 }] }],
        };
        const tree = new ContextTreeRuntime(root);
        for (const index of [0, 1, 2]) {
          tree.registerDeclaredType(`ctx.rows[${index}].status`, `enum.N${index}`);
          tree.registerDeclaredType(`ctx.rows["${index}"].status`, `enum.Q${index}`);
        }
        tree.registerDeclaredType('ctx.settings.a', 'number');
        const delivered: string[] = [];
        const mutations: Array<{
          path: string;
          paths: readonly string[];
          origin: string | null;
          revision: number;
        }> = [];
        for (const watched of observedPaths)
          for (const recursive of [false, true]) {
            tree.subscribe(
              (mutation) => {
                delivered.push(`${watched}${recursive ? '*' : ''}`);
                mutations.push({
                  path: mutation.path,
                  paths: mutation.paths,
                  origin: mutation.originPath,
                  revision: mutation.revision,
                });
              },
              { path: watched, recursive },
            );
          }
        const publish = () => tree.delete(path);
        if (inherited) tree.withOriginPath('ctx.values.source', publish);
        else publish();
        await Promise.resolve();
        expect(delivered).toEqual([...expectedObservers]);
        expect(tree.revision).toBe(1); // Historical no-op deletions also publish: defer their redesign.
        for (const mutation of mutations) {
          expect(mutation).toEqual({
            path: tree.canonicalPath(path),
            paths: [tree.canonicalPath(path)],
            origin: inherited ? 'ctx.values.source' : tree.canonicalPath(path),
            revision: 1,
          });
        }
        if (path === 'ctx.rows[0]') {
          expect(root.rows.map((item) => item.status)).toEqual(['B', 'C']);
          expect(tree.declaredTypeOfPath(['rows', 0, 'status'])).toBeUndefined();
          expect(tree.declaredTypeOfPath(['rows', '0', 'status'])).toBe('enum.Q0');
          expect(tree.declaredTypeOfPath(['rows', 1, 'status'])).toBe('enum.N1');
        }
        if (path === 'ctx.rows["0"]') {
          expect(root.rows.length).toBe(3);
          expect(0 in root.rows).toBe(false);
          expect(tree.declaredTypeOfPath(['rows', 0, 'status'])).toBe('enum.N0');
          expect(tree.declaredTypeOfPath(['rows', '0', 'status'])).toBeUndefined();
        }
      }
  });

  it('reads existing CTX aliases in owning sync/async evaluators without writing CTX', async () => {
    const root = {
      runtime: { entities: { A: { id: 7 } }, enums: {}, user: { id: 'CTX-user' } },
      user: { id: 'shadow-user' },
      entities: { A: { id: 9 } },
    };
    const tree = new ContextTreeRuntime(root);
    expect((root as Record<symbol, unknown>)[MODERN_CTX_ALIASES]).toBe(true);
    const before = JSON.stringify(root);
    const events: unknown[] = [];
    tree.subscribe((event) => events.push(event));
    for (const [expression, expected] of [
      ['$entities.A.id', 7],
      ['$user.id', 'CTX-user'],
      ['$.runtime.user.id', 'CTX-user'],
    ] as const) {
      expect(tree.evaluateExpression(expression, root, caller)).toBe(expected);
      expect(await tree.evaluateExpressionAsync(expression, execution(root, root), caller)).toBe(
        expected,
      );
    }
    expect(JSON.stringify(root)).toBe(before);
    expect(tree.revision).toBe(0);
    expect(events).toEqual([]);
    // This assertion concerns an explicitly selected record environment, not
    // the implicit direct generic evaluation entry point (R2 is now restored).
    expect(
      evaluateExpression('user.id', root, root, caller, { environment: recordEvalEnvironment }),
    ).toBe('shadow-user');
  });

  it('keeps core Enum preparation observational across a 512-case mixed-index matrix', () => {
    const leaf = { status: 'Active' };
    const root = {
      rows: [{ children: [{ rows: [{ children: [leaf] }] }] }],
      enums: {
        Status: {
          values: {
            a: { name: 'Active', value: 1 },
            b: { name: 'Paused', value: 2 },
            c: { name: 'Active', value: 3 },
          },
        },
      },
    };
    const tree = new ContextTreeRuntime(root);
    tree.registerDeclaredType('ctx.rows[0].children[0].rows[0].children[0].status', 'enum.Status');
    const env = new CtxEvalEnvironment(tree);
    const start = JSON.stringify(root);
    const events: unknown[] = [];
    tree.subscribe((event) => events.push(event));
    let count = 0;
    for (let mask = 0; mask < 16; mask += 1) {
      const indexes = Array.from({ length: 4 }, (_, index) =>
        mask & (1 << index) ? '["0"]' : '[0]',
      );
      const path = `$.rows${indexes[0]}.children${indexes[1]}.rows${indexes[2]}.children${indexes[3]}.status`;
      const variable = compileExpression(path).ast;
      if (variable.kind !== 'variable') throw new Error('Expected variable AST');
      const resolved = env.resolveVariable(variable, root, root, {});
      expect(resolved.found).toBe(true);
      expect(resolved.value).toBe('Active');
      for (const code of [1, 2, 3, 999])
        for (const operation of ['==', '!=', '===', '!==']) {
          for (const reverse of [false, true]) {
            const provenance = {
              kind: 'member' as const,
              owner: resolved.owner,
              member: resolved.member!,
              ...(resolved.rootPath ? { rootPath: resolved.rootPath } : {}),
              ...(resolved.physicalRootPath ? { physicalRootPath: resolved.physicalRootPath } : {}),
            };
            const member: EvaluatedSemanticOperand = { value: resolved.value, provenance };
            const other: EvaluatedSemanticOperand = { value: code };
            const operands: readonly EvaluatedSemanticOperand[] = reverse
              ? [other, member]
              : [member, other];
            const request: OperandPreparationRequest = {
              root,
              scope: root,
              operation,
              intent: { kind: 'equality' },
              operands,
            };
            const prepared = validateOperandPreparationResult(
              request,
              env.prepareOperands(request),
            );
            const values =
              prepared?.kind === 'values'
                ? prepared.values
                : operands.map((operand) => operand.value);
            const equal = values[0] === values[1];
            const result = operation === '!=' || operation === '!==' ? !equal : equal;
            const legacy = tree.evaluateExpression(
              reverse ? `${code} ${operation} ${path}` : `${path} ${operation} ${code}`,
              root,
              caller,
            );
            expect(result).toBe(legacy);
            count += 1;
          }
        }
    }
    expect(count).toBe(512);
    expect(tree.revision).toBe(0);
    expect(events).toEqual([]);
    expect(JSON.stringify(root)).toBe(start);
  });
});

describe('historical R2 compatibility and approved R3/R4 contracts', () => {
  it('R2: restores only historical $entities/$enums/$user CTX path spellings without changing ordinary members or events', () => {
    const root = {
      runtime: {
        entities: { A: { id: 7 } },
        enums: { Status: { Active: 1 } },
        user: { id: 'CTX-user' },
      },
      entities: { A: { id: 9 } },
      user: { id: 'shadow-user' },
      $user: { id: 'literal-dollar-user' },
      $unknown: { id: 'literal-unknown' },
    };
    const tree = new ContextTreeRuntime(root);
    const cases = [
      ['$entities', 'ctx.runtime.entities', root.runtime.entities],
      ['$entities.A.id', 'ctx.runtime.entities.A.id', 7],
      ['$enums.Status.Active', 'ctx.runtime.enums.Status.Active', 1],
      ['$user.id', 'ctx.runtime.user.id', 'CTX-user'],
      ['$.user.id', 'ctx.runtime.user.id', 'CTX-user'],
      ['ctx.$user.id', 'ctx.$user.id', 'literal-dollar-user'],
      ['ctx.$unknown.id', 'ctx.$unknown.id', 'literal-unknown'],
      ['ctx.runtime.user.id', 'ctx.runtime.user.id', 'CTX-user'],
    ] as const;
    for (const [path, canonical, expected] of cases) {
      expect(tree.canonicalPath(path)).toBe(canonical);
      expect(tree.get(path)).toBe(expected);
    }
    const before = JSON.stringify(root);
    const events: Array<{
      revision: number;
      kind: string;
      path: string;
      paths: readonly string[];
      origin: string | null;
    }> = [];
    tree.subscribe((event) =>
      events.push({
        revision: event.revision,
        kind: event.kind,
        path: event.path,
        paths: event.paths,
        origin: event.originPath,
      }),
    );
    tree.set('$user.id', 'updated-user');
    expect(root.runtime.user.id).toBe('updated-user');
    expect(root.user.id).toBe('shadow-user');
    expect(root['$user'].id).toBe('literal-dollar-user');
    expect(tree.revision).toBe(1);
    expect(events).toEqual([
      {
        revision: 1,
        kind: 'set',
        path: 'ctx.runtime.user.id',
        paths: ['ctx.runtime.user.id'],
        origin: 'ctx.runtime.user.id',
      },
    ]);
    expect(JSON.stringify(root)).toBe(before.replace('CTX-user', 'updated-user'));
  });

  it('R2: retains the same three public path spellings on unmarked roots without inventing aliases', () => {
    const root = {
      entities: { A: { id: 3 } },
      enums: { Status: { Active: 1 } },
      user: { id: 'ordinary-user' },
      $user: { id: 'literal-dollar-property' },
    };
    const tree = new ContextTreeRuntime(root);
    expect(Object.hasOwn(root, MODERN_CTX_ALIASES)).toBe(false);
    for (const [path, canonical, value] of [
      ['$entities.A.id', 'ctx.entities.A.id', 3],
      ['$enums.Status.Active', 'ctx.enums.Status.Active', 1],
      ['$user.id', 'ctx.user.id', 'ordinary-user'],
      ['ctx.$user.id', 'ctx.$user.id', 'literal-dollar-property'],
      ['$unknown', 'ctx.$unknown', undefined],
    ] as const) {
      expect(tree.canonicalPath(path)).toBe(canonical);
      expect(tree.get(path)).toBe(value);
    }
    const delivered: string[] = [];
    tree.subscribe((mutation) => delivered.push(mutation.path));
    tree.set('$user.id', 'changed');
    expect(root.user.id).toBe('changed');
    expect(root['$user'].id).toBe('literal-dollar-property');
    expect(delivered).toEqual(['ctx.user.id']);
    expect(tree.revision).toBe(1);
  });

  it('R2: restores implicit direct CTX resolution for sync/async and compiled entry points while explicit records stay ordinary', async () => {
    const root = {
      [MODERN_CTX_ALIASES]: true,
      runtime: {
        user: { id: 'CTX-user' },
        entities: { A: { id: 7 } },
        enums: { Status: { Active: 1 } },
      },
      user: { id: 'shadow-user' },
      entities: { A: { id: 9 } },
    };
    const before = JSON.stringify(root);
    const tree = new ContextTreeRuntime(root);
    const events: unknown[] = [];
    tree.subscribe((event) => events.push(event));
    for (const [expression, expected] of [
      ['$user.id', 'CTX-user'],
      ['user.id', 'CTX-user'],
      ['$.user.id', 'CTX-user'],
      ['$entities.A.id', 7],
      ['entities.A.id', 7],
      ['$.entities.A.id', 7],
      ['$enums.Status.Active', 1],
    ] as const) {
      const compiled = compileExpression(expression);
      expect(evaluateExpression(expression, root, root, caller)).toBe(expected);
      expect(await evaluateExpressionAsync(expression, execution(root, root), caller)).toBe(
        expected,
      );
      expect(evaluateCompiledExpression(compiled, root, root, caller)).toBe(expected);
      expect(await evaluateCompiledExpressionAsync(compiled, execution(root, root), caller)).toBe(
        expected,
      );
    }
    for (const [expression, expected] of [
      ['user.id', 'shadow-user'],
      ['entities.A.id', 9],
      ['$.user.id', 'shadow-user'],
    ] as const) {
      const options = { environment: recordEvalEnvironment };
      const compiled = compileExpression(expression);
      expect(evaluateExpression(expression, root, root, caller, options)).toBe(expected);
      expect(
        await evaluateExpressionAsync(expression, execution(root, root), caller, options),
      ).toBe(expected);
      expect(evaluateCompiledExpression(compiled, root, root, caller, options)).toBe(expected);
      expect(
        await evaluateCompiledExpressionAsync(compiled, execution(root, root), caller, options),
      ).toBe(expected);
    }
    const ordinary = { user: { id: 'plain-user' }, entities: { A: { id: 4 } } };
    expect(evaluateExpression('user.id', ordinary, ordinary, caller)).toBe('plain-user');
    expect(
      await evaluateExpressionAsync('entities.A.id', execution(ordinary, ordinary), caller),
    ).toBe(4);
    expect(JSON.stringify(root)).toBe(before);
    expect(tree.revision).toBe(0);
    expect(events).toEqual([]);
  });

  it('R3: explicit record environment isolates root and lexical scope from the owning CTX', async () => {
    const root = { name: 'CTX-name', record: { name: 'record-name', value: 7 } };
    const tree = new ContextTreeRuntime(root);
    const record = root.record;
    const recordOptions = { environment: recordEvalEnvironment };
    const ctxOptions = { environment: new CtxEvalEnvironment(tree) };
    const snapshot = JSON.stringify(root);
    const events: unknown[] = [];
    tree.subscribe((mutation) => events.push(mutation));
    const compiled = compileExpression('$.name');
    expect(evaluateExpression('$.name', record, record, caller, recordOptions)).toBe('record-name');
    expect(evaluateCompiledExpression(compiled, record, record, caller, recordOptions)).toBe(
      'record-name',
    );
    expect(
      await evaluateExpressionAsync('$.name', execution(record, record), caller, recordOptions),
    ).toBe('record-name');
    expect(
      await evaluateCompiledExpressionAsync(
        compiled,
        execution(record, record),
        caller,
        recordOptions,
      ),
    ).toBe('record-name');
    expect(evaluateExpression('value', record, record, caller, recordOptions)).toBe(7);
    expect(evaluateExpression('$.name', root, record, caller, ctxOptions)).toBe('CTX-name');
    expect(
      await evaluateExpressionAsync('$.name', execution(root, record), caller, ctxOptions),
    ).toBe('CTX-name');
    expect(tree.evaluateExpression('$.name', record, caller)).toBe('CTX-name');
    expect(JSON.stringify(root)).toBe(snapshot);
    expect(tree.revision).toBe(0);
    expect(events).toEqual([]);
  });

  it('R4: accepted JSON Unicode and control escapes round-trip through expression values and CTX keys', async () => {
    const keys = ['a', 'line\bform\f', '\uD800', 'bracket]"'];
    const root = { values: Object.fromEntries(keys.map((key, index) => [key, index + 1])) };
    const tree = new ContextTreeRuntime(root);
    const env = { environment: recordEvalEnvironment };
    const snapshot = JSON.stringify(root);
    for (const [index, key] of keys.entries()) {
      const literal = JSON.stringify(key);
      const expression = `$.values[${literal}]`;
      expect(evaluateExpression(literal, root, root, caller, env)).toBe(key);
      expect(await evaluateExpressionAsync(literal, execution(root, root), caller, env)).toBe(key);
      expect(evaluateCompiledExpression(compileExpression(literal), root, root, caller, env)).toBe(
        key,
      );
      expect(tree.evaluateExpression(expression, root, caller)).toBe(index + 1);
      expect(tree.get(expression)).toBe(index + 1);
    }
    expect(evaluateExpression('"\\u0061"', root, root, caller, env)).toBe('a');
    expect(evaluateExpression('"\\b"', root, root, caller, env)).toBe('\b');
    expect(evaluateExpression('"\\f"', root, root, caller, env)).toBe('\f');
    expect(JSON.stringify(root)).toBe(snapshot);
    expect(tree.revision).toBe(0);
  });
});
