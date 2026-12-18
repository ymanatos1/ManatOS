/** G4 regression: the CTX2 semantic popup cutover must not disable the
 * original related read-only value-object viewer in live NG1 Entry. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  Ctx2UiRoot,
  Ctx2UiSurfaceRuntime,
  Ctx2UiPopupRuntime,
  uiReadonlyObjectPopupDefinition,
  uiReadonlyObjectRows,
  uiIsValueObject,
} from '../../shared.UI/dist/index.js';
import { NgNativePopupParents } from '../dist/runtime/surfaces/ng-native-popup-parents.js';
import { bindNgNativeSemanticPopupOwner } from '../dist/runtime/surfaces/ng-native-semantic-popup-owner.js';
import { runtimeUserWithoutPlatform } from '../../shared.UI/dist/authorization/ui-authorization.js';

const source = (file) => readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');

// This failed on the G3C checkpoint: native Entry had a temporary fail-closed
// branch left over from before G3B3D semantic Popup integration.
test('G4: related readonly value objects use the existing semantic Popup in CTX2 NG1', () => {
  const entry = source('components/sys-bo/entry/EntryContext.ts');
  assert.doesNotMatch(
    entry,
    /if\s*\(\s*this\.nativeRoot\s*&&\s*uiIsValueObject\s*\(entityKey\)\s*\)\s*return\s*;/,
  );
  assert.match(entry, /if\s*\(uiIsValueObject\(entityKey\)\)\s*\{/);
  assert.match(entry, /this\.nativeCurrent\(\)/);
  assert.match(entry, /record\['id'\]\s*!==\s*recordId/);
  assert.match(entry, /this\.surfaces\.open\('semantic\.readonlyObject'/);
  assert.match(entry, /this\.surfaces\.openEntryViewer\(/);
  assert.match(
    source('runtime/surfaces/uiSurfaceManager.ts'),
    /\['semantic\.readonlyObject', ReadonlyObjectPopup\]/,
  );
  assert.match(source('components/common/popups/ReadonlyObjectPopup.ts'), /extends PopupBase/);
});

test('G4: value-object Popup is a genuine physical CTX2 child under exact registered owner', () => {
  const root = new Ctx2UiRoot({ clientKind: 'Angular', clientVersion: '1', runtimeMode: 'test' });
  const parent = new Ctx2UiSurfaceRuntime(
    root,
    { host: 'page', kind: 'test-page', instanceId: 'g4-page' },
    ({ control }) => {
      control
        .addChild('invocation', undefined, null, 'ui-invocation')
        .populate({ params: {}, events: {} });
      control.addChild('result', undefined, null, 'ui-result');
    },
  );
  const parents = new NgNativePopupParents(root);
  let popup = null,
    owner = null,
    unregister = null;
  try {
    unregister = parents.register(parent);
    const objectKey = 'external-identities';
    assert.equal(uiIsValueObject(objectKey), true);
    popup = new Ctx2UiPopupRuntime(root, uiReadonlyObjectPopupDefinition(objectKey), {
      parent: parents.requireDeepestAvailable(),
      invocation: { params: { objectKey, record: { id: 'row-1', name: 'Example' } } },
    });
    owner = bindNgNativeSemanticPopupOwner(root, parent, popup, parents, () => {});
    assert.equal(owner.isCurrent(), true);
    assert.equal(popup.level.control.kind, 'semantic.readonlyObject');
    assert.equal(popup.levelPath, parent.levelPath + '.level');
    assert.equal(popup.level.control.invocation.params.objectKey, objectKey);
    assert.equal(popup.level.data.content.record.id, 'row-1');
    const rows = uiReadonlyObjectRows(
      objectKey,
      {
        id: 'row-1',
        provider: 'Google',
        email: 'example@test.invalid',
        displayName: 'Example',
        providerSubject: 'secret-identity-reference',
      },
      'EN',
    );
    assert.ok(rows.some((row) => row.field === 'provider' && row.text === 'Google'));
    assert.ok(!rows.some((row) => row.field === 'providerSubject')); // confidential field never renders
    assert.strictEqual(root.context.getNode(popup.levelPath), popup.surface.level);
    root.setUser(
      runtimeUserWithoutPlatform(
        { id: 'alice', name: 'Alice', role: 'Admin' },
        root.currentPlatformId,
      ),
    );
    assert.equal(owner.isCurrent(), false);
    assert.equal(root.context.getNode(popup.levelPath), null);
  } finally {
    owner?.stop();
    popup?.dispose();
    unregister?.();
    parents.dispose();
    parent.dispose();
    root.dispose();
  }
});
