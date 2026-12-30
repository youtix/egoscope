import { describe, expect, it } from 'vitest';

import { CHOICE_FIELD, TARGET_FIELD } from './review-fields';
import { readReview } from './schema';

const OTHER_TYPE = 'trade-rumor';

/** A review form that sends each entry of `fields`. */
function formWith(fields: Readonly<Record<string, string | Blob>>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    formData.set(name, value);
  }
  return formData;
}

describe('the reading of a review form', () => {
  it('[TAX-25] reads the three choices of an event to requalify, the reassignment with its target', () => {
    expect(readReview(formWith({ [CHOICE_FIELD]: 'conforms' }))).toStrictEqual({
      ok: true,
      value: { mark: 'to_requalify', choice: { kind: 'conforms' } },
    });
    expect(
      readReview(formWith({ [CHOICE_FIELD]: 'reassigned', [TARGET_FIELD]: OTHER_TYPE })),
    ).toStrictEqual({
      ok: true,
      value: { mark: 'to_requalify', choice: { kind: 'reassigned', eventTypeId: OTHER_TYPE } },
    });
    expect(readReview(formWith({ [CHOICE_FIELD]: 'non_conforming' }))).toStrictEqual({
      ok: true,
      value: { mark: 'to_requalify', choice: { kind: 'non_conforming' } },
    });
  });

  it('[TAX-29] reads the two choices of an event to distribute, the distribution with its target', () => {
    expect(
      readReview(formWith({ [CHOICE_FIELD]: 'distributed', [TARGET_FIELD]: OTHER_TYPE })),
    ).toStrictEqual({
      ok: true,
      value: { mark: 'to_distribute', choice: { kind: 'distributed', eventTypeId: OTHER_TYPE } },
    });
    expect(readReview(formWith({ [CHOICE_FIELD]: 'fits_none' }))).toStrictEqual({
      ok: true,
      value: { mark: 'to_distribute', choice: { kind: 'fits_none' } },
    });
  });

  it('[TAX-25] refuses a form without a choice, an empty choice or a file in its place', () => {
    const missing = { ok: false, error: { kind: 'choice_missing' } };

    expect(readReview(formWith({}))).toStrictEqual(missing);
    expect(readReview(formWith({ [CHOICE_FIELD]: '' }))).toStrictEqual(missing);
    const file = new Blob(['conforms']);
    expect(readReview(formWith({ [CHOICE_FIELD]: file }))).toStrictEqual(missing);
  });

  it('[TAX-25] refuses a choice of no list, even one that names a mark', () => {
    for (const choice of ['to_requalify', 'erased', 'Conforms']) {
      expect(readReview(formWith({ [CHOICE_FIELD]: choice }))).toStrictEqual({
        ok: false,
        error: { kind: 'choice_unknown' },
      });
    }
  });

  it('[TAX-25] [TAX-29] refuses a reassignment or a distribution whose target is left out', () => {
    for (const choice of ['reassigned', 'distributed']) {
      expect(readReview(formWith({ [CHOICE_FIELD]: choice }))).toStrictEqual({
        ok: false,
        error: { kind: 'target_missing' },
      });
      expect(readReview(formWith({ [CHOICE_FIELD]: choice, [TARGET_FIELD]: '' }))).toStrictEqual({
        ok: false,
        error: { kind: 'target_missing' },
      });
    }
  });

  it('[TAX-25] ignores a target sent with a choice that needs none', () => {
    expect(
      readReview(formWith({ [CHOICE_FIELD]: 'conforms', [TARGET_FIELD]: OTHER_TYPE })),
    ).toStrictEqual({ ok: true, value: { mark: 'to_requalify', choice: { kind: 'conforms' } } });
  });
});
