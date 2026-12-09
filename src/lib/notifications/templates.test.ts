import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { alertSheetCaveats } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { MESSAGE_MAX_LENGTH } from '@/lib/telegram';
import { toEpochMs, toIsoDate } from '@/lib/time';
import { assertNoBettingWords } from '@/lib/wording';

import { renderMessage } from './templates';

import type {
  AlertData,
  CaseCategory,
  DigestData,
  EventDesignation,
  MessageGame,
  MessageProfile,
  TemplateData,
  TrackedGameResultData,
} from './templates/data';
import type { EpochMs } from '@/lib/time';

const PARIS = 'Europe/Paris';
const LOS_ANGELES = 'America/Los_Angeles';
const BASE = 'https://egoscope.example';
const url = (path: string): string => `${BASE}${path}`;
const utc = (day: number, hour: number, minute = 0): EpochMs =>
  toEpochMs(Date.UTC(2026, 10, day, hour, minute));
const firstLineOf = (text: string): string => text.split('\n', 1)[0] ?? '';
/** The lines of a text that hold the word "forecast". */
const forecastLines = (text: string): readonly string[] =>
  text.split('\n').filter((line) => /forecast/iu.test(line));
/** The addresses that a message links to, as its HTML writes them. */
const hrefsOf = (text: string): readonly string[] =>
  Array.from(text.matchAll(/href="(?<href>[^"]*)"/gu), (match) => match.groups?.['href'] ?? '');
/** Every absolute address that the data of a message carries. */
const addressesOf = (data: TemplateData): readonly string[] =>
  JSON.stringify(data).match(/https:\/\/egoscope\.example[^"]*/gu) ?? [];

const game = (scheduledStartAt: EpochMs, usDate: string): MessageGame => ({
  gameId: 7,
  scheduledStartAt,
  usDate: toIsoDate(usDate),
  opponentName: 'Team X',
  isHome: null,
});
// Thursday 19 November 2026, 02:00 in Paris: Wednesday evening in the US.
const THURSDAY_GAME = game(utc(19, 1), '2026-11-18');
// Wednesday 18 November 2026, 01:30 in Paris: Tuesday evening in the US.
const WEDNESDAY_GAME = game(utc(18, 0, 30), '2026-11-17');
const EVENT: EventDesignation = {
  origin: 'detected',
  typeName: 'Public humiliation',
  source: { outletName: 'A national outlet', publishedAt: utc(16, 22, 40), precision: 'exact' },
};
const PROFILE: MessageProfile = {
  meanGap: 0.83,
  rangeLow: 0.07,
  rangeHigh: 1.59,
  validCount: 7,
  historicalCount: 5,
  trackedCount: 2,
  verdictLevel: 'possible',
  direction: 'increase',
  profileConfidence: 'low',
};

const ALERT: AlertData = {
  kind: 'alert',
  sheetNumber: 14,
  playerName: 'Player A',
  events: [EVENT],
  sections: [{ typeName: 'Public humiliation', values: { kind: 'profile', profile: PROFILE } }],
  moreCount: 0,
  expectedGame: WEDNESDAY_GAME,
  caveatKinds: ['small_sample'],
  isLate: false,
  isUrgent: false,
  typeNotCovered: false,
  complementaryRequest: true,
  sheetUrl: url(paths.alertSheet(14)),
};
const RESULT: TrackedGameResultData = {
  kind: 'tracked_game_result',
  playerName: 'Player A',
  game: WEDNESDAY_GAME,
  result: {
    kind: 'final',
    normalizedGap: 1.07,
    gapStatus: 'provisional',
    indicativeComparison: null,
    category: 'confirmed',
    recordedAfterTipOff: false,
    lateForecast: false,
    profile: { ...PROFILE, verdictChanged: false },
    noBacktestYet: false,
  },
  statusReasonLabel: null,
  belowThreshold: null,
  targetUrl: url(paths.alertSheet(14)),
  validationTableUrl: url(paths.validationTable()),
};
const REQUEST_URL = url(paths.request(12));

// One message of every kind, for the rules that hold for all of them.
const EVERY_KIND: readonly TemplateData[] = [
  {
    kind: 'backtest_request_to_do',
    playerName: 'Player B',
    teamName: 'Team Z',
    event: EVENT,
    deadline: THURSDAY_GAME,
    timeRemainingMs: utc(19, 1) - utc(17, 7),
    tipOffPassed: false,
    isUrgent: false,
    requestUrl: REQUEST_URL,
  },
  {
    kind: 'deadline_changed',
    playerName: 'Player B',
    event: EVENT,
    deadline: WEDNESDAY_GAME,
    timeRemainingMs: utc(18, 0, 30) - utc(17, 4, 30),
    previousDeadlineStartAt: utc(21, 19),
    typeNotInRequest: true,
    tipOffPassed: false,
    isUrgent: false,
    requestUrl: REQUEST_URL,
  },
  {
    kind: 'deadline_reminder',
    playerName: 'Player B',
    deadline: THURSDAY_GAME,
    leadHours: 6,
    isUrgent: true,
    requestUrl: REQUEST_URL,
  },
  ALERT,
  {
    kind: 'alert_update',
    sheetNumber: 15,
    playerName: 'Player E',
    change: {
      kind: 'expected_game_changed',
      previousGame: THURSDAY_GAME,
      reason: 'postponed',
      expectedGame: game(utc(23, 0), '2026-11-22'),
    },
    sheetStatus: 'open',
    isUrgent: false,
    sheetUrl: url(paths.alertSheet(15)),
  },
  RESULT,
  {
    kind: 'new_type_proposal',
    name: 'Benching',
    definition: 'Public loss of a starting spot.',
    articleCount: 3,
    proposedAt: utc(17, 6),
    typeUrl: url(paths.typeSheet('benching')),
  },
  {
    kind: 'incident_start',
    incidentKind: 'press_source_down',
    subjects: ['A national outlet, NBA section'],
    since: utc(16, 6),
    classification: null,
    url: url(paths.pressSources()),
  },
  {
    kind: 'incident_reminder',
    incidentKind: 'quota_reached',
    subjects: ['Language model'],
    since: utc(17, 6),
    classification: {
      waitingArticles: 70,
      nearestPlayer: { playerName: 'Player C', game: THURSDAY_GAME },
      plannedResumeAt: utc(18, 6),
      cause: 'limit_reached',
    },
    url: url(paths.journal(42)),
  },
  {
    kind: 'incident_end',
    incidentKind: 'stats_source_unavailable',
    subjects: [],
    startedAt: utc(19, 5, 10),
    endedAt: utc(19, 10, 50),
    url: url(paths.journal(43)),
  },
  { kind: 'export_reminder', lastExportAt: utc(1, 9), exportUrl: url(paths.settings()) },
  {
    kind: 'pass_digest',
    title: {
      kind: 'pass',
      taskName: 'Evening collection and detection',
      passStartedAt: utc(18, 22),
    },
    lines: [{ text: 'Alert — Player A', afterTipOff: false, url: url(paths.alertSheet(14)) }],
    moreCount: 2,
    homeUrl: url(paths.home()),
  },
  {
    kind: 'quiet_hours_digest',
    title: { kind: 'quiet_hours', from: '23:00', to: '08:00' },
    lines: [{ text: 'Tracked result — Player F', afterTipOff: true, url: url(paths.case(40)) }],
    moreCount: 0,
    homeUrl: url(paths.home()),
  },
  {
    kind: 'catch_up',
    title: { kind: 'catch_up', periodStartAt: utc(18, 8), periodEndAt: utc(18, 10, 30) },
    lines: [{ text: 'Backtest to do — Player B', afterTipOff: false, url: REQUEST_URL }],
    moreCount: 0,
    homeUrl: url(paths.home()),
  },
  { kind: 'link_confirmation', settingsUrl: url(paths.notifications()) },
  { kind: 'test_message', sentAt: utc(26, 9, 15), settingsUrl: url(paths.notifications()) },
  {
    kind: 'daily_cap_reached',
    sentCount: 20,
    nextDayStartsAt: utc(26, 23),
    homeUrl: url(paths.home()),
  },
  { kind: 'chat_unlinked_notice' },
];

describe('renderMessage', () => {
  it('[TEL-08] [TEL-06] begins every kind with a first line that holds only its category and subject', () => {
    expect(EVERY_KIND.map((data) => firstLineOf(renderMessage(data, PARIS)))).toStrictEqual([
      '<b>Egoscope · Backtest to do — Player B</b>',
      '<b>Egoscope · Backtest to do — Player B, deadline changed</b>',
      "<b>Egoscope · Urgent reminder — Player B's backtest still to do</b>",
      '<b>Egoscope · Alert — Player A</b>',
      "<b>Egoscope · Update — Player E's alert</b>",
      '<b>Egoscope · Results of 1 tracked game</b>',
      '<b>Egoscope · New type proposed</b>',
      '<b>Egoscope · Incident — Press source down</b>',
      '<b>Egoscope · Incident — Quota reached — Language model</b>',
      '<b>Egoscope · Incident resolved — Stats source unavailable</b>',
      '<b>Egoscope · Incident — Export reminder</b>',
      '<b>Egoscope · Digest — Evening collection and detection, Wednesday 18 November 2026, 23:00 Paris time</b>',
      '<b>Egoscope · During quiet hours (23:00 – 08:00)</b>',
      '<b>Egoscope · Catch-up</b>',
      '<b>Egoscope · Telegram linked</b>',
      '<b>Egoscope · Test message</b>',
      '<b>Egoscope · Daily cap reached</b>',
      '<b>Egoscope · Telegram not linked</b>',
    ]);
  });

  it("[TEL-04] [CL-TEL-03] writes every clock time in the owner's zone, the zone named after it, in English", () => {
    const texts = EVERY_KIND.map((data) => renderMessage(data, LOS_ANGELES)).join('\n');

    expect(texts.match(/\d{4}, \d{2}:\d{2}/gu)).toHaveLength(23);
    expect(texts.match(/\d{4}, \d{2}:\d{2} Los Angeles time/gu)).toHaveLength(23);
    expect(texts).not.toContain('Paris');
    expect(texts.replaceAll(/[\n\u{20}-\u{7E}·—–\u{2212}]/gu, '')).toBe('');
  });

  it('[VUE-02] [TEL-05] [TEL-08] holds no betting word, "forecast" only in the alert closing line and the tracked-result terms, and no provider name', () => {
    const texts = EVERY_KIND.map((data) => renderMessage(data, PARIS));
    const forecasts = renderMessage(
      { ...RESULT, result: { ...RESULT.result, lateForecast: true, category: 'no_forecast' } },
      PARIS,
    );

    expect(() => {
      for (const text of [...texts, forecasts]) {
        assertNoBettingWords(text);
      }
    }).not.toThrow();
    expect(texts.flatMap((text) => forecastLines(text))).toStrictEqual([
      'A measure of the past, not a forecast.',
    ]);
    expect(forecastLines(forecasts)).toStrictEqual(['late forecast', 'Category: No forecast.']);
    expect(texts.join('\n')).not.toMatch(
      /groq|workers ai|cloudflare|hugging face|neon|vercel|github|espn/iu,
    );
  });

  it('[TEL-07] links every message but the unlinked notice to the absolute addresses of its data, and to nothing else', () => {
    const links = EVERY_KIND.map((data) => hrefsOf(renderMessage(data, PARIS)));
    const strangers = EVERY_KIND.map((data) =>
      hrefsOf(renderMessage(data, PARIS)).filter((href) => !addressesOf(data).includes(href)),
    );

    expect(links.map((hrefs) => hrefs.length > 0)).toStrictEqual(
      EVERY_KIND.map((data) => data.kind !== 'chat_unlinked_notice'),
    );
    expect(strangers).toStrictEqual(EVERY_KIND.map(() => []));
  });

  it('[TEL-08] escapes every value for the HTML of Telegram', () => {
    const text = renderMessage(
      { ...ALERT, playerName: 'Player <A> & "B"', sheetUrl: `${BASE}/alerts/14?from=a&to=b` },
      PARIS,
    );

    expect(firstLineOf(text)).toBe(
      '<b>Egoscope · Alert — Player &lt;A&gt; &amp; &quot;B&quot;</b>',
    );
    expect(text).toContain(
      '<a href="https://egoscope.example/alerts/14?from=a&amp;to=b">See sheet no. 14</a>',
    );
  });
});

// The longest name or other text the property draws. The schema bounds none of them:
// `players.display_name`, `event_types.name`, the outlet names and the team names only refuse
// a blank (`notBlank`). The one bound on a stored name is `events.maxDescriptionLength`, at most
// 500 (CL-TRV-16), which bounds the name and the definition of a type that the detection
// proposes; the property takes it for every name.
const NAME_MAX_LENGTH = 500;
// The characters of a name that Telegram's HTML mode escapes, up to five units more each
// (`&quot;`): at most this many in one name. At 500 characters, a backtest request, whose six
// names are the most of any message, passes the limit from 20 escaped characters in each of
// them (WORST_RECORDS), which no bound of the data prevents yet (a maximum length of names at
// entry is a later task).
const ESCAPED_PER_NAME_MAX = 16;
// The longest list of events, sections and digest lines: the largest value of
// `notifications.maxDetailedFacts` (1 to 50, H-TEL-03).
const LIST_MAX_LENGTH = 50;
// The incident subjects, which no parameter bounds: past the largest list.
const SUBJECTS_MAX_LENGTH = 4 * LIST_MAX_LENGTH;
// A digest line's text may be longer than the limit itself: the digest drops it whole.
const DIGEST_LINE_MAX_LENGTH = MESSAGE_MAX_LENGTH + 1;
// The labels of the service roles (glossary section 4.1, `ServiceRole`), which name the
// subjects of a quota reached.
const SERVICE_ROLES =
  'Hosting/Database/Stats source/Language model/News feeds/Notifications/Task trigger/Backup storage';
const SERVICE_ROLE_LABELS = SERVICE_ROLES.split('/');
// The incidents that a message announces (glossary section 9.2), but a quota reached.
const OTHER_INCIDENT_KINDS = [
  'press_source_down',
  'collection_impossible',
  'press_source_silent',
  'stats_source_unavailable',
  'stats_source_schema_changed',
  'task_not_run',
  'backup_failed',
  'logins_refused',
] as const;

/** The message of `kind` in EVERY_KIND, which the property draws over. */
const baseOf = (kind: TemplateData['kind']): TemplateData =>
  EVERY_KIND.find((data) => data.kind === kind) ?? expect.unreachable(`No ${kind} message.`);
/** The data of `base` with the values that `drawn` draws in place of its own. */
const over = <T extends TemplateData>(
  base: T,
  drawn: fc.Arbitrary<Partial<T>>,
): fc.Arbitrary<TemplateData> => drawn.map((values) => ({ ...base, ...values }));

const flag = fc.boolean();
const specials = fc.constantFrom('&', '<', '>', '"');
const escapedCharacters = fc.array(specials, { maxLength: ESCAPED_PER_NAME_MAX, size: 'max' });
const filler = fc.constantFrom('a', 'Z', 'é', ' ');

/** A text of `maxLength` characters at most, often the longest, escaped characters among them. */
function textOf(maxLength: number): fc.Arbitrary<string> {
  const length = fc.oneof(fc.constant(maxLength), fc.integer({ min: 1, max: maxLength }));
  return fc
    .tuple(length, escapedCharacters, filler)
    .map(([size, escaped, fill]) => `${escaped.join('')}${fill.repeat(size)}`.slice(0, size));
}
const name = textOf(NAME_MAX_LENGTH);
const optionalName = fc.option(name);
const listOf = <T>(item: fc.Arbitrary<T>, maxLength = LIST_MAX_LENGTH): fc.Arbitrary<T[]> =>
  fc.array(item, { maxLength, size: 'max' });

const drawnGame = name.map((opponentName): MessageGame => ({ ...THURSDAY_GAME, opponentName }));
const optionalGame = fc.option(drawnGame);
const precisions = fc.constantFrom('exact' as const, 'approximate' as const, 'none' as const);
const detected = fc
  .tuple(optionalName, name, precisions)
  .map(([typeName, outletName, precision]): EventDesignation => ({
    origin: 'detected',
    typeName,
    source: { outletName, publishedAt: utc(16, 22, 40), precision },
  }));
const fromCalendar = fc
  .tuple(name, drawnGame)
  .map(([typeName, drawn]): EventDesignation => ({ origin: 'calendar', typeName, game: drawn }));
const drawnEvent = fc.oneof(detected, fromCalendar);
const level = fc.constantFrom('possible' as const, 'probable' as const, 'inconclusive' as const);
const direction = fc.option(fc.constantFrom('increase' as const, 'decrease' as const));
const confidence = fc.constantFrom('low' as const, 'medium' as const, 'high' as const);
const verdict = fc.record({ verdictLevel: level, direction, profileConfidence: confidence });
const profiled = verdict.map((v) => ({ kind: 'profile' as const, profile: { ...PROFILE, ...v } }));
const belowThreshold = fc.option(verdict).map((drawn) => ({
  kind: 'below_threshold' as const,
  validCount: 4,
  threshold: 5,
  trend: drawn === null ? null : { ...PROFILE, ...drawn, playerCount: 12 },
}));
const sectionValues = fc.oneof(profiled, belowThreshold);
const section = fc.record({ typeName: optionalName, values: sectionValues });
const changeReasons = fc.constantFrom(
  ...(['postponed', 'brought_forward', 'canceled', 'player_did_not_play'] as const),
);
const updateChange = fc.oneof(
  drawnEvent.map((event) => ({ kind: 'new_event' as const, event })),
  fc
    .record({ previousGame: optionalGame, reason: changeReasons, expectedGame: optionalGame })
    .map((change) => ({ kind: 'expected_game_changed' as const, ...change })),
  fc
    .record({ typeName: name, game: drawnGame, reason: name })
    .map((change) => ({ kind: 'event_no_longer_applies' as const, ...change })),
);
const categories = fc.constantFrom<CaseCategory>('confirmed', 'refuted', 'neutral', 'no_forecast');
// Both gaps are given: a result has the gap of its kind unless a reason takes its place, and
// the message then writes the reason alone, so a missing gap would write no other text.
const resultFlags = fc.record({
  kind: fc.constantFrom('indicative' as const, 'final' as const),
  normalizedGap: fc.constant(1.07),
  gapStatus: fc.constantFrom('provisional' as const, 'final' as const, null),
  indicativeComparison: fc.constant(0.95),
  category: fc.option(categories),
  recordedAfterTipOff: flag,
  lateForecast: flag,
  noBacktestYet: flag,
});
const resultContent = fc
  .tuple(resultFlags, verdict, flag)
  .map(([content, drawn, verdictChanged]) => ({
    ...RESULT.result,
    ...content,
    profile: { ...RESULT.result.profile, ...drawn, verdictChanged },
  }));
// The outlets or roles of an incident, as many as may be, or the roles of a quota reached,
// each at most once, which its first line names.
const otherKinds = fc.constantFrom(...OTHER_INCIDENT_KINDS);
const manySubjects = listOf(name, SUBJECTS_MAX_LENGTH);
const outlets = fc.record({ incidentKind: otherKinds, subjects: manySubjects });
const roles = fc.subarray(SERVICE_ROLE_LABELS, { minLength: 1 });
const quota = fc.record({ incidentKind: fc.constant('quota_reached' as const), subjects: roles });
const incidentSubjects = fc.oneof(outlets, quota);
const nearestPlayer = fc.option(fc.record({ playerName: name, game: drawnGame }));
const plannedResumeAt = fc.option(fc.constant(utc(18, 6)));
const causes = fc.constantFrom(
  ...(['limit_reached', 'refused_before_limit', 'not_answering'] as const),
);
const classification = fc.option(
  fc.record({ waitingArticles: fc.nat(), nearestPlayer, plannedResumeAt, cause: causes }),
);
const startKinds = fc.constantFrom('incident_start' as const, 'incident_reminder' as const);
const incident = fc
  .tuple(incidentSubjects, startKinds, classification)
  .map(([subjects, kind, details]) => ({ ...subjects, kind, classification: details }));
const digestTitle = fc.oneof(
  name.map((taskName) => ({ kind: 'pass' as const, taskName, passStartedAt: utc(18, 22) })),
  fc.nat().map((count) => ({ kind: 'tracked_results' as const, count })),
  fc.constant({ kind: 'quiet_hours' as const, from: '23:00', to: '08:00' }),
  fc.constant({ kind: 'catch_up' as const, periodStartAt: utc(18, 8), periodEndAt: utc(18, 10) }),
);
const lineText = textOf(DIGEST_LINE_MAX_LENGTH);
const digestLine = fc.record({ text: lineText, afterTipOff: flag, url: fc.constant(REQUEST_URL) });
const marks = { isLate: flag, isUrgent: flag, typeNotCovered: flag, complementaryRequest: flag };

const eventFields = {
  playerName: name,
  event: drawnEvent,
  timeRemainingMs: fc.option(fc.constant(utc(19, 1) - utc(17, 7))),
  tipOffPassed: flag,
  isUrgent: flag,
};
const request = fc.record({ ...eventFields, teamName: optionalName, deadline: optionalGame });
const deadlineChange = fc.record({ ...eventFields, deadline: drawnGame, typeNotInRequest: flag });
const reminder = fc.record({ playerName: name, deadline: drawnGame, isUrgent: flag });
const alert = fc.record({
  playerName: name,
  events: listOf(drawnEvent),
  sections: listOf(section),
  moreCount: fc.nat(),
  expectedGame: optionalGame,
  caveatKinds: fc.subarray([...alertSheetCaveats.kind.enumValues]),
  ...marks,
});
const update = fc.record({
  sheetNumber: fc.nat(),
  playerName: name,
  change: updateChange,
  sheetStatus: fc.constantFrom('open' as const, 'closed' as const, 'canceled' as const),
  isUrgent: flag,
});
const result = fc.record({
  playerName: name,
  game: optionalGame,
  result: resultContent,
  statusReasonLabel: optionalName,
  belowThreshold: fc.option(fc.constant({ validCount: 4, threshold: 5 })),
});
const proposal = fc.record({
  name: optionalName,
  definition: optionalName,
  articleCount: fc.nat(),
});
const digest = fc.record({
  kind: fc.constantFrom<DigestData['kind']>('pass_digest', 'quiet_hours_digest', 'catch_up'),
  title: digestTitle,
  lines: listOf(digestLine),
  moreCount: fc.nat(),
});

// Every kind of message, the urgent variants, every flag and every caveat among them, over
// the instants and addresses of EVERY_KIND, which no bound concerns.
const anyMessage = fc.oneof(
  over(baseOf('backtest_request_to_do'), request),
  over(baseOf('deadline_changed'), deadlineChange),
  over(baseOf('deadline_reminder'), reminder),
  over(ALERT, alert),
  over(baseOf('alert_update'), update),
  over(RESULT, result),
  over(baseOf('new_type_proposal'), proposal),
  over(baseOf('incident_reminder'), incident),
  over(baseOf('incident_end'), incidentSubjects),
  over(baseOf('pass_digest'), digest),
  // The export reminder and the service messages, which hold no name, list or flag.
  fc.constantFrom(...EVERY_KIND),
);
const ZONES = [PARIS, LOS_ANGELES];

// The longest name that the property draws: NAME_MAX_LENGTH characters, the first
// ESCAPED_PER_NAME_MAX of them escaped.
const WORST_NAME = '"'.repeat(ESCAPED_PER_NAME_MAX).padEnd(NAME_MAX_LENGTH, 'a');
const WORST_GAME = { ...THURSDAY_GAME, opponentName: WORST_NAME };
const WORST_GAMES = { previousGame: WORST_GAME, expectedGame: WORST_GAME };
// The values that make each message of a fixed shape, which no fit bounds, the longest that the
// property draws of its kind, as measured over every value it draws for that kind: every name
// at its worst, every flag set and every option given, the event of the calendar, the reason
// and the status whose words are the longest, a number past the largest that `fc.nat` draws.
// Each message reads its own fields and none of the others. The result keeps the content of
// RESULT: the content that the property draws adds about 160 characters at most, and the result
// stays over 1,700 characters under the limit.
const WORST = {
  playerName: WORST_NAME,
  teamName: WORST_NAME,
  event: { origin: 'calendar', typeName: WORST_NAME, game: WORST_GAME },
  deadline: WORST_GAME,
  isUrgent: true,
  tipOffPassed: true,
  sheetNumber: Number.MAX_SAFE_INTEGER,
  sheetStatus: 'canceled',
  change: { kind: 'expected_game_changed', ...WORST_GAMES, reason: 'player_did_not_play' },
  game: WORST_GAME,
  statusReasonLabel: WORST_NAME,
  belowThreshold: { validCount: 4, threshold: 5 },
  name: WORST_NAME,
  definition: WORST_NAME,
  articleCount: Number.MAX_SAFE_INTEGER,
} as const;
// The worst of the backtest request, the deadline change, the reminder, the update, the result
// and the proposal, the first seven of EVERY_KIND but the alert, in both zones, which the
// property checks before its draws. With ESCAPED_PER_NAME_MAX escaped characters per name, the
// request measures 4,003 characters in Paris, 93 under the limit, and the others 3,548 at
// most; with 19, the request measures 4,093, and with 20, 4,123, over the limit.
const WORST_RECORDS = EVERY_KIND.slice(0, 7)
  .filter((data) => data !== ALERT)
  .flatMap((data) => ZONES.map((zone): [TemplateData, string] => [{ ...data, ...WORST }, zone]));

describe('the bound of every message', () => {
  it('[TEL-08] [CL-TEL-14] keeps every message of every kind within MESSAGE_MAX_LENGTH as stored, markup included', () => {
    fc.assert(
      fc.property(anyMessage, fc.constantFrom(...ZONES), (data, zone) => {
        expect(renderMessage(data, zone).length).toBeLessThanOrEqual(MESSAGE_MAX_LENGTH);
      }),
      { examples: WORST_RECORDS },
    );
  });
});
