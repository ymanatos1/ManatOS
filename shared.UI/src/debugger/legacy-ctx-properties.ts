/** Historical CTX debugger properties. Only the legacy-oracle entrypoint imports this. */
import type { ContextTreeRuntime, ContextTreeSubscriptionInfo } from '@manatos/shared';
import {
  displayValue,
  propertyValue,
  formatCtxPath,
  projectCtxNode,
  type CtxNodePropertiesProjection,
  type CtxPropertyRow,
  type CtxSubscriberMatch,
} from './ctx-inspection.js';

export function legacyProjectCtxNodeProperties<TRoot extends object>(
  runtime: ContextTreeRuntime<TRoot>,
  path: string,
): CtxNodePropertiesProjection {
  const legacy = runtime as ContextTreeRuntime<TRoot>;
  const node = projectCtxNode(legacy, path);
  if (!node) {
    return Object.freeze({
      main: [],
      properties: [],
      attributes: [],
      subscribers: [],
      subscriberRegistrations: [],
    });
  }

  const value = node.value;
  const isContainer = value !== null && typeof value === 'object';
  const javascriptType = node.javascriptType;
  const main: CtxPropertyRow[] = [
    { name: 'Kind', value: node.kind },
    { name: 'Type', value: node.type },
    { name: 'Watchable', value: value === undefined ? 'no' : 'yes' },
    { name: 'JavaScript type', value: javascriptType },
    { name: 'Value', value: isContainer ? '' : propertyValue(value) },
    { name: 'Children', value: String(node.childCount) },
  ];

  /* CTX children remain data. Only genuine modern-runtime semantics belong here. */
  const properties: CtxPropertyRow[] = [];

  // Expose semantic popup layout metadata as node properties,
  // without making that metadata ordinary CTX child nodes.
  if (path.includes('.layout') && node.value && typeof node.value === 'object') {
    const metadata = (node.value as Record<symbol, Record<string, unknown> | undefined>)[
      Symbol.for('manatos.ctx.node-properties')
    ];

    for (const [name, value] of Object.entries(metadata ?? {})) {
      properties.push({ name, value: String(value) });
    }
  }

  const attributes: CtxPropertyRow[] = [];

  const canonicalAlias = canonicalCompatibilityAlias(legacy, path);
  if (canonicalAlias) {
    properties.push({
      name: 'Canonical path',
      value: formatCtxPath(canonicalAlias),
      path: canonicalAlias,
    });
    attributes.push({ name: 'Compatibility alias', value: 'yes' });
  }

  if (node.calculated && value && typeof value === 'object') {
    properties.push({
      name: 'Expression',
      value: String((value as Record<string, unknown>).expression ?? ''),
    });
    attributes.push({ name: 'Calculated', value: 'yes' });
  }

  if (node.pointer && value && typeof value === 'object') {
    properties.push({
      name: 'Pointer value',
      value: displayValue((value as Record<string, unknown>).value),
    });
    attributes.push({ name: 'Pointer', value: 'yes' });
  }

  const subscribers = legacy.subscriptionInfo(path);

  return Object.freeze({
    main: Object.freeze(main),
    properties: Object.freeze(properties),
    attributes: Object.freeze(attributes),
    subscribers,
    subscriberRegistrations: Object.freeze(
      subscribers.map((subscriber) =>
        Object.freeze({
          ...subscriber,
          match: subscriberMatch(subscriber, canonicalAlias ?? path),
          displayPath: subscriber.path ? formatCtxPath(subscriber.path) : '*',
        }),
      ),
    ),
  });
}

function canonicalCompatibilityAlias<TRoot extends object>(
  runtime: ContextTreeRuntime<TRoot>,
  path: string,
): string | null {
  const aliases = [
    ['ctx.entities', 'ctx.runtime.entities'],
    ['ctx.enums', 'ctx.runtime.enums'],
    ['ctx.user', 'ctx.runtime.user'],
  ] as const;
  const mapping = aliases.find(
    ([alias]) => path === alias || path.startsWith(`${alias}.`) || path.startsWith(`${alias}[`),
  );
  if (!mapping) return null;

  const [alias, canonicalRoot] = mapping;
  const canonical = `${canonicalRoot}${path.slice(alias.length)}`;
  return runtime.get(path) === runtime.get(canonical) ? canonical : null;
}

function subscriberMatch(
  subscriber: ContextTreeSubscriptionInfo,
  selectedPath: string,
): CtxSubscriberMatch {
  if (!subscriber.path) return 'global';
  if (subscriber.path === selectedPath) return 'direct';
  return 'dependent';
}
