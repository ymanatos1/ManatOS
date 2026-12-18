// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UiEntryFieldPresentation } from '@manatos/shared-ui';

vi.mock('../src/components/entry/fields/FieldToolsMenu.js', () => ({
  mountFieldToolsMenu: () => {},
  disposeFieldToolsMenu: () => {},
}));
vi.mock('@manatos/shared-ui', () => ({
  createUiFieldBehavior: () => ({
    formatText: (value: unknown) => String(value ?? ''),
    decodeControl: (event: { control: string; value: string }) =>
      event.control === 'number'
        ? event.value === ''
          ? null
          : Number.isFinite(Number(event.value))
            ? Number(event.value)
            : undefined
        : event.control === 'duration'
          ? event.value
          : event.value,
  }),
  uiNativeFieldInteraction: (event: Event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !['input', 'change'].includes(event.type))
      return null;
    return {
      type: 'control-input',
      control: input.type === 'number' ? 'number' : 'text',
      value: input.value,
    };
  },
  dispatchUiNativeComponentEvent: (
    _native: Event,
    field: string,
    facts: unknown,
    dispatch: (field: string, facts: unknown) => unknown,
  ) => dispatch(field, facts),
  uiDurationParts: (value: unknown) => {
    const match = typeof value === 'string' ? /^P(\d+)Y(\d+)M(\d+)D$/.exec(value) : null;
    return { years: match?.[1] ?? '', months: match?.[2] ?? '', days: match?.[3] ?? '' };
  },
  uiDurationFromParts: (parts: { years: string; months: string; days: string }) =>
    `P${Number(parts.years || 0)}Y${Number(parts.months || 0)}M${Number(parts.days || 0)}D`,
}));

import { TextField } from '../src/components/entry/fields/types/TextField.js';
import { NumberField } from '../src/components/entry/fields/types/NumberField.js';
import { DurationField } from '../src/components/entry/fields/types/DurationField.js';
import type { EntryFieldComponent } from '../src/components/entry/fields/EntryFieldComponent.js';

const model = (value: unknown, type = 'string', readOnly = false) =>
  ({
    entityKey: 'users',
    field: 'name',
    language: 'EN',
    label: 'Name',
    value,
    type,
    readOnly,
  }) as UiEntryFieldPresentation;

function mounted<T extends EntryFieldComponent>(
  component: new (root: HTMLElement) => T,
  html: string,
  value: unknown,
  type = 'string',
) {
  const root = document.createElement('div');
  root.innerHTML = html;
  document.body.append(root);
  const instance = new component(root);
  const original = model(value, type);
  instance.prepare(original);
  instance.attachControl(() => ({
    handled: true,
    consumed: false,
    preventDefault: false,
    effects: [],
  }));
  instance.updateProjection(original);
  return { root, instance, original };
}

/** Match the production Field registry: prepare the latest presentation before
 * projecting it. Deferred blur/composition reconciliation reads that prepared
 * presentation, not the one originally mounted. */
function project(instance: EntryFieldComponent, field: UiEntryFieldPresentation): void {
  instance.prepare(field);
  instance.updateProjection(field);
}

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe('Field-owned reconciliation of native edits', () => {
  it('preserves active text, caret, identity and focus through a geometry-only paint', () => {
    const { root, instance, original } = mounted(TextField, '<input data-entry-control>', 'a');
    const input = root.querySelector('input')!;
    input.focus();
    input.value = 'ab';
    input.setSelectionRange(1, 1);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    project(instance, original); // No canonical change, e.g. span repaint.
    expect(input.value).toBe('ab');
    expect(input.selectionStart).toBe(1);
    expect(document.activeElement).toBe(input);
    expect(root.querySelector('input')).toBe(input);
    project(instance, model('ab')); // Optimistic acknowledgment.
    expect(input.value).toBe('ab');
    project(instance, model('external')); // Authoritative change.
    expect(input.value).toBe('external');
    instance.dispose();
  });

  it('preserves numeric spelling on optimistic edits but obeys authoritative changes', () => {
    const { root, instance } = mounted(
      NumberField,
      '<input data-entry-control type="number">',
      1,
      'number',
    );
    const input = root.querySelector('input')!;
    input.focus();
    input.value = '1.0';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    project(instance, model(1, 'number'));
    expect(input.value).toBe('1.0');
    project(instance, model(2, 'number'));
    expect(input.value).toBe('2');
    input.value = '2.0';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    project(instance, model(2, 'number', true));
    expect(input.value).toBe('2');
    instance.dispose();
  });

  it('uses the same projection contract for editable Duration parts', () => {
    const { root, instance } = mounted(
      DurationField,
      '<div data-entry-control><input data-duration-part="years"><input data-duration-part="months"><input data-duration-part="days"></div>',
      'P1Y0M0D',
      'duration',
    );
    const years = root.querySelector<HTMLInputElement>('[data-duration-part="years"]')!;
    years.focus();
    years.value = '02';
    years.dispatchEvent(new Event('input', { bubbles: true }));
    project(instance, model('P2Y0M0D', 'duration'));
    expect(years.value).toBe('02');
    project(instance, model('P7Y0M0D', 'duration'));
    expect(years.value).toBe('7');
    instance.dispose();
  });

  it('restores rejected provisional input after blur, without trusting handled status', async () => {
    vi.useFakeTimers();
    const { root, instance, original } = mounted(TextField, '<input data-entry-control>', 'saved');
    const input = root.querySelector('input')!;
    const next = document.createElement('button');
    document.body.append(next);
    input.focus();
    input.value = 'not accepted';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    project(instance, original); // Runtime handled event, but rejected mutation.
    expect(input.value).toBe('not accepted');
    next.focus();
    await vi.runAllTimersAsync();
    expect(input.value).toBe('saved');
    instance.dispose();
  });

  it('reconciles after the final native change event, using the latest canonical projection', async () => {
    vi.useFakeTimers();
    const { root, instance } = mounted(TextField, '<input data-entry-control>', 'old');
    const input = root.querySelector('input')!;
    const next = document.createElement('button');
    document.body.append(next);
    input.focus();
    input.value = 'new';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    next.focus();
    input.dispatchEvent(new Event('change', { bubbles: true }));
    project(instance, model('new')); // Committed after blur, before deferred reconciliation.
    await vi.runAllTimersAsync();
    expect(input.value).toBe('new');
    instance.dispose();
  });

  it('reconciles a late change with no preceding input after focus already left', async () => {
    vi.useFakeTimers();
    const { root, instance } = mounted(
      TextField,
      '<input data-entry-control type="date">',
      '2026-01-01',
    );
    const input = root.querySelector('input')!;
    input.focus();
    const next = document.createElement('button');
    document.body.append(next);
    next.focus();
    input.value = '2026-02-01';
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.runAllTimersAsync();
    expect(input.value).toBe('2026-01-01');
    instance.dispose();
  });

  it('normalizes an accepted numeric spelling on blur without losing active editing', async () => {
    vi.useFakeTimers();
    const { root, instance } = mounted(
      NumberField,
      '<input data-entry-control type="number">',
      1,
      'number',
    );
    const input = root.querySelector('input')!;
    const next = document.createElement('button');
    document.body.append(next);
    input.focus();
    input.value = '1.0';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    project(instance, model(1, 'number'));
    expect(input.value).toBe('1.0');
    next.focus();
    await vi.runAllTimersAsync();
    expect(input.value).toBe('1');
    instance.dispose();
  });

  it('reconciles the previous Duration part without overwriting the next active part', async () => {
    vi.useFakeTimers();
    const { root, instance } = mounted(
      DurationField,
      '<div data-entry-control><input data-duration-part="years"><input data-duration-part="months"><input data-duration-part="days"></div>',
      'P1Y0M0D',
      'duration',
    );
    const years = root.querySelector<HTMLInputElement>('[data-duration-part="years"]')!;
    const months = root.querySelector<HTMLInputElement>('[data-duration-part="months"]')!;
    years.focus();
    years.value = '09';
    years.dispatchEvent(new Event('input', { bubbles: true }));
    months.focus();
    months.value = '02';
    months.dispatchEvent(new Event('input', { bubbles: true }));
    project(instance, model('P1Y0M0D', 'duration'));
    await vi.runAllTimersAsync();
    expect(years.value).toBe('1');
    expect(months.value).toBe('02');
    instance.dispose();
  });

  it('does not interrupt composition on blur and reconciles after compositionend', async () => {
    vi.useFakeTimers();
    const { root, instance } = mounted(TextField, '<input data-entry-control>', 'saved');
    const input = root.querySelector('input')!;
    const next = document.createElement('button');
    document.body.append(next);
    input.focus();
    input.dispatchEvent(new Event('compositionstart', { bubbles: true }));
    input.value = 'uncommitted';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    next.focus();
    await vi.runAllTimersAsync();
    expect(input.value).toBe('uncommitted');
    input.dispatchEvent(new Event('compositionend', { bubbles: true }));
    await vi.runAllTimersAsync();
    expect(input.value).toBe('saved');
    instance.dispose();
  });

  it('cancels a scheduled blur reconciliation upon disposal', async () => {
    vi.useFakeTimers();
    const { root, instance } = mounted(TextField, '<input data-entry-control>', 'saved');
    const input = root.querySelector('input')!;
    const next = document.createElement('button');
    document.body.append(next);
    input.focus();
    input.value = 'draft';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    next.focus();
    instance.dispose();
    await vi.runAllTimersAsync();
    expect(input.value).toBe('draft');
  });

  it('defers authoritative updates until composition ends, then reconciles', async () => {
    vi.useFakeTimers();
    const { root, instance } = mounted(TextField, '<input data-entry-control>', 'old');
    const input = root.querySelector('input')!;
    input.focus();
    input.dispatchEvent(new Event('compositionstart', { bubbles: true }));
    input.value = 'partial';
    project(instance, model('external'));
    expect(input.value).toBe('partial');
    input.dispatchEvent(new Event('compositionend', { bubbles: true }));
    await vi.runAllTimersAsync();
    expect(input.value).toBe('external');
    instance.dispose();
  });
});
