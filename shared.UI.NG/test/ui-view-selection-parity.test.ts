// @vitest-environment happy-dom
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { EntryUIViewSelector } from '@manatos/shared-ui-ng';

const source = (path: string): string => readFileSync(resolve(process.cwd(), path), 'utf8');

/** Exercise the compiled Angular component, preserving its real signal-input metadata. */
async function configureSelector(): Promise<void> {
  await TestBed.configureTestingModule({
    imports: [EntryUIViewSelector],
    providers: [provideZonelessChangeDetection()],
  }).compileComponents();
}

afterEach(() => {
  TestBed.resetTestingModule();
  document.body.replaceChildren();
});

describe('NG1 UIS View selector appearance parity', () => {
  it('uses a fixed trigger label, one selected tick, and unchanged canonical selection', async () => {
    await configureSelector();
    const fixture = TestBed.createComponent(EntryUIViewSelector);
    fixture.componentRef.setInput('views', [
      { key: 'main', label: 'Standard', available: true },
      { key: 'compact', label: 'Compact', available: true },
    ]);
    fixture.componentRef.setInput('selected', 'main');
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    document.body.append(root);
    const trigger = root.querySelector<HTMLButtonElement>('.manatos-entry-ui-view-trigger')!;
    expect(trigger.textContent?.replace(/\s+/g, ' ').trim()).toBe('View');
    trigger.click();
    fixture.detectChanges();
    const menu = root.querySelector<HTMLElement>('.manatos-uis-view-menu')!;
    expect(menu.getAttribute('role')).toBe('menu');
    const options = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'));
    expect(options.map((item) => item.getAttribute('aria-checked'))).toEqual(['true', 'false']);
    expect(options.every((item) => item.querySelector('.manatos-uis-view-check'))).toBe(true);
    const selected: string[] = [];
    fixture.componentInstance.selectedChange.subscribe((key) => selected.push(key));
    options[1].click();
    expect(selected).toEqual(['compact']);
    fixture.componentRef.setInput('selected', 'compact');
    fixture.detectChanges();
    expect(trigger.textContent?.replace(/\s+/g, ' ').trim()).toBe('View');
    trigger.click();
    fixture.detectChanges();
    expect(
      Array.from(root.querySelectorAll('[role="menuitemradio"]')).map((item) =>
        item.getAttribute('aria-checked'),
      ),
    ).toEqual(['false', 'true']);
    fixture.destroy();
  });

  it('dismisses its own menu when another Entry View selector is opened', async () => {
    await configureSelector();
    const create = () => {
      const fixture = TestBed.createComponent(EntryUIViewSelector);
      fixture.componentRef.setInput('views', [{ key: 'main', label: 'Standard', available: true }]);
      fixture.componentRef.setInput('selected', 'main');
      fixture.detectChanges();
      document.body.append(fixture.nativeElement as HTMLElement);
      return fixture;
    };
    const first = create();
    const second = create();
    const firstTrigger = (first.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      '.manatos-entry-ui-view-trigger',
    )!;
    const secondTrigger = (second.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      '.manatos-entry-ui-view-trigger',
    )!;
    firstTrigger.click();
    first.detectChanges();
    expect(firstTrigger.getAttribute('aria-expanded')).toBe('true');
    secondTrigger.click();
    first.detectChanges();
    second.detectChanges();
    expect(firstTrigger.getAttribute('aria-expanded')).toBe('false');
    expect(secondTrigger.getAttribute('aria-expanded')).toBe('true');
    first.destroy();
    second.destroy();
  });

  it('applies the same selected-tick contract to standalone and related List View menus', () => {
    const standalone = source('src/components/sys-bo/list/header/ListViews.html');
    const related = source('src/components/sys-bo/entry/EntryLayoutCollectionComponent.html');
    for (const html of [standalone, related]) {
      expect(html).toContain('manatos-uis-view-menu');
      expect(html).toContain('manatos-uis-view-option');
      expect(html).toContain('manatos-uis-view-check');
      expect(html).toContain('role="menuitemradio"');
      expect(html).toContain('[attr.aria-checked]');
      expect(html).not.toContain('[attr.aria-pressed]');
      expect(html).not.toContain('view()?.label'); // labels belong only to menu options
    }
  });
});
