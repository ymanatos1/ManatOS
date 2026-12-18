import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** Owner identities and popup teardown must be enforced, not weakened at the root guard. */
describe('NG1 Entry/List Surface lifecycle contract', () => {
  const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
  it('reuses the same Entry despite presentation/permission refreshes', () => {
    const context = source('src/components/sys-bo/entry/EntryContext.ts');
    expect(context).toMatch(/root\.sessionGeneration\s*===\s*this\.nativeGeneration/);
    expect(context).toMatch(/runtime\.isActive/);
    expect(context).toMatch(
      /root\.context\.getNode\(runtime\.levelPath\)\s*===\s*runtime\.surface\.level/,
    );
    expect(context).not.toContain('this.permissionSignature === signature');
    expect(context).toMatch(
      /this\.surfaces\.closeNativeChildren\(nativeRoot,\s*runtime\.surface\)/,
    );
  });
  it('does not destroy edited Surfaces on browser-tab visibility changes in either UI', () => {
    const angular = source('../ui.NG1/src/app/app.component.ts');
    const ejs = source('../ui.EJS1/src/browser.ts');
    expect(angular).not.toContain("@HostListener('document:visibilitychange')");
    expect(ejs).not.toContain("addEventListener('visibilitychange'");
    expect(angular).toMatch(/private async restoreSession\s*\(/);
    expect(angular).toContain('this.restoreSession(');
    expect(ejs).toContain('accountSession.restore(');
  });
  it('guards List state and reference viewing capabilities', () => {
    const header = source('src/components/sys-bo/list/header/ListHeader.html');
    const reference = source('src/components/sys-bo/fields/types/ReferenceField.html');
    const presentation = source('../shared.UI/src/components/entry/EntryMetadata.ts');
    const context = source('src/components/sys-bo/entry/EntryContext.ts');
    expect(header).toContain('context.level()?.state?.list?.selectionMode');
    expect(header).not.toContain('context.level()?.state.list.selectionMode');
    expect(presentation).toContain('readonly canViewRelated?: boolean;');
    expect(context).toContain('canViewRelated: this.surfaces?.canReadEntity');
    expect(reference).toContain('field().canViewRelated !== true');
  });
  it('removes popup descendants before replacing a List or Entry root', () => {
    const manager = source('src/runtime/surfaces/uiSurfaceManager.ts');
    const list = source('src/components/sys-bo/list/ListContext.ts');
    expect(manager).toMatch(
      /closeNativeChildren\(root:\s*Ctx2UiRoot,\s*parent:\s*Ctx2UiSurfaceRuntime\)/,
    );
    expect(manager).toMatch(/entry\.nativeParent\s*===\s*parent/);
    expect(manager).toContain("this.closeEntry(entry, 'host')");
    expect(manager).toMatch(/this\.closeNativeChildren\(root,\s*native\.surface\)/);
    expect(list).toMatch(/runtime\?\.dispose\(\)/);
  });
});
