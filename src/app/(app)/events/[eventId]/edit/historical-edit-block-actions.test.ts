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
import { getParam } from '@/lib/params';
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

const { getDb, requireSession, requestRun, logger } = vi.hoisted(() => ({
  getDb: vi.fn(),
  requireSession: vi.fn(),
  requestRun: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));
vi.mock(import('@/lib/auth'), async (importOriginal) => ({
  ...(await importOriginal()),
  requireSession,
}));
vi.mock(import('@/lib/log'), () => ({ logger }));
// The run that a saved correction requests, which its own test proves (CL-SEN-16).
vi.mock(import('@/lib/scheduler'), async (importOriginal) => ({
  ...(await importOriginal()),
  requestRun,
}));

const PROCESS_FAKE = Symbol.for('egoscope.runtime-cache.process-fake');
const AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const LATER = toEpochMs(AT + 3_600_000);
const PLAN = { computedAt: AT, entries: [{ task: 'purge', dueAt: LATER }], probes: [] } as const;
const STORED_LINK = 'https://news.example.com/2024/11/20/storm';
const SECOND_LINK = 'https://daily.example.org/2024/11/20/storm';
// Four instants that no form field holds at the owner's offset in New York, each with its
// day and its offset as written: at +05:30, in the repeated hour of a fall-back, with
// seconds, and with seconds at +05:30, 01:30:15 on 22 November.
const AT_INDIA_OFFSET = { on: '2024-11-22', at: Date.UTC(2024, 10, 21, 20), offset: 330 };
const FALL_BACK_SECOND = { on: '2024-11-03', at: Date.UTC(2024, 10, 3, 6, 30), offset: -300 };
const WITH_SECONDS = { on: '2024-11-20', at: Date.UTC(2024, 10, 20, 14, 5, 30), offset: 0 };
const INDIA_SECONDS = { on: '2024-11-22', at: Date.UTC(2024, 10, 21, 20, 0, 15), offset: 330 };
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
    queries: await import('./historical-edit-queries'),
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

/** The time and zone of a source's publication, none unless given. */
type SourceTime = Readonly<{ time?: string; zone?: string }>;

/** Appends the source row `key` of `source` to `formData`, as a row the owner added. */
function appendSource(
  formData: FormData,
  key: number,
  source: Readonly<Record<'url' | 'outlet' | 'title' | 'date', string>> & SourceTime,
): void {
  const { time = '', zone = '', ...rest } = source;
  const parts = Object.entries({ ...rest, time, zone });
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

  /** An event whose form shows in `zone`, by default the zone in force. */
  type ShownIn = Pick<EventRow, 'id'> & Readonly<{ zone?: string | undefined }>;

  /** Saves `formData` on `event`, with the state `previous`, from a form shown in its zone, by default the one in force. */
  async function save(event: ShownIn, previous: EditState, formData: FormData) {
    const zone = event.zone ?? (await getParam(db, 'display.timeZone'));
    return loaded.actions.correctEventAction({ eventId: event.id, zone }, previous, formData);
  }

  /** Saves `formData` on the historical event as it opened in `zone`, which then opens its page. */
  async function savesAndOpens(formData: FormData, zone?: string): Promise<void> {
    await expect(
      save({ id: historical.id, zone }, opened(historical), formData),
    ).rejects.toMatchObject(redirectTo(`/events/${String(historical.id)}`));
  }

  /** The form exactly as it opens on the historical event `eventId`, as a whole. */
  async function shownForm(eventId: number): Promise<FormData> {
    const read = await loaded.queries.readEventEdit(eventId);
    if (read?.edit.origin !== 'historical') {
      throw new Error('The form shows no historical event.');
    }
    const { publicDate, sources, context, ...edit } = read.edit;
    const formData = formOf({
      eventType: edit.typeId,
      publicDate: publicDate.on,
      publicTime: publicDate.time,
      publicZone: publicDate.zone,
      description: edit.description,
      ...context,
      researchConfidence: edit.researchConfidence,
      unverifiedNote: edit.unverifiedNote,
    });
    for (const [key, { published, ...source }] of sources.entries()) {
      const { on: date, time, zone } = published;
      appendSource(formData, key, { ...source, date, time, zone });
    }
    return formData;
  }

  /** The sources of event `eventId` as the database holds them now, in their order. */
  async function sourcesOf(eventId: number) {
    return db
      .select()
      .from(eventSources)
      .where(eq(eventSources.playerEventId, eventId))
      .orderBy(eventSources.position);
  }

  /**
   * The historical event of an owner in New York, its public date and its one source's
   * publication both written at `written`, and the rows that hold them.
   */
  async function writtenAt({ on, at, offset }: typeof AT_INDIA_OFFSET) {
    await db
      .insert(parameterOverrides)
      .values({ parameterKey: 'display.timeZone', value: 'America/New_York' });
    const instant = new Date(at);
    await db
      .update(events)
      .set({
        referenceDateOn: on,
        referenceAt: instant,
        referenceOffsetMinutes: offset,
        referenceDatePrecision: 'exact',
      })
      .where(eq(events.id, historical.id));
    await db
      .update(eventSources)
      .set({ publicationDateOn: on, publicationAt: instant, publicationOffsetMinutes: offset })
      .where(eq(eventSources.playerEventId, historical.id));
    return { event: await stored(historical.id), sources: await sourcesOf(historical.id) };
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
      await savesAndOpens(
        historicalForm(historical, { publicDate: '2024-11-21', publicTime: '00:00' }),
      );

      await expect(stored(historical.id)).resolves.toMatchObject({
        referenceDateOn: '2024-11-21',
        referenceAt: new Date(Date.UTC(2024, 10, 20, 23)),
        referenceOffsetMinutes: 60,
        referenceDatePrecision: 'exact',
      });
    });

    it('[CL-IMP-31] saves a time in the zone the owner names', async () => {
      await savesAndOpens(
        historicalForm(historical, { publicTime: ' 21:00 ', publicZone: ' America/New_York ' }),
      );

      await expect(stored(historical.id)).resolves.toMatchObject({
        referenceDateOn: '2024-11-20',
        referenceAt: new Date(Date.UTC(2024, 10, 21, 2)),
        referenceOffsetMinutes: -300,
      });
    });

    it('[CL-IMP-31] [CL-IHM-04] [CL-IHM-05] reads a time typed without a zone in the owner’s zone that the form was shown in', async () => {
      await savesAndOpens(historicalForm(historical, { publicTime: '14:30' }), 'America/New_York');

      await expect(stored(historical.id)).resolves.toMatchObject({
        referenceDateOn: '2024-11-20',
        referenceAt: new Date(Date.UTC(2024, 10, 20, 19, 30)),
        referenceOffsetMinutes: -300,
      });
    });

    it.each([
      ['at +05:30', AT_INDIA_OFFSET],
      ['in the repeated hour of a fall-back', FALL_BACK_SECOND],
      ['with seconds', WITH_SECONDS],
      ['with seconds at +05:30', INDIA_SECONDS],
    ])(
      '[IMP-32] [CL-IMP-31] [CL-IHM-04] changes nothing when a public date and a source written %s are saved as the form shows them',
      async (_case, written) => {
        const before = await writtenAt(written);
        const formData = await shownForm(historical.id);

        await savesAndOpens(formData);

        await expect(stored(historical.id)).resolves.toStrictEqual(before.event);
        await expect(sourcesOf(historical.id)).resolves.toStrictEqual(before.sources);
        await expect(db.select().from(eventCorrections)).resolves.toStrictEqual([]);
      },
    );

    it.each([
      ['at +05:30', AT_INDIA_OFFSET, AT_INDIA_OFFSET.at],
      ['in the repeated hour of a fall-back', FALL_BACK_SECOND, FALL_BACK_SECOND.at],
      ['with seconds at +05:30, but for its seconds', INDIA_SECONDS, AT_INDIA_OFFSET.at],
    ])(
      '[IMP-32] [CL-IMP-31] keeps a source written %s as it is when the owner adds another',
      async (_case, written, keptAt) => {
        const before = await writtenAt(written);
        const formData = await shownForm(historical.id);
        appendSource(formData, 7, { url: SECOND_LINK, outlet: '', title: '', date: written.on });

        await savesAndOpens(formData);

        const [kept, added] = await sourcesOf(historical.id);
        // The day and the offset as written, which the stored row holds before the save.
        expect(kept).toStrictEqual({ ...before.sources[0], publicationAt: new Date(keptAt) });
        expect(added).toMatchObject({ url: SECOND_LINK, publicationDateOn: written.on });
      },
    );

    it('[IMP-32] saves a public date whose day alone the owner changes', async () => {
      await savesAndOpens(historicalForm(historical, { publicDate: '2024-11-21' }));

      await expect(stored(historical.id)).resolves.toMatchObject({
        referenceDateOn: '2024-11-21',
        referenceAt: null,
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

      await savesAndOpens(formData);

      await expect(stored(historical.id)).resolves.toMatchObject({
        description: 'A media storm after a heated interview.',
        injuryReturn: 'no',
        gameStakes: 'high',
        researchConfidence: 'low',
        unverifiedNote: 'The outlet could not be reached.',
      });
      const sources = await sourcesOf(historical.id);
      expect(sources.map(({ url, outlet, title }) => ({ url, outlet, title }))).toStrictEqual([
        { url: STORED_LINK, outlet: 'News', title: 'Storm' },
        { url: added, outlet: null, title: null },
      ]);
    });

    it('[IMP-32] changes nothing when the form is saved as it opened', async () => {
      await savesAndOpens(historicalForm(historical));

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
