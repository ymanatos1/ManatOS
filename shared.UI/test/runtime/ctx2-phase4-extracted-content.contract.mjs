import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const root = new URL('../../', import.meta.url);
const source = (file) => readFile(new URL(file, root), 'utf8');

test('Popup presentation/credential/action types are independent of the legacy Popup owner', async () => {
  const contracts = await source('src/popups/popup-contracts.ts');
  assert.match(contracts, /export interface UiPopupLevel/);
  assert.match(contracts, /export interface UiPopupSafeField/);
  assert.match(contracts, /export interface UiPopupActionRequest/);
  assert.doesNotMatch(contracts, /ContextTreeRuntime|UiPopupRuntime|UiSurfaceHostRuntime/);
  const native = await source('src/popups/ctx2-popup-runtime.ts');
  assert.match(native, /from '\.\/popup-contracts\.js'/);
  assert.doesNotMatch(native, /from '\.\/popup-runtime\.js'/);
});

test('Entry native owner imports the original Entry content by a neutral content module', async () => {
  const old = await source('src/components/entry/EntryRuntime.ts');
  const native = await source('src/components/entry/Ctx2EntryPageRuntime.ts');
  const content = await source('src/components/entry/EntryContentRuntime.ts');
  assert.match(content, /export class UiEntryContentRuntime/);
  assert.match(content, /export interface UiEntryLevel/);
  assert.doesNotMatch(content, /export class UiEntryPageRuntime/);
  assert.match(old, /export class UiEntryPageRuntime/);
  assert.doesNotMatch(old, /export class UiEntryContentRuntime/);
  assert.match(native, /from '\.\/EntryContentRuntime\.js'/);
  assert.doesNotMatch(native, /from '\.\/EntryRuntime\.js'/);
});

test('List native owner uses the single original List behavior and effect policy', async () => {
  const old = await source('src/components/list/ListPageRuntime.ts');
  const native = await source('src/components/list/Ctx2ListRuntime.ts');
  const content = await source('src/components/list/ListContentRuntime.ts');
  assert.match(content, /export class UiListContentRuntime/);
  assert.match(content, /export function initializeList/);
  assert.match(content, /export function createUiListEffectDispatcher/);
  assert.doesNotMatch(content, /export class UiListPageRuntime/);
  assert.match(old, /export class UiListPageRuntime/);
  assert.doesNotMatch(old, /export class UiListContentRuntime/);
  assert.match(native, /from '\.\/ListContentRuntime\.js'/);
  assert.doesNotMatch(native, /from '\.\/ListPageRuntime\.js'/);
});

test('Old public owner modules expose the SAME content class identities as new content modules', async () => {
  const [oldEntry, newEntry, oldList, newList] = await Promise.all([
    import('../../dist/components/entry/EntryRuntime.js'),
    import('../../dist/components/entry/EntryContentRuntime.js'),
    import('../../dist/components/list/ListPageRuntime.js'),
    import('../../dist/components/list/ListContentRuntime.js'),
  ]);
  assert.equal(oldEntry.UiEntryContentRuntime, newEntry.UiEntryContentRuntime);
  assert.equal(oldList.UiListContentRuntime, newList.UiListContentRuntime);
  assert.equal(oldList.initializeList, newList.initializeList);
  assert.equal(oldList.createUiListEffectDispatcher, newList.createUiListEffectDispatcher);
});

test('Legacy Popup owner module retains compatibility type reexports without duplicating contracts', async () => {
  const old = await source('src/popups/popup-runtime.ts');
  assert.match(old, /export\s+type\s*\{/);
  assert.match(old, /from '\.\/popup-contracts\.js'/);
  assert.doesNotMatch(old, /export interface UiPopupLevel/);
  assert.match(old, /export class UiPopupRuntime/);
});
