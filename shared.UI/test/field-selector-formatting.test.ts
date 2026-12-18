import { describe, expect, it } from 'vitest';
import { createUiFieldBehavior } from '../src/index.js';

const recordId = '11111111-1111-4111-8111-111111111111';
const targetId = '22222222-2222-4222-8222-222222222222';

describe('Field-owned selector formatting', () => {
  it('preserves primary-record icons, rich text and escaping without navigation markup', () => {
    const field = createUiFieldBehavior('sys-principals', 'name');
    const row = { id: recordId, name: '<Principal>', principalType: 'Person' };
    const selector = field.formatSelectorHtml(row.name, 'EN', row);
    expect(selector).toContain('&lt;Principal&gt;');
    expect(selector).not.toMatch(/<a\b/i);
    const normal = field.formatHtml(row.name, 'EN', row, {}, true);
    expect(normal).toContain('data-uis-entry-own-link');
    expect(normal).toContain(`href="/bo/sys-principals/${recordId}"`);
    // Selector icon set matches the canonical record-link icon set.
    expect(selector.match(/<i\b[^>]*>/g) ?? []).toEqual(normal.match(/<i\b[^>]*>/g) ?? []);
  });

  it('renders the email badge without mailto or Entry links only in selector mode', () => {
    const field = createUiFieldBehavior('user-invitations', 'email');
    const row = { id: recordId, email: 'user@example.test' };
    const selector = field.formatSelectorHtml(row.email, 'EN', row);
    expect(selector).toContain('manatos-field-badge--email');
    expect(selector).toContain('bi-envelope');
    expect(selector).not.toMatch(/<a\b|href=/i);
    // Ordinary Field formatting retains mailto behavior.
    const ordinary = createUiFieldBehavior('sys-users', 'email');
    expect(ordinary.formatHtml(row.email, 'EN', row)).toContain('mailto:');
  });

  it('retains reference names and icons but removes target navigation in selector mode', () => {
    const field = createUiFieldBehavior('sys-principals', 'parentId');
    const references = {
      'sys-principals': [{ id: targetId, name: 'Parent', principalType: 'Organization' }],
    };
    const selector = field.formatSelectorHtml(targetId, 'EN', { id: recordId }, references);
    expect(selector).toContain('manatos-field-reference');
    expect(selector).toContain('Parent');
    expect(selector).not.toMatch(/<a\b|href=/i);
    const ordinary = field.formatHtml(targetId, 'EN', { id: recordId }, references);
    expect(ordinary).toContain(`href="/bo/sys-principals/${targetId}"`);
    expect(ordinary).not.toContain('data-uis-entry-own-link');
  });

  it('retains existing semantic presentation for ordinary and selector fields', () => {
    const field = createUiFieldBehavior('sys-users', 'emailVerificationStatus');
    const label = field.formatSelectorHtml('Verified', 'EN', { id: recordId });
    expect(label).toContain('Verified');
    expect(label).not.toMatch(/<a\b/i);
  });
});
