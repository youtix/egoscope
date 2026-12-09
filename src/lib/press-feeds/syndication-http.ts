// The HTTP requests of the syndication adapter (module map §2.3): Node's own HTTP
// client, one connection per request, no cookie kept or sent and no credential, the
// headers of the read and the generic user agent it names (COL-02, TRV-66). A body in
// gzip (or x-gzip, its alias, RFC 9110 section 8.4.1.3), deflate or br is decoded as it
// comes; one in any other coding keeps it, so that the read answers it unreadable. A
// request that Node refuses to build, for a header value it cannot send, is a request
// that got no answer: the send never rejects.
//
// It connects to public addresses only (@/lib/outbound-addresses), on the first request
// as on each redirect, as the link check does. An address written in the feed's address
// is checked as the URL parser gives it, before any request. A host name is resolved
// once for each request, with all its addresses, inside the lookup of the connection
// itself: one address that is not public refuses the request, and otherwise the
// connection goes to the addresses just checked, never resolved again. The Host header
// and the TLS server name stay the address's host, against which the certificate is
// checked.
import { lookup as systemLookup } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { pipeline } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

import { logger } from '@/lib/log';
import { addressJudge, checkedLookup, literalAddress } from '@/lib/outbound-addresses';

import { createFeedReader } from './syndication';

import type { FeedAnswer, FeedRequest, SendFeedRequest } from './syndication';
import type { PressFeeds } from './types';
import type { AddressKind, RefusedKind } from '@/lib/outbound-addresses';
import type { IncomingMessage } from 'node:http';
import type { LookupFunction } from 'node:net';
import type { Readable, Transform } from 'node:stream';

/** How the adapter resolves host names, and which addresses a test allows. */
type SyndicationOptions = Readonly<{
  /** The system's resolver unless a test gives its own. */
  lookup?: LookupFunction;
  /**
   * For tests only, never set by `pressFeeds()`: addresses allowed although they are
   * not public, such as the loopback of a test's own server.
   */
  allowedAddresses?: readonly string[];
}>;

/** How the adapter of one `createSyndicationPressFeeds` resolves names and judges addresses. */
type Settings = Readonly<{
  lookup: LookupFunction;
  kindOf: (address: string) => AddressKind;
}>;

/** What one request gives the read. */
type Sent = Awaited<ReturnType<SendFeedRequest>>;

// The codings a request accepts, each with the stream that decodes it.
const DECODERS: ReadonlyMap<string, () => Transform> = new Map([
  ['gzip', createGunzip],
  ['deflate', createInflate],
  ['br', createBrotliDecompress],
]);
// The codings that a request names, as it asks for them.
const ACCEPT_ENCODING = [...DECODERS.keys()].join(', ');
// Other names of a coding that the request does not ask for but reads (RFC 9110, section 8.4.1.3).
const CODING_ALIASES: ReadonlyMap<string, string> = new Map([['x-gzip', 'gzip']]);

/** Ends a read at an address that is not public, saying only its host and kind. */
function refuse(address: URL, kind: RefusedKind): Sent {
  logger.warn('The press feeds refused an address that is not public.', {
    host: address.hostname,
    kind,
  });
  return 'refused';
}

/**
 * The chunks of a body that Node reads without an encoding, each one bytes.
 * @yields {Uint8Array} Each chunk of the body, as it comes.
 */
async function* chunksOf(stream: Readable): AsyncGenerator<Uint8Array> {
  const chunks: AsyncIterable<unknown> = stream;
  for await (const chunk of chunks) {
    if (chunk instanceof Uint8Array) {
      yield chunk;
    }
  }
}

/** `stream` as a web stream, pulled one chunk at a time; cancelling it destroys the stream. */
function webBody(stream: Readable): ReadableStream<Uint8Array> {
  const chunks = chunksOf(stream);
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const next = await chunks.next();
        if (next.done === true) {
          controller.close();
        } else {
          controller.enqueue(next.value);
        }
      },
      cancel() {
        stream.destroy();
      },
    },
    { highWaterMark: 0 },
  );
}

/**
 * The answer of `response`: its body decoded when its coding is one the request
 * accepts, which its headers then no longer name; in any other coding, as it came.
 */
function answerOf(response: IncomingMessage): FeedAnswer {
  const coding = response.headers['content-encoding'];
  const coded = coding?.toLowerCase();
  const decoder =
    coded === undefined ? undefined : DECODERS.get(CODING_ALIASES.get(coded) ?? coded);
  // An error of either stream ends the decoded body, which the read then reports.
  const body = decoder === undefined ? response : pipeline(response, decoder(), () => undefined);
  const headers =
    decoder === undefined
      ? response.headers
      : { ...response.headers, 'content-encoding': undefined };
  return {
    status: Number(response.statusCode),
    headers: {
      get: (name) => {
        const value = headers[name.toLowerCase()];
        return value === undefined ? null : [value].flat().join(', ');
      },
    },
    body: webBody(body),
  };
}

/** Sends one GET of `address`, without its credentials, whose host the lookup of its connection checks. */
async function send(address: URL, request: FeedRequest, settings: Settings): Promise<Sent> {
  const sendRequest = address.protocol === 'https:' ? httpsRequest : httpRequest;
  let refused: RefusedKind | undefined;
  const lookup = checkedLookup(settings.lookup, settings.kindOf, (kind) => {
    refused = kind;
  });
  const anonymous = new URL(address);
  anonymous.username = '';
  anonymous.password = '';
  const headers = { ...request.headers, 'accept-encoding': ACCEPT_ENCODING };
  return new Promise((resolve) => {
    try {
      const outgoing = sendRequest(
        anonymous,
        { method: 'GET', headers, signal: request.signal, agent: false, lookup },
        (response) => {
          resolve(answerOf(response));
        },
      );
      outgoing.on('error', () => {
        resolve(refused === undefined ? 'unanswered' : refuse(address, refused));
      });
      outgoing.end();
    } catch {
      // Node throws at once, not through the request, for a header value it cannot send,
      // such as a stored version with a control character: the request got no answer.
      resolve('unanswered');
    }
  });
}

/** One request of a read: refused at once for an address written in it that is not public, sent otherwise. */
async function hop(request: FeedRequest, settings: Settings): Promise<Sent> {
  const address = new URL(request.address);
  const literal = literalAddress(address);
  const kind = literal === undefined ? 'public' : settings.kindOf(literal);
  return kind === 'public' ? send(address, request, settings) : refuse(address, kind);
}

/**
 * The syndication adapter of the press feeds (COL-02, COL-26, COL-41, CL-COL-19, TRV-17),
 * which connects to public addresses only, redirects included (TRV-66, CL-IMP-25).
 */
export function createSyndicationPressFeeds(options: SyndicationOptions = {}): PressFeeds {
  const settings: Settings = {
    lookup: options.lookup ?? systemLookup,
    kindOf: addressJudge(options.allowedAddresses),
  };
  return createFeedReader(async (request) => hop(request, settings));
}
