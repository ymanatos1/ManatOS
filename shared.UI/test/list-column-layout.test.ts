import { describe, expect, it } from 'vitest';
import { uiListColumnLayout } from '../src/components/list/ListColumnLayout.js';

const columns = [
  { field: 'name', caption: 'Full name', sortable: true },
  { field: 'status', caption: 'Status', representation: 'badge' as const },
  { field: '__relatedView', caption: 'View', sizing: 'action' as const },
];

describe('shared List column layout policy', () => {
  it('allocates flexible space to content and bounded tracks to compact/action columns', () => {
    const layout = uiListColumnLayout(columns, [
      { name: 'A longer descriptive person or organization name', status: 'Active' },
      { name: 'Another relatively long descriptive name', status: 'Disabled' },
    ]);
    expect(layout.tracks).toContain('fr');
    const tracks = layout.tracks.split(/(?<=\)) (?=minmax\()/);
    expect(tracks).toHaveLength(columns.length);
    expect(tracks[0]).toContain('fr');
    expect(tracks.slice(1).every((track) => !track.includes('fr'))).toBe(true);
    expect(layout.minimumWidth).toMatch(/px$/);
  });

  it('resolves reference labels instead of sizing from UUID strings', () => {
    const id = 'a4c89032-d899-4f91-a47b-b0179b4e4511';
    const fields = [{ field: 'organization', caption: 'Organization' }];
    const rows = [{ organization: id }];
    const without = uiListColumnLayout(fields, rows);
    const withReferences = uiListColumnLayout(fields, rows, {
      organizations: [{ id, name: 'A considerably longer organization name' }],
    });
    expect(withReferences.tracks).not.toEqual(without.tracks);
  });

  it('bounds measurements and does not mutate rows, columns or references', () => {
    const frozenColumns = Object.freeze([{ field: 'name', caption: 'Name' }]);
    const frozenRows = Object.freeze([
      Object.freeze({ name: 'First' }),
      Object.freeze({ name: 'Last' }),
    ]);
    expect(() => uiListColumnLayout(frozenColumns, frozenRows)).not.toThrow();
    expect(frozenRows[0].name).toBe('First');
    expect(uiListColumnLayout(frozenColumns, frozenRows).tracks).toBe(
      uiListColumnLayout(frozenColumns, frozenRows).tracks,
    );
  });

  it('returns a zero-width safe layout when the view contains no columns', () => {
    expect(uiListColumnLayout([], [])).toEqual({ tracks: 'none', minimumWidth: '0px' });
  });
});
