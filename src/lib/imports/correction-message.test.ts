import { describe, expect, it } from 'vitest';

import { readResult } from '@/lib/ai-exchange';
import refusedEvents from '@data/fixtures/ai-exchange/research-result/messages/refused-events.json';
import cutInsideEvent from '@data/fixtures/ai-exchange/research-result/recovery/cut-inside-event.json';

import { correctionMessage } from './correction-message';

import type { PreviewEvent } from './preview-events';

const REFERENCE = 'REQ-2026-0007';
const MAX_LEAD_DAYS = 1;
const REFUSED_TYPES = ['public-humiliation', 'player-conflict'];
const CUT_TYPES = ['public-humiliation', 'media-storm'];
const CUT_TEXT = cutInsideEvent.pasted.join('\n');

// The parts that open every correction message (CL-IMP-04, items 1 to 3).
const OPENING = [
  'Correction request for an Egoscope backtest result',
  'Request reference: REQ-2026-0007. Format version: 1.0.',
  'The result you returned cannot be imported as it is. Correct the problems listed below and send back the complete corrected result: one JSON object in one piece, with no text before or after it, no code fence and no citation marker. Keep the other events unchanged. Invent nothing: a fact you cannot support with a dated public press article published before the next NBA game the player played goes in "unverified_leads", never in "events".',
];
const CUT_PARAGRAPH =
  'Your answer stopped before the end of the JSON object, during event 2. Send the whole result again. If it does not fit in one answer, process the period in chronological order, stop at the end of a complete season and set "covered_period.end" to the last day you actually covered; the rest will be requested separately.';

// The events of the fixture as the preview gives them: one ignored, two refused, the
// refused ones with a warning that the message leaves out.
const EVENTS: readonly PreviewEvent[] = [
  { position: 2, outcome: 'ignored', reason: 'type_not_requested' },
  {
    position: 4,
    outcome: 'refused',
    refusals: [{ reason: 'public_date_nonexistent' }],
    warnings: [{ kind: 'confidence_defaulted' }],
  },
  {
    position: 5,
    outcome: 'refused',
    refusals: [{ reason: 'source_before_public_date', sourcePosition: 2 }],
    warnings: [],
  },
];

/** A message of the parts given after its opening. */
const message = (...parts: readonly string[]): string => [...OPENING, ...parts].join('\n\n');

describe('the correction message of a checked result', () => {
  it('[IMP-21] [IHM-43] lists the refused events of the preview, and no other event nor any warning', () => {
    const reading = readResult(JSON.stringify(refusedEvents), REFUSED_TYPES);

    expect(
      correctionMessage({ reference: REFERENCE, reading, events: EVENTS }, MAX_LEAD_DAYS),
    ).toBe(
      message(
        [
          'Problems to correct:',
          '1. Event 4 (public-humiliation, 2021-02-30) — public_date: this date does not exist. Give a date that exists, as YYYY-MM-DD.',
          '2. Event 5 (public-humiliation, 2021-03-05), source 2 — publication_date: the source is dated 2021-02-28, more than one day before the public date. Correct the public date, or remove the sources published more than one day before it.',
        ].join('\n'),
      ),
    );
  });

  it('[IMP-21] writes the source lead in force and its numbers as the app writes them', () => {
    const reading = readResult(JSON.stringify(refusedEvents), REFUSED_TYPES);
    const events = EVENTS.slice(2);

    expect(correctionMessage({ reference: REFERENCE, reading, events }, 1200)).toContain(
      'remove the sources published more than 1,200 days before it.',
    );
  });

  it('[IMP-21] [IMP-05] asks for the rest of a cut result, whose recovered events are not refused', () => {
    const reading = readResult(CUT_TEXT, CUT_TYPES);

    expect(correctionMessage({ reference: REFERENCE, reading, events: [] }, MAX_LEAD_DAYS)).toBe(
      message(CUT_PARAGRAPH),
    );
  });

  it('[IMP-21] [IMP-09] lists the errors of the reader for a result refused whole', () => {
    const withoutEvents = JSON.stringify({ ...refusedEvents, events: undefined });
    const reading = readResult(withoutEvents, REFUSED_TYPES);

    expect(correctionMessage({ reference: REFERENCE, reading, events: [] }, MAX_LEAD_DAYS)).toBe(
      message(
        'Problems to correct:\n1. The whole result — events: it is missing or is not a list. Give the events as a list, [] when you found none.',
      ),
    );
  });

  it('[IMP-21] [IMP-07] gives none for a result that the reader reads whole, which only the import refuses', () => {
    const reading = readResult(JSON.stringify(refusedEvents), REFUSED_TYPES);

    expect(reading.ok).toBe(true);
    expect(
      correctionMessage({ reference: REFERENCE, reading, events: [] }, MAX_LEAD_DAYS),
    ).toBeUndefined();
  });

  it('[IMP-21] gives none when no event of the preview is refused', () => {
    const reading = readResult(JSON.stringify(refusedEvents), REFUSED_TYPES);
    const events = EVENTS.slice(0, 1);

    expect(
      correctionMessage({ reference: REFERENCE, reading, events }, MAX_LEAD_DAYS),
    ).toBeUndefined();
  });
});
