// The requests of the syndication adapter against a local server on the loopback, which
// only the tests that allow it reach: every body it serves is finite and small, but for
// the one that decodes to just past the byte bound, and the server is closed at the end.
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { createServer as createTlsServer } from 'node:tls';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';

import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { now, toEpochMs } from '@/lib/time';

import { FEED_USER_AGENT, MAX_FEED_BYTES } from './syndication';
import { createSyndicationPressFeeds } from './syndication-http';

import type { CallContext, FeedRead, PressFeedsOutcome } from './types';
import type { AddressKind } from '@/lib/outbound-addresses';
import type { IncomingHttpHeaders, Server, ServerResponse } from 'node:http';
import type { AddressInfo, LookupFunction } from 'node:net';
import type { MockInstance } from 'vitest';

const OK = 200;
const FOUND = 302;
const DEADLINE_MS = 5000;
// A deadline that cuts short a request that the server leaves unanswered.
const SHORT_DEADLINE_MS = 50;
// How long the server leaves a request unanswered before it drops it, far past the short deadline.
const SILENT_MS = 2000;
// How long a test waits for the server to see a connection close, far past a local close.
const CLOSE_WAIT_MS = 2000;
// The loopback of the local servers, which only the tests that allow it reach.
const LOOPBACK = '127.0.0.1';
// eslint-disable-next-line sonarjs/no-hardcoded-ip -- a private address of the tests, refused and never contacted
const PRIVATE = '10.0.0.1';
// eslint-disable-next-line sonarjs/no-hardcoded-ip -- a public address of the tests, never contacted
const PUBLIC = '11.0.0.1';
const ACCEPT = 'application/rss+xml, application/atom+xml, application/xml;q=0.9, */*;q=0.8';
const RSS = '<rss version="2.0"><channel><item><title>Invented</title></item></channel></rss>';
const TAG = '"local-1"';

type Outcome = PressFeedsOutcome<FeedRead>;

const open = (deadlineMs = DEADLINE_MS): CallContext => ({
  deadline: toEpochMs(now() + deadlineMs),
  signal: new AbortController().signal,
});

const portOf = (server: Readonly<{ address: () => AddressInfo | string | null }>): string => {
  const address = server.address();
  return String(typeof address === 'object' && address !== null ? address.port : 0);
};

/** The warning that a refusal writes: the host and the kind of address, nothing else of the address. */
const refusal = (host: string, kind: AddressKind): string =>
  JSON.stringify({
    level: 'warn',
    message: 'The press feeds refused an address that is not public.',
    context: { host, kind },
  });

/** What a read answers that ends with no answer after `httpRequests` requests, a refused address's not counted. */
const unreachable = (httpRequests: number): Outcome => ({
  ok: false,
  error: { kind: 'unreachable' },
  call: { httpRequests, bytesReceived: 0 },
});

/** What a read answers, told by its kind, its version, the titles of its items and its call. */
const summaryOf = (outcome: Outcome) =>
  outcome.ok && outcome.value.kind === 'read'
    ? {
        version: outcome.value.version,
        titles: outcome.value.feed.items.map(({ title }) => title),
        movedTo: outcome.value.movedTo,
        call: outcome.call,
      }
    : outcome;

/** The summary of a read of `RSS` after `httpRequests` requests. */
const readRss = (httpRequests: number, version: string | null = TAG) => ({
  version,
  titles: ['Invented'],
  movedTo: null,
  call: { httpRequests, bytesReceived: RSS.length },
});

/**
 * A lookup that answers every name with the next list of `turns`, the last one again
 * once they run out, and the names it was asked, one per call. As the system's
 * resolver does, it answers the whole list only when asked for all the addresses,
 * and the first one otherwise.
 */
function lookupAnswering(...turns: readonly (readonly string[])[]) {
  const asked: string[] = [];
  const lookup: LookupFunction = (hostname, options, callback) => {
    const addresses = turns[Math.min(asked.length, turns.length - 1)] ?? [];
    asked.push(hostname);
    const [first = ''] = addresses;
    if (options.all === true) {
      callback(
        null,
        addresses.map((address) => ({ address, family: isIP(address) })),
      );
    } else {
      callback(null, first, isIP(first));
    }
  };
  return { lookup, asked };
}

/** A lookup that finds no address for any name, as the system's does for a name that does not exist. */
const notFound: LookupFunction = (hostname, _options, callback) => {
  callback(
    Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }),
    '',
  );
};

/** The adapter of a test that reaches its local server, resolving names as `options` says. */
const local = (options: Readonly<{ lookup?: LookupFunction }> = {}) =>
  createSyndicationPressFeeds({ allowedAddresses: [LOOPBACK], ...options });

/** Reads `url` through `feeds`, unconditionally. */
async function read(
  feeds: ReturnType<typeof createSyndicationPressFeeds>,
  url: string,
  ctx: CallContext = open(),
): Promise<Outcome> {
  return feeds.readFeed(ctx, { url, knownVersion: null });
}

/** An RSS 2.0 feed of `bytes` bytes, which a comment fills out. */
function feedOfBytes(bytes: number): Buffer {
  const [head, tail] = [`${RSS.slice(0, -'</rss>'.length)}<!--`, '--></rss>'];
  return Buffer.from(`${head}${'x'.repeat(bytes - head.length - tail.length)}${tail}`);
}

/** An answer of the local server: RSS in `coding`, written by `encode`. */
const coded =
  (coding: string, encode: (bytes: Buffer) => Buffer, body: Buffer = Buffer.from(RSS)) =>
  (response: ServerResponse): void => {
    response.writeHead(OK, { 'content-encoding': coding, etag: TAG }).end(encode(body));
  };

/** An answer of the local server: a redirect to `location`. */
const redirect = (location: string) => (response: ServerResponse) => {
  response.writeHead(FOUND, { location }).end();
};

/** What the local server answers, by path. */
function answers(state: Readonly<{ closed: (path: string) => void }>) {
  return new Map<string, (response: ServerResponse) => void>([
    ['/feed', (response) => response.writeHead(OK, { etag: TAG }).end(RSS)],
    ['/plain', (response) => response.writeHead(OK).end(RSS)],
    [
      '/sets-a-cookie',
      (response) => {
        response.writeHead(FOUND, { location: '/feed', 'set-cookie': 'session=made-up; Path=/' });
        response.end();
      },
    ],
    ['/to-a-private-address', redirect(`http://${PRIVATE}/feed`)],
    ['/to-an-intranet', redirect('http://intranet.test/feed')],
    ['/gzip', coded('gzip', gzipSync)],
    ['/deflate', coded('deflate', deflateSync)],
    ['/br', coded('br', brotliCompressSync)],
    ['/GZIP', coded('GZIP', gzipSync)],
    ['/x-gzip', coded('x-gzip', gzipSync)],
    ['/zstd', coded('zstd', (bytes) => bytes)],
    ['/past-bound', coded('gzip', gzipSync, feedOfBytes(MAX_FEED_BYTES + 1))],
    [
      '/redirect-with-a-body',
      (response) => {
        // A body that the server never ends: only the reader's letting go of it closes it.
        response.on('close', () => {
          state.closed('/redirect-with-a-body');
        });
        response.writeHead(FOUND, { location: '/feed' });
        response.write('Moved, and more to come.');
      },
    ],
    [
      '/silent',
      (response) => {
        // Never answered: dropped after a while, so that a request left running ends anyway.
        const timer = setTimeout(() => response.destroy(), SILENT_MS);
        response.on('close', () => {
          clearTimeout(timer);
        });
      },
    ],
  ]);
}

/**
 * A local server that records the headers of each request in `received`, by path,
 * and answers as `answers` says; a path it does not list answers 404.
 */
function localServer(received: Map<string, IncomingHttpHeaders>, closed: Set<string>): Server {
  const routes = answers({ closed: (path) => closed.add(path) });
  return createServer((request, response) => {
    const path = request.url ?? '';
    received.set(path, request.headers);
    const answer = routes.get(path);
    if (typeof answer === 'function') {
      answer(response);
    } else {
      response.writeHead(404).end();
    }
  });
}

/**
 * The port of a local TLS server that records the server name of each handshake in
 * `names`; it holds no certificate, so that every handshake fails once named.
 */
async function tlsServer(names: string[]): Promise<string> {
  const server = createTlsServer({
    SNICallback: (servername, done) => {
      names.push(servername);
      done(new Error('This test server holds no certificate.'));
    },
  });
  server.on('tlsClientError', () => undefined);
  await new Promise<void>((resolve) => server.listen(0, LOOPBACK, resolve));
  onTestFinished(async () => {
    await new Promise((resolve) => server.close(resolve));
  });
  return portOf(server);
}

/** Resolves once `closed` holds `path`, or after `CLOSE_WAIT_MS`: says which came first. */
async function hasClosed(closed: ReadonlySet<string>, path: string): Promise<boolean> {
  const started = performance.now();
  while (!closed.has(path) && performance.now() - started < CLOSE_WAIT_MS) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return closed.has(path);
}

describe('createSyndicationPressFeeds', () => {
  // What the local server received, by path, and the paths whose answer it saw close.
  const received = new Map<string, IncomingHttpHeaders>();
  const closed = new Set<string>();
  const server = localServer(received, closed);
  let port: string;
  let base: string;
  let warn: MockInstance<typeof console.warn>;

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, LOOPBACK, resolve));
    port = portOf(server);
    base = `http://${LOOPBACK}:${port}`;
  });

  beforeEach(() => {
    received.clear();
    closed.clear();
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  describe('the requests it sends', () => {
    it('[COL-02] [TRV-66] sends the headers of the read with the generic user agent, one connection per request, and no cookie, not even one that a redirect sets', async () => {
      const outcome = await read(local(), `${base}/sets-a-cookie`);

      expect(summaryOf(outcome)).toStrictEqual(readRss(2));
      expect([...received.keys()]).toStrictEqual(['/sets-a-cookie', '/feed']);
      expect({ ...received.get('/feed') }).toStrictEqual({
        accept: ACCEPT,
        'user-agent': FEED_USER_AGENT,
        'accept-encoding': 'gzip, deflate, br',
        host: `${LOOPBACK}:${port}`,
        connection: 'close',
      });
      expect(warn).not.toHaveBeenCalled();
    });

    it('[COL-02] [TRV-66] sends no credential that the address of the feed holds', async () => {
      const outcome = await read(local(), `http://reader:made-up@${LOOPBACK}:${port}/plain`);

      expect(summaryOf(outcome)).toStrictEqual(readRss(1, null));
      expect(received.get('/plain')).not.toHaveProperty('authorization');
    });

    it('[COL-41] answers unreachable, after one request, a name that does not resolve', async () => {
      const outcome = await read(
        createSyndicationPressFeeds({ lookup: notFound }),
        'https://nowhere.test/rss',
      );

      expect(outcome).toStrictEqual(unreachable(1));
      expect(warn).not.toHaveBeenCalled();
    });

    it.each([
      ['a control character', 'Mon\u{1}'],
      ['a character outside Latin-1', 'Mon\u{20AC}'],
    ])(
      '[COL-41] answers unreachable, after one request, a stored version with %s that Node refuses to send',
      async (_name, knownVersion) => {
        const outcome = await local().readFeed(open(), { url: `${base}/feed`, knownVersion });

        expect(outcome).toStrictEqual(unreachable(1));
        expect(received.size).toBe(0);
      },
    );

    it('[COL-41] stops a request that the server leaves unanswered at the deadline of the call', async () => {
      const started = performance.now();

      const outcome = await read(local(), `${base}/silent`, open(SHORT_DEADLINE_MS));

      expect(outcome).toStrictEqual(unreachable(1));
      expect(performance.now() - started).toBeLessThan(SILENT_MS);
    });

    it('[TRV-17] lets go of the connection of a redirect whose body it does not read', async () => {
      const outcome = await read(local(), `${base}/redirect-with-a-body`);

      expect(summaryOf(outcome)).toStrictEqual(readRss(2));
      await expect(hasClosed(closed, '/redirect-with-a-body')).resolves.toBe(true);
    });
  });

  describe('the bodies it decodes', () => {
    it.each(['gzip', 'deflate', 'br', 'GZIP', 'x-gzip'])(
      '[TRV-17] reads a body in the coding %s, counting its decoded bytes',
      async (coding) => {
        const outcome = await read(local(), `${base}/${coding}`);

        expect(summaryOf(outcome)).toStrictEqual(readRss(1));
      },
    );

    it('[TRV-17] answers unreadable a body in a coding that the request did not ask for', async () => {
      const outcome = await read(local(), `${base}/zstd`);

      expect(outcome).toStrictEqual({
        ok: false,
        error: { kind: 'unreadable' },
        call: { httpRequests: 1, bytesReceived: 0 },
      });
    });

    it('[TRV-17] stops reading a compressed body at the decoded chunk past the byte bound, as unreadable', async () => {
      const outcome = await read(local(), `${base}/past-bound`);

      expect(outcome).toStrictEqual({
        ok: false,
        error: { kind: 'unreadable' },
        call: { httpRequests: 1, bytesReceived: MAX_FEED_BYTES + 1 },
      });
    });
  });

  describe('the addresses it connects to', () => {
    it.each([
      ['http://127.0.0.1/', LOOPBACK, 'loopback'],
      ['http://127.0.0.1./', LOOPBACK, 'loopback'],
      ['http://2130706433/', LOOPBACK, 'loopback'],
      ['http://0x7f.1/', LOOPBACK, 'loopback'],
      ['http://017700000001/', LOOPBACK, 'loopback'],
      // eslint-disable-next-line sonarjs/no-clear-text-protocols -- an address refused before any request, whatever its protocol
      ['http://0/', '0.0.0.0', 'this-network'],
      ['http://[::1]/', '[::1]', 'loopback'],
      // eslint-disable-next-line sonarjs/no-clear-text-protocols -- an address refused before any request, whatever its protocol
      ['http://[::ffff:127.0.0.1]/', '[::ffff:7f00:1]', 'loopback'],
      // eslint-disable-next-line sonarjs/no-clear-text-protocols -- an address refused before any request, whatever its protocol
      ['http://[::ffff:169.254.169.254]/', '[::ffff:a9fe:a9fe]', 'link-local'],
      // eslint-disable-next-line sonarjs/no-clear-text-protocols -- an address refused before any request, whatever its protocol
      ['http://[64:ff9b::a9fe:a9fe]/', '[64:ff9b::a9fe:a9fe]', 'link-local'],
      // eslint-disable-next-line sonarjs/no-clear-text-protocols -- an address refused before any request, whatever its protocol
      ['http://[2002:a9fe:a9fe::]/', '[2002:a9fe:a9fe::]', 'link-local'],
      // eslint-disable-next-line sonarjs/no-hardcoded-ip -- the metadata address of a cloud host, refused and never contacted
      ['http://169.254.169.254/latest/meta-data/', '169.254.169.254', 'link-local'],
      // eslint-disable-next-line sonarjs/no-hardcoded-ip -- the container credentials address of a cloud host, refused and never contacted
      ['http://169.254.170.2/', '169.254.170.2', 'link-local'],
      ['http://[fd00:ec2::254]/', '[fd00:ec2::254]', 'unique-local'],
      // eslint-disable-next-line sonarjs/no-hardcoded-ip -- the metadata address of a cloud host, refused and never contacted
      ['http://100.100.100.200/', '100.100.100.200', 'shared'],
    ] as const)(
      '[TRV-66] refuses %s, an address that is not public, with no request sent',
      async (url, host, kind) => {
        const outcome = await read(createSyndicationPressFeeds(), url);

        expect(outcome).toStrictEqual(unreachable(0));
        expect(warn).toHaveBeenCalledExactlyOnceWith(refusal(host, kind));
      },
    );

    it('[TRV-66] refuses the loopback of a feed that a test does not allow, which receives nothing', async () => {
      const outcome = await read(createSyndicationPressFeeds(), `${base}/feed`);

      expect(outcome).toStrictEqual(unreachable(0));
      expect(received.size).toBe(0);
    });

    it('[TRV-66] logs the host of a refused address, never its credentials, path, query or fragment', async () => {
      await read(
        createSyndicationPressFeeds(),
        `https://reader:made-up@${PRIVATE}:8443/private/path?token=made-up#part`,
      );

      expect(warn).toHaveBeenCalledExactlyOnceWith(refusal(PRIVATE, 'private-use'));
    });

    it.each([
      ['a private address', 'https://intranet.test/rss', [PRIVATE]],
      ['a private address, written with a trailing dot', 'https://intranet.test./rss', [PRIVATE]],
      ['one public and one private address', 'https://intranet.test/rss', [PUBLIC, PRIVATE]],
    ])(
      '[TRV-66] refuses a name that resolves to %s, with no request sent',
      async (_case, url, answer) => {
        const { lookup, asked } = lookupAnswering(answer);
        const host = new URL(url).hostname;

        const outcome = await read(createSyndicationPressFeeds({ lookup }), url);

        expect(outcome).toStrictEqual(unreachable(0));
        expect(asked).toStrictEqual([host]);
        expect(warn).toHaveBeenCalledExactlyOnceWith(refusal(host, 'private-use'));
      },
    );

    it('[TRV-66] ends the read unreachable after one request at a redirect to a private address', async () => {
      const outcome = await read(local(), `${base}/to-a-private-address`);

      expect(outcome).toStrictEqual(unreachable(1));
      expect([...received.keys()]).toStrictEqual(['/to-a-private-address']);
      expect(warn).toHaveBeenCalledExactlyOnceWith(refusal(PRIVATE, 'private-use'));
    });

    it('[TRV-66] ends the read unreachable after one request at a redirect to a name that resolves to a private address', async () => {
      const { lookup, asked } = lookupAnswering([PRIVATE]);

      const outcome = await read(local({ lookup }), `${base}/to-an-intranet`);

      expect(outcome).toStrictEqual(unreachable(1));
      expect(asked).toStrictEqual(['intranet.test']);
      expect([...received.keys()]).toStrictEqual(['/to-an-intranet']);
      expect(warn).toHaveBeenCalledExactlyOnceWith(refusal('intranet.test', 'private-use'));
    });

    it('[TRV-66] resolves a name once for the request, connects to the address it checked, and sends the Host of the address', async () => {
      const { lookup, asked } = lookupAnswering([LOOPBACK], [PRIVATE]);

      const outcome = await read(local({ lookup }), `http://news.test:${port}/feed`);

      expect(summaryOf(outcome)).toStrictEqual(readRss(1));
      expect(asked).toStrictEqual(['news.test']);
      expect(received.get('/feed')).toMatchObject({ host: `news.test:${port}` });
      expect(warn).not.toHaveBeenCalled();
    });

    it('[TRV-66] names the host of the address, not the address it connects to, as the TLS server name', async () => {
      const names: string[] = [];
      const tlsPort = await tlsServer(names);
      const { lookup } = lookupAnswering([LOOPBACK]);

      const outcome = await read(local({ lookup }), `https://news.test:${tlsPort}/rss`);

      expect(names).toStrictEqual(['news.test']);
      expect(outcome).toStrictEqual(unreachable(1));
      expect(warn).not.toHaveBeenCalled();
    });
  });
});
