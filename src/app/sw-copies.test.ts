import { describe, expect, it } from 'vitest';

import { copyEffect, inTurns, isKeptScreen, screenToKeep } from './sw-copies';

const ORIGIN = 'https://egoscope.test';
const OK = { code: 200, ok: true };
const NOT_FOUND = { code: 404, ok: false };
const SERVER_ERROR = { code: 500, ok: false };
const TEMPORARY_REDIRECT = { code: 307, ok: false };
// The worker reloads three copies at once.
const RELOADS_AT_ONCE = 3;

/** Waits until a later task, as a reload of a screen through the network does. */
async function aLaterTask(): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

// A screen that streams under its loading state, as Next.js and React write it: the first
// part, then each part that came later, in a script that moves it into place, or that leaves
// it to the browser with the digest of the error that stopped it.
const FIRST_PART = '<!DOCTYPE html><html><body><main><!--$?--><template id="B:0"></template>';
const streamed = (...later: readonly string[]): string =>
  [FIRST_PART, ...later, '</main></body></html>'].join('');
const RENDERED = streamed(
  '<div hidden id="S:0"><h1>Players</h1></div><script>$RC("B:0","S:0")</script>',
);
const REDIRECT_DIGEST = 'NEXT_REDIRECT;replace;/log-in;307;';
const REDIRECTED_AFTER_FIRST_PART = streamed(
  '<meta id="__next-page-redirect" http-equiv="refresh" content="1;url=/log-in"/>',
  `<script>$RX("B:0","${REDIRECT_DIGEST}")</script>`,
);
const REDIRECT_TAG_ALONE = streamed(
  '<meta id="__next-page-redirect" http-equiv="refresh" content="1;url=/log-in"/>',
);
const REDIRECT_DIGEST_ALONE = streamed(`<script>$RX("B:0","${REDIRECT_DIGEST}")</script>`);
const FAILED_AFTER_FIRST_PART = streamed('<script>$RX("B:0","2948317265")</script>');
const FAILED_WITHOUT_DIGEST = streamed('<script>$RX("B:0")</script>');
const FAILED_IN_FIRST_PART = '<main><!--$!--><template data-dgst="2948317265"></template></main>';
const FAILED_IN_FIRST_PART_WITHOUT_DIGEST = '<main><!--$!--><template></template></main>';
const GONE_AFTER_FIRST_PART = streamed(
  '<script>$RX("B:0","NEXT_HTTP_ERROR_FALLBACK;404")</script>',
);
const GONE_IN_FIRST_PART =
  '<main><!--$!--><template data-dgst="NEXT_HTTP_ERROR_FALLBACK;404"></template></main>';
const LEFT_TO_BROWSER_ON_PURPOSE = streamed(
  '<script>$RX("B:0","BAILOUT_TO_CLIENT_SIDE_RENDERING")</script>',
);
const LEFT_TO_BROWSER_ON_PURPOSE_IN_FIRST_PART =
  '<main><!--$!--><template data-dgst="BAILOUT_TO_CLIENT_SIDE_RENDERING"></template></main>';
const LEFT_TO_BROWSER_THEN_FAILED = streamed(
  '<script>$RX("B:0","BAILOUT_TO_CLIENT_SIDE_RENDERING")</script>',
  '<script>$RX("B:1","2948317265")</script>',
);
const NOT_KEPT = '<main><span hidden="" data-egoscope-not-kept=""></span><h1>Alert</h1></main>';

describe('the copy rules of the service worker', () => {
  it('[IHM-57] [CL-TRV-13] keeps the screens that stay readable offline alone, never another screen', () => {
    const kept = [
      '/',
      '/players',
      '/players/7',
      '/players/7/profiles/media-storm',
      '/cases/3',
      '/backtests/12',
      '/more',
      '/alerts/5',
    ];
    const notKept = [
      '/players/new',
      '/players/7/edit',
      '/cases',
      '/settings',
      '/imports/4',
      '/more/settings',
      '/a/players',
    ];

    expect(kept.filter((path) => isKeptScreen(`${ORIGIN}${path}`))).toStrictEqual(kept);
    expect(notKept.filter((path) => isKeptScreen(`${ORIGIN}${path}`))).toStrictEqual([]);
  });

  it('[IHM-57] [CL-IHM-15] keeps a screen at its own address alone, never a view of it with a query', () => {
    const views = [
      '/players?search=storm',
      '/players?status=archived&search=',
      '/players?page=2',
      '/players/7?tab=profiles',
    ];

    expect(isKeptScreen(`${ORIGIN}/players#list`)).toBe(true);
    expect(views.filter((path) => isKeptScreen(`${ORIGIN}${path}`))).toStrictEqual([]);
  });

  it('[IHM-57] [CL-IHM-15] [CL-DSN-18] replaces a copy with a screen rendered whole, a part that a component leaves to the browser on purpose included', () => {
    expect(copyEffect(OK, RENDERED)).toBe('replace');
    expect(copyEffect(OK, LEFT_TO_BROWSER_ON_PURPOSE)).toBe('replace');
    expect(copyEffect(OK, LEFT_TO_BROWSER_ON_PURPOSE_IN_FIRST_PART)).toBe('replace');
  });

  it('[CL-IHM-15] [CL-DSN-18] keeps a copy with its date through a redirect or a failure, before the stream or inside it', () => {
    const answers: readonly (readonly [Readonly<{ code: number; ok: boolean }>, string])[] = [
      [TEMPORARY_REDIRECT, ''],
      [SERVER_ERROR, 'down'],
      [OK, REDIRECTED_AFTER_FIRST_PART],
      [OK, REDIRECT_TAG_ALONE],
      [OK, REDIRECT_DIGEST_ALONE],
      [OK, FAILED_AFTER_FIRST_PART],
      [OK, FAILED_WITHOUT_DIGEST],
      [OK, FAILED_IN_FIRST_PART],
      [OK, FAILED_IN_FIRST_PART_WITHOUT_DIGEST],
      [OK, LEFT_TO_BROWSER_THEN_FAILED],
    ];

    expect(answers.map(([status, html]) => copyEffect(status, html))).toStrictEqual(
      answers.map(() => 'keep'),
    );
  });

  it('[CL-IHM-15] [IHM-57] deletes the copy of a screen whose object no longer exists, or that the device must not keep', () => {
    expect(copyEffect(NOT_FOUND, 'gone')).toBe('delete');
    expect(copyEffect(OK, GONE_AFTER_FIRST_PART)).toBe('delete');
    expect(copyEffect(OK, GONE_IN_FIRST_PART)).toBe('delete');
    expect(copyEffect(OK, NOT_KEPT)).toBe('delete');
    expect(copyEffect(OK, `${NOT_KEPT}${FAILED_AFTER_FIRST_PART}`)).toBe('delete');
  });

  it('[IHM-57] [CA-TRV-38] keeps the screen of this app that the page moved to', () => {
    expect(screenToKeep(ORIGIN, { kind: 'keep-copy', path: '/players' })).toBe(`${ORIGIN}/players`);
    expect(screenToKeep(ORIGIN, { kind: 'keep-copy', path: '/' })).toBe(`${ORIGIN}/`);
  });

  it('[CL-TRV-13] keeps nothing for a message about a screen that is not kept, of another site, or of another shape', () => {
    const messages: readonly unknown[] = [
      { kind: 'keep-copy', path: '/settings' },
      { kind: 'keep-copy', path: '/players?search=storm' },
      { kind: 'keep-copy', path: 'https://elsewhere.test/players' },
      { kind: 'keep-copy', path: '//elsewhere.test/players' },
      { kind: 'keep-copy', path: String.raw`/\elsewhere.test/players` },
      { kind: 'keep-copy', path: 7 },
      // A path that is not text, even one that would read as a kept screen once written out.
      { kind: 'keep-copy', path: ['/players'] },
      { kind: 'keep-copy' },
      { kind: 'keep-it', path: '/players' },
      { path: '/players' },
      'keep-copy',
      null,
    ];

    expect(messages.map((message) => screenToKeep(ORIGIN, message))).toStrictEqual(
      messages.map(() => null),
    );
  });

  it('[CL-IHM-15] reloads the copies three at a time, each one as soon as an earlier one ends, until every copy is done', async () => {
    const running = { now: 0, most: 0 };
    const done: string[] = [];
    const urls = ['/', '/players', '/players/7', '/cases/3', '/more'];

    await inTurns(urls, async (url) => {
      // A call past the end of the list fails at once, never loops.
      expect(urls).toContain(url);
      running.now += 1;
      running.most = Math.max(running.most, running.now);
      await aLaterTask();
      running.now -= 1;
      done.push(url);
    });

    expect(running).toStrictEqual({ now: 0, most: RELOADS_AT_ONCE });
    expect(done).toStrictEqual(urls);
  });

  it('[CL-IHM-15] runs nothing when there is no copy to reload', async () => {
    const done: string[] = [];

    const urls: readonly string[] = [];

    await inTurns(urls, async (url) => {
      expect(urls).toContain(url);
      done.push(url);
      await aLaterTask();
    });

    expect(done).toStrictEqual([]);
  });
});
