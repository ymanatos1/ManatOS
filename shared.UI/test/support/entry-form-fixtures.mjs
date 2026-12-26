/** Geometry fixtures assembled from the actual NG1/EJS1 layout templates.
 * Angular's structural directives are represented by their rendered element
 * branches plus the real display:contents component-host hierarchy. They are
 * not a replacement for Angular application integration tests. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../../..');
const paths = {
  ng: resolve(root, 'shared.UI.NG/src/components/sys-bo/entry'),
  ejs: resolve(root, 'shared.UI.EJS/src/components/entry/templates'),
};

export function entryCss(client) {
  return readFileSync(
    client === 'ng'
      ? resolve(paths.ng, 'Entry.css')
      : resolve(root, 'shared.UI.EJS/assets/styles/entry/Entry.css'),
    'utf8',
  );
}

// Size the fixture relative to the actual host's declared responsive policy.
// The test never owns a production breakpoint or a preferred Field width.
export function entryFormBreakpoint(client) {
  const match = /@container\s+manatos-entry-form\s*\(\s*max-width\s*:\s*([\d.]+)px\s*\)/.exec(
    entryCss(client),
  );
  if (!match) throw new Error('Missing form container responsiveness');
  return Number(match[1]);
}

export const entryFormWideWidth = (client) => Math.ceil(entryFormBreakpoint(client) * 1.5);
export const entryFormNarrowWidth = (client) => Math.floor(entryFormBreakpoint(client) * 0.8);

function template(client, name) {
  return readFileSync(resolve(paths[client], name), 'utf8');
}

function replaceAll(source, entries) {
  return Object.entries(entries).reduce(
    (text, [key, value]) => text.replaceAll(key, String(value)),
    source,
  );
}

function replaceOnce(source, original, replacement, contract) {
  const start = source.indexOf(original);
  if (start < 0 || source.indexOf(original, start + original.length) !== -1) {
    throw new Error(`NG1 ${contract} template no longer matches the layout fixture contract.`);
  }
  return source.slice(0, start) + replacement + source.slice(start + original.length);
}

const ngLayoutItems = `  @for (item of items(); track item.layoutId) {
  <ng-container *ngComponentOutlet="renderer(item.kind); inputs: { item: item }" />
  }`;

const slotId = (id) => id.replace(/[^a-zA-Z0-9-]/g, '');

export function nativeEntryBrowserHtml(client, markup, { mode = 'form', width = 960 } = {}) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;padding:0}.manatos-entry-panel{width:${width}px}${entryCss(client)}</style></head><body><div class="manatos-entry-panel" data-entry-layout-mode="${mode}">${markup}</div></body></html>`;
}

export function entryLayoutFixture(client, items, { mode = 'form', width = 960 } = {}) {
  if (!['ng', 'ejs'].includes(client)) throw new Error(`Unknown renderer ${client}`);

  const layout = (children) => {
    const rendered = children.map(slot).join('');
    if (client === 'ejs') {
      return template('ejs', 'EntryFields.html').replace('<!-- UIS:Items -->', rendered);
    }
    const ngTemplate = template('ng', 'EntryLayout.html');
    const content = replaceOnce(ngTemplate, ngLayoutItems, rendered, 'EntryLayout');
    return `<manatos-entry-layout>${content}</manatos-entry-layout>`;
  };

  const slot = (item) => {
    const id = slotId(item.id);
    const span = Number(item.span ?? 12);

    if (item.kind === 'field') {
      if (client === 'ejs') {
        const field = replaceAll(template('ejs', 'FormField.html'), {
          __UIS_Id__: id,
          __UIS_Field__: id,
          __UIS_Label__: id,
          __UIS_SemanticClass__: '',
        })
          .replace('<!-- UIS:Required -->', '')
          .replace(
            '<div class="manatos-typed-field"',
            `<input id="input-${id}" value="initial" /><div class="manatos-typed-field"`,
          );
        return replaceAll(template('ejs', 'EntryLayoutField.html'), {
          __UIS_Span__: span,
          __UIS_Label__: id,
        }).replace('<!-- UIS:FormField -->', field);
      }
      const source = template('ng', 'EntryLayoutFieldComponent.html');
      if (
        !source.includes('<manatos-form-field') ||
        !source.includes('[style.--manatos-entry-span]')
      ) {
        throw new Error('NG1 Field template no longer matches the form slot contract.');
      }
      return `<manatos-entry-layout-field style="display:contents"><manatos-form-field data-entry-layout-id="${id}" style="--manatos-entry-span:${span}"><input id="input-${id}" value="initial" /></manatos-form-field></manatos-entry-layout-field>`;
    }

    if (item.kind === 'group') {
      const content = layout(item.content);
      if (client === 'ejs') {
        return replaceAll(template('ejs', 'EntryGroup.html'), {
          __UIS_Id__: id,
          __UIS_Kind__: item.layoutKind ?? 'column',
          __UIS_Span__: span,
        }).replace('<!-- UIS:Content -->', content);
      }
      const source = template('ng', 'EntryLayoutGroupComponent.html');
      let group = replaceOnce(
        source,
        '[attr.data-entry-layout-id]="item().layoutId"',
        `data-entry-layout-id="${id}"`,
        'Group identity',
      );
      group = replaceOnce(
        group,
        '[attr.data-entry-group-kind]="item().kind"',
        `data-entry-group-kind="${item.layoutKind ?? 'column'}"`,
        'Group layout kind',
      );
      group = replaceOnce(
        group,
        '[style.--manatos-entry-span]="item().span"',
        `style="--manatos-entry-span:${span}"`,
        'Group span',
      );
      group = replaceOnce(
        group,
        '<manatos-entry-layout [items]="item().content" />',
        content,
        'Group children',
      );
      return `<manatos-entry-layout-group style="display:contents">${group}</manatos-entry-layout-group>`;
    }

    if (item.kind === 'action') {
      const data = {
        __UIS_Id__: id,
        __UIS_Span__: span,
        __UIS_Action__: item.action ?? id,
        __UIS_Flow__: 'auth.changePassword',
        __UIS_Label__: item.label ?? 'Change Password',
        __UIS_Disabled__: item.disabled ? 'disabled' : '',
      };
      if (client === 'ejs') return replaceAll(template('ejs', 'EntryAction.html'), data);
      const source = template('ng', 'EntryLayoutActionComponent.html');
      if (
        !source.includes('[attr.data-entry-auth-flow]="item().flow"') ||
        !source.includes('[disabled]="!item().enabled"')
      ) {
        throw new Error('NG1 action template no longer matches the registered Flow contract.');
      }
      return `<manatos-entry-layout-action style="display:contents"><div class="manatos-entry-layout-action" data-entry-layout-id="${id}" style="--manatos-entry-span:${span}"><button type="button" data-entry-auth-flow="auth.changePassword" data-entry-action="${data.__UIS_Action__}" ${data.__UIS_Disabled__}>${data.__UIS_Label__}</button></div></manatos-entry-layout-action>`;
    }

    if (item.kind === 'break' || item.kind === 'spacer') {
      const name = item.kind === 'break' ? 'Break' : 'Spacer';
      if (client === 'ejs') {
        return replaceAll(template('ejs', `Entry${name}.html`), {
          __UIS_Id__: id,
          __UIS_Span__: span,
        });
      }
      const source = template('ng', `EntryLayout${name}Component.html`);
      if (
        !source.includes(`manatos-entry-${item.kind}`) ||
        !source.includes('aria-hidden="true"')
      ) {
        throw new Error(`NG1 ${name} template no longer matches semantic layout contract.`);
      }
      const size = item.kind === 'spacer' ? ` style="--manatos-entry-span:${span}"` : '';
      return `<manatos-entry-layout-${item.kind} style="display:contents"><div class="manatos-entry-${item.kind}" aria-hidden="true" data-entry-layout-id="${id}"${size}></div></manatos-entry-layout-${item.kind}>`;
    }

    if (item.kind === 'collection') {
      if (client === 'ejs') {
        return replaceAll(template('ejs', 'EntryRelatedCollection.html'), {
          __UIS_Id__: id,
          __UIS_Reference__: id,
          __UIS_Span__: span,
        });
      }
      const source = template('ng', 'EntryLayoutCollectionComponent.html');
      if (
        !source.includes('manatos-entry-related') ||
        !source.includes('[style.--manatos-entry-span]')
      ) {
        throw new Error('NG1 collection template no longer matches layout contract.');
      }
      return `<manatos-entry-layout-collection style="display:contents"><div class="manatos-entry-related" data-entry-layout-id="${id}" style="--manatos-entry-span:${span}"></div></manatos-entry-layout-collection>`;
    }
    throw new Error(`Unexpected fixture item: ${item.kind}`);
  };

  return nativeEntryBrowserHtml(client, layout(items), { mode, width });
}
