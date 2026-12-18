import { EntryFieldRendererBase } from '../EntryFieldRendererBase';
import { FieldControlShell } from '../FieldControlShell';
import { NativeFieldInteraction } from '../NativeFieldInteraction';
import {
  mountCanonicalRichText,
  syncCanonicalRichText,
  disposeCanonicalRichText,
} from '@manatos/shared-ui';
import {
  AfterViewChecked,
  AfterViewInit,
  Component,
  ElementRef,
  OnDestroy,
  computed,
  inject,
} from '@angular/core';

/** Shared one-Markdown-value editor, mounted on the native CTX2 Field. */
@Component({
  selector: 'manatos-richtext-field',
  standalone: true,
  imports: [FieldControlShell, NativeFieldInteraction],
  templateUrl: './RichTextField.html',
})
export class RichTextField
  extends EntryFieldRendererBase
  implements AfterViewInit, AfterViewChecked, OnDestroy
{
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private richRoot: HTMLElement | null = null;
  private projectedValue: unknown;
  private projectedReadOnly: boolean | undefined;
  private projectedPolicy: string | undefined;
  protected readonly modes = computed(() => {
    const requested = this.field().presentation?.richText?.modes ?? [
      'visual',
      'markdown',
      'preview',
    ];
    const allowed = requested.filter(
      (mode, i) =>
        ['visual', 'markdown', 'preview'].includes(mode) && requested.indexOf(mode) === i,
    );
    return allowed.length ? allowed : ['markdown'];
  });
  protected readonly markdownValue = computed(() => String(this.field().value ?? ''));
  protected readonly initialMode = computed(() => {
    const requested = this.field().presentation?.richText?.initialMode;
    return requested && this.modes().includes(requested)
      ? requested
      : (this.modes()[0] ?? 'markdown');
  });

  ngAfterViewInit(): void {
    this.richRoot = this.element.nativeElement.querySelector<HTMLElement>('[data-rich-text-field]');
    if (this.richRoot) mountCanonicalRichText(this.richRoot);
  }

  ngAfterViewChecked(): void {
    const root = this.richRoot;
    if (!root) return;
    const field = this.field();
    const policy = [
      'modes',
      'initial-mode',
      'initial-height',
      'min-height',
      'max-height',
      'content-type',
      'resizable',
    ]
      .map((attribute) => root.getAttribute(`data-rich-text-${attribute}`) ?? '')
      .join('|');
    if (
      !Object.is(this.projectedValue, field.value) ||
      this.projectedReadOnly !== field.readOnly ||
      this.projectedPolicy !== policy
    ) {
      this.projectedValue = field.value;
      this.projectedReadOnly = field.readOnly;
      this.projectedPolicy = policy;
      syncCanonicalRichText(root);
    }
  }

  ngOnDestroy(): void {
    if (this.richRoot) disposeCanonicalRichText(this.richRoot);
    this.richRoot = null;
  }
}
