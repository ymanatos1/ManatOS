import { Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import {
  Ctx2UiRoot,
  type UiEntryFieldPresentation,
  type UiEntryLayoutItem,
} from '@manatos/shared-ui';
import { EntryContext } from '../../shared.UI.NG/src/components/sys-bo/entry/EntryContext';
import { EntryLayout } from '../../shared.UI.NG/src/components/sys-bo/entry/EntryLayout';

/** AOT integration fixture: the production EntryLayout and every registered child
 * are compiled by Angular. Only the owning Entry runtime boundary is substituted.
 * No HTML reconstruction, fixture component registry or replacement Field renderer. */
const field = (key: string, label?: string): UiEntryFieldPresentation => ({
  entityKey: 'sys-principals',
  field: key,
  language: 'EN',
  label: label ?? key,
  type: 'string',
  required: false,
  readOnly: false,
  visible: true,
  dirty: false,
  valid: true,
  issues: [],
  text: '',
  value: '',
});

// The compiled fixture uses the same physical metadata authority as a live Entry.
const catalogueOwner = new Ctx2UiRoot({
  clientKind: 'entry-layout-aot',
  clientVersion: '1',
  runtimeMode: 'test',
});

const entry = {
  runtimeCatalogue: () => catalogueOwner,
  field,
  language: signal<'EN' | 'EL'>('EN'),
  level: signal(null),
  inspectorAllowed: signal(false),
  openToolsField: signal<string | null>(null),
  dispatchFieldInteraction: () => ({
    handled: false,
    consumed: false,
    preventDefault: false,
    effects: [],
  }),
  authorizedReferenceProjections: () => ({}),
};

const baseItems = (): readonly UiEntryLayoutItem[] => [
  { kind: 'field', layoutId: 'first', field: 'firstName', span: 6 },
  { kind: 'field', layoutId: 'last', field: 'lastName', span: 6 },
  { kind: 'break', layoutId: 'break', span: 12 },
  { kind: 'spacer', layoutId: 'spacer', span: 3 },
  {
    kind: 'column',
    layoutId: 'group',
    span: 9,
    content: [{ kind: 'field', layoutId: 'nested', field: 'description', span: 6 }],
  },
];

@Component({
  standalone: true,
  selector: 'manatos-entry-layout-aot-test',
  imports: [EntryLayout],
  providers: [{ provide: EntryContext, useValue: entry }],
  template: `<div class="manatos-entry-panel" data-entry-layout-mode="form" style="width:960px">
    <manatos-entry-layout [items]="items()" />
  </div>`,
})
class EntryLayoutAotTest {
  readonly items = signal<readonly UiEntryLayoutItem[]>(baseItems());

  geometry(): void {
    this.items.set([
      { kind: 'field', layoutId: 'first', field: 'firstName', span: 9 },
      { kind: 'field', layoutId: 'last', field: 'lastName', span: 3 },
      { kind: 'break', layoutId: 'break', span: 12 },
      { kind: 'spacer', layoutId: 'spacer', span: 2 },
      {
        kind: 'column',
        layoutId: 'group',
        span: 10,
        content: [{ kind: 'field', layoutId: 'nested', field: 'description', span: 9 }],
      },
    ]);
  }

  structure(): void {
    this.items.set([
      { kind: 'field', layoutId: 'first', field: 'firstName', span: 9 },
      { kind: 'field', layoutId: 'replacement', field: 'lastName', span: 3 },
      { kind: 'break', layoutId: 'break', span: 12 },
      { kind: 'spacer', layoutId: 'spacer', span: 2 },
      {
        kind: 'column',
        layoutId: 'group',
        span: 10,
        content: [{ kind: 'field', layoutId: 'nested', field: 'description', span: 9 }],
      },
    ]);
  }
}

bootstrapApplication(EntryLayoutAotTest, { providers: [provideZonelessChangeDetection()] })
  .then((application) => {
    const fixture = application.components[0]?.instance;
    if (!(fixture instanceof EntryLayoutAotTest)) {
      throw new Error('Angular EntryLayout AOT fixture was not mounted.');
    }
    // Expose only fixture operations to the browser assertions.
    Object.assign(window, {
      __manatosEntryLayoutF3: {
        geometry: () => fixture.geometry(),
        structure: () => fixture.structure(),
      },
    });
  })
  .catch((error: unknown) => {
    document.body.dataset['bootstrapError'] = String(error);
    throw error;
  });
