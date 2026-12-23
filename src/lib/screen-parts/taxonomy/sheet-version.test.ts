import { describe, expect, it } from 'vitest';

import { sheetVersionLabel } from './sheet-version';

describe('the label of a sheet version', () => {
  it('[TAX-23] writes the number alone for a sheet of the type of the event', () => {
    expect(sheetVersionLabel(3, null)).toBe('3');
  });

  it('[TAX-23] [CL-TAX-08] names the other type whose sheet qualifies the event', () => {
    expect(sheetVersionLabel(2, 'Media storm')).toBe('2, sheet of Media storm');
  });

  it('[TAX-23] writes a large number with its group separator', () => {
    expect(sheetVersionLabel(1200, null)).toBe('1,200');
  });
});
