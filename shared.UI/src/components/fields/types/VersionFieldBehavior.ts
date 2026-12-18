import { isCanonicalVersionFieldValue } from '@manatos/shared/modern';
import { UiSimpleFieldBehavior, escapeFieldHtml, uiFieldIcon } from '../field-types.js';

/** Three editable presentation parts form one ordinary Version Field string. */
export class VersionFieldBehavior extends UiSimpleFieldBehavior {
  readonly type = 'version' as const;
  override readonly editable = true;
  override readonly control = {
    input: 'text',
    semantic: true,
    tools: ['copy', 'revert', 'inspect-ctx', 'clear'],
    icon: 'hash',
    parts: [
      { id: 'major', kind: 'input', selector: '[data-version-part="major"]' },
      { id: 'minor', kind: 'input', selector: '[data-version-part="minor"]' },
      { id: 'patch', kind: 'input', selector: '[data-version-part="patch"]' },
    ],
  } as const;

  protected override formatValueHtml(value: unknown): string {
    if (value === null || value === undefined || value === '') return '—';
    return `<span class="manatos-field-badge manatos-field-badge--version">${uiFieldIcon('tag')} ${escapeFieldHtml(value)}</span>`;
  }
}

const VERSION_PARTS = /^(\d+)\.(\d+)\.(\d+)$/;

/** Exactly the numeric three-part grammar rendered by EJS0. */
export function isCanonicalVersion(value: unknown): value is string {
  return typeof value === 'string' && isCanonicalVersionFieldValue(value.trim());
}

export function uiVersionParts(value: unknown): { major: string; minor: string; patch: string } {
  const match = typeof value === 'string' ? VERSION_PARTS.exec(value.trim()) : null;
  return { major: match?.[1] ?? '', minor: match?.[2] ?? '', patch: match?.[3] ?? '' };
}

/** EJS0 blank-component semantics; reject malformed native input instead of coercing it. */
export function uiVersionFromParts(parts: {
  major: string;
  minor: string;
  patch: string;
}): string | undefined {
  const values = [parts.major, parts.minor, parts.patch].map((part) => part.trim());
  if (values.every((part) => part === '')) return '';
  if (values.some((part) => part !== '' && !/^\d+$/.test(part))) return undefined;
  return values.map((part) => (part === '' ? '0' : String(BigInt(part)))).join('.');
}
