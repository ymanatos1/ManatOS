import {
  Component,
  ChangeDetectorRef,
  inject,
  provideZonelessChangeDetection,
  signal,
  viewChild,
} from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import {
  Ctx2UiRoot,
  Ctx2UiEntryPageRuntime,
  pictureEditorPolicy,
  type UiSurfaceResourceRequest,
  type UiEntryFieldPresentation,
  type UiEntryLayoutItem,
} from '@manatos/shared-ui';
import { EntryContext } from '../../shared.UI.NG/src/components/sys-bo/entry/EntryContext';
import { EntryLayout } from '../../shared.UI.NG/src/components/sys-bo/entry/EntryLayout';
import { EntryPageHost } from '../../shared.UI.NG/src/components/sys-bo/entry/EntryPageHost';
import { PictureEditor } from '../../shared.UI.NG/src/components/sys-bo/entry/picture/PictureEditor';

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
  imports: [EntryLayout, EntryPageHost, PictureEditor],
  providers: [{ provide: EntryContext, useValue: entry }],
  template: `<div class="manatos-entry-panel" data-entry-layout-mode="form" style="width:960px">
      <manatos-entry-layout [items]="items()" />
    </div>
    @if (runtime(); as page) {
      <manatos-entry-page-host
        [nativeRoot]="root"
        [nativeRuntime]="page"
        entityKey="sys-applications"
        [recordId]="id"
      />
    }
    @if (file(); as source) {
      <manatos-picture-editor [file]="source" [policy]="policy" />
    }`,
})
class EntryLayoutAotTest {
  readonly items = signal<readonly UiEntryLayoutItem[]>(baseItems());

  readonly root = new Ctx2UiRoot({
    clientKind: 'entry-aot-recovery',
    clientVersion: '1',
    runtimeMode: 'test',
  });
  readonly id = '123e4567-e89b-42d3-a456-426614174000';
  readonly runtime = signal<Ctx2UiEntryPageRuntime | null>(null);
  readonly file = signal<File | null>(null);
  readonly policy = pictureEditorPolicy('sys-applications', 'pictures', this.root);
  private readonly picture = viewChild(PictureEditor);
  private readonly detector = inject(ChangeDetectorRef);

  async recovery() {
    const tick = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const wait = async (predicate: () => boolean) => {
      for (let i = 0; i < 240 && !predicate(); i++) await tick();
      if (!predicate())
        throw new Error(
          'NG native editor did not become ready ' +
            JSON.stringify([
              document.querySelector<HTMLElement>('manatos-entry-page-host')?.innerText,
              (window as unknown as { __f3Errors: unknown }).__f3Errors,
              this.runtime()?.level.state.entry,
            ]),
        );
    };
    const open = async () => {
      const page = new Ctx2UiEntryPageRuntime(this.root, 'sys-applications', undefined, {
        invocation: { purpose: 'edit', recordId: this.id },
        permissions: { update: true },
        enableUpdate: true,
        resourcePort: {
          async request<T>(q: UiSurfaceResourceRequest): Promise<T> {
            if (q.kind === 'sysbo.related') return { rows: [], total: 0, complete: true } as T;
            if (q.kind !== 'sysbo.entry') throw Error('Unexpected request ' + q.kind);
            return {
              id: '123e4567-e89b-42d3-a456-426614174000',
              name: 'Original',
              fullName: 'Application',
              version: '1.2.3',
              details: 'Original details',
              enabled: true,
              __recordRevision: 'revision',
              __surfaceCapabilities: { read: true, update: true },
            } as T;
          },
        },
      });
      this.runtime.set(page);
      this.detector.detectChanges();
      await wait(
        () => !!document.querySelector('manatos-entry-page-host [data-version-part="minor"]'),
      );
      await tick();
      await tick();
      return page;
    };
    const version = () =>
      document.querySelector<HTMLInputElement>(
        'manatos-entry-page-host [data-version-part="minor"]',
      )!;
    const first = await open();
    const name = document.querySelector<HTMLInputElement>(
      'manatos-entry-page-host [data-entry-field="name"] input[data-entry-control]',
    )!;
    name.focus();
    name.value = 'Edited';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    await tick();
    version().focus();
    version().value = '002';
    const captured = await first.surface.captureRecovery();
    if (captured.status !== 'captured') throw Error('NG Entry capture failed ' + captured.reason);
    this.runtime.set(null);
    this.detector.detectChanges();
    await tick();
    await tick();
    if (first.isActive) throw Error('NG old Entry still active');
    const fresh = await open();
    await fresh.surface.restoreRecovery(captured.snapshot);
    await tick();
    const result = [
      fresh.level.data.current?.['name'],
      fresh.level.data.current?.['version'],
      version().value,
      document.activeElement === version(),
    ];
    this.runtime.set(null);
    this.detector.detectChanges();
    await tick();

    // Real Angular canvas readiness and new File selection, without accepting.
    const canvas = document.createElement('canvas');
    canvas.width = 120;
    canvas.height = 100;
    canvas.getContext('2d')!.fillRect(0, 0, 120, 100);
    const bytes = await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!)));
    const a = new File([bytes], 'a.png', { type: 'image/png' }),
      b = new File([bytes], 'b.png', { type: 'image/png' });
    this.file.set(a);
    this.detector.detectChanges();
    await wait(() => !!this.picture());
    await this.picture()!.awaitRecoveryReady(a);
    const zoom = document.querySelector<HTMLInputElement>(
      'manatos-picture-editor input[type="range"]',
    )!;
    zoom.value = '2';
    zoom.dispatchEvent(new Event('input', { bubbles: true }));
    const transform = this.picture()!.recoveryTransform();
    this.file.set(b);
    this.detector.detectChanges();
    await this.picture()!.awaitRecoveryReady(b);
    this.picture()!.restoreRecoveryTransform(transform);
    await tick();
    result.push(zoom.value === '2', this.picture()!.recoveryTransform().edited);
    this.file.set(null);
    this.detector.detectChanges();
    this.root.dispose();
    return result;
  }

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
        recovery: () => fixture.recovery(),
      },
    });
  })
  .catch((error: unknown) => {
    document.body.dataset['bootstrapError'] = String(error);
    throw error;
  });
