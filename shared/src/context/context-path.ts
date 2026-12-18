import { tokenizeExpression } from '../expressions/tokenizer.js';

export type ContextPathMember = string | number;
export type ContextPath = 'ctx' | `ctx.${string}` | `ctx[${string}`;

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Append one member using canonical CTX path notation. */
export function appendContextPathMember(path: string, member: ContextPathMember): string {
  if (typeof member === 'number') return `${path}[${member}]`;
  return IDENTIFIER.test(member) ? `${path}.${member}` : `${path}[${JSON.stringify(member)}]`;
}

/** Tokenize canonical ctx/foo/bracket notation without host-specific assumptions. */
export function tokenizeContextPath(path: string): readonly ContextPathMember[] {
  // `$` is a root marker, not the property named `ctx`. Strip exactly ONE
  // root prefix; `$.ctx.a` must address `ctx.ctx.a`, not `ctx.a`.
  const source = String(path || '');
  const normalized = source.startsWith('$.')
    ? source.slice(2)
    : source.startsWith('$[')
      ? source.slice(1)
      : source === '$'
        ? ''
        : source.startsWith('ctx.')
          ? source.slice(4)
          : source.startsWith('ctx[')
            ? source.slice(3)
            : source === 'ctx'
              ? ''
              : source;
  if (!normalized) return [];

  const members: ContextPathMember[] = [];
  let index = 0;
  while (index < normalized.length) {
    if (normalized[index] === '.') {
      index += 1;
      continue;
    }
    if (normalized[index] === '[') {
      // A closing bracket inside a quoted key is data, not path syntax.
      // Escaped quotes/backslashes must not terminate the quoted section.
      let end = index + 1;
      let quote: '"' | "'" | null = null;
      for (; end < normalized.length; end += 1) {
        const char = normalized[end];
        if (quote) {
          if (char === '\\') {
            end += 1;
            continue;
          }
          if (char === quote) quote = null;
        } else if (char === '"' || char === "'") {
          quote = char;
        } else if (char === ']') {
          break;
        }
      }
      if (end >= normalized.length || quote) throw new Error(`Invalid CTX bracket path: ${path}`);
      const raw = normalized.slice(index + 1, end).trim();
      if (/^\d+$/.test(raw)) members.push(Number(raw));
      else if (raw.startsWith('"') && raw.endsWith('"')) members.push(JSON.parse(raw));
      else if (raw.startsWith("'") && raw.endsWith("'")) {
        // Single-quoted keys use the SAME escape decoding as expression paths:
        // Escaped control characters and quotes must resolve to the same key.
        const tokens = tokenizeExpression(raw);
        if (tokens.length !== 2 || tokens[0]?.kind !== 'string')
          throw new Error(`Invalid CTX bracket member: ${raw}`);
        members.push(tokens[0].value as string);
      } else throw new Error(`Invalid CTX bracket member: ${raw}`);
      index = end + 1;
      continue;
    }

    const match = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(normalized.slice(index));
    if (!match) throw new Error(`Invalid CTX identifier in path: ${path}`);
    members.push(match[0]);
    index += match[0].length;
  }
  return members;
}
