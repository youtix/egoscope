import { asc } from 'drizzle-orm';
import { connection } from 'next/server';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, followedPlayers } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import type { Database, DatabaseResult } from '@/lib/db';
import type { SeedRequest } from '@/lib/testing';

// `connection()` only works inside a Next.js request; here it just records the call.
vi.mock(import('next/server'), async (importOriginal) => ({
  ...(await importOriginal()),
  connection: vi.fn(),
}));

// What `getDb()` gives the route: a database that is not configured, unless a test
// serves one of its own.
const NOT_CONFIGURED: DatabaseResult = { ok: false, error: { kind: 'database-not-configured' } };
const getDb = vi.hoisted(() => vi.fn<() => Promise<DatabaseResult>>());
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));

// A connection string that the schema accepts, which a hermetic server never holds.
const DATABASE_URL = 'postgresql://app@db.example.invalid/egoscope?sslmode=verify-full';
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
// The key of a test's instance, and the per-caller scenario it seeds.
const KEY = '188785e9f1';
const OWN_PROFILED_PLAYER = 'own-profiled-player';
// An identifier that the database generates, whatever its value.
const AN_ID: unknown = expect.any(Number);
const A_UUID: unknown = expect.any(String);

/** Stubs each of `variables` with its value. */
function stubVariables(variables: Readonly<Record<string, string>>): void {
  for (const [name, value] of Object.entries(variables)) {
    vi.stubEnv(name, value);
  }
}

/** A request to the route whose body is `body`, JSON unless it is already a text. */
const seed = (body: unknown) =>
  new Request('http://localhost/api/test/seed', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

/** A database of the test's own, which the route reaches through `getDb()`. */
async function servedDatabase(): Promise<Database> {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  getDb.mockResolvedValue({ ok: true, db: database.db });
  return database.db;
}

/** The route of a hermetic server, its environment freshly loaded. */
async function hermeticRoute() {
  vi.stubEnv('EGOSCOPE_FAKES', 'all');
  return import('./route');
}

describe('POST /api/test/seed', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    // The environment is read once per server process, so each test loads a fresh one.
    vi.resetModules();
    getDb.mockResolvedValue(NOT_CONFIGURED);
    onTestFinished(installFakeClock(fixedClock(AT)));
  });

  it('applies the scenarios named in the order given', async () => {
    await servedDatabase();
    const ran: string[] = [];
    const registry = new Map(
      ['first', 'second', 'third'].map((name) => [
        name,
        async () => {
          ran.push(`${name} starts`);
          await Promise.resolve();
          ran.push(`${name} ends`);
        },
      ]),
    );
    vi.doMock(import('@/lib/testing'), async (importOriginal) => {
      const testing = await importOriginal();
      return {
        ...testing,
        applySeed: async (db: Database, request: SeedRequest) =>
          testing.applySeed(db, request, { shared: registry, instances: new Map() }),
      };
    });
    onTestFinished(() => {
      vi.doUnmock(import('@/lib/testing'));
    });
    const { POST } = await hermeticRoute();

    const response = await POST(seed({ scenarios: ['third', 'first', 'second'] }));

    await expect(response.json()).resolves.toStrictEqual({
      applied: ['third', 'first', 'second'],
    });
    expect(ran).toStrictEqual([
      'third starts',
      'third ends',
      'first starts',
      'first ends',
      'second starts',
      'second ends',
    ]);
  });

  it('answers two seeds of the same scenarios sent at once, writing their rows once', async () => {
    const db = await servedDatabase();
    const { POST } = await hermeticRoute();
    const body = { scenarios: ['profiled-player', 'request-to-do'] };

    const answers = await Promise.all([POST(seed(body)), POST(seed(body))]);

    expect(answers.map(({ status }) => status)).toStrictEqual([200, 200]);
    for (const answer of answers) {
      await expect(answer.json()).resolves.toStrictEqual({ applied: body.scenarios });
    }
    await expect(db.select({ id: followedPlayers.id }).from(followedPlayers)).resolves.toHaveLength(
      2,
    );
  });

  it('answers a second seed of the same scenarios as the first, leaving their rows as they are', async () => {
    const db = await servedDatabase();
    const { POST } = await hermeticRoute();
    const body = { scenarios: ['profiled-player', 'request-to-do'] };

    const first = await POST(seed(body));
    const second = await POST(seed(body));

    await expect(first.json()).resolves.toStrictEqual({ applied: body.scenarios });

    expect(second.status).toBe(200);
    await expect(second.json()).resolves.toStrictEqual({ applied: body.scenarios });
    await expect(db.select({ id: followedPlayers.id }).from(followedPlayers)).resolves.toHaveLength(
      2,
    );
  });

  it('applies the scenarios named and answers which, uncached', async () => {
    const db = await servedDatabase();
    const { POST } = await hermeticRoute();

    const response = await POST(seed({ scenarios: ['request-to-do', 'player-without-backtest'] }));

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.json()).resolves.toStrictEqual({
      applied: ['request-to-do', 'player-without-backtest'],
    });
    await expect(
      db
        .select({ name: followedPlayers.displayName })
        .from(followedPlayers)
        .orderBy(asc(followedPlayers.displayName)),
    ).resolves.toStrictEqual([{ name: 'Corwin Ashgrove' }, { name: 'Soren Vail' }]);
  });

  it('applies nothing and names the unknown scenarios', async () => {
    const db = await servedDatabase();
    const { POST } = await hermeticRoute();

    const response = await POST(seed({ scenarios: ['request-to-do', 'a-world-nobody-wrote'] }));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toStrictEqual({
      kind: 'unknown_scenarios',
      names: ['a-world-nobody-wrote'],
    });
    await expect(db.select().from(followedPlayers)).resolves.toStrictEqual([]);
  });

  it('writes an instance under its key and answers what it wrote, uncached', async () => {
    const db = await servedDatabase();
    const { POST } = await hermeticRoute();

    const response = await POST(seed({ scenarios: [OWN_PROFILED_PLAYER], instance: KEY }));

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.json()).resolves.toStrictEqual({
      applied: [OWN_PROFILED_PLAYER],
      instance: KEY,
      written: {
        [OWN_PROFILED_PLAYER]: {
          player: { id: A_UUID, name: 'Wystan Fairlow 188785e9f1', status: 'paused' },
          request: { id: AN_ID, reference: 'REQ-2026-0001' },
          imported: { id: AN_ID, sequenceNumber: 1 },
          eventType: { id: 'media-storm', name: 'Media storm' },
          event: {
            id: AN_ID,
            description: 'Every outlet covered the player on the same day, instance 188785e9f1.',
            referenceDateOn: '2024-11-20',
          },
          source: {
            id: AN_ID,
            url: 'https://news.example.com/own-profiled-player/188785e9f1',
            outlet: 'Courtside Daily',
            title: 'A day of wide coverage',
          },
        },
      },
    });
    await expect(
      db.select({ name: followedPlayers.displayName }).from(followedPlayers),
    ).resolves.toStrictEqual([{ name: 'Wystan Fairlow 188785e9f1' }]);
  });

  it('answers 409 with the refusal when the instance of the key exists, writing nothing', async () => {
    const db = await servedDatabase();
    const { POST } = await hermeticRoute();
    const body = { scenarios: [OWN_PROFILED_PLAYER], instance: KEY };
    await POST(seed(body));

    const response = await POST(seed(body));

    expect(response.status).toBe(409);
    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.json()).resolves.toStrictEqual({
      kind: 'instance_exists',
      instance: KEY,
      names: [OWN_PROFILED_PLAYER],
    });
    await expect(db.select().from(followedPlayers)).resolves.toHaveLength(1);
  });

  it('answers 400 with the refusal when a per-caller scenario comes without a key, writing nothing', async () => {
    const db = await servedDatabase();
    const { POST } = await hermeticRoute();

    const response = await POST(seed({ scenarios: [OWN_PROFILED_PLAYER] }));

    expect(response.status).toBe(400);
    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.json()).resolves.toStrictEqual({
      kind: 'instance_required',
      names: [OWN_PROFILED_PLAYER],
    });
    await expect(db.select().from(followedPlayers)).resolves.toStrictEqual([]);
  });

  it('answers the key and nothing written when a seed under a key names shared scenarios alone', async () => {
    await servedDatabase();
    const { POST } = await hermeticRoute();

    const response = await POST(seed({ scenarios: ['player-without-backtest'], instance: KEY }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toStrictEqual({
      applied: ['player-without-backtest'],
      instance: KEY,
      written: {},
    });
  });

  it.each([
    ['a body that is no JSON', '{ "scenarios": '],
    ['no list of scenarios', { scenario: 'request-to-do' }],
    ['a name that is no text', { scenarios: [7] }],
    ['an unknown key', { scenarios: [], reset: true }],
    ['an instance key in uppercase', { scenarios: [], instance: 'ABCDEF0123' }],
    ['an instance key of nine digits', { scenarios: [], instance: '188785e9f' }],
    ['an instance key of eleven digits', { scenarios: [], instance: '188785e9f10' }],
    ['an instance key that is a number', { scenarios: [], instance: 188_785 }],
    ['an instance key that is null', { scenarios: [], instance: null }],
  ])('refuses %s, without asking for the database', async (_case, body) => {
    const { POST } = await hermeticRoute();

    const response = await POST(seed(body));

    expect(response.status).toBe(400);
    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.json()).resolves.toStrictEqual({
      error:
        'Expected { "scenarios": [names] }, with an optional "instance" key of ten lowercase hexadecimal digits.',
    });
  });

  it('answers 503 with the reason when the database cannot be reached', async () => {
    const { POST } = await hermeticRoute();

    const response = await POST(seed({ scenarios: [] }));

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toStrictEqual({ kind: 'database-not-configured' });
  });

  it.each([
    ['without fakes', {}],
    ['with fakes for some ports only', { EGOSCOPE_FAKES: 'telegram' }],
    ['with all the fakes beside a database URL', { EGOSCOPE_FAKES: 'all', DATABASE_URL }],
    [
      'with all the fakes on a production deployment',
      { EGOSCOPE_FAKES: 'all', VERCEL_ENV: 'production' },
    ],
  ])('answers 404 with an empty body outside the hermetic mode: %s', async (_case, variables) => {
    stubVariables(variables);
    const { POST } = await import('./route');

    const response = await POST(seed({ scenarios: ['request-to-do'] }));

    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.text()).resolves.toBe('');
  });

  it('runs at request time instead of being prerendered with the environment of the build', async () => {
    const { POST } = await import('./route');

    await POST(seed({ scenarios: [] }));

    expect(vi.mocked(connection)).toHaveBeenCalledOnce();
  });
});
