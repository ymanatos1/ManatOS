import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('EUI-0016 Angular Version Field ownership', () => {
  it('routes each part through one Version Field handler and respects readOnly', () => {
    const html = readFileSync(
      resolve(process.cwd(), 'src/components/sys-bo/fields/types/VersionField.html'),
      'utf8',
    );
    const code = readFileSync(
      resolve(process.cwd(), 'src/components/sys-bo/fields/types/VersionField.ts'),
      'utf8',
    );
    expect(html.match(/\(input\)="onPartInput\(\$event\)"/g)).toHaveLength(3);
    expect(html.match(/\[readOnly\]="field\(\).readOnly"/g)).toHaveLength(3);
    expect(code).toContain('uiVersionFromParts');
    expect(code).toContain('dispatchFieldInteraction');
    expect(code).not.toContain('setValue(');
  });
});
