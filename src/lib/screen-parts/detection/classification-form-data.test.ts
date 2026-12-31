import { describe, expect, it } from 'vitest';

import {
  classificationChoiceOf,
  classificationField,
  classificationProposalOf,
  eventValue,
} from './classification-form-data';

import type { ClassificationOffer, ClassificationQuestions } from './classification-form-data';

const KEY = 'player-7';
const TYPES = ['public-humiliation', 'trade-rumor'];
const MAX_EVENT_ID = 2_147_483_647;

const TYPE_MISSING = 'Choose what the article reports from the list.';
const ATTACHMENT_MISSING = 'Choose the event that the article joins, or a new event.';
const HISTORICAL_MISSING = 'State that the fact is distinct, or give it up.';

/** The data of a form that sends `values`, one per field name. */
function dataOf(values: Readonly<Record<string, string>>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) {
    data.set(name, value);
  }
  return data;
}

/** The data of the type field of the player of `KEY`. */
const typeData = (value: string): FormData => dataOf({ 'classification-player-7-type': value });

/** The data of the two proposal fields of the player of `KEY`, those given alone. */
function proposalData(attachment?: string, historical?: string): FormData {
  return dataOf({
    ...(attachment !== undefined && { 'classification-player-7-attachment': attachment }),
    ...(historical !== undefined && { 'classification-player-7-historical': historical }),
  });
}

const offer = (over: Partial<ClassificationOffer> = {}): ClassificationOffer => ({
  typeIds: TYPES,
  offersNoEvent: true,
  ...over,
});

const asked = (over: Partial<ClassificationQuestions> = {}): ClassificationQuestions => ({
  asksAttachment: true,
  asksHistorical: true,
  ...over,
});

describe('the names of the classification fields', () => {
  it('[DET-13] [DET-49] names the three fields of one key, apart from those of another', () => {
    expect([
      classificationField(KEY, 'type'),
      classificationField(KEY, 'attachment'),
      classificationField(KEY, 'historical'),
      classificationField('player-8', 'type'),
    ]).toStrictEqual([
      'classification-player-7-type',
      'classification-player-7-attachment',
      'classification-player-7-historical',
      'classification-player-8-type',
    ]);
  });

  it('[DET-28] writes the value of an event to join', () => {
    expect(eventValue(12)).toBe('event-12');
  });
});

describe('the reading of the type field', () => {
  it('[DET-13] [DET-49] reads a type that was offered', () => {
    expect(classificationChoiceOf(typeData('trade-rumor'), KEY, offer())).toStrictEqual({
      ok: true,
      value: { kind: 'type', eventTypeId: 'trade-rumor' },
    });
  });

  it('[DET-13] reads "No event" where it is offered', () => {
    expect(classificationChoiceOf(typeData('no_event'), KEY, offer())).toStrictEqual({
      ok: true,
      value: { kind: 'no_event' },
    });
  });

  it.each([
    ['no choice', ''],
    ['a type that was not offered', 'injury-report'],
    ['a part of an offered identifier', 'trade'],
  ])('[DET-13] [DET-49] refuses %s beside the field', (_case, value) => {
    expect(classificationChoiceOf(typeData(value), KEY, offer())).toStrictEqual({
      ok: false,
      error: { 'classification-player-7-type': TYPE_MISSING },
    });
  });

  it('[DET-49] refuses "No event" where it was not offered', () => {
    expect(
      classificationChoiceOf(typeData('no_event'), KEY, offer({ offersNoEvent: false })),
    ).toStrictEqual({ ok: false, error: { 'classification-player-7-type': TYPE_MISSING } });
  });

  it('[DET-13] refuses a form that sends no field, or a file in its place', () => {
    const file = new FormData();
    file.set('classification-player-7-type', new Blob(['trade-rumor']), 'type.txt');

    expect(
      [new FormData(), file].map((data) => classificationChoiceOf(data, KEY, offer()).ok),
    ).toStrictEqual([false, false]);
  });

  it('[DET-13] reads the field of its own key, never that of another player', () => {
    const data = dataOf({ 'classification-player-8-type': 'trade-rumor' });

    expect(classificationChoiceOf(data, KEY, offer()).ok).toBe(false);
    expect(classificationChoiceOf(data, 'player-8', offer()).ok).toBe(true);
  });

  it('[DET-13] names the player in the error of each of two players, under each field', () => {
    const errors = [
      classificationChoiceOf(new FormData(), 'player-7', offer({ playerName: 'Ansel Varga' })),
      classificationChoiceOf(new FormData(), 'player-8', offer({ playerName: 'Dorian Pike' })),
    ].map((result) => (result.ok ? null : result.error));

    expect(errors).toStrictEqual([
      {
        'classification-player-7-type':
          'Choose what the article reports about Ansel Varga from the list.',
      },
      {
        'classification-player-8-type':
          'Choose what the article reports about Dorian Pike from the list.',
      },
    ]);
  });
});

describe('the reading of the proposals', () => {
  it('[DET-28] reads the event that the article joins, and no historical answer', () => {
    expect(
      classificationProposalOf(proposalData('event-12', 'distinct'), KEY, asked()),
    ).toStrictEqual({ ok: true, value: { attachTo: 12, historical: null } });
  });

  it('[DET-58] asks nothing about the historical event of an attachment', () => {
    expect(classificationProposalOf(proposalData('event-12'), KEY, asked())).toStrictEqual({
      ok: true,
      value: { attachTo: 12, historical: null },
    });
  });

  it.each(['distinct', 'give_up'])(
    '[DET-28] [DET-58] reads a new event with the historical answer "%s"',
    (answer) => {
      expect(classificationProposalOf(proposalData('new', answer), KEY, asked())).toStrictEqual({
        ok: true,
        value: { attachTo: null, historical: answer },
      });
    },
  );

  it('[DET-28] reads a new event where no historical event is shown', () => {
    expect(
      classificationProposalOf(
        proposalData('new', 'give_up'),
        KEY,
        asked({ asksHistorical: false }),
      ),
    ).toStrictEqual({ ok: true, value: { attachTo: null, historical: null } });
  });

  it('[DET-58] reads the historical answer where there is no event to join', () => {
    expect(
      classificationProposalOf(
        proposalData('event-12', 'give_up'),
        KEY,
        asked({ asksAttachment: false }),
      ),
    ).toStrictEqual({ ok: true, value: { attachTo: null, historical: 'give_up' } });
  });

  it('[DET-28] reads nothing where nothing was asked', () => {
    expect(
      classificationProposalOf(
        new FormData(),
        KEY,
        asked({ asksAttachment: false, asksHistorical: false }),
      ),
    ).toStrictEqual({ ok: true, value: { attachTo: null, historical: null } });
  });

  it.each([
    ['no choice', undefined],
    ['the empty text', ''],
    ['a bare identifier', '12'],
    ['an identifier of zero', 'event-0'],
    ['a leading zero', 'event-012'],
    ['text before the value', 'an-event-12'],
    ['text after the value', 'event-12x'],
    ['an identifier past the column', `event-${String(MAX_EVENT_ID + 1)}`],
    ['an identifier of eleven digits', 'event-12345678901'],
  ])('[DET-28] refuses %s as the only error, beside the attachment', (_case, value) => {
    expect(classificationProposalOf(proposalData(value), KEY, asked())).toStrictEqual({
      ok: false,
      error: { 'classification-player-7-attachment': ATTACHMENT_MISSING },
    });
  });

  it('[DET-28] accepts the largest identifier that the column holds', () => {
    const largest = proposalData(`event-${String(MAX_EVENT_ID)}`);

    expect(classificationProposalOf(largest, KEY, asked())).toStrictEqual({
      ok: true,
      value: { attachTo: MAX_EVENT_ID, historical: null },
    });
  });

  it.each([
    ['a new event', proposalData('new'), asked()],
    ['an answer of another kind', proposalData('new', 'new'), asked()],
    ['no event to join', proposalData(), asked({ asksAttachment: false })],
  ])('[DET-58] refuses %s without a historical answer, beside its field', (_case, data, asks) => {
    expect(classificationProposalOf(data, KEY, asks)).toStrictEqual({
      ok: false,
      error: { 'classification-player-7-historical': HISTORICAL_MISSING },
    });
  });

  it('[DET-28] [DET-58] reads the fields of its own key, never those of another player', () => {
    const data = dataOf({
      'classification-player-7-attachment': 'event-3',
      'classification-player-8-attachment': 'new',
      'classification-player-8-historical': 'give_up',
    });

    expect(
      ['player-7', 'player-8'].map((key) => classificationProposalOf(data, key, asked())),
    ).toStrictEqual([
      { ok: true, value: { attachTo: 3, historical: null } },
      { ok: true, value: { attachTo: null, historical: 'give_up' } },
    ]);
  });

  it('[DET-28] [DET-58] names the player in each error when a player is given', () => {
    const named = asked({ playerName: 'Ansel Varga' });

    expect(
      [proposalData(), proposalData('new')].map((data) => {
        const result = classificationProposalOf(data, KEY, named);
        return result.ok ? null : result.error;
      }),
    ).toStrictEqual([
      {
        'classification-player-7-attachment':
          'Choose the event of Ansel Varga that the article joins, or a new event.',
      },
      {
        'classification-player-7-historical':
          'State that the fact about Ansel Varga is distinct, or give it up.',
      },
    ]);
  });
});
