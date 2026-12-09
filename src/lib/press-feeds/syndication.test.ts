import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it, onTestFinished } from 'vitest';

import { fixedClock, installFakeClock, now, toEpochMs } from '@/lib/time';

import { PRESS_FEEDS_CONTRACT } from './contract';
import { createFeedReader, FEED_USER_AGENT, MAX_FEED_BYTES } from './syndication';
import { MAX_ADDRESS_CHARS } from './syndication-xml';

import type { PressFeedsHarness } from './contract';
import type { FeedAnswer, SendFeedRequest } from './syndication';
import type { CallContext, FeedRead, PressFeeds, PressFeedsOutcome } from './types';

const FIXTURES = path.join(import.meta.dirname, '../../../data/fixtures/press-feeds');
const DEADLINE_MS = 10_000;
const COURTSIDE = 'https://courtside.example.test/feed.xml';
const COURTSIDE_TAG = '"courtside-7"';
const MOVED = 'https://baseline.example.test/old/atom.xml';
const BASELINE = 'https://baseline.example.test/atom.xml';
const PAGE = 'https://courtside.example.test/';
const LOCKED = 'https://premium.example.test/rss';
const NOWHERE = 'https://nowhere.example.test/rss';
const ACCEPT = 'application/rss+xml, application/atom+xml, application/xml;q=0.9, */*;q=0.8';
const RSS = '<rss version="2.0"><channel><item><title>Invented</title></item></channel></rss>';
const CHUNK_BYTES = 64 * 1024;

/** What a route answers: an answer, or `refused` for an address that is not public. */
type Served = FeedAnswer | 'refused';
type Route = (request: Request) => Served | Promise<Served>;
type Outcome = PressFeedsOutcome<FeedRead>;

const fixture = (name: string): string => readFileSync(path.join(FIXTURES, name), 'utf8');

/** Answers with `body`, or with 304 when the request is conditional on `etag`. */
const conditional =
  (body: string, etag: string): Route =>
  (request) =>
    request.headers.get('if-none-match') === etag
      ? new Response(null, { status: 304 })
      : new Response(body, { headers: { 'content-type': 'application/xml', etag } });

const answer =
  (status: number, body: string | null = null): Route =>
  () =>
    new Response(body, { status });

const redirect =
  (status: number, location: string | null, body: string | null = null): Route =>
  () =>
    new Response(body, { status, headers: location === null ? {} : { location } });

/** Sends each request to `routes`, recorded in `requests`: any other address, or a route that fails, gives no answer. */
const sendTo =
  (routes: Readonly<Record<string, Route>>, requests: Request[]): SendFeedRequest =>
  async ({ address, headers, signal }) => {
    const request = new Request(address, { headers, signal });
    requests.push(request);
    await Promise.resolve();
    const route = routes[address];
    try {
      return route === undefined ? 'unanswered' : await route(request);
    } catch {
      return 'unanswered';
    }
  };

// How the reader of the tests sends a request: as the routes of the last `serve` say.
const network = { send: sendTo({}, []) };

/** Serves `routes` in place of the network, and gives the requests made. */
function serve(routes: Readonly<Record<string, Route>>): Request[] {
  const requests: Request[] = [];
  network.send = sendTo(routes, requests);
  return requests;
}

/** The reader of the tests, which sends its requests to the routes served. */
const servedReader = (): PressFeeds => createFeedReader(async (request) => network.send(request));

const context = (deadlineMs = DEADLINE_MS, signal = new AbortController().signal): CallContext => ({
  deadline: toEpochMs(now() + deadlineMs),
  signal,
});

async function read(url: string, knownVersion: string | null = null): Promise<Outcome> {
  return servedReader().readFeed(context(), { url, knownVersion });
}

const outcomeOf = (outcome: Outcome): unknown => (outcome.ok ? outcome.value : outcome.error);

/** An unreachable feed's outcome, after `httpRequests` requests and `bytesReceived` bytes. */
const unreachable = (httpRequests: number, bytesReceived = 0): Outcome => ({
  ok: false,
  error: { kind: 'unreachable' },
  call: { httpRequests, bytesReceived },
});

/** A body that breaks off before its first byte. */
const broken = (): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start: (controller) => {
      controller.error(new Error('The connection was reset.'));
    },
  });

/** A body of `bytes`, one chunk after the other, which records under `name` in `cancelled` that the read let go of it. */
function chunked(bytes: Uint8Array, cancelled: string[], name: string): ReadableStream<Uint8Array> {
  let start = 0;
  return new ReadableStream({
    pull: (controller) => {
      if (start < bytes.byteLength) {
        controller.enqueue(bytes.subarray(start, start + CHUNK_BYTES));
        start += CHUNK_BYTES;
      } else {
        controller.close();
      }
    },
    cancel: () => {
      cancelled.push(name);
    },
  });
}

/** An RSS 2.0 feed of `bytes` bytes, which a comment fills out. */
function feedOfBytes(bytes: number): Uint8Array {
  const [open, close] = [`${RSS.slice(0, -'</rss>'.length)}<!--`, '--></rss>'];
  return new TextEncoder().encode(
    `${open}${'x'.repeat(bytes - open.length - close.length)}${close}`,
  );
}

/** An address of the redirects' world. */
const moveAt = (name: string): string => `https://moves.example.test/${name}`;

/** The address at `index` in the run of redirects `run`. */
const hop = (run: string, index: number): string =>
  `https://hops.example.test/${run}/${String(index)}`;

/** A run of `count` temporary redirects named `name`, each to the next address of the run, the last to the feed. */
const run = (name: string, count: number): [string, Route][] =>
  Array.from({ length: count }, (_, index) => [
    hop(name, index),
    redirect(302, index === count - 1 ? COURTSIDE : hop(name, index + 1)),
  ]);

const courtsideFeed = conditional(fixture('courtside-rss.xml'), COURTSIDE_TAG);

const WORLD: Readonly<Record<string, Route>> = {
  [COURTSIDE]: courtsideFeed,
  // A relative address, which the redirect gives against the old one.
  [MOVED]: redirect(301, '/atom.xml', 'Moved'),
  [BASELINE]: conditional(fixture('baseline-atom.xml'), '"baseline-3"'),
  [PAGE]: () =>
    new Response(fixture('front-page.html'), { headers: { 'content-type': 'text/html' } }),
  [LOCKED]: () =>
    new Response('Sign in to read this feed.', {
      status: 401,
      headers: { 'www-authenticate': 'Basic realm="members"' },
    }),
};

function harness(): PressFeedsHarness {
  serve(WORLD);
  return {
    feeds: servedReader(),
    feedUrl: COURTSIDE,
    movedUrl: MOVED,
    newUrl: BASELINE,
    pageUrl: PAGE,
    lockedUrl: LOCKED,
    unreachableUrl: NOWHERE,
  };
}

describe('[TRV-17] [COL-02] [COL-19] [COL-20] [COL-26] [COL-41] [CL-COL-01] [CL-COL-19] the syndication adapter against the press-feeds contract', () => {
  it.each(PRESS_FEEDS_CONTRACT)('$title', async ({ check }) => {
    await expect(check(harness())).resolves.toStrictEqual([]);
  });
});

describe('createFeedReader', () => {
  it('[COL-26] [TRV-66] requests the feed alone, anonymously, with the generic user agent', async () => {
    const requests = serve(WORLD);

    await expect(read(COURTSIDE)).resolves.toMatchObject({
      ok: true,
      value: { kind: 'read', version: COURTSIDE_TAG, movedTo: null },
      call: { httpRequests: 1, bytesReceived: Buffer.byteLength(fixture('courtside-rss.xml')) },
    });
    expect(FEED_USER_AGENT).toBe('Mozilla/5.0 (compatible; FeedFetch/1.0)');
    expect(
      requests.map((request) => ({
        method: request.method,
        url: request.url,
        headers: Object.fromEntries(request.headers),
      })),
    ).toStrictEqual([
      {
        method: 'GET',
        url: COURTSIDE,
        headers: { accept: ACCEPT, 'user-agent': FEED_USER_AGENT },
      },
    ]);
  });

  it('[COL-41] reads conditionally on the stored entity tag, else on the stored date', async () => {
    const dated = 'https://dated.example.test/rss';
    const plain = 'https://plain.example.test/rss';
    const both = 'https://both.example.test/rss';
    const modified = 'Fri, 20 Nov 2026 23:00:00 GMT';
    const requests = serve({
      [COURTSIDE]: courtsideFeed,
      [dated]: (request) =>
        request.headers.get('if-modified-since') === modified
          ? new Response(null, { status: 304 })
          : new Response(RSS, { headers: { 'last-modified': modified } }),
      [plain]: () => new Response(RSS),
      [both]: () => new Response(RSS, { headers: { 'last-modified': modified, etag: '"both-1"' } }),
    });
    const notModified = {
      ok: true,
      value: { kind: 'not_modified', movedTo: null },
      call: { httpRequests: 1, bytesReceived: 0 },
    };

    const outcomes = [
      await read(dated),
      await read(plain),
      await read(dated, modified),
      await read(COURTSIDE, COURTSIDE_TAG),
      await read(COURTSIDE, 'W/"older"'),
      await read(both),
    ];

    expect(outcomes.map((outcome) => outcomeOf(outcome))).toMatchObject([
      { kind: 'read', version: modified },
      { kind: 'read', version: null },
      { kind: 'not_modified' },
      { kind: 'not_modified' },
      { kind: 'read', version: COURTSIDE_TAG },
      { kind: 'read', version: '"both-1"' },
    ]);
    expect(outcomes.slice(2, 4)).toStrictEqual([notModified, notModified]);
    expect(
      requests.map(({ headers }) => [
        headers.get('if-modified-since'),
        headers.get('if-none-match'),
      ]),
    ).toStrictEqual([
      [null, null],
      [null, null],
      [modified, null],
      [null, COURTSIDE_TAG],
      [null, 'W/"older"'],
      [null, null],
    ]);
  });

  it('[COL-02] [COL-41] [TRV-17] answers a login or a subscription as requires_identification, any other status that is no success as http_error', async () => {
    const statuses = [401, 402, 403, 404, 500, 304, 300, 101];
    // A final informational status, which no Response can hold.
    const informational: FeedAnswer = { status: 101, headers: new Headers(), body: null };
    serve(
      Object.fromEntries(
        statuses.map((status, index) => {
          const body = index % 2 === 0 ? 'Refused' : null;
          const route = status === 101 ? () => informational : answer(status, body);
          return [`https://status.example.test/${String(status)}`, route];
        }),
      ),
    );
    const outcomes = await Promise.all(
      statuses.map(async (status) => read(`https://status.example.test/${String(status)}`)),
    );

    expect(outcomes.map((outcome) => outcomeOf(outcome))).toStrictEqual([
      { kind: 'requires_identification' },
      { kind: 'requires_identification' },
      { kind: 'http_error', status: 403 },
      { kind: 'http_error', status: 404 },
      { kind: 'http_error', status: 500 },
      { kind: 'http_error', status: 304 },
      { kind: 'http_error', status: 300 },
      { kind: 'http_error', status: 101 },
    ]);
  });

  it('[TRV-17] [COL-41] answers an empty answer as not a feed', async () => {
    serve({ [COURTSIDE]: () => new Response(null) });

    await expect(read(COURTSIDE)).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'not_a_feed' },
      call: { httpRequests: 1, bytesReceived: 0 },
    });
  });

  it('[COL-41] answers unreachable for no web address, a passed deadline, a stopped call or a body that breaks off', async () => {
    // The clock stands still, so that a deadline at the instant of the call has passed.
    const restoreClock = installFakeClock(fixedClock(now()));
    onTestFinished(restoreClock);
    const hanging = 'https://hanging.example.test/rss';
    const cut = 'https://cut.example.test/rss';
    const stopping = 'https://stopping.example.test/rss';
    const stopper = new AbortController();
    let pulls = 0;
    serve({
      [hanging]: async (request) =>
        new Promise<Response>((_resolve, reject) => {
          request.signal.addEventListener('abort', () => {
            reject(new DOMException('The read was stopped.', 'AbortError'));
          });
        }),
      [cut]: () =>
        new Response(
          new ReadableStream({
            pull: (controller) => {
              pulls += 1;
              if (pulls === 1) {
                controller.enqueue(new TextEncoder().encode('<rss>'));
              } else {
                controller.error(new Error('The connection was reset.'));
              }
            },
          }),
        ),
      [stopping]: () => {
        stopper.abort();
        return new Response(null, { status: 302, headers: { location: COURTSIDE } });
      },
    });
    const feeds = servedReader();
    const knownVersion = null;
    // A call stopped before it starts.
    const stopped = AbortSignal.abort();
    const outcomes = await Promise.all([
      feeds.readFeed(context(), { url: 'file:///etc/hosts', knownVersion }),
      feeds.readFeed(context(-1), { url: COURTSIDE, knownVersion }),
      feeds.readFeed(context(0), { url: COURTSIDE, knownVersion }),
      feeds.readFeed(context(20), { url: hanging, knownVersion }),
      feeds.readFeed(context(), { url: cut, knownVersion }),
      feeds.readFeed(context(DEADLINE_MS, stopper.signal), { url: stopping, knownVersion }),
      feeds.readFeed(context(DEADLINE_MS, stopped), { url: COURTSIDE, knownVersion }),
    ]);

    expect(outcomes).toStrictEqual([
      unreachable(0),
      unreachable(0),
      unreachable(0),
      unreachable(1),
      unreachable(1, '<rss>'.length),
      unreachable(1),
      unreachable(0),
    ]);
  });

  it('[CL-COL-19] names the new address of an unbroken run of permanent redirects, never that of a temporary one', async () => {
    serve({
      [moveAt('a1')]: redirect(301, COURTSIDE),
      [moveAt('a2')]: redirect(308, COURTSIDE, 'Moved'),
      [moveAt('a3')]: redirect(302, COURTSIDE),
      [moveAt('a4')]: redirect(301, moveAt('b4')),
      [moveAt('b4')]: redirect(307, COURTSIDE),
      [moveAt('a5')]: redirect(303, moveAt('b5')),
      [moveAt('b5')]: redirect(301, COURTSIDE),
      [moveAt('a6')]: redirect(301, moveAt('b6')),
      [moveAt('b6')]: redirect(308, COURTSIDE),
      [COURTSIDE]: courtsideFeed,
    });
    const names = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'];
    const outcomes = await Promise.all(names.map(async (name) => read(moveAt(name))));

    expect(
      outcomes.map((outcome) => [
        outcome.ok ? outcome.value.movedTo : outcome.error,
        outcome.call.httpRequests,
      ]),
    ).toStrictEqual([
      [COURTSIDE, 2],
      [COURTSIDE, 2],
      [null, 2],
      [moveAt('b4'), 3],
      [null, 3],
      [COURTSIDE, 3],
    ]);
    await expect(read(moveAt('a1'), COURTSIDE_TAG)).resolves.toMatchObject({
      value: { kind: 'not_modified', movedTo: COURTSIDE },
    });
  });

  it('[CL-COL-19] [COL-41] fails a redirect with no web address to follow with its status', async () => {
    const tooLong = `https://moves.example.test/${'a'.repeat(MAX_ADDRESS_CHARS)}`;
    serve({
      [moveAt('nowhere')]: redirect(302, null),
      [moveAt('ftp')]: redirect(301, 'ftp://files.example.test/feed'),
      [moveAt('long')]: redirect(307, tooLong),
      [tooLong]: courtsideFeed,
    });
    const outcomes = await Promise.all(
      ['nowhere', 'ftp', 'long'].map(async (name) => read(moveAt(name))),
    );

    expect(
      outcomes.map((outcome) => [outcomeOf(outcome), outcome.call.httpRequests]),
    ).toStrictEqual([
      [{ kind: 'http_error', status: 302 }, 1],
      [{ kind: 'http_error', status: 301 }, 1],
      [{ kind: 'http_error', status: 307 }, 1],
    ]);
  });

  it('[CL-COL-19] [COL-41] follows a run of five redirects, and fails a sixth with its status', async () => {
    serve(Object.fromEntries([...run('five', 5), ...run('six', 6), [COURTSIDE, courtsideFeed]]));
    const outcomes = [await read(hop('five', 0)), await read(hop('six', 0))];

    expect(
      outcomes.map((outcome) => [
        outcome.ok ? outcome.value.kind : outcome.error,
        outcome.call.httpRequests,
      ]),
    ).toStrictEqual([
      ['read', 6],
      [{ kind: 'http_error', status: 302 }, 6],
    ]);
  });

  it('[COL-17] [COL-26] reads a feed in the charset that only its answer names, and its links against the address that answered', async () => {
    const mirror = 'https://mirror.example.test/news/feed.xml';
    const latin =
      '<rss version="2.0"><channel><item><title>Crónica</title><link>a1</link></item></channel></rss>';
    serve({
      [moveAt('latin')]: redirect(302, mirror),
      [mirror]: () =>
        new Response(Buffer.from(latin, 'latin1'), {
          headers: { 'content-type': 'application/rss+xml; charset=ISO-8859-1' },
        }),
    });

    await expect(read(moveAt('latin'))).resolves.toMatchObject({
      ok: true,
      value: {
        feed: { items: [{ title: 'Crónica', link: 'https://mirror.example.test/news/a1' }] },
      },
    });
  });

  it('[TRV-17] [COL-26] never requests an external entity or an external DTD that a feed names', async () => {
    const secret = 'https://attacker.example.test/secret';
    const entity = 'https://entity.example.test/rss';
    const dtd = 'https://dtd.example.test/rss';
    const requests = serve({
      [entity]: () =>
        new Response(
          `<!DOCTYPE rss [<!ENTITY secret SYSTEM "${secret}">]>${RSS.replace('Invented', '&secret;')}`,
        ),
      [dtd]: () => new Response(`<!DOCTYPE rss SYSTEM "${secret}">${RSS}`),
      [secret]: () => new Response('A secret.'),
    });

    await expect(read(entity)).resolves.toMatchObject({ ok: false, error: { kind: 'unreadable' } });
    await expect(read(dtd)).resolves.toMatchObject({
      ok: true,
      value: { feed: { items: [{ title: 'Invented' }] } },
    });
    expect(requests.map(({ url }) => url)).toStrictEqual([entity, dtd]);
  });

  it('[TRV-17] answers a body nested past the depth bound as unreadable within its deadline', async () => {
    const deep = 'https://deep.example.test/rss';
    // Far past the bound, and few enough that without the bound, or without the stop at the
    // first error, the parse ends within seconds, then fails the test.
    const levels = 16_000;
    const body = `<rss version="2.0">${'<a>'.repeat(levels)}${'</a>'.repeat(levels)}</rss>`;
    serve({ [deep]: () => new Response(body) });
    const deadlineMs = 1000;
    const started = now();
    const outcome = await servedReader().readFeed(context(deadlineMs), {
      url: deep,
      knownVersion: null,
    });

    expect(outcome).toStrictEqual({
      ok: false,
      error: { kind: 'unreadable' },
      call: { httpRequests: 1, bytesReceived: body.length },
    });
    expect(now() - started).toBeLessThan(deadlineMs);
  });

  it('[COL-41] answers a redirect or an error status whose body breaks off by its status, never by a rejection', async () => {
    const moving = 'https://broken.example.test/moving';
    const failing = 'https://broken.example.test/failing';
    serve({
      [moving]: () => new Response(broken(), { status: 302, headers: { location: COURTSIDE } }),
      [failing]: () => new Response(broken(), { status: 500 }),
      [COURTSIDE]: courtsideFeed,
    });
    const outcomes = await Promise.all([read(moving), read(failing)]);

    expect(
      outcomes.map((outcome) => [
        outcome.ok ? outcome.value.kind : outcome.error,
        outcome.call.httpRequests,
      ]),
    ).toStrictEqual([
      ['read', 2],
      [{ kind: 'http_error', status: 500 }, 1],
    ]);
  });

  it('[TRV-17] reads a feed as large as the byte bound, and stops reading a larger one at the chunk past the bound, as unreadable', async () => {
    const cancelled: string[] = [];
    const atBound = 'https://bound.example.test/at';
    const pastBound = 'https://bound.example.test/past';
    serve({
      [atBound]: () => new Response(chunked(feedOfBytes(MAX_FEED_BYTES), cancelled, 'at')),
      [pastBound]: () =>
        new Response(chunked(feedOfBytes(MAX_FEED_BYTES + 2 * CHUNK_BYTES), cancelled, 'past')),
    });
    const outcomes = [await read(atBound), await read(pastBound)];

    expect(MAX_FEED_BYTES).toBe(4 * 1024 * 1024);
    expect(
      outcomes.map((outcome) => [
        outcome.ok ? outcome.value.kind : outcome.error,
        outcome.call.bytesReceived,
      ]),
    ).toStrictEqual([
      ['read', MAX_FEED_BYTES],
      [{ kind: 'unreadable' }, MAX_FEED_BYTES + CHUNK_BYTES],
    ]);
    expect(cancelled).toStrictEqual(['past']);
  });

  it('[TRV-17] lets go of the body of a redirect, of an error status and of an answer past the byte bound', async () => {
    const cancelled: string[] = [];
    const moving = 'https://unread.example.test/moving';
    const failing = 'https://unread.example.test/failing';
    const large = 'https://unread.example.test/large';
    const unread = new Uint8Array(2 * CHUNK_BYTES);
    serve({
      [moving]: () =>
        new Response(chunked(unread, cancelled, 'redirect'), {
          status: 301,
          headers: { location: COURTSIDE },
        }),
      [failing]: () => new Response(chunked(unread, cancelled, 'error status'), { status: 500 }),
      [large]: () =>
        new Response(
          chunked(feedOfBytes(MAX_FEED_BYTES + 2 * CHUNK_BYTES), cancelled, 'past the bound'),
        ),
      [COURTSIDE]: courtsideFeed,
    });
    // One read after the other, so that the bodies are let go of in this order.
    const outcomes = [await read(moving), await read(failing), await read(large)];

    expect(
      outcomes.map((outcome) => (outcome.ok ? outcome.value.kind : outcome.error.kind)),
    ).toStrictEqual(['read', 'http_error', 'unreadable']);
    expect(cancelled).toStrictEqual(['redirect', 'error status', 'past the bound']);
  });

  it('[TRV-66] ends a read unreachable at a refused address, counting no request for it', async () => {
    const refused = 'https://inside.example.test/rss';
    const requests = serve({
      [refused]: () => 'refused',
      [moveAt('inside')]: redirect(302, refused),
    });
    const outcomes = [await read(refused), await read(moveAt('inside'))];

    expect(outcomes).toStrictEqual([unreachable(0), unreachable(1)]);
    expect(requests.map(({ url }) => url)).toStrictEqual([refused, moveAt('inside'), refused]);
  });
});
