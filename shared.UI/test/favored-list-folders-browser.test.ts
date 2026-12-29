import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import { openLayoutBrowser, skipHeadlessBrowserTests } from './support/entry-form-chromium.mjs';

it.skipIf(skipHeadlessBrowserTests)(
  'preserves Local folders and opens bookmark Super-filters in both native overlays',
  async () => {
    const bundle = await build({
      stdin: {
        contents: `
        import '@angular/compiler';
        import { FAVORED_LIST_VISIBILITY_ENUM, MANATOS_COMPANY, createEnumsContext } from '@manatos/shared/modern';
        import { EjsTransientMenus } from '../../shared.UI.EJS/src/runtime/transient-menu.ts';
        import { UiTransientMenuCoordinator } from '../../shared.UI.NG/src/runtime/surfaces/TransientMenu.ts';
        import { UiFavoredListStore } from './components/list/favored-list-store.ts';
        import { mountUiFavoredLists } from './components/list/FavoredLists.ts';
        import { openUiIndexedDb } from './browser/indexed-db.ts';
        const platform = MANATOS_COMPANY.platforms.find(({ id }) => id === 'panoptes');
        const options = Object.values(createEnumsContext(MANATOS_COMPANY, platform)[FAVORED_LIST_VISIBILITY_ENUM].values);
        window.fixture = { UiFavoredListStore, mountUiFavoredLists, openUiIndexedDb, options, EjsTransientMenus, UiTransientMenuCoordinator };
      `,
        resolveDir: fileURLToPath(new URL('../src', import.meta.url)),
      },
      bundle: true,
      platform: 'browser',
      target: 'es2022',
      tsconfigRaw: { compilerOptions: { experimentalDecorators: true } },
      write: false,
    });
    const styles = (
      await Promise.all(
        [
          '../../node_modules/bootstrap/dist/css/bootstrap.min.css',
          '../src/pages/entities/ListFilters.css',
          '../src/pages/entities/UISActionButtons.css',
        ].map((file) => readFile(new URL(file, import.meta.url), 'utf8')),
      )
    ).join('\n');
    const server = createServer((request, response) => {
      if (request.url === '/fixture.js') {
        response
          .writeHead(200, { 'Content-Type': 'text/javascript' })
          .end(bundle.outputFiles[0]!.text);
      } else if (request.url === '/fixture.css') {
        response.writeHead(200, { 'Content-Type': 'text/css' }).end(styles);
      } else
        response
          .writeHead(200, { 'Content-Type': 'text/html' })
          .end(
            '<!doctype html><link rel="stylesheet" href="/fixture.css"><main></main><script>window.__fixtureErrors = []; window.addEventListener("error", event => window.__fixtureErrors.push(event.message));</script><script src="/fixture.js"></script>',
          );
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    let browser: Awaited<ReturnType<typeof openLayoutBrowser>> | undefined;
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing fixture address');
      browser = await openLayoutBrowser({ url: `http://127.0.0.1:${address.port}/` });
      const deadline = Date.now() + 5000;
      while (true) {
        try {
          if (await browser.evaluate('Boolean(window.fixture)')) break;
        } catch (error) {
          if (!/Execution context was destroyed|Cannot find context/.test(String(error)))
            throw error;
        }
        if (Date.now() >= deadline)
          throw new Error(
            `Bookmark fixture did not initialize: ${JSON.stringify(await browser.evaluate('window.__fixtureErrors'))}`,
          );
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const result = await browser.evaluate(`(async () => {
      const waitFor = async (probe) => {
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          const value = await probe();
          if (value) return value;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error('Bookmark fixture did not settle');
      };
      const { UiFavoredListStore, mountUiFavoredLists, openUiIndexedDb } = await waitFor(() => window.fixture);
      const scope = { userId: 'owner', platformId: 'protocrm', entityKey: 'sys-principals' };
      const filters = { filters: { name: 'Example' }, superFilters: [] };
      const database = await openUiIndexedDb('manatos-favored-lists', (db) => db.createObjectStore('users', { keyPath: 'userId' }));
      await new Promise((resolve, reject) => {
        const transaction = database.transaction('users', 'readwrite');
        transaction.objectStore('users').put({ userId: scope.userId, formatVersion: 1, platforms: [{
          platformId: scope.platformId, entities: [{ entityKey: scope.entityKey, entries: [{
            id: 'legacy', name: 'Legacy', folderPath: ['Work', 'Projects'], filters, createdAt: 1, updatedAt: 1,
          }] }],
        }] });
        transaction.oncomplete = resolve;
        transaction.onabort = reject;
      });
      database.close();
      const store = new UiFavoredListStore(scope, () => true);
      const work = (await store.list()).find((node) => node.name === 'Work');
      const misc = await store.createFolder('Misc', work.id);
      await store.move('legacy', { parentId: misc });
      await store.editFolder(misc, 'Moved here', null);
      const reopened = new UiFavoredListStore(scope, () => true);
      const host = document.querySelector('main');
      mountUiFavoredLists(host, {
        favoredListScope: () => scope,
        canBrowseOnlineFavoredLists: () => false,
        favoredListPlatforms: () => [{ value: scope.platformId }],
        favoredListVisibilityOptions: () => [],
        content: { captureFilterPreset: () => filters },
      }, () => () => {}, 'EN');
      host.querySelector('.bi-star').parentElement.click();
      const picker = await waitFor(() => {
        const control = host.querySelector('[name="folderId"]');
        return control && !control.disabled && control;
      });
      picker.value = misc;
      picker.dispatchEvent(new Event('change', { bubbles: true }));
      const name = host.querySelector('[name="name"]');
      name.value = 'Saved with picker';
      name.dispatchEvent(new Event('input', { bubbles: true }));
      name.form.requestSubmit();
      const nodes = await waitFor(async () => {
        const list = await reopened.list();
        return host.querySelector('[data-list-favored-panel]').hidden &&
          list.some((node) => node.name === 'Saved with picker') && list;
      });
      const saved = nodes.find((node) => node.name === 'Saved with picker');
      host.querySelector('.bi-bookmarks').parentElement.click();
      const folder = await waitFor(() => host.querySelector('[data-favored-list-toggle="local:' + misc + '"]'));
      folder.click();
      const savedRow = host.querySelector('[data-favored-list-toggle="move-' + saved.id + '"]').parentElement;
      const legacyRow = host.querySelector('[data-favored-list-toggle="move-legacy"]').parentElement;
      const dataTransfer = new DataTransfer();
      savedRow.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }));
      const atTop = { bubbles: true, cancelable: true, dataTransfer, clientY: legacyRow.getBoundingClientRect().top + 1 };
      legacyRow.dispatchEvent(new DragEvent('dragover', atTop));
      legacyRow.dispatchEvent(new DragEvent('drop', atTop));
      const names = async () => (await reopened.list()).filter((node) => node.parentId === misc).map(({ name }) => name);
      const dragged = await waitFor(async () => {
        const order = await names();
        return order[0] === 'Saved with picker' && !host.querySelector('[data-list-favored-panel]').hasAttribute('aria-busy') && order;
      });
      host.querySelector('[data-favored-list-toggle="move-' + saved.id + '"]').click();
      host.querySelector('button[title="Move down"]').click();
      const reordered = await waitFor(async () => {
        const order = await names();
        return order[0] === 'Legacy' && order;
      });
      const local = (await reopened.list()).find((node) => node.id === saved.id);
      const draft = { name: local.name, visibility: 'Public', folderPath: [], projectId: null };
      await store.preparePublication(local.id, local.updatedAt, draft);
      const blocked = await Promise.all([
        reopened.edit(local.id, 'Changed while pending', null),
        reopened.remove(local.id),
      ].map(operation => operation.then(() => false, () => true)));
      const pending = (await reopened.list()).find((node) => node.id === local.id);
      await reopened.settlePublication(local.id, local.updatedAt, draft, true);
      const retained = (await reopened.list()).find((node) => node.id === local.id);
      return {
        sameFolder: nodes.find((node) => node.name === 'Moved here').id === misc,
        bookmarks: nodes.filter((node) => node.parentId === misc).map(({ name }) => name),
        dragged,
        reordered,
        protectedPublication: blocked.every(Boolean) && pending.publication.name === local.name,
        keptLocal: !retained.publication && retained.updatedAt > local.updatedAt,
      };
    })()`);
      expect(result).toEqual({
        sameFolder: true,
        bookmarks: ['Legacy', 'Saved with picker'],
        dragged: ['Saved with picker', 'Legacy'],
        reordered: ['Legacy', 'Saved with picker'],
        protectedPublication: true,
        keptLocal: true,
      });
      for (const hostKind of ['NG1', 'EJS1']) {
        const overlay = await browser.evaluate(`(async () => {
          const { mountUiFavoredLists, UiTransientMenuCoordinator, EjsTransientMenus, options } = window.fixture;
          const host = document.createElement('main');
          document.body.append(host);
          const ng = new UiTransientMenuCoordinator();
          const ejs = EjsTransientMenus.forDocument(document);
          const openMenu = ${JSON.stringify(hostKind)} === 'NG1'
            ? (panel, anchor, close, options) => ng.mount(panel, anchor, close, null, options)
            : (panel, anchor, close, options) => {
                ejs.open(panel, anchor, host, close, options);
                return () => ejs.release(panel);
              };
          const scope = {userId: 'owner', platformId: 'panoptes', entityKey: 'sys-principals'};
          const library = { id: 'owner-panoptes', owned: true, platformId: 'panoptes', nodes: [] };
          const presentation = mountUiFavoredLists(host, {
            favoredListScope: () => scope,
            canBrowseOnlineFavoredLists: () => true,
            favoredListPlatforms: () => [{value: 'panoptes', label: 'Panoptes'}, {value: 'protocrm', label: 'protoCRM'}],
            favoredListVisibilityOptions: () => options,
            requestSharedFavoredList: async ({ action }) => action === 'folders' ? {library} : {entries: [], libraries: [library]},
          }, openMenu, 'EN');
          const browse = host.querySelector('.bi-bookmarks').parentElement;
          browse.click();
          const panel = document.querySelector('body > [data-list-favored-panel]');
          if (!panel) throw new Error('The bookmark panel did not open: ' + JSON.stringify(window.__fixtureErrors));
          const trigger = panel.querySelector('[data-favored-list-toggle="super-filters"]');
          await new Promise(resolve => setTimeout(resolve, 30));
          const newFolder = panel.querySelector('[data-favored-list-toggle="new-folder"]');
          const sameRow = newFolder.parentElement === trigger.parentElement;
          const beforeHeight = panel.scrollHeight;
          trigger.click();
          const child = document.getElementById(trigger.getAttribute('aria-controls'));
          const parentRect = panel.getBoundingClientRect();
          const childRect = child.getBoundingClientRect();
          const clamp = (value, size, viewport) => Math.max(8, Math.min(value, viewport - size - 8));
          const placed = child.parentElement === document.body && panel.scrollHeight === beforeHeight &&
            Math.abs(childRect.left - clamp(parentRect.left + parentRect.width / 2, childRect.width, window.innerWidth)) < 1 &&
            Math.abs(childRect.top - clamp(parentRect.top + (parentRect.height - childRect.height) / 2, childRect.height, window.innerHeight)) < 1;
          const choice = child.querySelector('[data-favored-list-toggle="visibility-Project"]');
          choice.focus();
          const nextPressed = choice.getAttribute('aria-pressed') === 'true' ? 'false' : 'true';
          choice.click();
          const selection = document.activeElement?.dataset.favoredListToggle === 'visibility-Project' &&
            document.activeElement.getAttribute('aria-pressed') === nextPressed;
          document.body.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true, cancelable:true}));
          const dismissed = !child.isConnected && !panel.hidden && document.activeElement === trigger;
          trigger.click();
          child.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true, cancelable:true}));
          const escaped = !child.isConnected && !panel.hidden && document.activeElement === trigger;
          const fitsInputRow = (fieldName, inputName) => {
            const select = panel.querySelector('select[name="' + fieldName + '"]');
            const input = panel.querySelector('input[name="' + inputName + '"]');
            return Math.abs(select.offsetHeight - input.offsetHeight) <= 1;
          };
          panel.querySelector('[data-favored-list-toggle="new-folder"]').click();
          const parentFolderSelectFits = fitsInputRow('folderId', 'folderName');
          panel.querySelector('form button[type="button"]').click();
          host.querySelector('.bi-star').parentElement.click();
          const visibleTitle = panel.querySelector('strong').textContent;
          const destinations = [...panel.querySelectorAll('select[name="visibility"] option')];
          const visibilityIcons = destinations.length === options.length + 1 &&
            destinations.every(option => option.querySelector('i'));
          const bookmarkSelectsFit = fitsInputRow('folderId', 'name') && fitsInputRow('visibility', 'name');
          presentation.dispose();
          host.remove();
          return { sameRow, placed, selection, dismissed, escaped, visibleTitle, visibilityIcons,
            bookmarkSelectsFit, parentFolderSelectFits };
        })()`);
        expect(overlay, hostKind).toEqual({
          sameRow: true,
          placed: true,
          selection: true,
          dismissed: true,
          escaped: true,
          visibleTitle: 'Bookmark list queries',
          visibilityIcons: true,
          bookmarkSelectsFit: true,
          parentFolderSelectFits: true,
        });
      }
    } finally {
      try {
        await browser?.close();
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }
  },
);
