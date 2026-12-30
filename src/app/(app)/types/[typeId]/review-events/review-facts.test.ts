import { describe, expect, it } from 'vitest';

import { toEpochMs, toIsoDate } from '@/lib/time';

import { currentEvent, namesOf, shownEvent } from './review-facts';

import type { EventFacts } from './review-facts';
import type { EventToReview, ListedType, StatusGroup } from '@/lib/taxonomy';

const PARIS = 'Europe/Paris';
const STORM = 'media-storm';
const FEUD = 'locker-room-feud';
const NAMES = new Map([
  [STORM, 'Media storm'],
  [FEUD, 'Locker room feud'],
]);
// Wednesday 18 November 2026, 00:30 UTC: 01:30 in Paris.
const AT = toEpochMs(Date.UTC(2026, 10, 18, 0, 30));

/** An event of the media storm to requalify, dated by its day, qualified under its own sheet. */
const TO_REVIEW: EventToReview = {
  eventId: 7,
  mark: 'to_requalify',
  typeId: STORM,
  player: { id: '0b5c4c3e-1d1e-4d7a-9a52-3c1d3a8e2f10', displayName: 'Ilario Venkman' },
  referenceDateOn: toIsoDate('2024-11-20'),
  referenceAt: null,
  description: 'Every outlet writes about his trade request.',
  rowVersion: 3,
  version: { typeId: STORM, versionNumber: 1 },
};

/** A type of a status group, named `name`. */
const listed = (id: string, name: string): ListedType => ({
  id,
  name,
  origin: 'scoping',
  calendarDerivation: null,
  createdAt: AT,
  statusSince: AT,
});

describe('what a row of the events to review shows', () => {
  it('[TAX-25] [CL-IHM-04] writes an event dated by its day with the version of its own sheet', () => {
    expect(shownEvent(TO_REVIEW, PARIS, NAMES)).toStrictEqual({
      eventId: 7,
      mark: 'to_requalify',
      typeId: STORM,
      typeName: 'Media storm',
      listHref: '/types/media-storm/review-events',
      playerName: 'Ilario Venkman',
      href: '/events/7',
      version: 3,
      referenceDate: 'Wed 20 Nov 2024',
      sheetVersion: '1',
      description: 'Every outlet writes about his trade request.',
    });
  });

  it('[TAX-23] [CL-TAX-08] [CL-IHM-04] writes an instant in the zone of the display and names the type of another sheet', () => {
    const event = {
      ...TO_REVIEW,
      referenceDateOn: null,
      referenceAt: AT,
      version: { typeId: FEUD, versionNumber: 2 },
    };

    expect(shownEvent(event, PARIS, NAMES)).toMatchObject({
      referenceDate: 'Wed 18 Nov 2026, 01:30',
      sheetVersion: '2, sheet of Locker room feud',
    });
  });

  it('[CL-IHM-18] writes the event as it now stands, a settled one without its mark', () => {
    const row: EventFacts = {
      rowVersion: 4,
      typeLinkMark: null,
      referenceDateOn: '2024-11-20',
      referenceAt: new Date(AT),
      description: 'Every outlet writes about his trade request.',
      eventTypeId: STORM,
      sheetEventTypeId: STORM,
      sheetVersionNumber: 2,
    };

    expect(currentEvent(row, PARIS, NAMES)).toStrictEqual({
      version: 4,
      mark: null,
      typeId: STORM,
      typeName: 'Media storm',
      listHref: '/types/media-storm/review-events',
      referenceDate: 'Wed 18 Nov 2026, 01:30',
      sheetVersion: '2',
      description: 'Every outlet writes about his trade request.',
    });
    expect(
      currentEvent(
        {
          ...row,
          typeLinkMark: 'to_requalify',
          referenceAt: null,
          eventTypeId: FEUD,
          sheetEventTypeId: STORM,
        },
        PARIS,
        NAMES,
      ),
    ).toMatchObject({
      mark: 'to_requalify',
      typeId: FEUD,
      typeName: 'Locker room feud',
      listHref: '/types/locker-room-feud/review-events',
      referenceDate: 'Wed 20 Nov 2024',
      sheetVersion: '2, sheet of Media storm',
    });
  });

  it('refuses an event without a date as a bug, and a sheet of a type it does not know', () => {
    expect(() => shownEvent({ ...TO_REVIEW, referenceDateOn: null }, PARIS, NAMES)).toThrow(
      'An event to review has neither a reference date nor an instant.',
    );
    expect(() =>
      shownEvent({ ...TO_REVIEW, version: { typeId: 'gone', versionNumber: 1 } }, PARIS, NAMES),
    ).toThrow('The type gone of an event is not among the types.');
  });

  it('[CL-TAX-08] names every type of every status group', () => {
    const groups: readonly StatusGroup[] = [
      { status: 'validated', count: 1, types: [listed(STORM, 'Media storm')] },
      { status: 'withdrawn', count: 1, types: [listed(FEUD, 'Locker room feud')] },
    ];

    expect([...namesOf(groups)]).toStrictEqual([...NAMES]);
  });
});
