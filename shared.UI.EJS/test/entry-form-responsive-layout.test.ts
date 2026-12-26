import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const template = (file: string) =>
  readFileSync(resolve(process.cwd(), 'src/components/entry/templates', file), 'utf8');

const css = readFileSync(resolve(process.cwd(), 'assets/styles/entry/Entry.css'), 'utf8');

describe('EJS1 responsive elementary form layout', () => {
  it('uses one CSS span variable for every metadata-sized layout slot', () => {
    expect(css).toMatch(/grid-column:\s*span\s+var\(--manatos-entry-span\b/);
    for (const file of [
      'EntryLayoutField.html',
      'EntryRelatedCollection.html',
      'EntryGroup.html',
      'EntrySpacer.html',
      'EntryDeferred.html',
      'EntryUnderConstruction.html',
      'EntryAction.html',
    ]) {
      const html = template(file);
      expect(html).toContain('style="--manatos-entry-span: __UIS_Span__"');
      expect(html).not.toContain('style="grid-column: span');
    }
  });

  it('keeps structural breaks and spacers out of accessibility navigation', () => {
    expect(template('EntryBreak.html')).toContain('aria-hidden="true"');
    expect(template('EntrySpacer.html')).toContain('aria-hidden="true"');
  });
});
