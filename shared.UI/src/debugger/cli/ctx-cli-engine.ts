import {
  evaluateExpressionAsyncScoped as evaluateExpressionAsync,
  appendContextPathMember,
  tokenizeContextPath,
  type ExpressionCapabilityDelegate,
  type ExpressionDiagnosticSink,
} from '@manatos/shared/modern';
import { Ctx2Node, ctx2EvalEnvironment } from '@manatos/shared/context2';

import {
  formatCtxPath,
  formatCtxValue,
  nearestExistingCtxPath,
  projectCtxChildren,
  projectCtxNode,
  type CtxTreeSource,
} from '../ctx-inspection.js';

export interface CtxCliCommandInput {
  readonly context: CtxTreeSource;
  /** Optional read-only CLI evaluator for explicit historical adapters. */
  readonly evaluateExpression?: (expression: string, currentPath: string) => Promise<unknown>;
  readonly currentPath: string;
  readonly source: string;
  readonly expressionCapabilityDelegate?: ExpressionCapabilityDelegate | null;
  readonly expressionDiagnosticSink?: ExpressionDiagnosticSink;
}

export interface CtxCliCommandResult {
  readonly currentPath: string;
  readonly output?: string;
  readonly clearTranscript?: boolean;
}

const CTX_CLI_HELP = [
  'help / ?          Show this help',
  'aliases           Show supported CTX aliases',
  'cd <path>         Change CTX execution path ($/$runtime absolute; child/../ relative)',
  '. [ls] [full]     Show current CTX node (shallow by default)',
  '.. [ls] [full]    Move to parent CTX node and show it',
  'ls                List direct child nodes',
  'full [expr]       Pretty-print current node or expression result',
  'clear / cls       Clear this CLI transcript',
  '<expression>      Evaluate a ManatOS expression relative to the current CTX node',
].join('\n');

/** CTX aliases are shared by expression evaluation and CLI; 'cd' has a narrower path grammar. */
const CTX_CLI_ALIASES = [
  'CTX aliases                                 Meaning',
  '────────────────────────────────────────────────────────────────────────',
  '$                                           CTX root',
  '$company                                    Company metadata ($.company)',
  '$system                                     System metadata ($.system)',
  '$runtime                                    Effective runtime ($.runtime)',
  '$entities                                   Runtime entity catalogue ($.runtime.entities)',
  '$enums                                      Runtime enumerations ($.runtime.enums)',
  '$user                                       Current user ($.runtime.user)',
  '$ui                                         UI context ($.ui, when present)',
  '$flow                                       Current Flow ($.flow, nullable)',
  '#flowstep                                   Executing Flow step (when available)',
  '$name                                       Root member shorthand ($.name)',
  '#                                           Parent of the current context',
  '#level                                      Nearest enclosing UI level',
  '#control                                    Current level control namespace',
  '#state                                      Current level state namespace',
  '#layout                                     Current level layout namespace',
  '#data                                       Current level data namespace',
  '$entity                                     Entity named by the current entityName',
  '$entity-fields                              Metadata field definitions of $entity',
  '$entry-current                              Lexical entry.current',
  '$level-entity                               Entity named by #control.entityName',
  '$level-entity-fields                        Field definitions of $level-entity',
  '',
  'Aliases are interpreted within the current CTX expression context.',
  'Some aliases require an enclosing level or entityName to exist.',
  'The cd command supports only its documented navigation path syntax.',
].join('\n');

export async function executeCtxCliCommand(
  input: CtxCliCommandInput,
): Promise<CtxCliCommandResult> {
  const source = input.source.trim();
  const currentPath = normalizeCtxCliPath(input.currentPath);
  if (!source) return { currentPath };

  const [commandName, ...parts] = source.split(/\s+/);
  const command = commandName.toLowerCase();

  if (command === 'help' || command === '?') return { currentPath, output: CTX_CLI_HELP };
  if (command === 'aliases' && parts.length === 0)
    return { currentPath, output: nativeAliases(input.context) };
  if (command === 'clear' || command === 'cls') return { currentPath, clearTranscript: true };

  const contextCommand = /^(\.\.?)(?:\s+(ls|full))*?(?:\s+(ls|full))?$/.exec(source);
  if (contextCommand) {
    const family = contextCommand[1]!;
    const modifiers = source.slice(family.length).trim().split(/\s+/).filter(Boolean);
    if (!modifiers.every((modifier) => modifier === 'ls' || modifier === 'full')) {
      throw new Error(`Unsupported CTX command modifier: ${modifiers.join(' ')}`);
    }

    const target =
      family === '..'
        ? nearestExistingCtxPath(input.context, ctxCliParentPath(currentPath))
        : currentPath;
    return {
      currentPath: target,
      output: modifiers.includes('full')
        ? fullCtxCliNode(input.context, target)
        : shallowCtxCliNode(input.context, target),
    };
  }

  if (command === 'cd') {
    const target = parts.join(' ').trim();
    if (!target) return { currentPath, output: formatCtxPath(currentPath) };
    const path =
      'ctx2' in input.context && input.context.ctx2
        ? resolveNativeCliPath(input.context.ctx2, currentPath, target)
        : resolveCtxCliPath(currentPath, target);
    if (
      ('ctx2' in input.context && input.context.ctx2
        ? !input.context.ctx2.getNode(path)
        : input.context.get(path) === undefined) &&
      path !== 'ctx'
    ) {
      throw new Error(`CTX path not found: ${target}`);
    }
    return { currentPath: path, output: formatCtxPath(path) };
  }

  if (command === 'ls') {
    return { currentPath, output: shallowCtxCliNode(input.context, currentPath) };
  }

  if (command === 'full') {
    const expression = source.slice(commandName.length).trim();
    const value = expression
      ? await evaluateCtxCliExpression(input, currentPath, expression)
      : input.context.get(currentPath);
    return {
      currentPath,
      output: expression
        ? formatCtxCliResult(input.context, value)
        : fullCtxCliNode(input.context, currentPath),
    };
  }

  const value = await evaluateCtxCliExpression(input, currentPath, source);
  return {
    currentPath,
    output: formatCtxCliResult(input.context, value),
  };
}

/** Derive help from the single CTX2 alias/selector authority. */
function nativeAliases(context: CtxCliCommandInput['context']): string {
  if (!('ctx2' in context) || !context.ctx2) return CTX_CLI_ALIASES;
  const ctx2 = context.ctx2;
  return [
    'CTX2 aliases and selectors                  Meaning',
    '────────────────────────────────────────────────────────────────────────',
    ...ctx2.getAliases().map((alias) => `${alias.name.padEnd(24)} ${alias.path}`),
    ...(ctx2
      .getHost()
      ?.getSelectors()
      .map((selector) => `${selector.name.padEnd(24)} ${selector.description}`) ?? []),
    '',
    'Selectors resolve relative to the actual current native node.',
  ].join('\n');
}

/** Resolve native symbolic addresses using the live host, never hard-coded aliases. */
function resolveNativeCliPath(
  ctx2: NonNullable<CtxTreeSource['ctx2']>,
  currentPath: string,
  input: string,
): string {
  const raw = input.trim();
  const current = ctx2.getNode(currentPath) ?? ctx2.getRoot();
  if (raw.startsWith('$') || raw.startsWith('#')) {
    const resolved = ctx2.getNode(raw, current);
    if (!resolved) throw new Error(`CTX2 path not found: ${input}`);
    return resolved.getPath();
  }
  return resolveCtxCliPath(currentPath, input);
}

function resolveCtxCliPath(currentPath: string, value: string): string {
  let raw = value.trim();
  if (!raw || raw === '.') return normalizeCtxCliPath(currentPath);
  if (raw === '$' || raw === 'ctx') return 'ctx';
  if (raw.startsWith('$.')) return normalizeCtxCliPath(`ctx.${raw.slice(2)}`);
  if (raw.startsWith('$[')) return normalizeCtxCliPath(`ctx${raw.slice(1)}`);
  if (/^\$(company|system|runtime|entities|enums|user)(?:\.|\[|$)/.test(raw)) {
    return normalizeCtxCliPath(`ctx.${raw.slice(1)}`);
  }
  if (raw.startsWith('ctx')) return normalizeCtxCliPath(raw);

  let path = normalizeCtxCliPath(currentPath);
  while (raw === '..' || raw.startsWith('../')) {
    path = ctxCliParentPath(path);
    raw = raw === '..' ? '' : raw.slice(3);
  }
  if (raw.startsWith('./')) raw = raw.slice(2);
  if (!raw) return path;

  for (const member of tokenizeContextPath(raw.replaceAll('/', '.'))) {
    path = appendContextPathMember(path, member);
  }
  return path;
}

export function normalizeCtxCliPath(value: string): string {
  let path = 'ctx';
  for (const member of tokenizeContextPath(value)) path = appendContextPathMember(path, member);
  return path;
}

function ctxCliParentPath(path: string): string {
  const members = [...tokenizeContextPath(path)];
  members.pop();
  let parent = 'ctx';
  for (const member of members) parent = appendContextPathMember(parent, member);
  return parent;
}

/** Native developer inspection has a total text budget, not just depth/row caps.
 * Limit opaque values BEFORE JSON serialization where practical. Legacy CLI
 * formatting remains unchanged until its own consumer migration.
 */
const NATIVE_CLI_MAX_CHARS = 16_384;
const NATIVE_CLI_MAX_ROWS = 400;
const NATIVE_CLI_TRUNCATED = '… truncated';

function boundedNativeText(text: string): string {
  return text.length <= NATIVE_CLI_MAX_CHARS
    ? text
    : text.slice(0, NATIVE_CLI_MAX_CHARS - NATIVE_CLI_TRUNCATED.length) + NATIVE_CLI_TRUNCATED;
}

function formatNativeCtxValue(value: unknown): string {
  if (typeof value === 'string') return boundedNativeText(value);
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (typeof value !== 'object') {
    try {
      return boundedNativeText(String(value));
    } catch {
      return '[Unavailable]';
    }
  }
  try {
    let count = 0;
    const text = JSON.stringify(
      value,
      (_key, member: unknown) => {
        if (++count > NATIVE_CLI_MAX_ROWS) throw new Error('inspection node limit');
        return typeof member === 'string' ? boundedNativeText(member) : member;
      },
      2,
    );
    return boundedNativeText(text ?? 'undefined');
  } catch {
    return '[Unavailable or truncated]';
  }
}

/** User-requested full native inspection, bounded and based on real child nodes.
 * This never caches or publishes another CTX tree, and does not run on events.
 */
function fullCtxCliNode(context: CtxCliCommandInput['context'], path: string): string {
  if (!('ctx2' in context) || !context.ctx2) return formatCtxValue(context.get(path));
  const node = context.ctx2.getNode(path);
  if (!node) return 'undefined';
  if (!node.getChildren().length) return formatNativeCtxValue(node.getValue());
  const lines: string[] = [];
  const maxNodes = NATIVE_CLI_MAX_ROWS;
  const maxDepth = 12;
  const inspect = (entry: Ctx2Node, depth: number): void => {
    if (lines.length >= maxNodes) return;
    const projection = projectCtxNode(context, entry.getPath());
    if (!projection) return;
    lines.push(
      `${'  '.repeat(depth)}${projection.key} (${projection.type})  ${projection.preview}`,
    );
    if (depth >= maxDepth) {
      if (entry.getChildren().length) lines.push(`${'  '.repeat(depth + 1)}… depth limit`);
      return;
    }
    for (const child of entry.getChildren()) {
      if (lines.length >= maxNodes) break;
      inspect(child, depth + 1);
    }
  };
  inspect(node, 0);
  if (lines.length >= maxNodes) lines.push('… node limit');
  return boundedNativeText(lines.join('\n'));
}

function formatCtxCliResult(context: CtxCliCommandInput['context'], value: unknown): string {
  if ('ctx2' in context && context.ctx2) {
    if (value instanceof Ctx2Node) return fullCtxCliNode(context, value.getPath());
    return formatNativeCtxValue(value);
  }
  return value && typeof value === 'object'
    ? formatCtxValue(value)
    : value === undefined
      ? 'undefined'
      : String(value);
}

function shallowCtxCliNode(context: CtxCliCommandInput['context'], path: string): string {
  if ('ctx2' in context && context.ctx2) {
    const node = context.ctx2.getNode(path);
    if (!node) return 'undefined';
    const children = node.getChildren();
    if (!children.length) return formatNativeCtxValue(node.getValue());
    const lines = children.slice(0, NATIVE_CLI_MAX_ROWS).map((child) => {
      const projection = projectCtxNode(context, child.getPath());
      return projection ? `${projection.key}\t${projection.preview}` : '';
    });
    if (children.length > NATIVE_CLI_MAX_ROWS) lines.push('… node limit');
    return boundedNativeText(lines.join('\n'));
  }
  const value = context.get(path);
  if (!value || typeof value !== 'object') return formatCtxValue(value);
  const children = projectCtxChildren(context, path);
  return children.length
    ? children.map((child) => `${child.key}\t${child.preview}`).join('\n')
    : '(no children)';
}

function evaluateCtxCliExpression(
  input: CtxCliCommandInput,
  currentPath: string,
  expression: string,
): Promise<unknown> {
  const delegate = input.expressionCapabilityDelegate ?? null;
  if ('ctx2' in input.context && input.context.ctx2) {
    const ctx2 = input.context.ctx2;
    const scope = ctx2.getNode(currentPath);
    if (!scope) throw new Error(`CTX2 execution context not found: ${currentPath}`);
    return evaluateExpressionAsync(
      expression,
      {
        owner: 'browser-ctx-debugger',
        root: ctx2.getRoot(),
        scope,
        capabilities: ['pure', 'clock', 'ctx'],
        ...(delegate ? { capabilityDelegate: delegate } : {}),
      },
      {
        source: 'ctx-debugger',
        sourcePath: currentPath,
        purpose: 'Developer CLI',
      },
      {
        environment: ctx2EvalEnvironment,
        ...(input.expressionDiagnosticSink
          ? { diagnosticSink: input.expressionDiagnosticSink }
          : {}),
      },
    );
  }
  if (!input.evaluateExpression)
    throw new Error('CTX CLI expression evaluation requires native CTX2');
  return input.evaluateExpression(expression, currentPath);
}
