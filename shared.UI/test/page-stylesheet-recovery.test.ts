import { describe, expect, it } from 'vitest';
import { ensureUiPageStylesheet } from '../src/pages/source.js';

class TestPageStylesheetLink {
  rel = '';
  href = '';
  dataset: Record<string, string> = {};
  sheet: object | null = null;
  private listeners = new Map<string, () => void>();

  constructor(private readonly documentRoot: TestPageDocument) {}

  getAttribute(name: string): string | null {
    return name === 'href' ? this.href : null;
  }

  addEventListener(name: string, callback: () => void): void {
    this.listeners.set(name, callback);
  }

  replaceWith(next: TestPageStylesheetLink): void {
    this.documentRoot.link = next;
  }

  settle(event: 'load' | 'error'): void {
    if (event === 'load') this.sheet = {};
    this.listeners.get(event)?.();
  }
}

class TestPageDocument {
  link: TestPageStylesheetLink | null = null;
  readonly head = {
    querySelector: (): TestPageStylesheetLink | null => this.link,
    append: (link: TestPageStylesheetLink): void => {
      this.link = link;
    },
  };

  createElement(): TestPageStylesheetLink {
    return new TestPageStylesheetLink(this);
  }
}

const page = { folder: 'static', name: 'Home' };
const ensure = (doc: TestPageDocument) => ensureUiPageStylesheet(page, doc as unknown as Document);

describe('page stylesheet outage recovery', () => {
  it('preserves a successfully loaded server-rendered stylesheet', () => {
    const doc = new TestPageDocument();
    const ssr = doc.createElement();
    ssr.href = '/_manatos/pages/static/Styles.css';
    ssr.sheet = {};
    doc.link = ssr;
    ensure(doc);
    expect(doc.link).toBe(ssr);
  });

  it('retries a failed server-rendered stylesheet with the same URL', () => {
    const doc = new TestPageDocument();
    const failed = doc.createElement();
    failed.href = '/_manatos/pages/static/Styles.css';
    doc.link = failed;
    ensure(doc);
    expect(doc.link).not.toBe(failed);
    expect(doc.link?.href).toBe(failed.href);
  });

  it('keeps pending loads but retries after a failed load event', () => {
    const doc = new TestPageDocument();
    ensure(doc);
    const pending = doc.link;
    expect(pending).not.toBeNull();
    ensure(doc);
    expect(doc.link).toBe(pending);
    pending?.settle('error');
    ensure(doc);
    expect(doc.link).not.toBe(pending);
    const replacement = doc.link;
    replacement?.settle('load');
    ensure(doc);
    expect(doc.link).toBe(replacement);
  });

  it('switches page folders without retaining the previous stylesheet', () => {
    const doc = new TestPageDocument();
    ensure(doc);
    const home = doc.link;
    ensureUiPageStylesheet(
      { folder: 'documentation', name: 'Documentation' },
      doc as unknown as Document,
    );
    expect(doc.link).not.toBe(home);
    expect(doc.link?.href).toBe('/_manatos/pages/documentation/Styles.css');
  });
});
