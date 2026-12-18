// @vitest-environment happy-dom
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { List } from '@manatos/shared-ui-ng';

const row = { id: '11111111-1111-4111-8111-111111111111', name: 'Related user' };
const columns = [{ field: 'name', caption: 'Name', sortable: true }];

async function mountedList(configure = true) {
  if (configure) {
    await TestBed.configureTestingModule({
      imports: [List],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
  }
  const fixture = TestBed.createComponent(List);
  fixture.componentRef.setInput('embeddedRows', [row]);
  fixture.componentRef.setInput('embeddedColumns', columns);
  fixture.componentRef.setInput('embeddedEntityKey', 'sys-users');
  fixture.componentRef.setInput('embeddedViewAction', true);
  fixture.componentRef.setInput('embeddedPaging', {
    page: 1,
    pageSize: 2,
    total: 4,
    totalPages: 2,
  });
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  document.body.append(root);
  return {
    fixture,
    root,
    section: root.querySelector<HTMLElement>('section.manatos-list')!,
    overlay: root.querySelector<HTMLElement>('.manatos-list-opening-overlay')!,
  };
}

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('NG1 / EJS1 List parity: delayed loading and Entry precedence', () => {
  it('locks immediately and skips the spinner for a fast refresh', async () => {
    const { fixture, root, section, overlay } = await mountedList();
    const existingRow = root.querySelector('manatos-list-row');
    vi.useFakeTimers();
    fixture.componentRef.setInput('embeddedLoading', true);
    fixture.detectChanges();
    expect(section.hasAttribute('inert')).toBe(true);
    expect(section.getAttribute('aria-busy')).toBe('true');
    expect(overlay.hidden).toBe(true);
    vi.advanceTimersByTime(190);
    fixture.componentRef.setInput('embeddedLoading', false);
    fixture.detectChanges();
    vi.advanceTimersByTime(300);
    fixture.detectChanges();
    expect(overlay.hidden).toBe(true);
    expect(section.hasAttribute('inert')).toBe(false);
    expect(root.querySelector('manatos-list-row')).toBe(existingRow);
    fixture.destroy();
  });

  it('shows a centered spinner after 200 ms without replacing Rows, then clears it', async () => {
    const { fixture, root, overlay, section } = await mountedList();
    const rowNode = root.querySelector('manatos-list-row');
    vi.useFakeTimers();
    fixture.componentRef.setInput('embeddedLanguage', 'EL');
    fixture.componentRef.setInput('embeddedLoading', true);
    fixture.detectChanges();
    vi.advanceTimersByTime(199);
    fixture.detectChanges();
    expect(overlay.hidden).toBe(true);
    vi.advanceTimersByTime(1);
    fixture.detectChanges();
    expect(overlay.hidden).toBe(false);
    expect(overlay.textContent).toContain('Φόρτωση');
    expect(root.querySelector('manatos-list-row')).toBe(rowNode);
    fixture.componentRef.setInput('embeddedLoading', false);
    fixture.detectChanges();
    expect(overlay.hidden).toBe(true);
    expect(section.getAttribute('aria-busy')).toBe('false');
    fixture.destroy();
  });

  it('suppresses the List spinner under Entry loading and starts a fresh delay afterward', async () => {
    const { fixture, overlay, section } = await mountedList();
    vi.useFakeTimers();
    fixture.componentRef.setInput('embeddedParentLoading', true);
    fixture.componentRef.setInput('embeddedLoading', true);
    fixture.detectChanges();
    vi.advanceTimersByTime(250);
    fixture.detectChanges();
    expect(overlay.hidden).toBe(true);
    expect(section.hasAttribute('inert')).toBe(true);
    fixture.componentRef.setInput('embeddedParentLoading', false);
    fixture.detectChanges();
    vi.advanceTimersByTime(199);
    fixture.detectChanges();
    expect(overlay.hidden).toBe(true);
    vi.advanceTimersByTime(1);
    fixture.detectChanges();
    expect(overlay.hidden).toBe(false);
    fixture.destroy();
  });

  it('cancels pending spinner timers on List destruction', async () => {
    const { fixture, overlay } = await mountedList();
    vi.useFakeTimers();
    fixture.componentRef.setInput('embeddedLoading', true);
    fixture.detectChanges();
    fixture.destroy();
    vi.advanceTimersByTime(500);
    expect(overlay.hidden).toBe(true);
  });

  it('shows loading over an empty List, then shows the empty state on completion', async () => {
    const { fixture, root, overlay } = await mountedList();
    fixture.componentRef.setInput('embeddedRows', []);
    fixture.detectChanges();
    vi.useFakeTimers();
    fixture.componentRef.setInput('embeddedLoading', true);
    fixture.detectChanges();
    expect(root.querySelector('.manatos-list-empty')).toBeNull();
    vi.advanceTimersByTime(200);
    fixture.detectChanges();
    expect(overlay.hidden).toBe(false);
    fixture.componentRef.setInput('embeddedLoading', false);
    fixture.detectChanges();
    expect(overlay.hidden).toBe(true);
    expect(root.querySelector('.manatos-list-empty')).not.toBeNull();
    fixture.destroy();
  });

  it('keeps unrelated Lists independently timed', async () => {
    const first = await mountedList();
    const second = await mountedList(false);
    vi.useFakeTimers();
    first.fixture.componentRef.setInput('embeddedLoading', true);
    first.fixture.detectChanges();
    vi.advanceTimersByTime(80);
    second.fixture.componentRef.setInput('embeddedLoading', true);
    second.fixture.detectChanges();
    vi.advanceTimersByTime(120);
    first.fixture.detectChanges();
    second.fixture.detectChanges();
    expect(first.overlay.hidden).toBe(false);
    expect(second.overlay.hidden).toBe(true);
    vi.advanceTimersByTime(80);
    second.fixture.detectChanges();
    expect(second.overlay.hidden).toBe(false);
    first.fixture.destroy();
    second.fixture.destroy();
  });
});

describe('NG1 / EJS1 List parity: interaction freeze during loading', () => {
  it('rejects sort, paging and owning-row opening while loading, then restores them', async () => {
    const { fixture, root, section } = await mountedList();
    const sorts = vi.fn();
    const pages = vi.fn();
    const opens = vi.fn();
    fixture.componentInstance.embeddedSort.subscribe(sorts);
    fixture.componentInstance.embeddedPageAction.subscribe(pages);
    fixture.componentInstance.embeddedRowOpen.subscribe(opens);
    const heading = root.querySelector<HTMLElement>('[data-list-sort-field="name"]')!;
    const next = root.querySelector<HTMLButtonElement>('[data-list-page-action="next"]')!;
    const view = root.querySelector<HTMLButtonElement>('[data-entry-related-view-row]')!;
    const select = root.querySelector<HTMLSelectElement>('select')!;

    fixture.componentRef.setInput('embeddedLoading', true);
    fixture.detectChanges();
    expect(section.hasAttribute('inert')).toBe(true);
    expect(heading.getAttribute('aria-disabled')).toBe('true');
    expect(next.disabled).toBe(true);
    expect(select.disabled).toBe(true);
    heading.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    heading.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
    next.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    select.dispatchEvent(new Event('change', { bubbles: true }));
    view.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(sorts).not.toHaveBeenCalled();
    expect(pages).not.toHaveBeenCalled();
    expect(opens).not.toHaveBeenCalled();

    fixture.componentRef.setInput('embeddedLoading', false);
    fixture.detectChanges();
    expect(section.hasAttribute('inert')).toBe(false);
    heading.click();
    next.click();
    view.click();
    expect(sorts).toHaveBeenCalledWith('name');
    expect(pages).toHaveBeenCalledWith({ action: 'next' });
    expect(opens).toHaveBeenCalledWith(row);
    fixture.destroy();
  });

  it('does not discard visible records or active View controls during refresh', async () => {
    const { fixture, root } = await mountedList();
    const rowNode = root.querySelector('manatos-list-row');
    const viewNode = root.querySelector('[data-entry-related-view-row]');
    const selectNode = root.querySelector('[data-list-rows-per-page]');
    fixture.componentRef.setInput('embeddedLoading', true);
    fixture.detectChanges();
    expect(root.querySelector('manatos-list-row')).toBe(rowNode);
    expect(root.querySelector('[data-entry-related-view-row]')).toBe(viewNode);
    expect(root.querySelector('[data-list-rows-per-page]')).toBe(selectNode);
    fixture.componentRef.setInput('embeddedLoading', false);
    fixture.detectChanges();
    expect(root.querySelector('manatos-list-row')).toBe(rowNode);
    expect(root.querySelector('[data-list-rows-per-page]')).toBe(selectNode);
    fixture.destroy();
  });
});
