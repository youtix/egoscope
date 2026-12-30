import { describe, expect, it } from 'vitest';

import { CHOICE_FIELD, REVIEW_CHOICES, TARGET_FIELD } from './review-fields';

import type { DistributionChoice, RequalificationChoice } from '@/lib/taxonomy';

describe('the fields of the review forms', () => {
  it('[TAX-25] [TAX-29] names the choice and the target apart', () => {
    expect([CHOICE_FIELD, TARGET_FIELD]).toStrictEqual(['choice', 'target']);
  });

  it('[TAX-25] [TAX-29] sends the choices of a requalification and of a distribution in the values of the taxonomy', () => {
    const requalification: readonly RequalificationChoice['kind'][] = [
      REVIEW_CHOICES.conforms,
      REVIEW_CHOICES.reassigned,
      REVIEW_CHOICES.nonConforming,
    ];
    const distribution: readonly DistributionChoice['kind'][] = [
      REVIEW_CHOICES.distributed,
      REVIEW_CHOICES.fitsNone,
    ];

    expect(requalification).toStrictEqual(['conforms', 'reassigned', 'non_conforming']);
    expect(distribution).toStrictEqual(['distributed', 'fits_none']);
  });
});
