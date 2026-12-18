// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { EntryChildIntent } from '../src/components/entry/EntryChildIntent.js';
import {
  bindRelatedIntents,
  bindRelatedListIntents,
  disposeRelatedListIntents,
  disposeEntryRelatedCollections,
} from '../src/components/entry/EntryRelatedCollection.js';
import { mountListNativeInteractions } from '../src/components/list/ListNativeInteractions.js';

const watch = (host: HTMLElement): EntryChildIntent[] => {
  const intents: EntryChildIntent[] = [];
  host.addEventListener('manatos:entry-child-intent', (event) => {
    intents.push((event as CustomEvent<EntryChildIntent>).detail);
  });
  return intents;
};

describe('EJS1 concrete Entry child native intent ownership', () => {
  it('preserves standalone selection and UIS route dispatch with idempotent disposal', () => {
    const host = document.createElement('section');
    host.innerHTML = `
      <div tabindex="0" data-list-row-index="0"><a href="#row">Record</a></div>
      <div tabindex="0" data-list-sort-field="name">Sort</div>
      <button data-list-page-action="next">Next</button>
      <select data-list-rows-per-page><option value="25">25</option></select>`;
    document.body.append(host);
    const selected: string[] = [];
    const dispatched: string[] = [];
    const runtime = {
      level: { state: { list: { selectionMode: 'single' } }, data: { list: [{ id: 'record-1' }] } },
      selectRow(id: string) {
        selected.push(id);
        return true;
      },
      dispatchInteraction(kind: string) {
        dispatched.push(kind);
        return { consumed: false, preventDefault: false };
      },
    } as unknown as Parameters<typeof mountListNativeInteractions>[1];
    const dispose = mountListNativeInteractions(host, runtime, (id) => selected.push(`open:${id}`));
    host.querySelector<HTMLAnchorElement>('a')!.click();
    host
      .querySelector<HTMLElement>('[data-list-row-index]')!
      .dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', cancelable: true }),
      );
    host
      .querySelector<HTMLElement>('[data-list-row-index]')!
      .dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    host
      .querySelector<HTMLElement>('[data-list-sort-field]')!
      .dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', cancelable: true }),
      );
    host.querySelector<HTMLButtonElement>('[data-list-page-action]')!.click();
    host
      .querySelector<HTMLSelectElement>('select')!
      .dispatchEvent(new Event('change', { bubbles: true }));
    expect(selected).toEqual([
      'record-1',
      'record-1',
      'open:record-1',
      'record-1',
      'open:record-1',
    ]);
    expect(dispatched).toEqual(['list-column-header', 'list-pagination', 'list-pagination']);
    dispose();
    dispose();
    host.querySelector<HTMLButtonElement>('[data-list-page-action]')!.click();
    expect(dispatched).toHaveLength(3);
    host.remove();
  });

  it('bridges child-owned List routes into Entry intents once, without selector ownership in the parent', () => {
    const collection = document.createElement('div');
    collection.dataset['entryRelated'] = 'licenses';
    collection.innerHTML = `
      <button type="button" data-entry-related-view-trigger="licenses" aria-expanded="false"></button>
      <div class="manatos-entry-related-view-menu" hidden><button type="button" data-entry-related-view-option="compact"></button></div>
      <button type="button" data-entry-related-refresh="licenses"></button>
      <button type="button" data-entry-related-retry="licenses"></button>
      <section class="manatos-list-embedded" data-list data-list-layout="List">
        <div tabindex="0" data-list-sort-field="name"><span>Sort</span></div>
        <button type="button" data-list-page-action="next">Next</button>
        <button type="button" data-list-page-action="previous" disabled>Previous</button>
        <select data-list-rows-per-page><option value="25">25</option></select>
        <div data-entry-related-id="abc">
          <a href="#record" data-uis-entry-own-link>Own Entry</a>
          <a href="#reference">Referenced Entry</a>
          <a href="mailto:example@example.org">Email</a>
          <button type="button" data-entry-related-view-row>View</button>
        </div>
      </section>`;
    document.body.append(collection);
    const viewTrigger = collection.querySelector<HTMLButtonElement>(
      '[data-entry-related-view-trigger]',
    )!;
    viewTrigger.getBoundingClientRect = () =>
      ({
        top: 20,
        bottom: 54,
        left: 20,
        right: 170,
        width: 150,
        height: 34,
      }) as DOMRect;
    const list = collection.querySelector<HTMLElement>('.manatos-list-embedded')!;
    bindRelatedIntents(collection);
    bindRelatedIntents(collection);
    bindRelatedListIntents(collection, list);
    bindRelatedListIntents(collection, list);
    const intents = watch(collection);
    (collection.querySelector('[data-entry-related-view-trigger]') as HTMLButtonElement).click();
    expect(collection.querySelector('[aria-expanded]')?.getAttribute('aria-expanded')).toBe('true');
    (document.body.querySelector('[data-entry-related-view-option]') as HTMLButtonElement).click();
    (collection.querySelector('[data-entry-related-refresh]') as HTMLButtonElement).click();
    (collection.querySelector('[data-entry-related-retry]') as HTMLButtonElement).click();
    (collection.querySelector('[data-list-page-action="next"]') as HTMLButtonElement).click();
    (collection.querySelector('[data-list-page-action="previous"]') as HTMLButtonElement).click();
    (collection.querySelector('[data-list-sort-field]') as HTMLElement).click();
    const header = collection.querySelector('[data-list-sort-field]')!;
    header.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', cancelable: true }),
    );
    const own = collection.querySelector<HTMLAnchorElement>('[data-uis-entry-own-link]')!;
    own.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    const reference = collection.querySelector<HTMLAnchorElement>('a[href="#reference"]')!;
    const refClick = new MouseEvent('click', { bubbles: true, cancelable: true });
    reference.dispatchEvent(refClick);
    expect(refClick.defaultPrevented).toBe(false);
    const email = collection.querySelector<HTMLAnchorElement>('a[href^="mailto:"]')!;
    email.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    (collection.querySelector('[data-entry-related-view-row]') as HTMLButtonElement).click();
    collection.querySelector('select')!.dispatchEvent(new Event('change', { bubbles: true }));
    expect(intents).toEqual([
      { kind: 'related-view', key: 'licenses', view: 'compact' },
      { kind: 'related-refresh', key: 'licenses' },
      { kind: 'related-retry', key: 'licenses' },
      { kind: 'related-page', key: 'licenses', action: 'next' },
      { kind: 'related-sort', key: 'licenses', field: 'name' },
      { kind: 'related-sort', key: 'licenses', field: 'name' },
      { kind: 'related-open', key: 'licenses', id: 'abc' },
      { kind: 'related-open', key: 'licenses', id: 'abc' },
      { kind: 'related-size', key: 'licenses', size: '25' },
    ]);
    disposeRelatedListIntents(collection);
    list.querySelector<HTMLButtonElement>('[data-list-page-action="next"]')!.click();
    expect(intents).toHaveLength(9);
    disposeEntryRelatedCollections(collection);
    collection.remove();
  });
});
