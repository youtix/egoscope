import { createServer } from 'node:http';

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { now, toEpochMs } from '@/lib/time';

const COURTSIDE = 'https://courtside.example.test/feed.xml';
const DEADLINE_MS = 5000;
const OK = 200;
// The loopback of the local feed, which only the test that allows it reaches.
const LOOPBACK = '127.0.0.1';
const RSS = '<rss version="2.0"><channel><item><title>Invented</title></item></channel></rss>';
// Where the process keeps its one fake.
const SHARED_FAKE = Symbol.for('egoscope.press-feeds.fake');

/** The port of a server whose configuration holds `variables`: its modules load afresh. */
async function portWith(variables: Readonly<Record<string, string>>) {
  vi.resetModules();
  for (const [name, value] of Object.entries(variables)) {
    vi.stubEnv(name, value);
  }
  return import('./port');
}

/** The address of a local feed on the loopback, and the paths it was asked. */
async function localFeed(): Promise<Readonly<{ url: string; asked: string[] }>> {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    asked.push(request.url ?? '');
    response.writeHead(OK).end(RSS);
  });
  await new Promise<void>((resolve) => server.listen(0, LOOPBACK, resolve));
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const address = server.address();
  const port = String(typeof address === 'object' && address !== null ? address.port : 0);
  return { url: `http://${LOOPBACK}:${port}/feed.xml`, asked };
}

const open = () => ({
  deadline: toEpochMs(now() + DEADLINE_MS),
  signal: new AbortController().signal,
});

describe('pressFeeds', () => {
  beforeEach(() => {
    // Each test is a fresh process, which holds no fake yet.
    vi.stubGlobal(SHARED_FAKE, undefined);
  });

  it('[TRV-17] serves the syndication adapter, which reads RSS and Atom feeds, without EGOSCOPE_FAKES', async () => {
    const { pressFeeds } = await portWith({});
    const access = pressFeeds();
    const aborted = new AbortController();
    aborted.abort();
    const ctx = { deadline: toEpochMs(now() + DEADLINE_MS), signal: aborted.signal };

    expect(access.ok).toBe(true);
    expect(access).not.toHaveProperty('feeds.publish');
    await expect(
      access.ok ? access.feeds.readFeed(ctx, { url: COURTSIDE, knownVersion: null }) : null,
    ).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'unreachable' },
      call: { httpRequests: 0, bytesReceived: 0 },
    });
  });

  it('answers "not configured" while the configuration is invalid', async () => {
    const { pressFeeds } = await portWith({ LOG_LEVEL: 'INFO' });

    expect(pressFeeds()).toStrictEqual({ ok: false, error: { kind: 'not_configured' } });
  });

  it('serves the one fake of the process when EGOSCOPE_FAKES names the port', async () => {
    const { fakePressFeeds, pressFeeds } = await portWith({ EGOSCOPE_FAKES: 'press-feeds' });
    fakePressFeeds().failNext(COURTSIDE, [{ kind: 'unreadable' }]);
    const access = pressFeeds();
    const ctx = { deadline: toEpochMs(now() + DEADLINE_MS), signal: new AbortController().signal };

    expect(access).toStrictEqual({ ok: true, feeds: fakePressFeeds() });
    expect(
      access.ok && (await access.feeds.readFeed(ctx, { url: COURTSIDE, knownVersion: null })),
    ).toMatchObject({ ok: false, error: { kind: 'unreadable' } });
  });

  it('gives one fake to every copy of the module', async () => {
    const first = await portWith({ EGOSCOPE_FAKES: 'all' });
    vi.resetModules();
    const second = await import('./port');

    expect(second).not.toBe(first);
    expect(second.fakePressFeeds()).toBe(first.fakePressFeeds());
  });

  it('[TRV-66] serves, without EGOSCOPE_FAKES, the syndication adapter, which refuses the loopback of a local feed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { pressFeeds } = await portWith({});
    const { url, asked } = await localFeed();
    const access = pressFeeds();

    await expect(
      access.ok ? access.feeds.readFeed(open(), { url, knownVersion: null }) : null,
    ).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'unreachable' },
      call: { httpRequests: 0, bytesReceived: 0 },
    });
    expect(asked).toStrictEqual([]);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({
        level: 'warn',
        message: 'The press feeds refused an address that is not public.',
        context: { host: LOOPBACK, kind: 'loopback' },
      }),
    );
  });

  it("[TRV-17] reads a feed through Node's own client, never through the global fetch", async () => {
    const fetchSpy = vi.fn(() => {
      throw new Error('The syndication adapter never calls the global fetch.');
    });
    vi.stubGlobal('fetch', fetchSpy);
    const { createSyndicationPressFeeds } = await import('./syndication-http');
    const { url, asked } = await localFeed();

    const outcome = await createSyndicationPressFeeds({ allowedAddresses: [LOOPBACK] }).readFeed(
      open(),
      { url, knownVersion: null },
    );

    expect(outcome).toMatchObject({
      ok: true,
      value: { kind: 'read', feed: { items: [{ title: 'Invented' }] } },
      call: { httpRequests: 1, bytesReceived: RSS.length },
    });
    expect(asked).toStrictEqual(['/feed.xml']);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
