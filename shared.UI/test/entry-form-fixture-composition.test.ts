import { describe, expect, it } from 'vitest';
import { entryLayoutFixture } from './support/entry-form-fixtures.mjs';

const tags = (html: string, name: string) =>
  [...html.matchAll(new RegExp(`<${name}(?=[\\s>])`, 'g'))].length;

const layout = [
  { kind: 'field', id: 'first', span: 6 },
  {
    kind: 'group',
    id: 'outer',
    span: 9,
    content: [
      { kind: 'spacer', id: 'space', span: 3 },
      {
        kind: 'group',
        id: 'inner',
        span: 6,
        content: [
          { kind: 'field', id: 'nested', span: 4 },
          { kind: 'break', id: 'line' },
        ],
      },
    ],
  },
  { kind: 'collection', id: 'related', span: 12 },
];

describe('Entry browser fixture composition', () => {
  it('replaces the entire Angular repetition, including the nested inputs object', () => {
    const html = entryLayoutFixture('ng', [{ kind: 'field', id: 'name', span: 6 }]);
    expect(html).toContain('<div class="manatos-entry-fields" data-entry-fields>');
    expect(html).toContain('<manatos-entry-layout-field style="display:contents">');
    expect(html).not.toMatch(/@for\b|ngComponentOutlet|<ng-container\b|\binputs:\s*\{/);
    expect(tags(html, 'manatos-entry-layout')).toBe(1);
    expect(tags(html, 'manatos-entry-layout-field')).toBe(1);
    expect(tags(html, 'manatos-form-field')).toBe(1);
  });

  it('renders precisely one nested layout host per group, using the real group template', () => {
    const html = entryLayoutFixture('ng', layout);
    expect(html).not.toMatch(/@for\b|ngComponentOutlet|<ng-container\b|\[items\]=/);
    expect(tags(html, 'manatos-entry-layout')).toBe(3);
    expect(tags(html, 'manatos-entry-layout-group')).toBe(2);
    expect((html.match(/class="manatos-entry-fields"/g) ?? []).length).toBe(3);
    expect((html.match(/class="manatos-entry-group"/g) ?? []).length).toBe(2);
    // Assert identity and span on the SAME group element, tolerating other declared attributes.
    const groupTags = [...html.matchAll(/<div\b[^>]*class="manatos-entry-group"[^>]*>/g)].map(
      (match) => match[0],
    );
    for (const [id, span] of [
      ['outer', 9],
      ['inner', 6],
    ] as const) {
      expect(
        groupTags.filter(
          (tag) =>
            tag.includes(`data-entry-layout-id="${id}"`) &&
            tag.includes(`style="--manatos-entry-span:${span}"`),
        ),
      ).toHaveLength(1);
    }
    for (const id of ['first', 'outer', 'space', 'inner', 'nested', 'line', 'related']) {
      expect((html.match(new RegExp(`data-entry-layout-id="${id}"`, 'g')) ?? []).length).toBe(1);
    }
  });

  it('preserves EJS fixture composition and handles empty Angular layouts', () => {
    const ejs = entryLayoutFixture('ejs', layout);
    expect((ejs.match(/class="manatos-entry-fields"/g) ?? []).length).toBe(3);
    expect((ejs.match(/class="manatos-entry-group"/g) ?? []).length).toBe(2);
    const empty = entryLayoutFixture('ng', []);
    expect(tags(empty, 'manatos-entry-layout')).toBe(1);
    expect(tags(empty, 'manatos-entry-layout-group')).toBe(0);
    expect(empty).not.toContain('@for');
  });
});
