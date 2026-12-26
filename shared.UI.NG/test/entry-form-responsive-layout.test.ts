import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const entrySource = (file: string) =>
  readFileSync(resolve(process.cwd(), 'src/components/sys-bo/entry', file), 'utf8');

const css = entrySource('Entry.css');

describe('NG1 responsive elementary form layout', () => {
  it('keeps a single metadata span variable contract', () => {
    expect(css).toMatch(/grid-column:\s*span\s+var\(--manatos-entry-span\b/);
    for (const file of [
      'EntryLayoutFieldComponent.html',
      'EntryLayoutCollectionComponent.html',
      'EntryLayoutGroupComponent.html',
      'EntryLayoutSpacerComponent.html',
      'EntryLayoutDeferredComponent.html',
    ]) {
      const html = entrySource(file);
      expect(html).toContain('[style.--manatos-entry-span]="item().span"');
      expect(html).not.toContain('[style.grid-column]');
    }
  });

  it('keeps structural breaks and spacers out of accessibility navigation', () => {
    expect(entrySource('EntryLayoutBreakComponent.html')).toContain('aria-hidden="true"');
    expect(entrySource('EntryLayoutSpacerComponent.html')).toContain('aria-hidden="true"');
  });

  it('positions actual Angular slots through transparent component hosts', () => {
    // ngComponentOutlet inserts these hosts between the grid and native slots.
    for (const kind of ['field', 'collection', 'group', 'deferred', 'spacer']) {
      const name =
        kind === 'group'
          ? 'EntryLayoutGroupComponent'
          : `EntryLayout${kind[0].toUpperCase()}${kind.slice(1)}Component`;
      expect(entrySource(`${name}.ts`)).toContain("host: { style: 'display: contents' }");
      expect(css).toContain(`manatos-entry-layout-${kind}`);
    }
  });
});
