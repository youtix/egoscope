import { describe, expect, it } from 'vitest';

import { refusalMessage } from './historical-edit-messages';

import type { MessageInputs } from './historical-edit-messages';
import type { CorrectionProblem } from '@/lib/imports';

// A correction whose first source is timed and whose second, without outlet or title, is a
// home page; the form's rows of these sources have the keys 4 and 7.
const INPUTS: MessageInputs = {
  correction: {
    expectedVersion: 3,
    sources: [
      {
        url: 'https://news.example.com/2024/11/18/storm',
        outlet: 'News',
        title: 'Storm',
        publication: { on: '2024-11-18', time: '08:00', timeZone: null },
      },
      {
        url: 'https://daily.example.org/',
        outlet: null,
        title: null,
        publication: { on: '2024-11-19', time: null, timeZone: null },
      },
    ],
  },
  sourceKeys: [4, 7],
  maxSourceLeadDays: 3,
};
const FIELDS_REFUSED = 'Correct the fields marked below, then save again.';

/** The field errors of failed checks made of `problems` alone. */
function fieldErrorsOf(...problems: readonly CorrectionProblem[]) {
  const failure = refusalMessage({ kind: 'failed_checks', problems }, INPUTS);
  return failure.fieldErrors;
}

describe('refusalMessage', () => {
  it('[IMP-32] [CL-IMP-37] words each failed check as the import does, followed by the fix of the correction, beside its field', () => {
    const failure = refusalMessage(
      {
        kind: 'failed_checks',
        problems: [
          { kind: 'refused', refusal: { reason: 'description_missing' } },
          { kind: 'refused', refusal: { reason: 'public_date_nonexistent' } },
          { kind: 'ignored', reason: 'before_first_nba_game' },
          { kind: 'refused', refusal: { reason: 'source_before_public_date', sourcePosition: 1 } },
          { kind: 'source_dropped', position: 2, cause: 'home_page' },
          { kind: 'refused', refusal: { reason: 'no_valid_source' } },
          { kind: 'too_many_sources', maxSourcesPerEvent: 5 },
        ],
      },
      INPUTS,
    );

    expect(failure).toStrictEqual({
      message:
        'This change is refused: no valid source is left. Add a dated article of the public press, with its full address, then save again. This change is refused: an event keeps at most 5 sources. Remove one, then save again.',
      fieldErrors: {
        description: [
          'This change is refused: the description is missing. Correct the description, then save again.',
        ],
        publicDate: [
          'This change is refused: this date does not exist. Correct the public date, then save again.',
          "This change is refused: this date is before the player's first NBA game. Correct the public date, then save again.",
        ],
        'sources.4.date': [
          'This change is refused: the source is dated 2024-11-18T08:00, more than 3 days before the public date. Correct or remove source 1, then save again.',
        ],
        'sources.7.url': [
          'This change is refused: "https://daily.example.org/" is the address of a home page. Correct or remove source 2, then save again.',
        ],
      },
    });
  });

  it.each<readonly [string, CorrectionProblem]>([
    ['eventType', { kind: 'refused', refusal: { reason: 'type_missing' } }],
    ['eventType', { kind: 'refused', refusal: { reason: 'type_unknown' } }],
    ['eventType', { kind: 'ignored', reason: 'type_not_validated' }],
    ['eventType', { kind: 'ignored', reason: 'type_not_requested' }],
    ['eventType', { kind: 'ignored', reason: 'calendar_derived_type' }],
    ['eventType', { kind: 'ignored', reason: 'split_type_ignored' }],
    ['publicDate', { kind: 'refused', refusal: { reason: 'public_date_missing' } }],
    ['publicDate', { kind: 'refused', refusal: { reason: 'public_date_malformed' } }],
    ['publicDate', { kind: 'ignored', reason: 'outside_requested_period' }],
    [
      'description',
      { kind: 'refused', refusal: { reason: 'description_too_long', length: 301, maxLength: 300 } },
    ],
    [
      'description',
      { kind: 'refused', refusal: { reason: 'description_quotation_mark', character: '"' } },
    ],
  ])(
    '[IMP-32] shows a problem of the field %s beside it, and says to correct the fields',
    (field, problem) => {
      const failure = refusalMessage({ kind: 'failed_checks', problems: [problem] }, INPUTS);

      expect(Object.keys(failure.fieldErrors ?? {})).toStrictEqual([field]);
      expect(failure.message).toBe(FIELDS_REFUSED);
    },
  );

  it('[IMP-32] says what to choose for a type that the import would not keep', () => {
    expect(fieldErrorsOf({ kind: 'ignored', reason: 'type_not_validated' })).toStrictEqual({
      eventType: [
        'This change is refused: this type is not validated to date. Choose a validated type, then save again.',
      ],
    });
  });

  it.each([
    ['incomplete_address', 'sources.7.url'],
    ['home_page', 'sources.7.url'],
    ['disallowed_domain', 'sources.7.url'],
    ['publication_date_missing', 'sources.7.date'],
    ['publication_date_malformed', 'sources.7.date'],
    ['publication_date_in_future', 'sources.7.date'],
  ] as const)(
    '[IMP-14] [IMP-32] shows a source dropped for %s beside the field it concerns, %s',
    (cause, field) => {
      const errors = fieldErrorsOf({ kind: 'source_dropped', position: 2, cause });

      expect(Object.keys(errors ?? {})).toStrictEqual([field]);
      expect(errors?.[field]).toHaveLength(1);
      expect(errors?.[field]?.[0]).toMatch(/Correct or remove source 2, then save again\.$/u);
    },
  );

  it('[IMP-32] shows in the summary a problem of a source that the form does not hold', () => {
    const failure = refusalMessage(
      {
        kind: 'failed_checks',
        problems: [{ kind: 'source_dropped', position: 3, cause: 'home_page' }],
      },
      INPUTS,
    );

    expect(failure.fieldErrors).toStrictEqual({});
    expect(failure.message).toMatch(/Correct or remove source 3, then save again\.$/u);
  });

  it('[IMP-32] [DSN-20] [DSN-21] shows each field that events refuses beside it', () => {
    expect(
      refusalMessage(
        {
          kind: 'invalid_fields',
          fields: {
            eventTypeId: 'not_validated',
            description: 'required',
            unverifiedNote: [
              { kind: 'too_long', length: 301, maxLength: 300 },
              { kind: 'quotation_mark', character: '"' },
            ],
          },
        },
        INPUTS,
      ),
    ).toStrictEqual({
      message: FIELDS_REFUSED,
      fieldErrors: {
        eventType: ['This type is not validated: choose a validated type, then save again.'],
        description: ['This text is empty: write it, then save again.'],
        unverifiedNote: [
          'This text has 301 characters, more than the maximum of 300: shorten it, then save again.',
          'This text contains a quotation mark ("): summarize what was said instead, then save again.',
        ],
      },
    });
  });

  it('[IMP-32] [DSN-21] shows only the fields that events refuses', () => {
    expect(
      refusalMessage(
        {
          kind: 'invalid_fields',
          fields: { unverifiedNote: [{ kind: 'quotation_mark', character: '“' }] },
        },
        INPUTS,
      ).fieldErrors,
    ).toStrictEqual({
      unverifiedNote: [
        'This text contains a quotation mark (“): summarize what was said instead, then save again.',
      ],
    });
  });

  it.each([
    [
      { kind: 'not_correctable', fields: ['description'] },
      'Only the context of this event can be corrected: change its return from injury or its game stakes.',
    ],
    [
      { kind: 'player_not_followed' },
      'The player of this event is no longer followed: his events can no longer be corrected.',
    ],
    [
      { kind: 'detected_event' },
      'This event was detected in the press: correct it with the detected events.',
    ],
    [{ kind: 'no_longer_exists' }, 'This item no longer exists'],
  ] as const)(
    '[IMP-32] [CL-IHM-21] [CL-IHM-19] says why the event cannot take the correction: %o',
    (refusal, message) => {
      expect(refusalMessage(refusal, INPUTS)).toStrictEqual({ message });
    },
  );
});
