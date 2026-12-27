import { InjectionToken } from '@angular/core';
import type { MetadataLanguage } from '@manatos/shared/modern';
import type { UiListReferenceQuickPicker, UiRuntimeCatalogue } from '@manatos/shared-ui';

export const FILTER_FIELD_OWNER = new InjectionToken<{
  runtimeCatalogue(): UiRuntimeCatalogue | undefined;
  change(field: string, value: string): void;
  browse(field: string): void;
  load(field: string, language: MetadataLanguage): Promise<UiListReferenceQuickPicker | undefined>;
}>('List filter field owner');
