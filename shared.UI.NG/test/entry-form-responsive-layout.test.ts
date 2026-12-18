import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const entrySource = (file: string) =>
  readFileSync(resolve(process.cwd(), 'src/components/sys-bo/entry', file), 'utf8');

const css = entrySource('Entry.css');

describe('NG1 responsive elementary form layout', () => {
  it('bounds Date and Duration Field controls as in EJS0, not their layout slots', () => {
    const fieldCss = readFileSync(
      resolve(process.cwd(), 'src/components/sys-bo/fields/FieldDisplay.css'),
      'utf8',
    );
    for (const [type, width] of [
      ['date', '13.5rem'],
      ['duration', '38rem'],
      ['version', '21rem'],
    ]) {
      expect(fieldCss).toContain(
        `.manatos-form-field-control:has(> .manatos-typed-field[data-entry-typed-field='${type}']) {\n  width: min(100%, ${width});`,
      );
    }
    expect(entrySource('EntryLayoutFieldComponent.html')).toContain(
      '[style.--manatos-entry-span]="item().span"',
    );
  });

  it('keeps the twelve-unit desktop grid and a single span variable contract', () => {
    expect(css).toContain('grid-template-columns: repeat(12, minmax(0, 1fr))');
    expect(css).toContain('grid-column: span var(--manatos-entry-span, 12)');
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

  it('responds to the nearest form or nested-group container, not viewport width', () => {
    expect(css).toContain(
      ".manatos-entry-panel[data-entry-layout-mode='form'] .manatos-entry-group",
    );
    expect(css).toContain('container: manatos-entry-form / inline-size');
    expect(css).toContain('@container manatos-entry-form (max-width: 750px)');
    expect(css).toContain('grid-template-columns: minmax(0, 1fr)');
    expect(css).not.toContain('@media (max-width: 750px)');
  });

  it('keeps breaks and spacers structural and omits them only in narrow forms', () => {
    expect(css).toContain('grid-column: 1 / -1');
    const narrowRules = css.split('@container manatos-entry-form (max-width: 750px)')[1];
    expect(narrowRules).toContain(':is(.manatos-entry-break, .manatos-entry-spacer)');
    expect(narrowRules).toContain('display: none');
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
    const formRules = css.split('@container manatos-entry-form (max-width: 750px)')[1];
    expect(formRules).toContain('manatos-entry-layout-break, manatos-entry-layout-spacer');
    expect(formRules).toContain('manatos-entry-layout-field,');
    expect(formRules).toContain('manatos-entry-layout-collection,');
    expect(formRules).toContain('manatos-entry-layout-group,');
    expect(formRules).toContain('manatos-entry-layout-deferred');
    expect(formRules).not.toContain('!important');
  });
});
