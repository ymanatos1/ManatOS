import { describe, expect, it } from 'vitest';
import { allSysBOMetadata } from '@manatos/shared';

import { parseListQuery } from '../../src/http/query.js';

describe('generic list query parsing', () => {
  it('accepts the canonical dotted filter query shape', () => {
    const query = parseListQuery({
      query: {
        page: '1',
        pageSize: '10',
        'filter.name': 'Yiannis',
        'filter.enabled': 'true',
      },
    } as any);

    expect(query.filters).toEqual({
      name: 'Yiannis',
      enabled: 'true',
    });
  });

  it('accepts the equivalent nested filter shape produced by extended Express parsers', () => {
    const query = parseListQuery({
      query: {
        page: '1',
        pageSize: '10',
        filter: {
          name: 'Yiannis',
          enabled: 'true',
        },
      },
    } as any);

    expect(query.filters).toEqual({
      name: 'Yiannis',
      enabled: 'true',
    });
  });
  it('rejects sensitive, unknown and indirect client-side predicates', () => {
    const metadata = allSysBOMetadata['sys-users'];
    const parse = (query: Record<string, unknown>) => parseListQuery({ query } as any, metadata);
    expect(() => parse({ 'filter.passwordHash': 'x' })).toThrow();
    expect(() => parse({ sort: 'passwordHash' })).toThrow();
    expect(() => parse({ 'filter.notAField': 'x' })).toThrow();
    expect(() => parse({ listExceptions: "passwordHash != ''" })).toThrow();
    expect(() => parse({ listExceptions: 'name.x == null' })).toThrow();
    expect(() => parse({ listExceptions: 'unknownField == null' })).toThrow();
    expect(() =>
      parse({ 'filter.name': 'Yiannis', sort: 'name', listExceptions: "id IN ['x']" }),
    ).not.toThrow();
  });

  it('authorizes synthetic client predicates only against direct public fields', () => {
    // Deliberately artificial metadata: this security gate must not depend on
    // the current sys-users schema or a particular UI/BO catalogue.
    const metadata = {
      fieldDefinition: {
        id: { type: 'guid' },
        status: { type: 'text' },
        secret: { type: 'text', sensitive: true },
      },
    } as any;
    const parse = (expression: string) =>
      parseListQuery({ query: { listExceptions: expression } } as any, metadata);

    expect(() => parse("status == 'Active' && id != null")).not.toThrow();
    expect(() => parse('SqRoot(4) === 2')).not.toThrow();
    for (const source of [
      "secret == 'x'",
      'unknownField == 1',
      'status.option == 1',
      'status[0] == 1',
      'status.(id) == 1',
      '$runtime.user == null',
      '#data.current.status == 1',
      'FirstCtx(status) == null',
    ]) {
      expect(() => parse(source)).toThrow();
    }
  });

  it('rejects prohibited query fields regardless of the predicate AST', () => {
    const metadata = {
      fieldDefinition: {
        allowed: { type: 'text' },
        forbidden: { type: 'text', sensitive: true },
      },
    } as any;
    const parse = (query: Record<string, unknown>) => parseListQuery({ query } as any, metadata);
    expect(() => parse({ sort: 'forbidden' })).toThrow();
    expect(() => parse({ 'filter.forbidden': 'x' })).toThrow();
    expect(() => parse({ sort: 'allowed', listExceptions: "allowed === 'a'" })).not.toThrow();
  });
});
