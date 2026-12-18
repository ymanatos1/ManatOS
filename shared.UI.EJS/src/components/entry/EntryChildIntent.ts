/** A concrete Entry child reports intent; the host owns semantic authorization and state mutation. */
export type EntryChildIntent =
  | { readonly kind: 'related-view'; readonly key: string; readonly view: string }
  | { readonly kind: 'related-retry' | 'related-refresh' | 'related-inspect'; readonly key: string }
  | {
      readonly kind: 'related-page';
      readonly key: string;
      readonly action: 'first' | 'previous' | 'next' | 'last';
    }
  | { readonly kind: 'related-sort'; readonly key: string; readonly field: string }
  | { readonly kind: 'related-size'; readonly key: string; readonly size: string }
  | { readonly kind: 'related-open'; readonly key: string; readonly id: string };

export function emitEntryChildIntent(owner: HTMLElement, detail: EntryChildIntent): void {
  owner.dispatchEvent(
    new CustomEvent<EntryChildIntent>('manatos:entry-child-intent', {
      bubbles: true,
      detail,
    }),
  );
}
