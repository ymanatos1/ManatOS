import { allSysBOMetadata } from '@manatos/shared/modern';
import type { UiRuntimeCatalogue } from '../../../runtime/ctx2-ui-root.js';
/**
 * ENTRY METADATA COMPOSITION — declarative per-kind factories, never host switches.
 *
 * EntryTab only selects metadata items. Each registered child populates its own
 * subtree; a group recursively delegates its content to further registered owners.
 * Add a new layout kind by registering its factory and embedded component.
 */
import type { UiEmbeddedLayoutWriter, UiSemanticLayoutNode } from '../../../runtime/component.js';
import type { UiEntryLayoutItem } from '../EntryMetadata.js';
import type { EntryDefinition } from './Entry.js';

/** A structural item may carry children, but only its owning component opens them. */
export interface EntryLayoutDefinition extends EntryDefinition {
  readonly items?: readonly UiEntryLayoutItem[];
}

type ItemFactory = (
  item: UiEntryLayoutItem,
  context: EntryDefinition,
  selector: string,
  id: string,
  runtime?: UiRuntimeCatalogue,
) => EntryLayoutDefinition;

/** Extension registry: metadata interpretation is independent of Page/Popup hosts. */
const factories = new Map<UiEntryLayoutItem['kind'], ItemFactory>();

/** UIS ownership: one canonical layout-kind mapping so structural children remain explicit. */
export function registerEntryLayoutKind(
  kind: UiEntryLayoutItem['kind'],
  factory: ItemFactory,
): void {
  if (factories.has(kind)) throw new Error(`Entry layout kind already registered: ${kind}`);
  factories.set(kind, factory);
}

registerEntryLayoutKind('field', (item, context, selector, id, runtime) => {
  if (item.kind !== 'field') throw new Error('Invalid Entry field declaration.');
  const entity = runtime
    ? runtime.entityMetadata(context.entityKey)
    : allSysBOMetadata[context.entityKey as keyof typeof allSysBOMetadata];
  const type = entity?.fieldDefinition[item.field]?.type;
  if (!type) throw new Error(`Unregistered Entry Field: ${item.field}`);
  return {
    // Repeated occurrences reference the same canonical Field but own distinct layout nodes.
    // The first occurrence retains its legacy CTX name; subsequent occurrences use
    // the declared layout position, not a second canonical data owner.
    id,
    kind: `field-${type}`,
    entityKey: context.entityKey,
    field: item.field,
    ownedRelationshipKey: context.ownedRelationshipKey,
    ownerEntityKey: context.ownerEntityKey,
    ownedLayoutId: context.ownedLayoutId,
    tabIndex: context.tabIndex,
    // Exactly one CTX layout node per entire Field, including its Tools and control.
    selector,
  };
});
registerEntryLayoutKind('collection', (item, context, selector, id) => {
  void item;
  return {
    id: `Collection${id}`,
    kind: 'entry-related-collection',
    entityKey: context.entityKey,
    collectionReference: item.kind === 'collection' ? item.reference : undefined,
    selector,
  };
});
registerEntryLayoutKind('action', (item, context, selector, id) => {
  if (item.kind !== 'action') throw new Error('Invalid Entry action declaration.');
  return { id: `Action${id}`, kind: 'entry-layout-slot', entityKey: context.entityKey, selector };
});
registerEntryLayoutKind('deferred', (item, context, selector, id) => {
  void item;
  return { id: `Deferred${id}`, kind: 'entry-deferred', entityKey: context.entityKey, selector };
});
const group: ItemFactory = (item, context, selector, id) => {
  if (item.kind !== 'column' && item.kind !== 'inline')
    throw new Error('Invalid Entry group declaration.');
  return {
    id: `Group${id}`,
    kind: 'entry-layout-group',
    entityKey: context.entityKey,
    tabIndex: context.tabIndex,
    permissions: context.permissions,
    selector,
    items: item.content,
  };
};
registerEntryLayoutKind('column', group);
registerEntryLayoutKind('inline', group);
registerEntryLayoutKind('component', (item, context, selector, id) => {
  if (item.kind !== 'component') throw new Error('Invalid Entry component declaration.');
  if (item.component.key === 'availability')
    return {
      id: `Component${id}`,
      kind: 'entry-availability',
      entityKey: context.entityKey,
      tabIndex: context.tabIndex,
      availabilityItem: item,
      selector,
    };
  if (item.component.key === 'org')
    return { id: `Component${id}`, kind: 'entry-org', entityKey: context.entityKey, selector };
  if (item.component.key === 'collection-editor') {
    const source = item.component.options?.['sourceKey'];
    if (typeof source !== 'string' || !source) throw new Error('Invalid collection editor source.');
    return {
      id: `Component${id}`,
      kind: 'entry-collection-editor',
      entityKey: context.entityKey,
      ownedRelationshipKey: context.ownedRelationshipKey,
      ownerEntityKey: context.ownerEntityKey,
      ownedLayoutId: context.ownedLayoutId,
      collectionReference: source,
      collectionLayoutId: item.layoutId,
      collectionComponent: item.component,
      tabIndex: context.tabIndex,
      selector,
    };
  }
  return {
    id: `Component${id}`,
    kind: 'entry-layout-slot',
    entityKey: context.entityKey,
    selector,
  };
});
const slot: ItemFactory = (item, context, selector, id) => {
  void item;
  return { id: `Layout${id}`, kind: 'entry-layout-slot', entityKey: context.entityKey, selector };
};
registerEntryLayoutKind('break', slot);
registerEntryLayoutKind('spacer', slot);

/** Parent names the child and its position; the child owns all internal contributions.
 * UIS ownership: recursive registration of each named layout item beneath its actual owner. */
export function mountEntryLayoutItems(
  parent: UiSemanticLayoutNode,
  writer: UiEmbeddedLayoutWriter,
  context: EntryDefinition,
  items: readonly UiEntryLayoutItem[],
  path: readonly string[] = [],
  runtime?: UiRuntimeCatalogue,
): void {
  const seenFields = new Set<string>();
  const declaredFields = new Set(
    items.filter((item) => item.kind === 'field').map((item) => item.field),
  );
  const usedIds = new Set<string>();
  for (const item of items) {
    const factory = factories.get(item.kind);
    if (!factory) throw new Error(`Unregistered Entry layout kind: ${item.kind}`);
    const id = item.layoutId.replace(/-/g, '_');
    const selector = `[data-entry-layout-id="${item.layoutId}"]`;
    let occurrenceId = id;
    if (item.kind === 'field') {
      occurrenceId = seenFields.has(item.field) ? `${item.field}At${id}` : item.field;
      while (
        usedIds.has(occurrenceId) ||
        (occurrenceId !== item.field && declaredFields.has(occurrenceId))
      ) {
        occurrenceId += '_';
      }
      seenFields.add(item.field);
    }
    if (usedIds.has(occurrenceId))
      throw new Error(`Duplicate Entry layout identity: ${occurrenceId}`);
    usedIds.add(occurrenceId);
    writer.mount(parent, factory(item, context, selector, occurrenceId, runtime), path);
  }
}
