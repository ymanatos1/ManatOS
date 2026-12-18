import { describe, expect, it } from 'vitest';
import {
  VersionFieldBehavior,
  isCanonicalVersion,
  uiVersionFromParts,
  uiVersionParts,
} from '../src/components/fields/types/VersionFieldBehavior.js';

describe('EUI-0016 EJS0 Version edit parity', () => {
  it('projects only complete numeric versions; leaves unsupported stored strings untouched', () => {
    expect(uiVersionParts('1.2.3')).toEqual({ major: '1', minor: '2', patch: '3' });
    expect(uiVersionParts(' 1.2.3 ')).toEqual({ major: '1', minor: '2', patch: '3' });
    expect(uiVersionParts(' 1.2.3-beta ')).toEqual({ major: '', minor: '', patch: '' });
    expect(uiVersionParts('0.2')).toEqual({ major: '', minor: '', patch: '' });
    expect(uiVersionParts('1.2.3-beta')).toEqual({ major: '', minor: '', patch: '' });
    expect(isCanonicalVersion('1.2.3')).toBe(true);
    expect(isCanonicalVersion(' 1.2.3 ')).toBe(true);
    expect(isCanonicalVersion(' 1.2.3-beta ')).toBe(false);
    expect(isCanonicalVersion('0.2')).toBe(false);
  });

  it('defaults blank Version parts to zero; all blank becomes empty string', () => {
    expect(uiVersionFromParts({ major: '1', minor: '2', patch: '3' })).toBe('1.2.3');
    expect(uiVersionFromParts({ major: '1', minor: '', patch: '3' })).toBe('1.0.3');
    expect(uiVersionFromParts({ major: '', minor: '2', patch: '' })).toBe('0.2.0');
    expect(uiVersionFromParts({ major: '', minor: '', patch: '' })).toBe('');
    expect(uiVersionFromParts({ major: '0002', minor: '03', patch: '0' })).toBe('2.3.0');
  });

  it('does not silently coerce negative, fractional or malformed native input', () => {
    for (const value of ['-1', '1.5', '1e2', 'a', '+2']) {
      expect(uiVersionFromParts({ major: value, minor: '2', patch: '3' })).toBeUndefined();
    }
  });

  it('inherits the existing text edit, clear and generic validation contracts', () => {
    const field = new VersionFieldBehavior();
    expect(field.editable).toBe(true);
    expect(field.control.input).toBe('text');
    expect(field.decodeControl({ type: 'control-input', control: 'text', value: '2.3.4' })).toBe(
      '2.3.4',
    );
    expect(field.decodeControl({ type: 'control-input', control: 'text', value: '' })).toBe('');
    expect(
      field.decodeControl({ type: 'control-input', control: 'number', value: '2' }),
    ).toBeUndefined();
    expect(field.validate('0.2', false, [])).toEqual([]);
    expect(field.validate('2.3.4-beta', false, [])).toEqual([]);
  });
});
