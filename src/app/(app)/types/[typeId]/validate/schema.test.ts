import { describe, expect, it } from 'vitest';

import {
  ACCEPTANCE_TARGET,
  CHECKLIST_PREFIX,
  incompleteSheetSentence,
  VALIDATION_TARGET,
} from './schema';

const PLAYER = '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b';

describe('the shared names of the validation screen', () => {
  it('[TAX-12] names the boxes of the checklist without a prefix, the screen showing one sheet', () => {
    expect(CHECKLIST_PREFIX).toBe('');
  });

  it('[CL-IHM-18] reads a validation target: a type named, a positive whole version, nothing else', () => {
    const parsed = [
      { typeId: 'contract-dispute', expectedVersion: 1 },
      { typeId: '', expectedVersion: 1 },
      { typeId: 'contract-dispute', expectedVersion: 0 },
      { typeId: 'contract-dispute', expectedVersion: 1.5 },
      { typeId: 'contract-dispute', expectedVersion: 1, extra: true },
    ].map((target) => VALIDATION_TARGET.safeParse(target).success);

    expect(parsed).toStrictEqual([true, false, false, false, false]);
  });

  it('[BKT-05] reads an acceptance target: a type named and a player by his uuid, nothing else', () => {
    const parsed = [
      { typeId: 'contract-dispute', playerId: PLAYER },
      { typeId: '', playerId: PLAYER },
      { typeId: 'contract-dispute', playerId: 'p01' },
      { typeId: 'contract-dispute', playerId: PLAYER, extra: true },
    ].map((target) => ACCEPTANCE_TARGET.safeParse(target).success);

    expect(parsed).toStrictEqual([true, false, false, false]);
  });

  it('[CA-TAX-01] [TAX-01] names each missing element of a sheet by its label, in the order of the sheet', () => {
    expect(incompleteSheetSentence(['datingRule'])).toBe(
      'This proposal cannot be validated until its sheet is complete. Missing: Dating rule. Edit the type sheet to fill them in.',
    );
    expect(
      incompleteSheetSentence([
        'name',
        'definition',
        'inclusionCriteria',
        'exclusionCriteria',
        'datingRule',
        'genericExample',
        'documentationDifficulty',
      ]),
    ).toBe(
      'This proposal cannot be validated until its sheet is complete. Missing: Name, Definition, Inclusion criteria, Exclusion criteria, Dating rule, Example, Documentation difficulty. Edit the type sheet to fill them in.',
    );
  });
});
