import { describe, expect, it } from 'vitest';
import { allSysBOUIMetadata, type SysBOUIMetadata } from '@manatos/shared/modern';
import { uiListNotice } from '../src/components/list/ListMetadata.js';

describe('generic metadata-declared List notice', () => {
  it('resolves the declared External Authentication notice and inherited keyed views', () => {
    const ui = allSysBOUIMetadata['sys-ext-auth-providers'];
    const common = uiListNotice(ui, 'main', 'EN');
    expect(common).toMatchObject({ tone: 'info', icon: 'info-circle-fill' });
    expect(common?.text).toContain('at most one configuration record');
    expect(uiListNotice(ui, 'simple', 'EN')).toEqual(common);
  });

  it('respects supplied metadata and keyed overrides without any entity-specific code', () => {
    const source = allSysBOUIMetadata['sys-ext-auth-providers'];
    const synthetic = {
      ...source,
      key: 'designer-custom-entity',
      list: {
        ...source.list,
        common: {
          ...source.list.common,
          notice: { tone: 'warning', title: 'Custom notice', text: 'Custom body' },
        },
        views: {
          main: { label: 'Main' },
          plain: { label: 'Plain', notice: undefined },
          special: {
            label: 'Special',
            notice: { tone: 'success', text: 'Special body' },
          },
        },
      },
    } as unknown as SysBOUIMetadata;
    expect(uiListNotice(synthetic, 'main', 'EN')).toMatchObject({
      tone: 'warning',
      title: 'Custom notice',
      text: 'Custom body',
    });
    expect(uiListNotice(synthetic, 'plain', 'EN')).toBeNull();
    expect(uiListNotice(synthetic, 'special', 'EN')).toMatchObject({
      tone: 'success',
      text: 'Special body',
    });
    expect(uiListNotice(null, 'main', 'EN')).toBeNull();
  });
});
