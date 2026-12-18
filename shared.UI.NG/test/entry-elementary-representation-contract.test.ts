import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('NG1 elementary summary Field ownership', () => {
  const source = (name: string) =>
    readFileSync(resolve(process.cwd(), 'src/components/sys-bo/entry', name), 'utf8');
  it('mounts canonical tools inside the read-only value grid cell', () => {
    const html = source('EntryLayoutFieldComponent.html');
    expect(html).toMatch(
      /<div class="manatos-entry-readonly-value"[^>]*>\s*<manatos-field-tools-menu/,
    );
    expect(html).not.toMatch(/<\/div>\s*<manatos-field-tools-menu/);
  });
  it('keeps a visible colon on compact summary labels', () => {
    expect(source('EntryLayoutFieldComponent.html')).toContain('{{ field.label }}:');
  });
  it('supplies own and related navigation permissions independently', () => {
    const context = source('EntryContext.ts');
    const renderer = source('EntryLayoutFieldComponent.ts');
    expect(context).toContain(
      'canViewOwning: this.surfaces?.canReadEntity(presentation.entityKey)',
    );
    expect(context).toContain(
      'canViewRelated: this.surfaces?.canReadEntity(presentation.relatedEntityKey)',
    );
    expect(renderer).toContain('this.entry.authorizedReferenceProjections()');
  });
});
