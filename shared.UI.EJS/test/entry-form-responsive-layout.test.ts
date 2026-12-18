import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const template = (file: string) =>
  readFileSync(resolve(process.cwd(), 'src/components/entry/templates', file), 'utf8');

const css = readFileSync(resolve(process.cwd(), 'assets/styles/entry/Entry.css'), 'utf8');

describe('EJS1 responsive elementary form layout', () => {
  it('keeps Date and Duration controls compact while preserving generic Field layout spans', () => {
    const fieldCss = readFileSync(
      resolve(process.cwd(), 'assets/styles/fields/FieldDisplay.css'),
      'utf8',
    );
    const ngCss = readFileSync(
      resolve(process.cwd(), '../shared.UI.NG/src/components/sys-bo/fields/FieldDisplay.css'),
      'utf8',
    );
    for (const [type, width] of [
      ['date', '13.5rem'],
      ['duration', '38rem'],
      ['version', '21rem'],
    ]) {
      const rule = `.manatos-form-field-control:has(> .manatos-typed-field[data-entry-typed-field='${type}']) {\n  width: min(100%, ${width});`;
      expect(fieldCss).toContain(rule);
      expect(ngCss).toContain(rule);
    }
    expect(template('FormField.html')).toContain('data-entry-typed-field="__UIS_Type__"');
  });

  it('uses one CSS span variable for every metadata-sized layout slot', () => {
    expect(css).toContain('grid-template-columns: repeat(12, minmax(0, 1fr))');
    expect(css).toContain('grid-column: span var(--manatos-entry-span, 12)');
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

  it('uses form-scoped container queries for panel and nested-group responsiveness', () => {
    expect(css).toContain(
      ".manatos-entry-panel[data-entry-layout-mode='form'] .manatos-entry-group",
    );
    expect(css).toContain('container: manatos-entry-form / inline-size');
    expect(css).toContain('@container manatos-entry-form (max-width: 750px)');
    expect(css).toContain('grid-template-columns: minmax(0, 1fr)');
    expect(css).not.toContain('@media (max-width: 750px)');
  });

  it('preserves desktop breaks and spacers while hiding them in narrow forms', () => {
    expect(css).toContain('grid-column: 1 / -1');
    const narrowRules = css.split('@container manatos-entry-form (max-width: 750px)')[1];
    expect(narrowRules).toContain(':is(.manatos-entry-break, .manatos-entry-spacer)');
    expect(narrowRules).toContain('display: none');
    expect(template('EntryBreak.html')).toContain('aria-hidden="true"');
    expect(template('EntrySpacer.html')).toContain('aria-hidden="true"');
  });

  it('uses identical grid-slot and container-query rules in both clients', () => {
    const ngCss = readFileSync(
      resolve(process.cwd(), '../shared.UI.NG/src/components/sys-bo/entry/Entry.css'),
      'utf8',
    );
    const responsiveBlock = (source: string) =>
      source.split('/* All Entry layout modes share')[1]?.split('.manatos-entry-tab-panel')[0];
    expect(responsiveBlock(css)).toBe(responsiveBlock(ngCss));
    expect(css).toContain('.manatos-entry-fields > :not(.manatos-entry-break),');
    expect(css).toContain('manatos-entry-layout-field,');
    expect(css).toContain('manatos-entry-layout-group,');
    expect(css).toContain('manatos-entry-layout-under-construction,');
    expect(css).toContain('manatos-entry-layout-break, manatos-entry-layout-spacer');
  });
});
