import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { toEpochMs, toIsoDate } from '@/lib/time';

import { EventPair } from './preview-duplicates';

import type { SavedEvent } from './preview-duplicates';
import type { AcceptedEvent } from '@/lib/ai-exchange';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const TYPE_NAMES = { 'media-storm': 'Media storm', 'public-feud': 'Public feud' };
// 02:30 UTC on 16 January 2021, the evening before in New York.
const LATE_EVENING = Date.UTC(2021, 0, 16, 2, 30);

const EVENT: AcceptedEvent = {
  type: { kind: 'type', typeId: 'media-storm', sheetVersion: 1, toRequalify: false },
  publicDate: { kind: 'instant', on: '2021-01-15', at: LATE_EVENING, offsetMinutes: -300 },
  description: 'A national outlet questions the role of the player.',
  sources: [
    {
      position: 1,
      url: 'https://press.example/role',
      cleanedUrl: 'https://press.example/role',
      outlet: 'The Example Press',
      title: 'A role in question',
      publicationDate: { kind: 'date', on: '2021-01-16' },
      dateWarning: undefined,
    },
  ],
  context: { injuryReturn: 'no', gameStakes: 'normal', detail: undefined },
  researchConfidence: 'high',
  unverifiedNote: undefined,
};

const SAVED: SavedEvent = {
  playerEventId: 41,
  eventTypeId: 'public-feud',
  referenceDate: { on: toIsoDate('2021-01-14'), at: null },
  description: 'An opponent criticizes the player in public.',
  sources: [
    {
      sourceId: 7,
      position: 2,
      url: 'https://sports.example/feud',
      cleanedUrl: 'https://sports.example/feud',
      outlet: null,
      title: null,
      publicationDate: {
        on: toIsoDate('2021-01-15'),
        at: toEpochMs(LATE_EVENING),
        offsetMinutes: 0,
      },
      addedByImportId: null,
      addedAt: toEpochMs(LATE_EVENING),
      linkStatus: null,
      linkCheckedAt: null,
      spotCheckVerdict: null,
    },
  ],
};

// A detected event, with an article then a source that the owner added.
const DETECTED: SavedEvent = {
  playerEventId: 42,
  eventTypeId: 'media-storm',
  detectedStatus: 'detected',
  referenceDate: { at: toEpochMs(LATE_EVENING), precision: 'exact' },
  description: 'Several outlets question the role of the player.',
  sources: [
    {
      position: 1,
      url: 'https://wire.example/role',
      cleanedUrl: 'https://wire.example/role',
      outlet: 'Hoops Wire',
      title: 'What role now?',
      publishedAt: toEpochMs(LATE_EVENING),
    },
    {
      position: 2,
      url: 'https://daily.example/practice',
      cleanedUrl: 'https://daily.example/practice',
      outlet: null,
      title: null,
      publishedAt: toEpochMs(LATE_EVENING),
    },
  ],
};
const DISMISSED: SavedEvent = {
  ...DETECTED,
  detectedStatus: 'dismissed',
  referenceDate: { at: toEpochMs(LATE_EVENING), precision: 'approximate' },
};

/** The event of the result at position 4 beside `other`, rendered in New York's zone. */
function shown(other: Parameters<typeof EventPair>[0]['other']) {
  return render(
    <EventPair
      position={4}
      event={EVENT}
      other={other}
      typeNames={TYPE_NAMES}
      timeZone="America/New_York"
    >
      <p>The answer</p>
    </EventPair>,
  );
}

/** The side of the pair under the heading `name`. */
function side(name: string): HTMLElement {
  const found = screen
    .getAllByRole('listitem')
    .find((item) => within(item).queryByRole('heading', { name, level: 4 }) !== null);
  if (found === undefined) {
    throw new Error(`No side is headed ${name}.`);
  }
  return found;
}

/** The labels and values of a side, in their order, the sources' own among them. */
function facts(name: string): readonly (readonly [string, string])[] {
  const values = within(side(name)).getAllByRole('definition');
  return within(side(name))
    .getAllByRole('term')
    .map((term, index) => [term.textContent, values[index]?.textContent ?? '']);
}

describe('EventPair', () => {
  it('[IMP-26] [CL-IHM-04] shows an event of the result beside a saved one, each with its date, type, description and sources, in the zone given', () => {
    shown(SAVED);

    expect(facts('Event 4 in this result')).toStrictEqual([
      ['Public date', 'Friday 15 January 2021, 21:30 New York time'],
      ['Type', 'Media storm'],
      ['Description', 'A national outlet questions the role of the player.'],
      [
        'Sources',
        'Source 1OutletThe Example PressTitleA role in questionPublishedSat 16 Jan 2021Linkhttps://press.example/role',
      ],
      ['Outlet', 'The Example Press'],
      ['Title', 'A role in question'],
      ['Published', 'Sat 16 Jan 2021'],
      ['Link', 'https://press.example/role'],
    ]);
    // The saved source has neither outlet nor title: nothing stands in their place.
    expect(facts('Already saved')).toStrictEqual([
      ['Public date', 'Thursday 14 January 2021'],
      ['Type', 'Public feud'],
      ['Description', 'An opponent criticizes the player in public.'],
      ['Sources', 'Source 2PublishedFri 15 Jan 2021, 21:30Linkhttps://sports.example/feud'],
      ['Published', 'Fri 15 Jan 2021, 21:30'],
      ['Link', 'https://sports.example/feud'],
    ]);
    expect(screen.getByText('The answer')).toBeVisible();
    // A historical event has no state.
    expect(screen.queryByText(/^(?:Detected|Dismissed)$/u)).not.toBeInTheDocument();
  });

  it.each([
    { other: DETECTED, state: 'Detected', precision: 'Exact' },
    { other: DISMISSED, state: 'Dismissed', precision: 'Approximate' },
  ])(
    '[IMP-27] [IMP-25] shows a saved event as $state, with the time and the precision of its date, its article and the source of the owner',
    ({ other, state, precision }) => {
      shown(other);

      const saved = within(side('Already saved'));
      expect(saved.getAllByText(/^(?:Detected|Dismissed)$/u)).toHaveLength(1);
      expect(saved.getByText(state)).toBeVisible();
      expect(facts('Already saved').slice(0, 5)).toStrictEqual([
        ['Public date', 'Friday 15 January 2021, 21:30 New York time'],
        ['Precision', precision],
        ['Type', 'Media storm'],
        ['Description', 'Several outlets question the role of the player.'],
        [
          'Sources',
          'Source 1OutletHoops WireTitleWhat role now?PublishedFri 15 Jan 2021, 21:30Linkhttps://wire.example/role' +
            'Source 2PublishedFri 15 Jan 2021, 21:30Linkhttps://daily.example/practice',
        ],
      ]);
    },
  );

  it('[IMP-25] shows an event beside an earlier one of the same result, each headed by its position', () => {
    shown({ position: 2, event: { ...EVENT, description: 'The first report of the fact.' } });

    expect(facts('Event 2 in this result')[2]).toStrictEqual([
      'Description',
      'The first report of the fact.',
    ]);
    expect(facts('Event 4 in this result')[2]).toStrictEqual(['Description', EVENT.description]);
    expect(screen.queryByRole('heading', { name: 'Already saved' })).not.toBeInTheDocument();
  });

  it('[CL-IHM-26] writes the label "Type" as plain text unless told that it is the first', () => {
    shown(SAVED);

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('refuses a type without a name, a bug', () => {
    expect(() => shown({ ...SAVED, eventTypeId: 'unnamed-type' })).toThrow(
      'The import preview lacks the name of the type unnamed-type, which its check always gives.',
    );
  });

  it.each([
    { what: 'a historical event', other: SAVED },
    { what: 'a detected event', other: DETECTED },
    { what: 'a dismissed event', other: DISMISSED },
  ])('[IHM-61] passes the WCAG 2.2 AA rules beside $what', async ({ other }) => {
    const { container } = shown(other);

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
