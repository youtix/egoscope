// The composition of a tracked game's result and of a type proposal (TEL-13, TEL-14, TEL-23,
// CL-TEL-10, CL-TEL-16): the result content that tracking stored (tracking-and-validation.md
// §5.1), the case as `tracking.trackedCase` reads it now, and the proposed type's stored rows.

import { count, eq } from 'drizzle-orm';
import { z } from 'zod';

import { sheetOfEvent } from '@/lib/alerts';
import { eventTypes, typeOccurrences } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { ok } from '@/lib/result';
import { trackedCase } from '@/lib/tracking';
import { label, sentence, valueLabel } from '@/lib/wording';

import { factState, hasStarted, instant, messageGameOf, playerOf, present } from './compose-reads';

import type { ComposeContext, ComposeOutcome, FactRow, Reader } from './compose-reads';
import type { NewTypeProposalData, TrackedGameResultData } from './templates/data';
import type { TrackedCase } from '@/lib/tracking';

// What a message reads of the content of a transmitted result (tracking-and-validation.md §5.1).
const CONTENT = z.object({
  kind: z.enum(['indicative', 'final']),
  playerEventIds: z.array(z.number().int()),
  normalizedGap: z.number().nullable(),
  gapStatus: z.enum(['provisional', 'final']).nullable(),
  indicativeComparison: z.number().nullable(),
  caseStatus: z.enum(['awaiting_game', 'measured', 'excluded', 'not_measurable']),
  // a CaseStatusReason, or the criteria that excluded the case
  statusReason: z.string().nullable(),
  category: z.enum(['confirmed', 'refuted', 'neutral', 'no_forecast']).nullable(),
  recordedAfterTipOff: z.boolean(),
  lateForecast: z.boolean(),
  profile: z.object({
    validCount: z.number().int(),
    meanGap: z.number(),
    rangeLow: z.number(),
    rangeHigh: z.number(),
    verdictLevel: z.enum(['inconclusive', 'possible', 'probable']),
    direction: z.enum(['increase', 'decrease']).nullable(),
    verdictChanged: z.boolean(),
  }),
  noBacktestYet: z.boolean(),
});

type Content = z.infer<typeof CONTENT>;

// The reasons of a case's status that the glossary labels (CaseStatusReason, SUI-19, CL-SEN-03).
const STATUS_REASON = z.enum([
  'game_not_played_yet',
  'statistics_pending',
  'mapping_not_established',
  'baseline_building',
  'precedence_to_verify',
  'dating_to_verify',
  'no_game_within_window',
  'box_score_incomplete',
  'box_score_suspect',
  'box_score_unavailable',
  'insufficient_baseline',
  'season_not_covered',
  'precedence_not_established',
  'derived_game_missed',
]);

/**
 * What replaces the measurement of a case that has none (SUI-19): the label of its reason, or
 * of its status when the reason is the criteria that excluded it; null for a measured case.
 */
function statusReasonLabel(content: Content): string | null {
  if (content.caseStatus === 'measured') {
    return null;
  }
  const reason = STATUS_REASON.safeParse(content.statusReason);
  return reason.success
    ? valueLabel('CaseStatusReason', reason.data)
    : label('CaseStatus', content.caseStatus);
}

/** The game a result measured, as its message names it, null while none was measured. */
async function measuredGameOf(
  db: Reader,
  tracked: TrackedCase,
): Promise<TrackedGameResultData['game']> {
  const game = tracked.measuredGame ?? tracked.expectedGame;
  if (game === null) {
    return null;
  }
  const named = await messageGameOf(db, game.gameId, tracked.playerId);
  return {
    scheduledStartAt: named.scheduledStartAt,
    isStartTimeTbd: named.isStartTimeTbd,
    usDate: named.usDate,
    opponentName: named.opponentName,
  };
}

/** The screen a result points to: the sheet of one of its events and its outcome, else the case. */
async function targetOf(
  context: ComposeContext,
  content: Content,
  caseId: number,
): Promise<string> {
  for (const eventId of content.playerEventIds) {
    const sheet = await sheetOfEvent(context.db, eventId);
    if (sheet !== null) {
      return context.url(paths.alertSheet(sheet.number));
    }
  }
  return context.url(paths.case(caseId));
}

/**
 * The result of a tracked game (TEL-13, CL-TEL-16, SUI-13): the last result that tracking
 * transmitted for the case, its gap or the reason that replaces it, the profile counted with
 * it, below the case threshold when it has too few valid cases. The fact holds while the case
 * is tracked; its game is the measured one.
 */
export async function composeTrackedResult(
  context: ComposeContext,
  fact: FactRow,
): Promise<ComposeOutcome> {
  const caseId = present(fact.caseId, 'case');
  const tracked = present(await trackedCase(context.db, caseId), 'tracked case');
  const last = present(tracked.results.at(-1), 'tracked game result');
  const content = CONTENT.parse(last.content);
  const player = await playerOf(context.db, tracked.playerId);
  const game = await measuredGameOf(context.db, tracked);
  const threshold = await getParam(context.db, 'sensitivity.minValidCases');
  const { validCount } = content.profile;
  const targetUrl = await targetOf(context, content, caseId);
  return ok({
    data: {
      kind: 'tracked_game_result',
      playerName: player.name,
      game,
      result: {
        kind: content.kind,
        normalizedGap: content.normalizedGap,
        gapStatus: content.gapStatus,
        indicativeComparison: content.indicativeComparison,
        category: content.category,
        recordedAfterTipOff: content.recordedAfterTipOff,
        lateForecast: content.lateForecast,
        profile: content.profile,
        noBacktestYet: content.noBacktestYet,
      },
      statusReasonLabel: statusReasonLabel(content),
      belowThreshold: validCount < threshold ? { validCount, threshold } : null,
      targetUrl,
      validationTableUrl: context.url(paths.validationTable()),
    },
    url: targetUrl,
    facts: [factState(fact, true, hasStarted(game?.scheduledStartAt, context.now))],
  });
}

/** A stored text of a proposal, null when the detection did not keep it (CL-DET-18). */
const keptText = (text: string): string | null =>
  text === sentence('notifications.textNotKept') ? null : text;

/**
 * The name and definition a proposal message writes: as stored unless the detection did not
 * keep them, and for a type with the intimate-subject mark "sensitive event" and no
 * definition, the type being read in the app only (DSN-35).
 */
function proposedTexts(
  texts: Readonly<{ name: string; definition: string | null; isIntimateSubject: boolean }>,
): Pick<NewTypeProposalData, 'name' | 'definition'> {
  if (texts.isIntimateSubject) {
    return { name: sentence('notifications.sensitiveEvent'), definition: null };
  }
  const { name, definition } = texts;
  return { name: keptText(name), definition: definition === null ? null : keptText(definition) };
}

/**
 * A type that the detection proposes (TEL-14, CL-TEL-10, DET-16): its name and definition as
 * stored, unless they were not kept, the number of articles behind it and the instant of the
 * proposal. The fact holds while the type is still proposed, neither validated nor rejected.
 */
export async function composeProposal(
  context: ComposeContext,
  fact: FactRow,
): Promise<ComposeOutcome> {
  const typeId = present(fact.eventTypeId, 'event type');
  const [type] = await context.db
    .select({
      name: eventTypes.name,
      definition: eventTypes.definition,
      status: eventTypes.status,
      createdAt: eventTypes.createdAt,
      isIntimateSubject: eventTypes.isIntimateSubject,
    })
    .from(eventTypes)
    .where(eq(eventTypes.id, typeId));
  const { status, createdAt, ...texts } = present(type, 'event type');
  const [occurrences] = await context.db
    .select({ articles: count() })
    .from(typeOccurrences)
    .where(eq(typeOccurrences.eventTypeId, typeId));
  const typeUrl = context.url(paths.typeSheet(typeId));
  return ok({
    data: {
      kind: 'new_type_proposal',
      ...proposedTexts(texts),
      articleCount: present(occurrences, 'article count').articles,
      proposedAt: instant(createdAt),
      typeUrl,
    },
    url: typeUrl,
    facts: [factState(fact, status === 'proposed', false)],
  });
}
