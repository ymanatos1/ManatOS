import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/** Package builds compile the real Angular templates before these source contracts run. */
describe('NG1 initial loading ownership contracts', () => {
  const source = (path: string): string => readFileSync(resolve(process.cwd(), path), 'utf8');

  it('mounts only the standalone List opening veil and leaves embedded Lists alone', () => {
    const template = source('src/components/sys-bo/list/List.html');
    const list = source('src/components/sys-bo/list/List.ts');
    expect(template).toContain(
      '[class.manatos-list-opening]="embeddedRows() === null && openingVeil()"',
    );
    expect(template).toContain('openingVeil() && openingSpinner()');
    expect(template).toContain('loadingSpinner()');
    expect(template).toContain('manatos-list-activity-overlay');
    expect(template).toContain('@if (embeddedRows(); as rows)');
    expect(list).toContain('readonly openingVeil = input(false)');
    expect(list).toContain('readonly openingSpinner = input(false)');
    expect(list).toContain('new UiDelayedActivityPresentation');
    expect(list).toContain('this.loadingActivity.dispose()');
    expect(list).toContain('this.embeddedLoading() && !this.embeddedParentLoading()');
  });

  it('does not render standalone empty success before the first successful result', () => {
    const template = source('src/components/sys-bo/list/List.html');
    // Keep the whole empty-state predicate together; Prettier may wrap its tokens.
    const emptyPredicate = [
      '@empty { @if (!context?.level()?.state?.list?.loading',
      '&& !context?.level()?.state?.list?.error',
      '&& context?.level()?.state?.list?.loadSucceeded === true) {',
    ].join(' ');
    expect(template.replace(/\s+/g, ' ')).toContain(emptyPredicate);
    expect(template).toContain("uiText('ListNoRelatedEntries', embeddedLanguage())");
  });

  it('never focuses a failed List and leaves Entry Close/Cancel exposed', () => {
    const host = source('src/components/sys-bo/list/ListPageHost.ts');
    const entry = source('src/components/sys-bo/entry/EntryPageHost.html');
    const css = source('src/components/sys-bo/entry/Entry.css');
    expect(host).toContain('!level.state.list.error &&');
    expect(entry).toContain(
      '!initializationVeil() && !entry.level()?.state?.entry?.recoveryFailed',
    );
    expect(css).not.toContain(
      '.manatos-entry-page-host.manatos-entry-initializing .manatos-entry-action-bar,',
    );
    expect(css).toContain(
      '.manatos-entry-page-host.manatos-entry-initializing .manatos-entry-action-bar {',
    );
  });

  it('covers an Entry only until actual loading and initial Angular rendering finish', () => {
    const entry = source('src/components/sys-bo/entry/EntryPageHost.ts');
    const template = source('src/components/sys-bo/entry/EntryPageHost.html');
    expect(entry).not.toContain('UiDelayedActivityPresentation');
    expect(entry).not.toContain('setTimeout(');
    expect(entry).not.toContain('requestAnimationFrame(');
    expect(entry).toMatch(/initializationVeil = computed\(/);
    expect(entry).toContain(
      '!state.error && !state.recoveryFailed && (state.loading || !this.initialRenderReady())',
    );
    expect(entry).toContain('afterEveryRender(');
    expect(entry).toContain('this.mountedViewReady()');
    expect(entry).toContain('this.initialRenderReady.set(true);');
    expect(entry).toContain('this.initialRenderReady.set(false);');
    expect(template).toContain('[hidden]="!initializationVeil()"');
  });

  it('preserves deliberately focused popup controls when loading finishes', () => {
    const list = source('src/components/sys-bo/list/ListPageHost.ts');
    const entry = source('src/components/sys-bo/entry/EntryPageHost.ts');
    for (const host of [list, entry]) {
      expect(host).toContain('const active = root.ownerDocument.activeElement;');
    }
    expect(list).toContain(`const dialog = root.closest('[role="dialog"]');`);
    expect(list).toContain(
      'if (active && active !== root.ownerDocument.body && active !== dialog) return;',
    );
    expect(entry).toContain('if (active && active !== root.ownerDocument.body) return;');
  });
});
