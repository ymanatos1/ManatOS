import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openLayoutBrowser, skipHeadlessBrowserTests } from './support/entry-form-chromium.mjs';

const describeBrowser = describe.skipIf(skipHeadlessBrowserTests);

describeBrowser('Workspace recovery — native IndexedDB in independent browser contexts', () => {
  let profile: string;
  let browser: Awaited<ReturnType<typeof openLayoutBrowser>>;
  let server: ReturnType<typeof createServer> | undefined;
  let url: string;

  async function launch() {
    browser = await openLayoutBrowser({ profile, url, allowPopups: true });
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      // The initial navigation can replace the about:blank execution context
      // between DevTools attaching and the first evaluation.
      try {
        if (await browser.evaluate('Boolean(window.fixture)')) return;
      } catch (error) {
        if (!/Execution context was destroyed|Cannot find context/.test(String(error))) throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('Workspace recovery fixture did not initialize');
  }

  beforeAll(async () => {
    profile = mkdtempSync(join(tmpdir(), 'manatos-workspace-recovery-'));
    const bundle = await build({
      stdin: {
        contents: `
          export { UiWorkspaceRecoveryStore } from './runtime/surface/workspace-recovery-store.ts';
          export { UiWorkspaceOutageRecovery } from './runtime/surface/workspace-outage-recovery.ts';
          export { UiBrowserWorkspaceRecovery } from './browser/workspace-recovery-browser.ts';
          export { openBrowserWorkspaceSurface } from './browser/workspace-recovery-opening.ts';
          export { UiWorkspaceRecoveryReplay } from './runtime/surface/workspace-recovery-replay.ts';
          export { Ctx2ApplicationState } from './runtime/ctx2-application-state.ts';
          export { Ctx2UiSurfaceRuntime } from './runtime/surface/ctx2-surface-runtime.ts';
          export { createMemoryUiStateRuntime } from './state/ui-state-runtime.ts';
          export { runtimeUserWithoutPlatform } from './authorization/ui-authorization.ts';
        `,
        resolveDir: fileURLToPath(new URL('../src', import.meta.url)),
        loader: 'ts',
      },
      bundle: true,
      format: 'esm',
      platform: 'browser',
      write: false,
    });
    const script = bundle.outputFiles[0]!.text;
    server = createServer((request, response) => {
      if (request.url === '/fixture.js') {
        response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(script);
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html>
        <script type="module">
          import {
            UiWorkspaceRecoveryStore, UiWorkspaceOutageRecovery, UiWorkspaceRecoveryReplay, UiBrowserWorkspaceRecovery, openBrowserWorkspaceSurface, Ctx2ApplicationState,
            Ctx2UiSurfaceRuntime, createMemoryUiStateRuntime, runtimeUserWithoutPlatform,
          } from '/fixture.js';
          const store = (userId, host = 'ng1') => new UiWorkspaceRecoveryStore({userId, host});
          const capture = (workspaceId, value = 42) => ({
            workspaceId, platformId: 'protoCRM', language: 'EL',
            surfaces: [
              { surfaceId: 'child', parentId: 'entry', snapshot: {
                invocation: { kind: 'picture-editor' },
                state: { value, bytes: new Blob([new Uint8Array([0, 7, 255])], {type:'image/png'}),
                  defined: undefined, empty: null, nested: [undefined, false, 0] },
                hasChanges: true,
              }},
              { surfaceId: 'entry', parentId: 'list', snapshot: {
                invocation: { kind: 'entry', entityName: 'sys-users' },
                state: { input: 'unfinished' }, hasChanges: true,
              }},
              { surfaceId: 'list', parentId: null, snapshot: {
                invocation: { kind: 'list' }, state: { page: 4 }, hasChanges: false,
              }},
            ],
          });
          window.fixture = { UiBrowserWorkspaceRecovery, openBrowserWorkspaceSurface,
            store, capture, UiWorkspaceRecoveryStore, UiWorkspaceOutageRecovery, UiWorkspaceRecoveryReplay,
            Ctx2ApplicationState, Ctx2UiSurfaceRuntime, createMemoryUiStateRuntime,
            runtimeUserWithoutPlatform,
          };
        </script>`);
    });
    await new Promise<void>((resolve, reject) => {
      server!.once('error', reject);
      server!.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture address');
    url = `http://127.0.0.1:${address.port}/`;
    await launch();
  });

  afterAll(async () => {
    try {
      await browser?.close();
    } finally {
      await new Promise<void>((resolve) => {
        if (server) server.close(() => resolve());
        else resolve();
      });
      if (profile)
        rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });

  const evaluate = (body: string) =>
    browser.evaluate(`(async () => { const { store, capture } = window.fixture; ${body} })()`);

  it('commits a detached ordered package with exact undefined, null, clean state and Blob bytes', async () => {
    expect(
      await evaluate(`
        const s = store('u1'), input = capture('w1');
        const pending = s.write(input, null);
        input.surfaces[0].snapshot.state.value = 999;
        const saved = await pending;
        const fresh = await s.read('w1');
        const state = fresh.surfaces[0].snapshot.state;
        saved.surfaces[0].snapshot.state.value = 123;
        const again = await s.read('w1');
        return {
          generation: saved.packageId === fresh.packageId,
          scope: [fresh.userId, fresh.host, fresh.platformId, fresh.language],
          order: fresh.surfaces.map(s => [s.surfaceId, s.parentId, s.snapshot.hasChanges]),
          value: state.value, detached: again.surfaces[0].snapshot.state.value,
          undefined: Object.hasOwn(state, 'defined') && state.defined === undefined,
          absent: !Object.hasOwn(state, 'absent'), null: state.empty === null,
          array: state.nested.length === 3 && state.nested[0] === undefined &&
            state.nested[1] === false && state.nested[2] === 0,
          bytes: [...new Uint8Array(await state.bytes.arrayBuffer())],
          mime: state.bytes.type
        };
      `),
    ).toEqual({
      generation: true,
      scope: ['u1', 'ng1', 'protoCRM', 'EL'],
      order: [
        ['child', 'entry', true],
        ['entry', 'list', true],
        ['list', null, false],
      ],
      value: 42,
      detached: 42,
      undefined: true,
      absent: true,
      null: true,
      array: true,
      bytes: [0, 7, 255],
      mime: 'image/png',
    });
  });

  it('isolates same-user workspaces, other users and other hosts, even for equal workspace IDs', async () => {
    expect(
      await evaluate(`
      const a = store('u1'), b = store('u2'), e = store('u1', 'ejs1');
      await Promise.all([a.write(capture('w2'), null), b.write(capture('w1', 2), null),
        e.write(capture('w1', 3), null)]);
      const p = await a.read('w1');
      let anonymous = false;
      try { store('anonymous'); } catch { anonymous = true; }
      return {
        workspaces: (await a.list()).map(p => p.workspaceId).sort(),
        b: (await b.list()).map(p => p.surfaces[0].snapshot.state.value),
        e: (await e.list()).map(p => p.surfaces[0].snapshot.state.value),
        wrongRemove: await b.remove('w1', p.packageId),
        anonymous, absent: await a.read('missing')
      };
    `),
    ).toEqual({
      workspaces: ['w1', 'w2'],
      b: [2],
      e: [3],
      wrongRemove: false,
      anonymous: true,
      absent: null,
    });
  });

  it('serializes competing writes and stale acknowledgement across independent tabs', async () => {
    expect(
      await evaluate(`
      const second = window.open(location.href, '_blank');
      if (!second) throw Error('Browser blocked the independent IndexedDB test tab');
      try {
        await new Promise((resolve, reject) => {
          const until = Date.now() + 10000;
          const timer = setInterval(() => {
            if (second?.fixture) { clearInterval(timer); resolve(); }
            else if (Date.now() > until) { clearInterval(timer); reject(Error('Second tab not ready')); }
          }, 20);
        });
        const a = store('concurrent'), b = second.fixture.store('concurrent');
        // A separate realm creates its own semantic data.
        const first = await Promise.all([a.write(capture('same'), null),
          b.write(second.fixture.capture('same', 8), null)]);
        const original = first.find(Boolean);
        const replacements = await Promise.all([
          a.write(capture('same', 9), original.packageId),
          b.write(second.fixture.capture('same', 10), original.packageId)]);
        const current = replacements.find(Boolean);
        const staleRead = await b.read('same', original.packageId);
        const exactRead = await a.read('same', current.packageId);
        const stale = await b.remove('same', original.packageId);
        const exact = await Promise.all([a.remove('same', current.packageId),
          b.remove('same', current.packageId)]);
        const recreated = await a.write(capture('same'), null);
        return { first: first.filter(Boolean).length,
          replacements: replacements.filter(Boolean).length,
          distinct: original.packageId !== current.packageId && current.packageId !== recreated.packageId,
          staleRead: staleRead === null, exactRead: exactRead.packageId === current.packageId,
          stale, exact: exact.filter(Boolean).length,
          staleAfterCreate: await b.remove('same', current.packageId),
          stillPresent: (await b.read('same')).packageId === recreated.packageId };
      } finally { second?.close(); }
    `),
    ).toEqual({
      first: 1,
      replacements: 1,
      distinct: true,
      stale: false,
      staleRead: true,
      exactRead: true,
      exact: 1,
      staleAfterCreate: false,
      stillPresent: true,
    });
  });

  it('admits wholly clean workspaces and rejects invalid envelopes, topology and values without replacement', async () => {
    expect(
      await evaluate(`
      const s = store('validation'), clean = capture('clean');
      clean.surfaces = [clean.surfaces[2]];
      const saved = await s.write(clean, null);
      const invalid = [
        p => p.surfaces.reverse(),
        p => p.surfaces[0].parentId = 'missing',
        p => p.surfaces[0].surfaceId = p.surfaces[1].surfaceId,
        p => p.surfaces = [],
        p => p.surfaces[0].snapshot.state.unsupported = new Map(),
        p => p.surfaces[0].snapshot.hasChanges = 'true',
        p => p.surfaces[0].snapshot.state.bytes = new File(['secret'], 'file'),
        p => p.surfaces[0].snapshot.state.cyclic = p,
        p => p.surfaces[0].snapshot.state.invalid = NaN,
        p => p.surfaces[0].snapshot.state.sparse = new Array(2),
        p => p.extra = 'unauthorized envelope field',
        p => p.userId = 'different-user',
        p => p.language = 'unknown',
        p => p.platformId = undefined,
        p => Object.defineProperty(p.surfaces[0].snapshot.state, 'getter', { enumerable:true, get(){throw Error('getter executed');} }),
      ];
      let rejected = 0;
      for (const mutate of invalid) {
        const draft = capture('clean');
        mutate(draft);
        try { await s.write(draft, saved.packageId); } catch { rejected++; }
      }
      const current = await s.read('clean');
      return { rejected, unchanged: current.packageId === saved.packageId,
        onlyCleanRoot: current.surfaces.length === 1 && !current.surfaces[0].snapshot.hasChanges };
    `),
    ).toEqual({ rejected: 15, unchanged: true, onlyCleanRoot: true });
  });

  it('rejects a native transaction abort after request success and preserves the prior complete package', async () => {
    expect(
      await evaluate(`
      const s = store('abort'), saved = await s.write(capture('w'), null);
      const originalPut = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        const request = originalPut.apply(this, args);
        const transaction = this.transaction;
        request.addEventListener('success', () => transaction.abort());
        return request;
      };
      let rejected = false, originalIntact = false, newAbsent = false;
      try {
        try { await s.write(capture('w', 99), saved.packageId); } catch { rejected = true; }
        try { await s.write(capture('new'), null); } catch { newAbsent = (await s.read('new')) === null; }
        const current = await s.read('w');
        originalIntact = current.packageId === saved.packageId &&
          current.surfaces[0].snapshot.state.value === 42;
      } finally { IDBObjectStore.prototype.put = originalPut; }
      const originalDelete = IDBObjectStore.prototype.delete;
      IDBObjectStore.prototype.delete = function (...args) {
        const request = originalDelete.apply(this, args), transaction = this.transaction;
        request.addEventListener('success', () => transaction.abort());
        return request;
      };
      let deleteRejected = false;
      try { await s.remove('w', saved.packageId); } catch { deleteRejected = true; }
      finally { IDBObjectStore.prototype.delete = originalDelete; }
      return { rejected, originalIntact, newAbsent, deleteRejected,
        removePreserved: (await s.read('w')).packageId === saved.packageId };
    `),
    ).toEqual({
      rejected: true,
      originalIntact: true,
      newAbsent: true,
      deleteRejected: true,
      removePreserved: true,
    });
  });

  it('propagates unavailable storage and request failures without retiring good data', async () => {
    expect(
      await evaluate(`
      const s = store('failure'), saved = await s.write(capture('w'), null);
      const put = IDBObjectStore.prototype.put, open = IDBFactory.prototype.open;
      let constraint = false, quota = false, unavailable = false;
      // Real asynchronous request error: add the existing primary key.
      IDBObjectStore.prototype.put = IDBObjectStore.prototype.add;
      try { await s.write(capture('w', 99), saved.packageId); }
      catch (error) { constraint = error.name === 'ConstraintError'; }
      finally { IDBObjectStore.prototype.put = put; }
      // Inject quota refusal at the native request boundary. No disk filling.
      IDBObjectStore.prototype.put = () => { throw new DOMException('Quota refused', 'QuotaExceededError'); };
      try { await s.write(capture('w', 99), saved.packageId); }
      catch (error) { quota = error.name === 'QuotaExceededError'; }
      finally { IDBObjectStore.prototype.put = put; }
      IDBFactory.prototype.open = () => { throw new DOMException('Storage denied', 'SecurityError'); };
      try { await s.list(); }
      catch (error) { unavailable = error.name === 'SecurityError'; }
      finally { IDBFactory.prototype.open = open; }
      return { constraint, quota, unavailable,
        intact: (await s.read('w')).packageId === saved.packageId };
    `),
    ).toEqual({ constraint: true, quota: true, unavailable: true, intact: true });
  });

  it('fails closed on an unsupported stored schema without silently overwriting or deleting it', async () => {
    expect(
      await evaluate(`
      const s = store('corrupt'), good = await s.write(capture('w'), null);
      const database = await new Promise((resolve, reject) => {
        const request = indexedDB.open('manatos-modern-workspace-recovery', 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const transaction = database.transaction('packages', 'readwrite');
      transaction.objectStore('packages').put({...good, version: 999});
      await new Promise((resolve, reject) => {
        transaction.oncomplete = resolve; transaction.onabort = () => reject(transaction.error);
      });
      database.close();
      let rejected = 0;
      for (const operation of [
        () => s.read('w'), () => s.list(),
        () => s.write(capture('w', 99), good.packageId),
        () => s.remove('w', good.packageId)
      ]) {
        try { await operation(); } catch { rejected++; }
      }
      const other = store('u1');
      return { rejected, otherCount: (await other.list()).length };
    `),
    ).toEqual({ rejected: 4, otherCount: 2 });
  });

  it('gates browser replay and preserves retained Page-to-Page navigation until acknowledgement', async () => {
    expect(
      await evaluate(`
      const { UiBrowserWorkspaceRecovery, openBrowserWorkspaceSurface, Ctx2ApplicationState,
        Ctx2UiSurfaceRuntime, createMemoryUiStateRuntime, runtimeUserWithoutPlatform } = window.fixture;
      const app = new Ctx2ApplicationState('browser-gate','1',createMemoryUiStateRuntime());
      const root = app.nativeRoot;
      const user = runtimeUserWithoutPlatform({id:'gate-owner',name:'Owner',role:'Admin'},root.currentPlatformId);
      const authenticate = () => {app.setRuntimeUser(user,'password');app.setUserSession('active',Date.now()+60000);};
      const events = [], opened = [], pageHistory = [];
      let blocked=false, placeholder=true, defaultRoutes=0, promoted=false;
      const invocation = (name) => ({
        name, host:name==='related'?'popup':'page', entityName:'sysUsers', behavior:{},
        presentation:{layout:name==='list'?'list':'entry'}, recordId:name==='list'?undefined:'123'
      });
      const create = (name,parent,fresh=false) => {
        const owner = new Ctx2UiSurfaceRuntime(root,
          {host:invocation(name).host,kind:name==='list'?'list':'entry',instanceId:name},
          ({control,state}) => {
            control.addChild('invocation',undefined,null,'ui-invocation');
            if(parent) control.addChild('result',undefined,null,'ui-result');
            state.addChild('value',fresh||name==='list'?'clean':'draft-'+name);
          },parent,()=>events.push('close:'+name),'recoverable');
        owner.registerRecoveryCapability({
          capture(){return {status:'captured',snapshot:{invocation:invocation(name),state:{value:owner.nodes.state.getChild('value').getValue()},hasChanges:name!=='list'}};},
          apply(state){owner.nodes.state.getChild('value').setValue(state.value);},
          verify(state){return owner.nodes.state.getChild('value').getValue()===state.value;}
        });
        return owner;
      };
      let popup=null; const screen=()=>popup;
      let failOpening=true;
      const wait=async(test)=>{for(let i=0;i<200;i++){if(await test())return;await new Promise(r=>setTimeout(r,10));}throw Error('Recovery UI did not settle');};
      const click=(action)=>{if(!popup)throw Error('Missing Popup');popup.listener(popup.invocation.events[action]);};
      try {
        app.selectLanguage('EN'); authenticate();
        const list=create('list',null), entry=create('entry',list);create('related',entry);
        const controller=new UiBrowserWorkspaceRecovery(app,{
          host:'ng1',
          gate(value){blocked=value;},
          suspendSession(){events.push('suspend');app.setUserSession('unverified');},
          sessionRetired(){events.push('retired');},
          prepareProposal(){placeholder=true;},
          surfaces:{open(name,invocation){const handle={name,invocation,listener:null,isOpen:()=>popup===handle,close(){if(popup===handle)popup=null;},onEvent(listener){handle.listener=listener;return ()=>{};}};popup=handle;return handle;},withBusy:operation=>operation()},
          retirePresentation(){placeholder=false;},
          presentationRetired:()=>!placeholder,
          prepareContext(){},
          open(opening,parent,signal){
            const name=opening.invocation.name;
            opened.push(name);
            if(failOpening){failOpening=false;throw Error('Temporary opening failure');}
            if(name==='related')return {native:create(name,parent.native,true)};
            return openBrowserWorkspaceSurface(app,{page(path,actualParent){
              if(path!==(name==='list'?'/bo/sys-users':'/bo/sys-users/123'))throw Error('Wrong native Page route: '+path);
              controller.recordPage(path);
              return Promise.resolve({native:create(name,actualParent?.native??null,true)});
            }},opening,parent,signal);
          },
          commitPageHistory(path,replace){pageHistory.push([path,replace]);},
          promoted(restored){promoted=restored;}
        });
        const captured=await controller.captureOutage();
        const packages=await store('gate-owner').list();
        controller.finishOutage();
        authenticate(); placeholder=true; controller.holdForSignIn();
        await controller.discover(()=>defaultRoutes++);
        const offered=!!screen()&&blocked&&placeholder;
        click('recover');
        await wait(()=>screen()?.name==='message.error');
        const retainedOnFailure=blocked&&(await store('gate-owner').list()).length===1;
        click('retry');
        await wait(()=>screen()?.invocation.params.recoveryReportKind==='success');
        const protectedUntilAck=blocked&&pageHistory.length===0&&(await store('gate-owner').list()).length===1;
        click('acknowledge');
        await wait(()=>!screen()&&!blocked);
        return {captured,order:packages[0].surfaces.map(s=>s.snapshot.invocation.host),offered,opened,retainedOnFailure,protectedUntilAck,
          consumed:(await store('gate-owner').list()).length===0,promoted,blocked,defaultRoutes,pageHistory,events:[...events]};
      } finally {app.destroy();screen()?.close();}
    `),
    ).toEqual({
      captured: true,
      order: ['popup', 'page', 'page'],
      offered: true,
      opened: ['list', 'list', 'entry', 'related'],
      retainedOnFailure: true,
      protectedUntilAck: true,
      consumed: true,
      promoted: true,
      blocked: false,
      defaultRoutes: 0,
      pageHistory: [
        ['/bo/sys-users', true],
        ['/bo/sys-users/123', false],
      ],
      events: ['suspend', 'close:related', 'close:entry', 'close:list', 'retired'],
    });
  });

  it('runs outage capture, fresh sign-in and ordered replay with actual IndexedDB and native owners', async () => {
    expect(
      await evaluate(`
      const { UiWorkspaceOutageRecovery, UiWorkspaceRecoveryReplay, Ctx2ApplicationState, Ctx2UiSurfaceRuntime,
        createMemoryUiStateRuntime, runtimeUserWithoutPlatform } = window.fixture;
      const app = new Ctx2ApplicationState('browser-outage', '1', createMemoryUiStateRuntime());
      const root = app.nativeRoot, events = [];
      const user = runtimeUserWithoutPlatform({id:'browser-recovery',name:'Owner',role:'Admin'}, root.currentPlatformId);
      app.setRuntimeUser(user, 'password');
      app.setUserSession('active', Date.now() + 60000);
      const create = (name, parent, dirty, replaying = false) => {
        const owner = new Ctx2UiSurfaceRuntime(root,
          {host:name==='related'?'popup':'page',kind:parent?'entry':'list',instanceId:name},
          ({control,state}) => {
            control.addChild('invocation', undefined, null, 'ui-invocation');
            if (parent) control.addChild('result', undefined, null, 'ui-result');
            state.addChild('value', dirty && !replaying ? 'draft' : 'clean');
          }, parent, () => events.push('close:'+name), 'recoverable');
        owner.registerRecoveryCapability({
          capture() { return {status:'captured', snapshot:{
            invocation:{name,host:name==='related'?'popup':'page'}, state:{value:owner.nodes.state.getChild('value').getValue(),
              bytes: new Blob([new Uint8Array([0,255])])}, hasChanges:dirty,
          }}; },
          apply(state, invocation){
            if (!replaying || invocation.name !== name) throw Error('Unexpected apply');
            owner.nodes.state.getChild('value').setValue(state.value);
          },
          async verify(state, invocation){
            return replaying && invocation.name === name && state.value === owner.nodes.state.getChild('value').getValue() &&
              (await state.bytes.arrayBuffer()).byteLength === 2;
          },
        });
        return owner;
      };
      try {
        const page = create('list', null, false), entry = create('entry',page,true);
        create('related',entry,true);
        let retired = false;
        const cycle = new UiWorkspaceOutageRecovery(app, {
          host:'ng1', freeze:() => events.push('freeze'),
          retirePresentation:() => { retired = true; events.push('retire'); },
          presentationRetired:() => retired,
        });
        const result = await cycle.captureAndRetire();
        const persisted = await store('browser-recovery').read(result.workspaceId, result.packageId);
        const captured = { result:result.status, order: persisted.surfaces.map(s=>s.snapshot.invocation.name),
          changed: persisted.surfaces.map(s=>s.snapshot.hasChanges),
          bytes:[...new Uint8Array(await persisted.surfaces[0].snapshot.state.bytes.arrayBuffer())],
          events: [...events], anonymous:root.preferenceOwnerId === null, closed:root.context.getNode('ctx.ui.level')===null };
        app.setRuntimeUser(user, 'password');
        app.setUserSession('active', Date.now()+60000);
        const opened = [];
        let resumed = false;
        const replay = new UiWorkspaceRecoveryReplay(app, {
          host:'ng1', hold(){}, prepareContext(){},
          open(opening,parent) {
            const name = opening.invocation.name;
            opened.push(name);
            return { native:create(name,parent?.native??null,name!=='list',true) };
          },
          retirePresentation(){ throw Error('Unexpected replay retirement'); },
          presentationRetired:()=>false, resume(recovered){resumed=recovered;},
        });
        const offered = await replay.discover();
        const selected = offered.offers.find(o=>o.packageId===result.packageId);
        const restored = await replay.recover(selected);
        const unconsumed = !!(await store('browser-recovery').read(result.workspaceId,result.packageId));
        const ack = await replay.acknowledge(selected);
        return {...captured, opened, restored:restored.status, unconsumed,
          acknowledged:ack.disposition, resumed,
          consumed: (await store('browser-recovery').read(result.workspaceId,result.packageId))===null };
      } finally { app.destroy(); }
    `),
    ).toEqual({
      result: 'retired',
      order: ['related', 'entry', 'list'],
      changed: [true, true, false],
      bytes: [0, 255],
      events: ['freeze', 'close:related', 'close:entry', 'close:list', 'retire'],
      anonymous: true,
      closed: true,
      opened: ['list', 'entry', 'related'],
      restored: 'verified',
      unconsumed: true,
      acknowledged: 'acknowledged',
      resumed: true,
      consumed: true,
    });
  });

  it('aborts exact retirement without consuming when live admission fails or cancellation wins', async () => {
    expect(
      await evaluate(`
      const s = store('ack-cancel');
      const saved = await s.write(capture('retirement', 55), null);
      const controller = new AbortController();
      let refused = 0;
      try { await s.remove(saved.workspaceId, saved.packageId, undefined, () => { throw Error('owner changed'); }); } catch { refused++; }
      try { await s.remove(saved.workspaceId, saved.packageId, controller.signal, () => controller.abort()); } catch { refused++; }
      return { refused, preserved: (await s.read(saved.workspaceId,saved.packageId))?.packageId === saved.packageId };
    `),
    ).toEqual({ refused: 2, preserved: true });
  });

  it('rediscovers the exact package after the browser process is restarted', async () => {
    const prior = await evaluate(`
      const saved = await store('restart').write(capture('before-restart', 77), null);
      return saved.packageId;
    `);
    await browser.close();
    await launch();
    expect(
      await evaluate(`
      const s = store('restart'), packages = await s.list(), p = packages[0];
      return { count: packages.length, packageId: p.packageId, workspaceId: p.workspaceId,
        bytes: [...new Uint8Array(await p.surfaces[0].snapshot.state.bytes.arrayBuffer())],
        value: p.surfaces[0].snapshot.state.value,
        remove: await s.remove(p.workspaceId, p.packageId),
        remaining: (await s.list()).length };
    `),
    ).toEqual({
      count: 1,
      packageId: prior,
      workspaceId: 'before-restart',
      bytes: [0, 7, 255],
      value: 77,
      remove: true,
      remaining: 0,
    });
  });
});
