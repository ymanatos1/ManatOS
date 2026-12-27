import { resolveMetadataText } from '@manatos/shared/modern';
import { Directive, inject, input, type OnChanges } from '@angular/core';
import { EntryContext } from '../entry/EntryContext';
import { FILTER_FIELD_OWNER } from './FilterFieldOwner';
import {
  createUiFieldBehavior,
  type UiFieldBehavior,
  type UiEntryFieldPresentation,
} from '@manatos/shared-ui';

/**
 * One inherited native Field contract for ALL registered Angular Field types.
 * It owns only metadata/Behavior preparation and displayText(). Concrete Field
 * HTML selects the actual native controls; the explicit manatosNativeFieldInteraction
 * directive marks controls whose generic DOM events participate in UIS transport.
 * This base MUST NOT attach DOM listeners, mutate #data.current, or choose a type's
 * layout. @Directive metadata preserves required inputs through NgComponentOutlet.
 */
@Directive()
export abstract class EntryFieldRendererBase implements OnChanges {
  readonly field = input.required<UiEntryFieldPresentation>();
  protected behavior: UiFieldBehavior | null = null;
  protected readonly filterOwner = inject(FILTER_FIELD_OWNER, { optional: true });
  protected readonly catalogueOwner = this.filterOwner ?? inject(EntryContext);
  private behaviorKey = '';

  ngOnChanges(): void {
    const model = this.field();
    const key = `${model.entityKey}.${model.field}`;
    if (this.behaviorKey !== key) {
      this.behavior = createUiFieldBehavior(
        model.entityKey,
        model.field,
        this.catalogueOwner.runtimeCatalogue(),
      );
      this.behaviorKey = key;
    }
  }

  /** Derived Field copy only: never writes translated text into canonical Entry state. */
  protected uiText(key: string): string {
    return resolveMetadataText(`@UIS.${key}`, this.field().language);
  }

  protected displayText(): string {
    const model = this.field();
    return this.behavior?.formatText(model.value, model.language) ?? model.text;
  }
}
