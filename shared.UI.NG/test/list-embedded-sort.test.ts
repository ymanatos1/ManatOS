// @vitest-environment happy-dom
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { List, ListColumnsRow } from '@manatos/shared-ui-ng';

/** Real Header -> ColumnsRow output, without DOM inspection in the List parent. */
describe('embedded List sorting ownership', () => {
  it('emits sort only for a sortable column', async () => {
    await TestBed.configureTestingModule({
      imports: [ListColumnsRow],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
    const fixture = TestBed.createComponent(ListColumnsRow);
    fixture.componentRef.setInput('embeddedColumns', [
      { field: 'name', caption: 'Name', sortable: true },
      { field: 'status', caption: 'Status', sortable: false },
    ]);
    const sorted = vi.fn();
    fixture.componentInstance.sortRequested.subscribe(sorted);
    fixture.detectChanges();
    const headings = fixture.nativeElement.querySelectorAll(
      '[role="columnheader"]',
    ) as NodeListOf<HTMLElement>;
    headings[0]!.click();
    headings[1]!.click();
    expect(sorted).toHaveBeenCalledTimes(1);
    expect(sorted).toHaveBeenCalledWith('name');
    fixture.destroy();
  });

  it('toggles Header sort affordance for zero, one and multiple records', async () => {
    await TestBed.configureTestingModule({
      imports: [ListColumnsRow],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
    const fixture = TestBed.createComponent(ListColumnsRow);
    fixture.componentRef.setInput('embeddedColumns', [
      { field: 'name', caption: 'Name', sortable: true },
      { field: 'status', caption: 'Status', sortable: false },
    ]);
    const sorted = vi.fn();
    fixture.componentInstance.sortRequested.subscribe(sorted);
    fixture.componentRef.setInput('sortAvailable', false);
    fixture.detectChanges();
    const heading = fixture.nativeElement.querySelector('[role="columnheader"]') as HTMLElement;
    expect(heading.querySelector('.manatos-list-sort-icon')).toBeNull();
    expect(heading.hasAttribute('tabindex')).toBe(false);
    heading.click();
    expect(sorted).not.toHaveBeenCalled();
    fixture.componentRef.setInput('sortAvailable', true);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="columnheader"]')).toBe(heading);
    expect(heading.querySelector('.manatos-list-sort-icon')).not.toBeNull();
    heading.click();
    expect(sorted).toHaveBeenCalledOnce();
    fixture.componentRef.setInput('sortAvailable', false);
    fixture.detectChanges();
    expect(heading.querySelector('.manatos-list-sort-icon')).toBeNull();
    heading.click();
    expect(sorted).toHaveBeenCalledOnce();
    fixture.destroy();
  });

  it('uses canonical related total rather than visible page length for sort availability', async () => {
    await TestBed.configureTestingModule({
      imports: [List],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
    const fixture = TestBed.createComponent(List);
    fixture.componentRef.setInput('embeddedColumns', [
      { field: 'name', caption: 'Name', sortable: true },
    ]);
    fixture.componentRef.setInput('embeddedRows', [{ id: 'one', name: 'Only visible row' }]);
    const paging = (total: number) => ({ page: 1, pageSize: 1, total, totalPages: total });
    fixture.componentRef.setInput('embeddedPaging', paging(1));
    fixture.detectChanges();
    const heading = fixture.nativeElement.querySelector('[role="columnheader"]') as HTMLElement;
    expect(heading.querySelector('.manatos-list-sort-icon')).toBeNull();
    fixture.componentRef.setInput('embeddedPaging', paging(2));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="columnheader"]')).toBe(heading);
    expect(heading.querySelector('.manatos-list-sort-icon')).not.toBeNull();
    fixture.componentRef.setInput('embeddedPaging', paging(0));
    fixture.componentRef.setInput('embeddedRows', []);
    fixture.detectChanges();
    expect(heading.querySelector('.manatos-list-sort-icon')).toBeNull();
    fixture.destroy();
  });
});
