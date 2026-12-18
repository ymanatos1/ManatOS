import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const testDirectory = dirname(fileURLToPath(import.meta.url));
const uiSource = (path: string) => readFile(resolve(testDirectory, '..', '..', path), 'utf8');
const sharedSource = (path: string) =>
  readFile(resolve(testDirectory, '..', '..', '..', 'shared', path), 'utf8');

describe('generic Date and Duration entry layout', () => {
  it('renders three ordinary Fields with a metadata row break, without a composite', async () => {
    const uiMetadata = await sharedSource('src/metadata/ui/manatos/licensing/ui-licenses.ts');
    const fieldRenderer = await uiSource('views/components/sysbo/entry/fields/form-field.ejs');
    const legacyRenderer = await uiSource(
      'views/components/sysbo/entry/shell/entry-tab-content.ejs',
    );
    const entryRenderer = await uiSource('views/components/runtime/entity-entry.ejs');
    const registry = await uiSource('src/presentation/metadata/component-registry.ts');
    const canonicalMetadata = await sharedSource(
      'src/metadata/bo/manatos/licensing/bo-licenses.ts',
    );

    expect(uiMetadata).toContain("{ kind: 'field', field: 'validFrom', span: 6 }");
    expect(uiMetadata).toContain("{ kind: 'field', field: 'validityDuration', span: 6 }");
    expect(uiMetadata).toContain("{ kind: 'field', field: 'validUntil', span: 6 }");
    expect(uiMetadata).toContain("{ kind: 'break' }");
    expect(uiMetadata).not.toContain("key: 'date-duration-range'");
    expect(uiMetadata).not.toContain('canonical: {');
    expect(registry).not.toContain("'date-duration-range'");
    expect(legacyRenderer).toContain("content.kind === 'break'");
    expect(entryRenderer).toContain("content.kind === 'break'");
    expect(fieldRenderer).toContain('data-field-calculation-expression');
    expect(canonicalMetadata).toContain('CalendarAddDuration(validFrom, validityDuration)');
    expect(canonicalMetadata).toContain('CalendarDurationBetween(validFrom, validUntil)');
  });

  it('keeps canonical field calculations in debugging without special components', async () => {
    const renderer = await uiSource('views/components/runtime/entity-entry.ejs');
    const debuggingModel = await uiSource('src/presentation/metadata/debugging-model.ts');
    const panel = await uiSource('views/components/debugging/debugging-panel.ejs');

    expect(renderer).toContain('buildMetadataDebuggingModel({');
    expect(debuggingModel).toContain('FIELD CALCULATIONS');
    expect(debuggingModel).toContain('expressionOf(fieldMetadata.calculation)');
    expect(debuggingModel).not.toContain('COMPONENT CALCULATIONS');
    expect(panel).toContain('data-debug-inspect-ctx');
  });
});
