// @vitest-environment happy-dom
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { ListRow } from '@manatos/shared-ui-ng';

describe('embedded List row ownership', () => {
  it('opens the owning record only through its own link or explicit View action', async () => {
    await TestBed.configureTestingModule({
      imports: [ListRow],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
    const fixture = TestBed.createComponent(ListRow);
    const row = { id: 'related-id', name: 'Related' };
    fixture.componentRef.setInput('index', 0);
    fixture.componentRef.setInput('embeddedRow', row);
    fixture.componentRef.setInput('embeddedColumns', []);
    const opened = vi.fn();
    fixture.componentInstance.embeddedRowOpen.subscribe(opened);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const click = (element: Element): boolean => {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true });
      element.dispatchEvent(event);
      return event.defaultPrevented;
    };

    // The row itself is not a navigation target.
    expect(click(root)).toBe(false);
    expect(opened).not.toHaveBeenCalled();

    // Links owned by a Cell must retain their own navigation semantics.
    for (const href of ['/bo/Organization/reference-id', 'mailto:user@example.org']) {
      const link = root.ownerDocument.createElement('a');
      link.href = href;
      link.textContent = 'Referenced record';
      root.append(link);
      expect(click(link)).toBe(false);
      expect(opened).not.toHaveBeenCalled();
      link.remove();
    }

    const own = root.ownerDocument.createElement('a');
    own.href = '/bo/User/related-id';
    own.setAttribute('data-uis-entry-own-link', '');
    root.append(own);
    expect(click(own)).toBe(true);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(opened).toHaveBeenCalledWith(row);

    const view = root.ownerDocument.createElement('button');
    view.type = 'button';
    view.setAttribute('data-entry-related-view-row', '');
    root.append(view);
    expect(click(view)).toBe(true);
    expect(opened).toHaveBeenCalledTimes(2);
    expect(opened).toHaveBeenLastCalledWith(row);
    fixture.destroy();
  });
});

describe('embedded List native Cell link contract', () => {
  it('keeps primary and referenced-record links distinct after Angular HTML sanitization', async () => {
    await TestBed.configureTestingModule({
      imports: [ListRow],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
    const fixture = TestBed.createComponent(ListRow);
    const ownId = '11111111-1111-4111-8111-111111111111';
    const referenceId = '22222222-2222-4222-8222-222222222222';
    const row = { id: ownId, name: 'User', principalId: referenceId };
    fixture.componentRef.setInput('index', 0);
    fixture.componentRef.setInput('embeddedRow', row);
    fixture.componentRef.setInput('embeddedEntityKey', 'sys-users');
    fixture.componentRef.setInput('embeddedColumns', [
      { field: 'name', caption: 'Name' },
      { field: 'principalId', caption: 'Principal' },
    ]);
    fixture.componentRef.setInput('embeddedReferences', {
      'sys-principals': [{ id: referenceId, name: 'Organization' }],
    });
    const opened = vi.fn();
    fixture.componentInstance.embeddedRowOpen.subscribe(opened);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const owner = root.querySelector<HTMLAnchorElement>('a[data-uis-entry-own-link]');
    const referenced = root.querySelector<HTMLAnchorElement>(
      `a[href="/bo/sys-principals/${referenceId}"]`,
    );
    expect(owner?.getAttribute('href')).toBe(`/bo/sys-users/${ownId}`);
    expect(referenced).not.toBeNull();
    expect(referenced?.hasAttribute('data-uis-entry-own-link')).toBe(false);

    const referenceClick = new MouseEvent('click', { bubbles: true, cancelable: true });
    referenced!.dispatchEvent(referenceClick);
    expect(referenceClick.defaultPrevented).toBe(false);
    expect(opened).not.toHaveBeenCalled();

    const ownerClick = new MouseEvent('click', { bubbles: true, cancelable: true });
    owner!.dispatchEvent(ownerClick);
    expect(ownerClick.defaultPrevented).toBe(true);
    expect(opened).toHaveBeenCalledWith(row);
    fixture.destroy();
  });
});
