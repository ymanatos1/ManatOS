import { describe, expect, it } from 'vitest';
import {
  createUiFieldBehavior,
  decorateUiRelatedCell,
  uiEntryFieldPresentation,
  uiEntryReadOnlyRepresentation,
} from '../src/index.js';
import { uiListResolvedColumns } from '../src/components/list/ListMetadata.js';

describe('canonical UIS status presentation across Entry and Lists', () => {
  const configured = {
    emailVerified: true,
    emailVerificationStatus: 'Verified',
    hasPassword: true,
    localPasswordStatus: 'Configured',
  };

  it('projects matching tone and icon metadata for read-only Entry summary statuses', () => {
    const rows = ['emailVerificationStatus', 'localPasswordStatus'].map((key) => {
      const model = uiEntryFieldPresentation(
        'sys-users',
        key,
        configured[key as keyof typeof configured],
        'EN',
      );
      expect(model).not.toBeNull();
      return uiEntryReadOnlyRepresentation(model!, 'summary', configured);
    });
    expect(rows).toMatchObject([
      { text: 'Verified', tone: 'success', icon: 'check-circle-fill' },
      { text: 'Configured', tone: 'success', icon: 'check-circle-fill' },
    ]);
  });

  it('projects neutral status semantics rather than coloring negative states green', () => {
    const record = {
      emailVerified: false,
      emailVerificationStatus: 'Not verified',
      hasPassword: false,
      localPasswordStatus: 'Not configured',
    };
    const rows = ['emailVerificationStatus', 'localPasswordStatus'].map((key) => {
      const model = uiEntryFieldPresentation(
        'sys-users',
        key,
        record[key as keyof typeof record],
        'EN',
      );
      expect(model).not.toBeNull();
      return uiEntryReadOnlyRepresentation(model!, 'summary', record);
    });
    expect(rows).toMatchObject([
      { tone: 'secondary', icon: 'dash-circle' },
      { tone: 'secondary', icon: 'dash-circle' },
    ]);
  });

  it('uses the same metadata for a registered read-only Field status', () => {
    const model = uiEntryFieldPresentation(
      'sys-users',
      'emailVerificationStatus',
      'Verified',
      'EN',
    );
    expect(model).not.toBeNull();
    const badge = uiEntryReadOnlyRepresentation(model!, 'badge', configured);
    expect(badge).toMatchObject({
      kind: 'badge',
      text: 'Verified',
      tone: 'success',
      icon: 'check-circle-fill',
    });
    const boolean = uiEntryFieldPresentation('sys-users', 'emailVerified', true, 'EN');
    expect(boolean).not.toBeNull();
    expect(uiEntryReadOnlyRepresentation(boolean!, 'badge', configured)).toMatchObject({
      kind: 'badge',
      text: 'Verified',
      tone: 'success',
    });
  });

  it('inherits enum status tone and icon from the canonical enum registry', () => {
    const fieldModel = uiEntryFieldPresentation('sys-licenses', 'status', 'Active', 'EN');
    expect(fieldModel).not.toBeNull();
    const summary = uiEntryReadOnlyRepresentation(fieldModel!, 'summary', { status: 'Active' });
    expect(summary).toMatchObject({
      text: 'Active',
      tone: 'success',
      icon: 'check-circle-fill',
    });
    const field = uiEntryFieldPresentation('sys-licenses', 'status', 'Active', 'EN');
    expect(field).not.toBeNull();
    expect(uiEntryReadOnlyRepresentation(field!, 'badge', { status: 'Active' })).toMatchObject({
      text: 'Active',
      tone: 'success',
      icon: 'check-circle-fill',
    });
  });

  it('keeps Boolean typed List status semantics while allowing metadata-driven text badges', () => {
    const boolean = createUiFieldBehavior('sys-users', 'emailVerified');
    expect(boolean.formatHtml(true, 'EN')).toContain('manatos-field-badge--success');
    expect(boolean.formatText(true, 'EN')).toBe('Verified');
    expect(boolean.formatText(false, 'EN')).toBe('Not verified');
    const column = {
      field: 'providerEmailVerificationStatus',
      caption: 'Provider email verification',
      representation: 'badge' as const,
      toneExpression: "emailVerified ? 'success' : 'secondary'",
    };
    const success = decorateUiRelatedCell(column, 'Provider email verified', {
      emailVerified: true,
    });
    expect(success).toContain('manatos-field-badge--success');
    expect(success).toContain('bi-check-circle-fill');
    const negative = decorateUiRelatedCell(column, 'Provider email not verified', {
      emailVerified: false,
    });
    expect(negative).toContain('manatos-field-badge--secondary');
    expect(negative).toContain('bi-dash-circle');
    const untouched = decorateUiRelatedCell(null, 'Unrelated', { emailVerified: true });
    expect(untouched).toBe('Unrelated');
  });

  it('does not double-decorate ordinary typed Boolean List columns', () => {
    const columns = uiListResolvedColumns('sys-users', 'main', 'EN');
    expect(
      columns.find((column) => column.field === 'emailVerified')?.representation,
    ).toBeUndefined();
    expect(columns.find((column) => column.field === 'enabled')?.representation).toBeUndefined();
  });
});
