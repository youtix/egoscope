// The content of a preview, driven through `check`, which hands it the answer of every step:
// the retained coverage, the parameters in force, the instant of the check, the owner's
// decisions and everything that the digest is made of.
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, expectTypeOf, it } from 'vitest';

import { eventMessage, readResult, resultWarningMessage } from '@/lib/ai-exchange';
import {
  backtestRequests,
  createTestDatabase,
  eventCorrections,
  events,
  eventTypes,
  eventTypeStatusChanges,
  typeSheetVersions,
} from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
  leaguePlayerId,
  MEDIA_STORM,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { check } from './preview';
import { previewDigest, textDigest } from './preview-sample';

import type { CheckRefusal } from './preview';
import type { CheckDecisions, Preview } from './preview-content';
import type { ImportWarning, MessageContext, ResultWarning } from '@/lib/ai-exchange';
import type { Database } from '@/lib/db';
import type { Result } from '@/lib/result';

// The instant of every check, and the days before and after it.
const START = toEpochMs(Date.UTC(2026, 11, 1, 9));
const DAY_BEFORE_CHECK = '2026-11-30';
const DAY_AFTER_CHECK = '2026-12-02';
const PLAYER = leaguePlayerId('p04');
const DISPUTE = 'public-dispute';
const RUMOR = 'trade-rumor';
// A type that no request holds.
const CAMP = 'summer-camp';
// A type that the dispute type is split into.
const ON_COURT = 'dispute-on-court';
// The instant of the merge of the dispute type, before the check.
const MERGED_AT = new Date(Date.UTC(2026, 10, 10, 9));
// The period that the request asks and the results declare covered.
const PERIOD_START = '2020-10-01';
const PERIOD_END = '2021-06-30';
// The day of a result's event, with the days before and after it, inside the window of a
// correspondence, and a day far from them.
const EVENT_DAY = '2020-11-09';
const DAY_BEFORE = '2020-11-08';
const DAY_AFTER = '2020-11-10';
const FAR_DAY = '2021-03-01';
// A day after the end of the requested period.
const AFTER_REQUEST = '2021-07-05';
// Five days a week apart, beyond any correspondence window.
const DAYS = ['2020-11-02', EVENT_DAY, '2020-11-16', '2020-11-23', '2020-11-30'];
// The parameters set by the owner, each below its default: 3 sources, 200 characters, 2 MB.
const DRAWN = 2;
const MAX_TEXT = 80;
// The default of `events.maxDescriptionLength`.
const DEFAULT_MAX_TEXT = 200;
const MAX_MEGABYTES = 0.5;
const MAX_PASTED_BYTES = 500_000;
// The keys of format 1.0 that object literals cannot spell.
const FORMAT_VERSION = 'format_version';
const REQUEST_REFERENCE = 'request_reference';
const COVERED_TYPES = 'covered_types';
const COVERED_PERIOD = 'covered_period';
const EVENT_TYPE = 'event_type';
const PUBLIC_DATE = 'public_date';
const PUBLICATION_DATE = 'publication_date';
const INJURY_RETURN = 'injury_return';
const GAME_STAKES = 'game_stakes';
const UNVERIFIED_LEADS = 'unverified_leads';
const UNVERIFIED_NOTE = 'unverified_note';

const DESCRIPTION = 'The press covers the player for two days.';
// Every warning that a preview can hold, on the whole result and on an event.
const RESULT_WARNING_KINDS = [
  'format_or_version_missing',
  'version_normalized',
  'covered_type_repeated',
  'covered_period_time_ignored',
  'lists_missing',
  'unknown_fields',
  'events_not_sorted',
  'lead_ignored',
  'limitation_ignored',
  'limitation_citation_marker',
  'player_name_differs',
  'declared_type_not_requested',
  'covered_period_clamped',
  'other_request_to_do',
] as const satisfies readonly ResultWarning['kind'][];
const EVENT_WARNING_KINDS = [
  'type_not_declared_covered',
  'outside_declared_period',
  'non_standard_date',
  'time_ignored',
  'attached_to_surviving_type',
  'source_dropped',
  'source_outlet_or_title_missing',
  'confidence_defaulted',
  'context_defaulted',
  'possible_statistics',
  'possible_citation_marker',
  'text_too_long_ignored',
  'text_quotation_mark_ignored',
  'shared_link',
] as const satisfies readonly ImportWarning['kind'][];
const MESSAGES: MessageContext = { writeCount: String, maxSourceLeadDays: 1 };
// What a message written from a value that its text does not expect would hold.
const UNWRITTEN = /undefined|NaN|\[object/u;

const NO_DECISION: CheckDecisions = {
  mode: undefined,
  splitChoices: [],
  answers: [],
  declined: [],
  verdicts: [],
};

/** The preview of a check that gives one, or the test fails. */
function previewOf(checked: Result<Preview, CheckRefusal>): Preview {
  if (!checked.ok) {
    throw new Error(`The check refused the result: ${JSON.stringify(checked.error)}`);
  }
  return checked.value;
}

/** The warnings of an event of a preview, none for an event ignored or not recorded. */
function warningsOf(event: Preview['events'][number]): readonly ImportWarning[] {
  return 'warnings' in event ? event.warnings : [];
}

/** The text of the message of each warning of a preview of `text`, on the whole result and on its events. */
function messagesOf(text: string, preview: Preview): readonly string[] {
  const read = readResult(text, [MEDIA_STORM, DISPUTE]);
  if (!read.ok) {
    throw new Error('The result that a preview comes from is read.');
  }
  const asRead = read.result.events;
  return [
    ...preview.resultWarnings.map((warning) => resultWarningMessage(warning, MESSAGES).text),
    ...preview.events.flatMap((previewed) => {
      const { position } = previewed;
      const event = asRead[position - 1];
      if (event === undefined) {
        throw new Error('Every event of a preview has its place in the result.');
      }
      return warningsOf(previewed).map(
        (warning) => eventMessage(warning, { position, event }, MESSAGES).text,
      );
    }),
  ];
}

describe('the content of a preview', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let requestId: number;
  let reference: string;
  let importId: number;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(START));
    await insertEventType(db);
    await insertEventType(db, { id: DISPUTE, name: 'Public dispute' });
    await insertEventType(db, { id: RUMOR, name: 'Trade rumor' });
    await insertPlayer(db, { source: 'p04' });
    const earlier = await insertRequest(db, {
      playerId: PLAYER,
      overrides: { status: 'imported', importedAt: new Date(START), createdOn: '2026-10-01' },
    });
    ({ id: importId } = await insertImport(db, { request: earlier }));
    ({ id: requestId, reference } = await insertRequest(db, {
      playerId: PLAYER,
      types: [
        { eventTypeId: MEDIA_STORM, startOn: PERIOD_START, endOn: PERIOD_END },
        { eventTypeId: DISPUTE, startOn: PERIOD_START, endOn: PERIOD_END },
      ],
    }));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A media storm of a result, with one source published on its day by default. */
  type Fact = Readonly<{
    on: string;
    typeId?: string;
    sourceDays?: readonly string[];
    host?: string;
  }>;

  /** A research result of format 1.0 for the request, its members replaced by those given, one undefined being left out. */
  const pastedResult = (members: Readonly<Record<string, unknown>>): string =>
    JSON.stringify({
      format: 'egoscope-backtest',
      [FORMAT_VERSION]: '1.0',
      [REQUEST_REFERENCE]: reference,
      player: { id: PLAYER },
      [COVERED_TYPES]: [MEDIA_STORM],
      [COVERED_PERIOD]: { start: PERIOD_START, end: PERIOD_END },
      [UNVERIFIED_LEADS]: [],
      limitations: [],
      ...members,
    });

  /** A research result for the request, one media storm per fact by default, the media storm alone declared covered by default. */
  const resultText = (
    facts: readonly Fact[],
    {
      coveredTypes = [MEDIA_STORM],
      leads = [],
    }: Readonly<{ coveredTypes?: readonly string[]; leads?: readonly unknown[] }> = {},
  ): string =>
    pastedResult({
      [COVERED_TYPES]: coveredTypes,
      events: facts.map(
        ({ on, typeId = MEDIA_STORM, sourceDays = [on], host = 'news.example.com' }) => ({
          [EVENT_TYPE]: typeId,
          [PUBLIC_DATE]: on,
          description: DESCRIPTION,
          sources: sourceDays.map((day) => ({
            url: `https://${host}/${on}/${day}`,
            outlet: 'Courtside Daily',
            title: 'A day of wide coverage',
            [PUBLICATION_DATE]: day,
          })),
          context: { [INJURY_RETURN]: 'no', [GAME_STAKES]: 'normal' },
          confidence: 'high',
        }),
      ),
      [UNVERIFIED_LEADS]: leads,
    });

  const checked = async (
    text: string,
    decisions: Partial<CheckDecisions> = {},
  ): Promise<Result<Preview, CheckRefusal>> =>
    check(db, { requestId, text, decisions: { ...NO_DECISION, ...decisions } });

  /** Saves a historical event of the player on `on`, of an earlier import, and gives its identifier. */
  async function saved(on: string, eventTypeId = MEDIA_STORM): Promise<number> {
    const { id } = await insertHistoricalEvent(db, {
      playerId: PLAYER,
      originImportId: importId,
      overrides: { eventTypeId, sheetEventTypeId: eventTypeId, referenceDateOn: on },
    });
    return id;
  }

  /** Merges the dispute type into the media storm, whose merged sheet covers the union. */
  async function mergeDispute(): Promise<void> {
    await db
      .update(eventTypes)
      .set({
        status: 'withdrawn',
        withdrawalReasonKind: 'merged_into',
        mergedIntoTypeId: MEDIA_STORM,
      })
      .where(eq(eventTypes.id, DISPUTE));
    await db.insert(eventTypeStatusChanges).values({
      eventTypeId: DISPUTE,
      changedAt: MERGED_AT,
      fromStatus: 'validated',
      toStatus: 'withdrawn',
    });
    await db.insert(typeSheetVersions).values({
      eventTypeId: MEDIA_STORM,
      versionNumber: 2,
      createdAt: MERGED_AT,
      kind: 'merge',
      mergeCoversUnion: true,
      content: {},
    });
  }

  /** Cancels the request, and has another to do for the same player. */
  async function replaceRequest(): Promise<void> {
    await db
      .update(backtestRequests)
      .set({
        status: 'canceled',
        canceledAt: new Date(START),
        cancellationReasonCode: 'player_withdrawn',
      })
      .where(eq(backtestRequests.id, requestId));
    await insertRequest(db, { playerId: PLAYER });
  }

  it('[IMP-28] [IMP-29] [CL-IMP-20] takes the mode and what a replacement deletes from the declared types alone, never from a requested type that the result leaves out', async () => {
    const dispute = await saved(FAR_DAY, DISPUTE);
    await db
      .insert(eventCorrections)
      .values({ playerEventId: dispute, field: 'description' as const });
    const text = resultText([{ on: EVENT_DAY }]);

    const first = previewOf(await checked(text, { mode: 'replacement' }));
    await saved(FAR_DAY);
    const replacing = previewOf(await checked(text, { mode: 'replacement' }));

    expect(first).toMatchObject({
      mode: 'first_import',
      offeredModes: ['first_import'],
      replacement: null,
    });
    expect(replacing).toMatchObject({
      mode: 'replacement',
      offeredModes: ['addition', 'replacement'],
      replacement: { deletedCount: 1, correctedCount: 0 },
    });
  });

  it.each([
    { standing: 'proposed', columns: { status: 'proposed' } },
    {
      standing: 'withdrawn',
      columns: {
        status: 'withdrawn',
        withdrawalReasonKind: 'entered',
        withdrawalReason: 'No longer followed.',
      },
    },
  ] as const)(
    '[IMP-10] warns of a declared type that the request never held, $standing in the taxonomy',
    async ({ columns }) => {
      await insertEventType(db, { id: CAMP, name: 'Summer camp', ...columns });

      const { resultWarnings } = previewOf(
        await checked(resultText([], { coveredTypes: [MEDIA_STORM, CAMP] })),
      );

      expect(resultWarnings).toStrictEqual([
        { kind: 'declared_type_not_requested', detail: [CAMP] },
      ]);
    },
  );

  it('[IMP-03] [CL-IMP-33] changes the digest when an event alone changes, the duplicate of one saved event becoming that of another', async () => {
    const before = await saved(DAY_BEFORE);
    const after = await saved(DAY_AFTER);
    const text = resultText([{ on: EVENT_DAY }]);
    const first = previewOf(await checked(text));
    await db.update(events).set({ referenceDateOn: FAR_DAY }).where(eq(events.id, before));

    const second = previewOf(await checked(text));

    expect(first.events).toMatchObject([
      { outcome: 'duplicate_not_added', of: { playerEventId: before } },
    ]);
    expect(second.events).toMatchObject([
      { outcome: 'duplicate_not_added', of: { playerEventId: after } },
    ]);
    expect({ ...second, events: [], digest: '' }).toStrictEqual({
      ...first,
      events: [],
      digest: '',
    });
    expect(second.digest).not.toBe(first.digest);
  });

  it('[IMP-03] [IMP-23] digests the pasted text with everything else that the preview says', async () => {
    const text = resultText([{ on: EVENT_DAY }, { on: FAR_DAY }]);

    const { digest, ...said } = previewOf(await checked(text));

    expect(said.textDigest).toBe(textDigest(text));
    expect(digest).toBe(previewDigest(textDigest(text), said));
  });

  it('[IMP-23] [IMP-02] [CL-IMP-27] [IMP-15] [CL-IMP-26] draws, bounds the text and caps the leads with the parameters in force', async () => {
    await setOwnerParam(db, 'imports.spotCheckSources', DRAWN);
    await setOwnerParam(db, 'events.maxDescriptionLength', MAX_TEXT);
    await setOwnerParam(db, 'imports.maxPastedTextMegabytes', MAX_MEGABYTES);
    const lead = (length: number): unknown => ({
      [EVENT_TYPE]: MEDIA_STORM,
      description: 'x'.repeat(length),
      reason: 'No dated article found.',
    });
    const text = resultText(
      DAYS.map((on) => ({ on })),
      { leads: [lead(MAX_TEXT), lead(MAX_TEXT + 1)] },
    );

    const { spotCheck, leadsAndLimitations } = previewOf(await checked(text));

    expect(spotCheck.sample).toHaveLength(DRAWN);
    expect(leadsAndLimitations).toStrictEqual({
      leadCounts: { [MEDIA_STORM]: 1 },
      limitations: [],
      warnings: [{ kind: 'lead_ignored', detail: 2, length: MAX_TEXT + 1, maxLength: MAX_TEXT }],
    });
    expect(await checked('x'.repeat(MAX_PASTED_BYTES))).toMatchObject({
      error: { errors: [{ kind: 'no_result_found' }] },
    });
    expect(await checked('x'.repeat(MAX_PASTED_BYTES + 1))).toMatchObject({
      error: { errors: [{ kind: 'text_too_large' }] },
    });
  });

  it('[IMP-14] [IMP-25] [CL-IMP-14] judges the sources at the instant of the check, and gives each its cleaned link beside the link as written', async () => {
    const sourceDays = [DAY_BEFORE_CHECK, DAY_AFTER_CHECK];

    const preview = previewOf(
      await checked(resultText([{ on: EVENT_DAY, sourceDays, host: 'News.Example.com' }])),
    );

    const path = `${EVENT_DAY}/${DAY_BEFORE_CHECK}`;
    expect(preview.events).toMatchObject([
      {
        outcome: 'added_with_warning',
        warnings: [{ kind: 'source_dropped', position: 2, cause: 'publication_date_in_future' }],
        event: {
          sources: [
            {
              position: 1,
              url: `https://News.Example.com/${path}`,
              cleanedUrl: `https://news.example.com/${path}`,
            },
          ],
        },
      },
    ]);
  });

  it('[IMP-25] waits for the answer on each possible duplicate of an event, and makes it the duplicate of the one that is the same fact', async () => {
    const dispute = await saved(EVENT_DAY, DISPUTE);
    const rumor = await saved(EVENT_DAY, RUMOR);
    const text = resultText([{ on: EVENT_DAY }]);
    const distinct = { position: 1, playerEventId: dispute, answer: 'distinct_facts' } as const;
    const same = { position: 1, playerEventId: rumor, answer: 'same_fact' } as const;

    const waiting = previewOf(await checked(text, { answers: [distinct] }));
    const settled = previewOf(await checked(text, { answers: [distinct, same] }));

    expect(waiting.events).toMatchObject([
      {
        outcome: 'added',
        possibleDuplicates: [
          { playerEventId: dispute, answer: 'distinct_facts' },
          { playerEventId: rumor, answer: null },
        ],
      },
    ]);
    expect(waiting.tally).toMatchObject({ added: 1, awaitingAnswers: 1 });
    expect(settled.events).toMatchObject([
      { outcome: 'duplicate_not_added', of: { playerEventId: rumor } },
    ]);
    expect(settled.tally).toMatchObject({ added: 0, duplicates: 1, awaitingAnswers: 0 });
  });

  it('[IMP-20] [IMP-22] has a message for every warning that a preview can hold, on the whole result and on an event', async () => {
    expectTypeOf<
      Exclude<ResultWarning['kind'], (typeof RESULT_WARNING_KINDS)[number]>
    >().toBeNever();
    expectTypeOf<
      Exclude<ImportWarning['kind'], (typeof EVENT_WARNING_KINDS)[number]>
    >().toBeNever();
    await mergeDispute();
    await replaceRequest();
    const cited = { url: 'https://news.example.com/storm', outlet: 'Courtside Daily' };
    const flawed = {
      [EVENT_TYPE]: MEDIA_STORM,
      [PUBLIC_DATE]: `${FAR_DAY}T20:00`,
      description: 'He scored 31 points that night [1].',
      sources: [{ ...cited, [PUBLICATION_DATE]: `${FAR_DAY}T20:00Z` }, { url: 'news.example.com' }],
      context: { detail: 'x'.repeat(DEFAULT_MAX_TEXT + 1) },
      [UNVERIFIED_NOTE]: 'The "storm" was noticed.',
    };
    const merged = {
      [EVENT_TYPE]: DISPUTE,
      [PUBLIC_DATE]: EVENT_DAY,
      description: DESCRIPTION,
      sources: [{ ...cited, title: 'A dispute', [PUBLICATION_DATE]: EVENT_DAY }],
    };
    const texts = [
      pastedResult({
        format: undefined,
        [FORMAT_VERSION]: '1',
        player: { id: PLAYER, name: 'Nobody of That Name' },
        [COVERED_TYPES]: [MEDIA_STORM, MEDIA_STORM, RUMOR],
        [COVERED_PERIOD]: { start: `${PERIOD_START}T10:00`, end: AFTER_REQUEST },
        events: [flawed, merged],
        [UNVERIFIED_LEADS]: [{ [EVENT_TYPE]: MEDIA_STORM }],
        limitations: [1, 'Few archives before 2021 [2].'],
        mood: 'confident',
      }),
      pastedResult({
        [COVERED_PERIOD]: { start: PERIOD_START, end: EVENT_DAY },
        events: [flawed],
        limitations: undefined,
      }),
    ];

    const previews: Preview[] = [];
    const messages: string[] = [];
    for (const text of texts) {
      const preview = previewOf(await checked(text));
      previews.push(preview);
      messages.push(...messagesOf(text, preview));
    }

    const onResults = previews.flatMap(({ resultWarnings }) => resultWarnings);
    const onEvents = previews.flatMap((preview) =>
      preview.events.flatMap((event) => warningsOf(event)),
    );
    expect(new Set(onResults.map(({ kind }) => kind))).toStrictEqual(new Set(RESULT_WARNING_KINDS));
    expect(new Set(onEvents.map(({ kind }) => kind))).toStrictEqual(new Set(EVENT_WARNING_KINDS));
    expect(messages).toHaveLength(onResults.length + onEvents.length);
    expect(
      messages.filter((message) => message.trim() === '' || UNWRITTEN.test(message)),
    ).toStrictEqual([]);
    expect(messages).toContain(
      'The result declares as covered a type that the request does not hold: trade-rumor. Nothing to correct: that type is ignored.',
    );
  });

  it('[IMP-28] [IMP-11] [TAX-30] announces no new event only once no event awaits its split choice, which may be new', async () => {
    await saved(FAR_DAY);
    await db
      .update(eventTypes)
      .set({ status: 'withdrawn', withdrawalReasonKind: 'split_into' })
      .where(eq(eventTypes.id, DISPUTE));
    await insertEventType(db, { id: ON_COURT, name: 'On court', splitFromTypeId: DISPUTE });
    const text = resultText([{ on: EVENT_DAY, typeId: DISPUTE }]);

    const waiting = previewOf(await checked(text));
    const chosen = previewOf(
      await checked(text, { splitChoices: [{ position: 1, choice: { typeId: ON_COURT } }] }),
    );
    const ignored = previewOf(
      await checked(text, { splitChoices: [{ position: 1, choice: 'ignore' }] }),
    );

    expect(waiting).toMatchObject({
      mode: 'addition',
      noNewEvent: false,
      tally: { added: 0, awaitingSplitChoice: 1 },
    });
    expect(chosen).toMatchObject({ noNewEvent: false, tally: { added: 1 } });
    expect(ignored).toMatchObject({ noNewEvent: true, tally: { added: 0, ignored: 1 } });
  });

  it('[IMP-24] [IMP-11] asks for no confirmation because of an ignored event', async () => {
    const preview = previewOf(
      await checked(resultText([{ on: EVENT_DAY }, { on: AFTER_REQUEST }])),
    );

    expect(preview.tally).toMatchObject({ added: 1, ignored: 1, refused: 0 });
    expect(preview.confirmations).toStrictEqual([]);
  });
});
