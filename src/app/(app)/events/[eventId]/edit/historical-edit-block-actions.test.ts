import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ZodError } from 'zod';

import {
  createTestDatabase,
  eventCorrections,
  events,
  eventSources,
  parameterOverrides,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarCase,
  insertDetectedEvent,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertLeagueSeason,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { EditState } from './historical-edit-fields';
import type { Database } from '@/lib/db';
import type { EventRow } from '@/lib/testing';

const { getDb, requireSession, logger } = vi.hoisted(() => ({
  getDb: vi.fn(),
  requireSession: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));
vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession,
}));
vi.mock(import('@/lib/log'), () => ({ logger }));

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const LATER = toEpochMs(AT + 3_600_000);
const PLAN = { computedAt: AT, entries: [{ task: 'purge', dueAt: LATER }], probes: [] } as const;
const STORED_LINK = 'https://news.example.com/2024/11/20/storm';
const SECOND_LINK = 'https://daily.example.org/2024/11/20/storm';
// The offset of India, +05:30, which no zone of the database has all year.
const INDIA_OFFSET = 330;
const SESSION = {
  ok: true,
  value: { id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' },
} as const;
const FIELDS_REFUSED = 'Correct the fields marked below, then save again.';
const NO_LONGER_EXISTS = 'This item no longer exists';

/** The action module and the wake plan, over a fresh fake of the runtime cache. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_event_edit');
  return {
    actions: await import('./historical-edit-block-actions'),
    wakePlan: await import('@/lib/wake-plan'),
  };
}

/** The form data of `fields`, in their order. */
function formOf(fields: Readonly<Record<string, string>>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    formData.append(name, value);
  }
  return formData;
}

/** The form as it opens on the default historical event and its one source, with `changes`. */
function historicalForm(event: EventRow, changes: Readonly<Record<string, string>> = {}) {
  return formOf({
    eventType: event.eventTypeId,
    publicDate: '2024-11-20',
    publicTime: '',
    publicZone: '',
    description: event.description,
    'sources.0.url': STORED_LINK,
    'sources.0.outlet': 'News',
    'sources.0.title': 'Storm',
    'sources.0.date': '2024-11-20',
    'sources.0.time': '',
    'sources.0.zone': '',
    injuryReturn: 'unknown',
    gameStakes: 'unknown',
    researchConfidence: 'high',
    unverifiedNote: '',
    ...changes,
  });
}

/** Appends the source row `key` of `source` to `formData`, as a row the owner added. */
function appendSource(
  formData: FormData,
  key: number,
  source: Readonly<{ url: string; outlet: string; title: string; date: string }>,
): void {
  const parts = Object.entries({ ...source, time: '', zone: '' });
  for (const [part, value] of parts) {
    formData.append(`sources.${String(key)}.${part}`, value);
  }
}

/** The calendar-derived birthday of the player `playerId`. */
async function calendarEvent(db: Database, playerId: string): Promise<EventRow> {
  const season = await insertLeagueSeason(db, '2026-27');
  const [derivedGameId = 0] = season.values();
  const written = await insertCalendarCase(db, { playerId, derivedGameId, createdAt: AT });
  return written.event;
}

/** The state that the form holds before its first save of `event`. */
function opened(event: EventRow): EditState {
  return { status: 'idle', version: event.rowVersion };
}

/** The redirect that a Server Action throws to `path`. */
function redirectTo(path: string) {
  return { digest: `NEXT_REDIRECT;replace;${path};307;` };
}

describe('correctEventAction', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let loaded: Awaited<ReturnType<typeof load>>;
  let playerId: string;
  let historical: EventRow;

  /** The event as the database holds it now. */
  async function stored(eventId: number) {
    const [row] = await db.select().from(events).where(eq(events.id, eventId));
    return row;
  }

  /** Saves `formData` on `event`, with the state `previous`. */
  async function save(event: Pick<EventRow, 'id'>, previous: EditState, formData: FormData) {
    return loaded.actions.correctEventAction(event.id, previous, formData);
  }

  /**
   * The historical event, its reference instant 2024-11-20 15:00 UTC written at +05:30,
   * which the form shows in the owner's zone: at 16:00 in Paris, at 10:00 in New York.
   */
  async function writtenAtIndiaOffset(): Promise<EventRow> {
    await db
      .update(events)
      .set({
        referenceAt: new Date(Date.UTC(2024, 10, 20, 15)),
        referenceOffsetMinutes: INDIA_OFFSET,
        referenceDatePrecision: 'exact',
      })
      .where(eq(events.id, historical.id));
    const row = await stored(historical.id);
    if (row === undefined) {
      throw new Error('The historical event is gone.');
    }
    return row;
  }

  beforeEach(async () => {
    vi.stubGlobal(PROCESS_FAKE, undefined);
    onTestFinished(installFakeClock(fixedClock(AT)));
    loaded = await load();
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
    getDb.mockResolvedValue({ ok: true, db });
    requireSession.mockResolvedValue(SESSION);
    await loaded.wakePlan.writePlan(PLAN);
    await insertEventType(db);
    ({ id: playerId } = await insertPlayer(db));
    const imported = await insertImport(db, { request: await insertRequest(db, { playerId }) });
    historical = await insertHistoricalEvent(db, { playerId, originImportId: imported.id });
    await db.insert(eventSources).values({
      playerEventId: historical.id,
      position: 1,
      url: STORED_LINK,
      cleanedUrl: STORED_LINK,
      outlet: 'News',
      title: 'Storm',
      publicationDateOn: '2024-11-20',
      addedAt: new Date(AT),
    });
  }, DATABASE_TEST_TIMEOUT_MS);

  describe('before the save', () => {
    it.each([
      ['log-in', { kind: 'log-in', redirect: '/log-in?next=%2Fevents', ended: null }],
      ['choose-password', { kind: 'choose-password', redirect: '/choose-password' }],
    ] as const)(
      '[TRV-58] [TRV-57] sends a device without an open session to %s, and saves nothing',
      async (_kind, refusal) => {
        requireSession.mockResolvedValue({ ok: false, error: refusal });

        await expect(
          save(historical, opened(historical), historicalForm(historical, { description: 'X' })),
        ).rejects.toMatchObject(redirectTo(refusal.redirect));
        expect(requireSession).toHaveBeenCalledWith(`/events/${String(historical.id)}/edit`);
        expect(getDb).not.toHaveBeenCalled();
        await expect(stored(historical.id)).resolves.toStrictEqual(historical);
      },
    );

    it('fails, for the error screen to show, on a server that cannot check sessions', async () => {
      requireSession.mockResolvedValue({ ok: false, error: { kind: 'initial-password-missing' } });

      await expect(
        save(historical, opened(historical), historicalForm(historical)),
      ).rejects.toThrow('The server cannot check sessions: initial-password-missing.');
    });

    it('[CL-IHM-19] answers that an event of no valid identifier no longer exists', async () => {
      await expect(
        save({ id: 0 }, opened(historical), historicalForm(historical)),
      ).resolves.toStrictEqual({
        status: 'failed',
        message: NO_LONGER_EXISTS,
        fieldErrors: {},
        version: historical.rowVersion,
      });
      expect(getDb).not.toHaveBeenCalled();
    });

    it('[IMP-32] says that the correction cannot be saved now on a server without a database, and logs why', async () => {
      getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

      await expect(
        save(historical, opened(historical), historicalForm(historical)),
      ).resolves.toStrictEqual({
        status: 'failed',
        message: 'The app cannot save this correction right now: try again in a few minutes.',
        fieldErrors: {},
        version: historical.rowVersion,
      });
      expect(logger.error).toHaveBeenCalledWith('An event correction could not be saved.', {
        cause: 'database-not-configured',
      });
    });
  });

  describe('of a historical event', () => {
    it('[IMP-32] [CL-IMP-31] saves a time of 00:00 in the owner’s zone, then opens the event page', async () => {
      await expect(
        save(
          historical,
          opened(historical),
          historicalForm(historical, { publicDate: '2024-11-21', publicTime: '00:00' }),
        ),
      ).rejects.toMatchObject(redirectTo(`/events/${String(historical.id)}`));

      await expect(stored(historical.id)).resolves.toMatchObject({
        referenceDateOn: '2024-11-21',
        referenceAt: new Date(Date.UTC(2024, 10, 20, 23)),
        referenceOffsetMinutes: 60,
        referenceDatePrecision: 'exact',
      });
    });

    it('[CL-IMP-31] saves a time in the zone the owner names', async () => {
      await expect(
        save(
          historical,
          opened(historical),
          historicalForm(historical, { publicTime: ' 21:00 ', publicZone: ' America/New_York ' }),
        ),
      ).rejects.toMatchObject(redirectTo(`/events/${String(historical.id)}`));

      await expect(stored(historical.id)).resolves.toMatchObject({
        referenceDateOn: '2024-11-20',
        referenceAt: new Date(Date.UTC(2024, 10, 21, 2)),
        referenceOffsetMinutes: -300,
      });
    });

    it('[CL-IMP-31] [CL-IHM-04] reads a time typed without a zone in the owner’s own zone', async () => {
      await db
        .insert(parameterOverrides)
        .values({ parameterKey: 'display.timeZone', value: 'America/New_York' });

      await expect(
        save(historical, opened(historical), historicalForm(historical, { publicTime: '14:30' })),
      ).rejects.toMatchObject(redirectTo(`/events/${String(historical.id)}`));

      await expect(stored(historical.id)).resolves.toMatchObject({
        referenceDateOn: '2024-11-20',
        referenceAt: new Date(Date.UTC(2024, 10, 20, 19, 30)),
        referenceOffsetMinutes: -300,
      });
    });

    it('[IMP-32] [CL-IMP-31] [CL-IHM-04] changes nothing when a date written at +05:30 is saved as the form shows it in the owner’s zone', async () => {
      await db
        .insert(parameterOverrides)
        .values({ parameterKey: 'display.timeZone', value: 'America/New_York' });
      const written = await writtenAtIndiaOffset();

      await expect(
        save(written, opened(written), historicalForm(written, { publicTime: '10:00' })),
      ).rejects.toMatchObject(redirectTo(`/events/${String(written.id)}`));

      await expect(stored(written.id)).resolves.toStrictEqual(written);
      await expect(db.select().from(eventCorrections)).resolves.toStrictEqual([]);
    });

    it('[CL-IMP-31] saves a date written at +05:30 whose zone alone the owner changes', async () => {
      const written = await writtenAtIndiaOffset();

      await expect(
        save(
          written,
          opened(written),
          historicalForm(written, { publicTime: '16:00', publicZone: 'UTC' }),
        ),
      ).rejects.toMatchObject(redirectTo(`/events/${String(written.id)}`));

      await expect(stored(written.id)).resolves.toMatchObject({
        referenceAt: new Date(Date.UTC(2024, 10, 20, 16)),
        referenceOffsetMinutes: 0,
      });
    });

    it('[IMP-32] [CL-IMP-17] saves every corrected field, a new source among them', async () => {
      const added = 'https://daily.example.org/storm';
      const formData = historicalForm(historical, {
        description: 'A media storm after a heated interview.',
        injuryReturn: 'no',
        gameStakes: 'high',
        researchConfidence: 'low',
        unverifiedNote: 'The outlet could not be reached.',
      });
      appendSource(formData, 9, { url: added, outlet: ' ', title: '', date: '2024-11-20' });

      await expect(save(historical, opened(historical), formData)).rejects.toMatchObject(
        redirectTo(`/events/${String(historical.id)}`),
      );

      await expect(stored(historical.id)).resolves.toMatchObject({
        description: 'A media storm after a heated interview.',
        injuryReturn: 'no',
        gameStakes: 'high',
        researchConfidence: 'low',
        unverifiedNote: 'The outlet could not be reached.',
      });
      const sources = await db
        .select({ url: eventSources.url, outlet: eventSources.outlet, title: eventSources.title })
        .from(eventSources)
        .where(eq(eventSources.playerEventId, historical.id))
        .orderBy(eventSources.position);
      expect(sources).toStrictEqual([
        { url: STORED_LINK, outlet: 'News', title: 'Storm' },
        { url: added, outlet: null, title: null },
      ]);
    });

    it('[IMP-32] changes nothing when the form is saved as it opened', async () => {
      await expect(
        save(historical, opened(historical), historicalForm(historical)),
      ).rejects.toMatchObject(redirectTo(`/events/${String(historical.id)}`));

      await expect(stored(historical.id)).resolves.toStrictEqual(historical);
      await expect(db.select().from(eventCorrections)).resolves.toStrictEqual([]);
    });

    it('[IMP-32] [CL-IMP-37] shows a change that the import’s checks refuse beside its field, and saves nothing', async () => {
      await expect(
        save(historical, opened(historical), historicalForm(historical, { description: ' ' })),
      ).resolves.toStrictEqual({
        status: 'failed',
        message: FIELDS_REFUSED,
        fieldErrors: {
          description: [
            'This change is refused: the description is missing. Correct the description, then save again.',
          ],
        },
        version: historical.rowVersion,
      });
      await expect(stored(historical.id)).resolves.toStrictEqual(historical);
    });

    it('[IMP-14] [IMP-32] shows a source dated too early beside the publication date of its own row', async () => {
      const formData = historicalForm(historical);
      for (const part of ['url', 'outlet', 'title', 'date', 'time', 'zone']) {
        formData.delete(`sources.0.${part}`);
      }
      appendSource(formData, 5, {
        url: STORED_LINK,
        outlet: 'News',
        title: 'Storm',
        date: '2024-11-01',
      });

      const state = await save(historical, opened(historical), formData);

      expect(state).toMatchObject({ status: 'failed', message: FIELDS_REFUSED });
      expect(state.status === 'failed' && Object.keys(state.fieldErrors)).toStrictEqual([
        'sources.5.date',
      ]);
    });

    it('[IMP-14] [IMP-32] shows a source added without its publication date beside that date', async () => {
      const formData = historicalForm(historical);
      appendSource(formData, 9, { url: SECOND_LINK, outlet: 'Daily', title: 'Storm', date: '' });

      await expect(save(historical, opened(historical), formData)).resolves.toStrictEqual({
        status: 'failed',
        message: FIELDS_REFUSED,
        fieldErrors: {
          'sources.9.date': [
            'This change is refused: the publication date is malformed or does not exist. Correct or remove source 2, then save again.',
          ],
        },
        version: historical.rowVersion,
      });
      await expect(stored(historical.id)).resolves.toStrictEqual(historical);
    });

    it.each([
      ['injuryReturn', 'maybe'],
      ['gameStakes', 'decisive'],
      ['researchConfidence', 'certain'],
    ])('[IMP-32] refuses a forged %s of %s before it reads the event', async (field, value) => {
      await expect(
        save(historical, opened(historical), historicalForm(historical, { [field]: value })),
      ).rejects.toBeInstanceOf(ZodError);
      await expect(stored(historical.id)).resolves.toStrictEqual(historical);
    });

    it('[IMP-32] [DSN-21] shows a field that events refuses beside it', async () => {
      await expect(
        save(
          historical,
          opened(historical),
          historicalForm(historical, { unverifiedNote: 'He said "no comment".' }),
        ),
      ).resolves.toStrictEqual({
        status: 'failed',
        message: FIELDS_REFUSED,
        fieldErrors: {
          unverifiedNote: [
            'This text contains a quotation mark ("): summarize what was said instead, then save again.',
          ],
        },
        version: historical.rowVersion,
      });
    });

    it('[CL-IHM-18] answers the current version of an event changed elsewhere, then saves with it', async () => {
      const stale = { status: 'idle', version: historical.rowVersion + 1 } as const;
      const formData = historicalForm(historical, { description: 'Mine.' });

      const state = await save(historical, stale, formData);

      expect(state).toStrictEqual({
        status: 'changed_elsewhere',
        message:
          'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.',
        current: [
          ['Type', 'Media storm'],
          ['Public date', 'Wednesday 20 November 2024'],
          ['Description', historical.description],
          ['Source 1', `${STORED_LINK} — News — Storm — Wednesday 20 November 2024`],
          ['Return from injury', 'Unknown'],
          ['Game stakes', 'Unknown'],
          ['Research confidence', 'High'],
          ['Unverified note', 'None'],
        ],
        version: historical.rowVersion,
      });
      await expect(stored(historical.id)).resolves.toStrictEqual(historical);

      await expect(save(historical, state, formData)).rejects.toMatchObject(
        redirectTo(`/events/${String(historical.id)}`),
      );
      await expect(stored(historical.id)).resolves.toMatchObject({ description: 'Mine.' });
    });

    it('[CL-IHM-19] answers that an event removed meanwhile no longer exists', async () => {
      await expect(
        save({ id: historical.id + 1 }, opened(historical), historicalForm(historical)),
      ).resolves.toStrictEqual({
        status: 'failed',
        message: NO_LONGER_EXISTS,
        fieldErrors: {},
        version: historical.rowVersion,
      });
    });
  });

  describe('of another origin', () => {
    it('[CL-IHM-21] [DSN-07] saves the context indications of a calendar-derived event', async () => {
      const calendar = await calendarEvent(db, playerId);

      await expect(
        save(calendar, opened(calendar), formOf({ injuryReturn: 'yes', gameStakes: 'normal' })),
      ).rejects.toMatchObject(redirectTo(`/events/${String(calendar.id)}`));
      await expect(stored(calendar.id)).resolves.toMatchObject({
        injuryReturn: 'yes',
        gameStakes: 'normal',
      });
    });

    it('[CL-IHM-21] refuses any other field of a calendar-derived event', async () => {
      const calendar = await calendarEvent(db, playerId);

      await expect(
        save(calendar, opened(calendar), historicalForm(historical)),
      ).resolves.toStrictEqual({
        status: 'failed',
        message:
          'Only the context of this event can be corrected: change its return from injury or its game stakes.',
        fieldErrors: {},
        version: calendar.rowVersion,
      });
    });

    it('[CL-IHM-21] refuses to correct a detected event here', async () => {
      const detected = await insertDetectedEvent(db, { playerId });

      await expect(
        save(detected, opened(detected), formOf({ injuryReturn: 'yes', gameStakes: 'normal' })),
      ).resolves.toStrictEqual({
        status: 'failed',
        message: 'This event was detected in the press: correct it with the detected events.',
        fieldErrors: {},
        version: detected.rowVersion,
      });
    });
  });
});
