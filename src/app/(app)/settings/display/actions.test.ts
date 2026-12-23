import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  journalEntries,
  parameterChanges,
  parameterOverrides,
  serveTestDatabase,
} from '@/lib/db';
import { getParam, setParam } from '@/lib/params';
import { changedElsewhere, err } from '@/lib/result';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import type { SaveState } from './form-fields';
import type { Database } from '@/lib/db';
import type { SaveRefusal, setParam as SetParam } from '@/lib/params';

// The session check and the refresh of the screen, the same functions in every copy of the
// modules that a test loads afresh, and the real save of a parameter in the latest copy.
const harness = vi.hoisted(() => ({
  requireSession: vi.fn(),
  refresh: vi.fn(),
  realSave: { run: undefined as typeof SetParam | undefined },
}));

/** What `redirect()` throws in these tests: the address it sends the device to. */
class Redirected extends Error {
  readonly to: string;

  constructor(to: string) {
    super(`Redirected to ${to}`);
    this.to = to;
  }
}

vi.mock(import('@/lib/auth'), () => ({ requireSession: harness.requireSession }));
// The save of a parameter runs as it is, unless a test makes it refuse after its writes.
// @ts-expect-error -- a mock of the generic save of a parameter loses its type parameter.
vi.mock(import('@/lib/params'), async (importOriginal) => {
  const actual = await importOriginal();
  harness.realSave.run = actual.setParam;
  return { ...actual, setParam: vi.fn(actual.setParam) };
});
vi.mock(import('next/cache'), async (importOriginal) => ({
  ...(await importOriginal()),
  refresh: harness.refresh,
}));
vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));

const PLAN_KEY = 'wake:plan';
const A_DAY_IN_SECONDS = 86_400;
const NOTHING_SENT: SaveState = {};
const NOT_SAVED = 'The app cannot save this setting right now: try again in a few minutes.';
const ADDRESS_BOUNDS =
  'Research tool address accepts empty, or an https address of at most 2,000 characters.';
// The largest version that the integer column holds, and the first beyond it.
const LARGEST_VERSION = '2147483647';
const BEYOND_LARGEST_VERSION = '2147483648';
// "https://" and enough letters for an address of exactly 2,000 characters.
const HTTPS = 'https://';
const ADDRESS_LIMIT = 2000;
const LONGEST_ADDRESS = `${HTTPS}${'a'.repeat(ADDRESS_LIMIT - HTTPS.length)}`;

/** A form of the display settings with these fields. */
function form(fields: Readonly<Record<string, string | Blob>>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    formData.set(name, value);
  }
  return formData;
}

/** The actions, loaded afresh with the process's fake runtime cache, which holds the wake plan. */
async function load() {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache');
  const actions = await import('./actions');
  const params = await import('@/lib/params');
  const { processFakeRuntimeCache } = await import('@/lib/runtime-cache');
  const cache = processFakeRuntimeCache();
  await cache.set(PLAN_KEY, { planned: true }, A_DAY_IN_SECONDS);
  const isPlanKept = async () => {
    const read = await cache.get(PLAN_KEY);
    return read.ok && read.value !== null;
  };
  return { ...actions, isPlanKept, watchedSave: vi.mocked(params.setParam) };
}

/** The session check finds the owner's session. */
function openSession(): void {
  harness.requireSession.mockResolvedValue({
    ok: true,
    value: {
      id: 4,
      device: 'Phone',
      openedAt: toEpochMs(Date.UTC(2026, 10, 23, 9)),
      passwordStatus: 'chosen',
    },
  });
}

/** Saves `value` as the value of `key` from elsewhere, as another device would, over version 0. */
async function savedElsewhere(
  db: Database,
  key: 'display.timeZone' | 'display.researchToolUrl',
  value: string,
): Promise<void> {
  const saved = await db.transaction(async (tx) =>
    setParam(tx, { key, value, expectedVersion: 0 }),
  );
  expect(saved.ok).toBe(true);
}

/**
 * Saves New York time through a save of the parameter that writes it, then answers
 * `refusal`, and gives the state of the form once it is checked that nothing was stored.
 */
async function refusedAfterItsWrites(db: Database, refusal: SaveRefusal<'display.timeZone'>) {
  const { saveTimeZone, watchedSave } = await load();
  watchedSave.mockImplementationOnce(async (tx, change) => {
    await harness.realSave.run?.(tx, change);
    return err(refusal);
  });

  const state = await saveTimeZone(NOTHING_SENT, form({ zone: 'America/New_York', version: '0' }));

  expect(watchedSave).toHaveBeenCalledOnce();
  await expect(
    Promise.all([
      db.select().from(parameterOverrides),
      db.select().from(parameterChanges),
      db.select().from(journalEntries),
      getParam(db, 'display.timeZone'),
    ]),
  ).resolves.toStrictEqual([[], [], [], 'Europe/Paris']);
  expect(harness.refresh).not.toHaveBeenCalled();
  return state;
}

describe('the actions of the display settings', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(serveTestDatabase(database));
    db = database.db;
    openSession();
  }, DATABASE_TEST_TIMEOUT_MS);

  describe('saveTimeZone', () => {
    it('[IHM-14] [TRV-27] saves the confirmed zone in the spelling of the database, drops the wake plan and reads the screen again', async () => {
      const { saveTimeZone, isPlanKept } = await load();

      const state = await saveTimeZone(
        NOTHING_SENT,
        form({ zone: 'america/new_york', version: '0' }),
      );

      expect(state).toStrictEqual({ saved: true });
      expect(await getParam(db, 'display.timeZone')).toBe('America/New_York');
      expect(await isPlanKept()).toBe(false);
      expect(harness.refresh).toHaveBeenCalledOnce();
    });

    it('[CL-IHM-18] refuses a save sent with an outdated version, with the zone as it now stands, and saves nothing', async () => {
      const { saveTimeZone } = await load();
      await savedElsewhere(db, 'display.timeZone', 'America/New_York');

      const state = await saveTimeZone(NOTHING_SENT, form({ zone: 'Asia/Tokyo', version: '0' }));

      expect(state).toStrictEqual({
        current: { value: 'America/New_York', version: 1, written: 'New York time' },
      });
      expect(await getParam(db, 'display.timeZone')).toBe('America/New_York');
      expect(harness.refresh).not.toHaveBeenCalled();
    });

    it('[CL-IHM-18] saves with the version of the setting as it then stood', async () => {
      const { saveTimeZone } = await load();
      await savedElsewhere(db, 'display.timeZone', 'America/New_York');

      const state = await saveTimeZone(NOTHING_SENT, form({ zone: 'Asia/Tokyo', version: '1' }));

      expect(state).toStrictEqual({ saved: true });
      expect(await getParam(db, 'display.timeZone')).toBe('Asia/Tokyo');
    });

    it('[IHM-14] refuses a name that is not a zone in its field, and reads nothing', async () => {
      const { saveTimeZone, isPlanKept } = await load();
      const opened = vi.spyOn(db, 'transaction');

      const state = await saveTimeZone(
        NOTHING_SENT,
        form({ zone: 'Europe/Atlantis', version: '0' }),
      );

      expect(state).toStrictEqual({ errors: { zone: 'Choose a time zone from the list.' } });
      expect(opened).not.toHaveBeenCalled();
      expect(await isPlanKept()).toBe(true);
    });

    it.each([
      ['no zone', { version: '0' }],
      ['a zone that is a file', { zone: new Blob(['Europe/Paris']), version: '0' }],
      ['no version', { zone: 'Asia/Tokyo' }],
      ['a negative version', { zone: 'Asia/Tokyo', version: '-1' }],
      ['a version with a leading zero', { zone: 'Asia/Tokyo', version: '01' }],
      ['a version that is not whole', { zone: 'Asia/Tokyo', version: '1.5' }],
      ['a version beyond the column', { zone: 'Asia/Tokyo', version: BEYOND_LARGEST_VERSION }],
    ])(
      'refuses a form with %s, which no screen sends, before reading anything',
      async (_, fields) => {
        const { saveTimeZone } = await load();
        const opened = vi.spyOn(db, 'transaction');

        const state = await saveTimeZone(NOTHING_SENT, form(fields));

        expect(state).toStrictEqual({ message: NOT_SAVED });
        expect(opened).not.toHaveBeenCalled();
      },
    );

    it('[CL-IHM-18] takes the largest version that the column holds as a version, outdated here', async () => {
      const { saveTimeZone } = await load();

      const state = await saveTimeZone(
        NOTHING_SENT,
        form({ zone: 'Asia/Tokyo', version: LARGEST_VERSION }),
      );

      expect(state).toStrictEqual({
        current: { value: 'Europe/Paris', version: 0, written: 'Paris time' },
      });
    });
  });

  describe('a save refused after its writes', () => {
    it('[CL-TRV-16] [TRV-14] stores nothing of a save that the parameters refuse as out of bounds after writing it', async () => {
      const explanation = 'Refused after its writes.';

      const state = await refusedAfterItsWrites(db, { kind: 'out_of_bounds', explanation });

      expect(state).toStrictEqual({ errors: { zone: explanation } });
    });

    it('[CL-IHM-18] [TRV-14] stores nothing of a save refused as changed elsewhere after writing it, and reads the zone as it stands in the same transaction', async () => {
      const state = await refusedAfterItsWrites(
        db,
        changedElsewhere({ value: 'Europe/Paris', version: 0 }),
      );

      expect(state).toStrictEqual({
        current: { value: 'America/New_York', version: 1, written: 'New York time' },
      });
    });
  });

  describe('saveResearchToolAddress', () => {
    it('[IHM-44] saves an https address, and clears it with an empty field', async () => {
      const { saveResearchToolAddress } = await load();

      const saved = await saveResearchToolAddress(
        NOTHING_SENT,
        form({ address: 'https://research.example/start', version: '0' }),
      );
      const kept = await getParam(db, 'display.researchToolUrl');
      const cleared = await saveResearchToolAddress(
        NOTHING_SENT,
        form({ address: '', version: '1' }),
      );

      expect([saved, kept, cleared]).toStrictEqual([
        { saved: true },
        'https://research.example/start',
        { saved: true },
      ]);
      expect(await getParam(db, 'display.researchToolUrl')).toBe('');
      expect(harness.refresh).toHaveBeenCalledTimes(2);
    });

    it('[IHM-44] [CL-TRV-16] takes an https address of exactly 2,000 characters', async () => {
      const { saveResearchToolAddress } = await load();

      const state = await saveResearchToolAddress(
        NOTHING_SENT,
        form({ address: LONGEST_ADDRESS, version: '0' }),
      );

      expect(state).toStrictEqual({ saved: true });
      expect(await getParam(db, 'display.researchToolUrl')).toBe(LONGEST_ADDRESS);
    });

    it.each([
      ['an http address', 'http://research.example/start'],
      ['a text that is no address', 'research.example'],
      ['an https address of 2,001 characters', `${LONGEST_ADDRESS}a`],
    ])(
      '[IHM-44] [CL-TRV-16] refuses %s in its field, with the bounds, and keeps the address in force',
      async (_, address) => {
        const { saveResearchToolAddress } = await load();

        const state = await saveResearchToolAddress(NOTHING_SENT, form({ address, version: '0' }));

        expect(state).toStrictEqual({ errors: { address: ADDRESS_BOUNDS } });
        expect(await getParam(db, 'display.researchToolUrl')).toBe('');
        expect(harness.refresh).not.toHaveBeenCalled();
      },
    );

    it('[CL-IHM-18] refuses a save sent with an outdated version, with the address as it now stands', async () => {
      const { saveResearchToolAddress } = await load();
      await savedElsewhere(db, 'display.researchToolUrl', 'https://research.example/elsewhere');

      const state = await saveResearchToolAddress(
        NOTHING_SENT,
        form({ address: 'https://research.example/here', version: '0' }),
      );

      expect(state).toStrictEqual({
        current: {
          value: 'https://research.example/elsewhere',
          version: 1,
          written: 'https://research.example/elsewhere',
        },
      });
    });

    it('[CL-IHM-18] writes an empty address that stands as the registry writes it, none', async () => {
      const { saveResearchToolAddress } = await load();

      const state = await saveResearchToolAddress(
        NOTHING_SENT,
        form({ address: 'https://research.example/here', version: LARGEST_VERSION }),
      );

      expect(state).toStrictEqual({ current: { value: '', version: 0, written: 'none' } });
      expect(await getParam(db, 'display.researchToolUrl')).toBe('');
    });

    it.each([
      ['no address', { version: '0' }],
      ['an address that is a file', { address: new Blob(['https://a.example']), version: '0' }],
      ['no version', { address: 'https://research.example' }],
    ])(
      'refuses a form with %s, which no screen sends, before reading anything',
      async (_, fields) => {
        const { saveResearchToolAddress } = await load();
        const opened = vi.spyOn(db, 'transaction');

        const state = await saveResearchToolAddress(NOTHING_SENT, form(fields));

        expect(state).toStrictEqual({ message: NOT_SAVED });
        expect(opened).not.toHaveBeenCalled();
      },
    );
  });

  it.each([
    ['saveTimeZone', 'a form it would save', { zone: 'Asia/Tokyo', version: '0' }],
    ['saveTimeZone', 'a form it would refuse', { zone: 'Asia/Tokyo' }],
    [
      'saveResearchToolAddress',
      'a form it would save',
      { address: 'https://a.example', version: '0' },
    ],
    ['saveResearchToolAddress', 'a form it would refuse', { address: 'https://a.example' }],
  ] as const)(
    '[TRV-58] [IHM-10] %s sends a device without an open session back to the screen, which sends it to log in, before reading anything, given %s',
    async (name, _, fields) => {
      const actions = await load();
      const opened = vi.spyOn(db, 'transaction');
      harness.requireSession.mockResolvedValue({
        ok: false,
        error: { kind: 'log-in', redirect: '/log-in?next=%2Fsettings%2Fdisplay', ended: null },
      });

      await expect(actions[name](NOTHING_SENT, form(fields))).rejects.toThrow(
        new Redirected('/settings/display'),
      );
      expect(harness.requireSession).toHaveBeenCalledExactlyOnceWith('/settings/display');
      expect(opened).not.toHaveBeenCalled();
    },
  );
});

describe(
  'the actions of the display settings without a database',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    it('[IHM-14] says that the setting cannot be saved while the database does not answer', async () => {
      openSession();
      // A preview with the fakes switch: the one valid Vercel configuration without a database URL.
      vi.resetModules();
      vi.stubEnv('VERCEL_ENV', 'preview');
      vi.stubEnv('EGOSCOPE_FAKES', 'all');
      const { saveTimeZone } = await import('./actions');

      const state = await saveTimeZone(NOTHING_SENT, form({ zone: 'Asia/Tokyo', version: '0' }));

      expect(state).toStrictEqual({ message: NOT_SAVED });
    });
  },
);
