// Pins the clock of every unit test, so that no test reads the machine's date and the
// suite gives the same result on every day, at every hour and on every machine
// (CLAUDE.md, "Time"). At the start of each test file, the clock of the whole process
// stands at PINNED_EPOCH and runs at real speed from there: `Date.now()`, `new Date()`
// without an argument and `Date()` read it, and so do `now()` of @/lib/time, through
// `systemClock`, and PGlite's SQL `now()`, which reads the global `Date.now` at each
// call. Everything else of `Date` stays the native one: `Date.UTC`, `Date.parse`,
// `new Date(ms)`, `Date.prototype`, and `instanceof Date` for dates made either way.
// The pin stops at the global `Date`: an `Intl.DateTimeFormat` that formats without a
// date, and a child process that a test starts, read the machine's clock, and a date's
// `constructor` is the native `Date`, not the global one. No test relies on any of them.
// The zone is pinned beside it, in `test.env` of vitest.config.ts. Every Vitest project
// loads this file first (vitest.config.ts).

/**
 * The instant at which the clock of every test file starts: Monday 11 January 2027,
 * 14:00 UTC. It only ever moves forward. It is later than every constant that a test
 * needs in the past, which bound it from below: the latest is `SAVED_AT`, 20 November
 * 2026, of src/lib/drafts/server-check.test.ts, whose server copies take the clock's
 * instant when it stands before their own. It stands at least two hours from midnight in
 * UTC, US Eastern (09:00) and Europe/Paris (15:00), and in Pacific/Kiritimati (04:00 on
 * the 12th), the zone of the suite; in no week of a change to or from daylight saving
 * time; in the middle of a month and of the league's season 2026-27; and some weeks
 * after the constants of the tests being written in December 2026. No test relies on it
 * being this instant: the whole suite passes with the clock moved to each date of the
 * sweep of issue #586, from 10 December 2026 to 29 February 2028. A test that compares
 * with a date installs its own clock at an instant derived from its constants.
 */
export const PINNED_EPOCH = Date.parse('2027-01-11T14:00:00.000Z');

const PINNED = Symbol.for('egoscope.pinned-clock');
const NativeDate = Date;
// Bound now: fake timers may replace `performance.now`, and the pinned clock keeps
// running at real speed beneath them.
const elapsedMs = performance.now.bind(performance);
const fileStart = elapsedMs();

/** The pinned clock: PINNED_EPOCH plus the time elapsed since the test file started. */
function pinnedNow(): number {
  return PINNED_EPOCH + Math.floor(elapsedMs() - fileStart);
}

/** The native constructor, seen as one that takes any arguments. */
type DateFactory = new (...args: readonly unknown[]) => Date;
const nativeFactory: DateFactory = NativeDate;

// The global `Date`: the native constructor, except that `new Date()` without an
// argument and `Date()` read the pinned clock. Its other properties are the native
// ones, `now` included, which reads the pinned clock too.
const PinnedDate = new Proxy(NativeDate, {
  apply: (): string => new NativeDate(pinnedNow()).toString(),
  construct: (_native, args: readonly unknown[], newTarget: DateFactory): Date =>
    Reflect.construct(nativeFactory, args.length === 0 ? [pinnedNow()] : args, newTarget),
});

/** Pins the clock once per process: a second load of this file changes nothing. */
function pinOnce(): void {
  if (Reflect.has(globalThis, PINNED)) {
    return;
  }
  Reflect.set(globalThis, PINNED, true);
  // The property of the native constructor, which `Date.now` reads whichever `Date`
  // the global binding holds: the native one, the pinned one, or one that fake timers
  // made from either.
  Reflect.set(NativeDate, 'now', pinnedNow);
  // The global binding. Whoever puts the native constructor back, as fake timers do
  // when they end and restore the `Date` they found, puts back the pinned one: every
  // test runs on the fully pinned clock, whatever the code before it did.
  let globalDate: unknown = PinnedDate;
  Object.defineProperty(globalThis, 'Date', {
    configurable: true,
    enumerable: false,
    get: (): unknown => globalDate,
    set: (value: unknown) => {
      globalDate = value === NativeDate ? PinnedDate : value;
    },
  });
}

pinOnce();
