import { describe, expect, it } from 'vitest';

import { closenessLabel, copiedLabel, missingLabels, sheetFacts, textOr } from './preview-labels';

import type { ReactNode } from 'react';

// The term of the dating rule as a screen writes it: its first occurrence opens its definition.
const DATING_RULE = 'The dating rule, as the screen writes it';

describe('the labels of the exploration preview', () => {
  it('[CL-TAX-05] says what makes two types possible duplicates', () => {
    expect([
      closenessLabel('names'),
      closenessLabel('definitions'),
      closenessLabel('both'),
    ]).toStrictEqual(['Close names', 'Close definitions', 'Close names and definitions']);
  });

  it('[TAX-17] [CL-TAX-04] names the missing elements in the order of the format, whatever their order', () => {
    expect(
      missingLabels([
        'illustration_sources',
        'exclusion_criteria',
        'possible_overlaps',
        'generic_example',
      ]),
    ).toStrictEqual(['Exclusion criteria', 'Example', 'Possible overlaps', 'Illustration sources']);
    expect(missingLabels([])).toStrictEqual([]);
  });

  it('[TAX-17] names the elements that a targeted proposal may take over', () => {
    expect([copiedLabel('datingRule'), copiedLabel('illustrationSources')]).toStrictEqual([
      'Dating rule',
      'Illustration sources',
    ]);
  });

  it('[TAX-01] [IHM-15] writes every fact of a sheet, "None" for one that is missing, the dating rule under the term given', () => {
    const facts = sheetFacts(
      {
        name: 'Locker room feud',
        definition: 'A public dispute.',
        inclusionCriteria: null,
        knownInAdvance: true,
        documentationDifficulty: 'hard',
      },
      DATING_RULE,
    );
    const blank = sheetFacts({ knownInAdvance: false, documentationDifficulty: null }, DATING_RULE);

    expect(facts.map(({ details }): ReactNode => details)).toStrictEqual([
      'Locker room feud',
      'A public dispute.',
      'None',
      'None',
      'None',
      'Yes',
      'None',
      'Hard',
    ]);
    expect(blank.map(({ details }): ReactNode => details)).toStrictEqual([
      'None',
      'None',
      'None',
      'None',
      'None',
      'No',
      'None',
      'None',
    ]);
    expect(facts.at(4)).toStrictEqual({ term: DATING_RULE, key: 'Dating rule', details: 'None' });
    expect(sheetFacts({}, DATING_RULE).at(5)?.details).toBe('None');
    expect([textOr('', 'None'), textOr(undefined, 'None')]).toStrictEqual(['', 'None']);
  });
});
