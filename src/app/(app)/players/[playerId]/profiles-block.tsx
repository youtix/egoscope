import { coverage } from '@/lib/backtests';
import { getDb } from '@/lib/db';
import { remainingRefusalSum } from '@/lib/imports';
import { paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { getProfile, listProfiles } from '@/lib/sensitivity';
import { validatedSheets } from '@/lib/taxonomy';
import { formatDate, formatInstant, userDay } from '@/lib/time';
import {
  Card,
  EmptyState,
  GlossaryTerm,
  LinkButton,
  MeanGap,
  OriginBreakdown,
  StatusPill,
  Verdict,
} from '@/lib/ui';
import { formatCount, sentence } from '@/lib/wording';

import type { TypeCoverageEntry } from '@/lib/backtests';
import type { Database } from '@/lib/db';
import type { CalculationValues, ProfileDetail, ProfileWarning } from '@/lib/sensitivity';
import type { TypeRef } from '@/lib/taxonomy';
import type { ReactElement, ReactNode } from 'react';

/**
 * A line of the block: a type, the player's profile of it or none, and his coverage of
 * it, none for a type that the coverage never lists, a calendar-derived or withdrawn one.
 */
type BlockLine = Readonly<{
  typeId: string;
  typeName: string;
  profile: ProfileDetail | null;
  coverage: TypeCoverageEntry | undefined;
}>;

/** A line of a type of which the player has a profile. */
type ProfiledLine = BlockLine & Readonly<{ profile: ProfileDetail }>;

/** The labels of glossary terms that the lines show, whose first one opens its definition. */
type ShownTerm = 'verdict' | 'range' | 'remainingRefusals';

/**
 * What every line reads besides its own: the sum of the player's remaining refusals, the
 * owner's zone, and whether a term's label was already shown on the screen.
 */
type LineContext = Readonly<{
  refusals: number;
  timeZone: string;
  isShownBefore: (term: ShownTerm) => boolean;
}>;

/**
 * Whether a term's label was shown before on the screen: false the first time, true
 * after, so that only its first label opens its definition (IHM-15, CL-IHM-26).
 */
function firstLabels(): (term: ShownTerm) => boolean {
  const shown = new Set<ShownTerm>();
  return (term) => {
    const isShownBefore = shown.has(term);
    shown.add(term);
    return isShownBefore;
  };
}

const isBelowThreshold = (profile: ProfileDetail): boolean =>
  profile.notices.includes('below_threshold');

/**
 * Whether the coverage of an included type is incomplete (SEN-46, BKT-06, TAX-24,
 * CL-BKT-05): covered only under sheet versions older than its latest broadening, or a
 * period that ends on or after the first day of his career that no counting period holds,
 * so that a hole lies before it.
 */
function isIncomplete(entry: TypeCoverageEntry): boolean {
  const { firstUncoveredOn } = entry;
  return (
    entry.isCoveredUnderEarlierVersion ||
    (firstUncoveredOn !== null &&
      entry.coveredPeriods.some((period) => period.endOn >= firstUncoveredOn))
  );
}

/** The coverage warnings of a research type (SEN-46), none for a type that the coverage never lists (CL-JOU-23, CL-SEN-03). */
function coverageWarnings(entry: TypeCoverageEntry | undefined): readonly string[] {
  if (entry === undefined) {
    return [];
  }
  if (!entry.isIncluded) {
    return [sentence('sensitivity.typeNotCovered')];
  }
  return isIncomplete(entry) ? [sentence('sensitivity.incompleteProfile')] : [];
}

/**
 * The mention of a calendar-derived profile, in place of the coverage warnings
 * (CL-SEN-03, CL-STA-24, CL-JOU-16, CL-JOU-18); the other warnings of a profile show on
 * its detail (IHM-24).
 */
function calendarMention(warning: ProfileWarning): readonly string[] {
  if (warning.kind === 'birthday_not_recorded') {
    return [sentence('sensitivity.birthdayNotRecorded')];
  }
  if (warning.kind === 'birthday_counted_from') {
    return [sentence('sensitivity.birthdayCountedFrom', { season: warning.season })];
  }
  return warning.kind === 'team_history_from'
    ? [sentence('sensitivity.teamHistoryFrom', { season: warning.season })]
    : [];
}

/** The summary line: the profiles by verdict level, those below the case threshold, and the research types not covered (IHM-23). */
function summaryOf(lines: readonly BlockLine[]): string {
  const counted = (isCounted: (line: BlockLine) => boolean): string =>
    formatCount(lines.filter((line) => isCounted(line)).length);
  const at = (level: CalculationValues['verdict']['level']) => (line: BlockLine) =>
    line.profile !== null &&
    !isBelowThreshold(line.profile) &&
    line.profile.values.verdict.level === level;
  return sentence('sensitivity.profilesSummary', {
    probable: counted(at('probable')),
    possible: counted(at('possible')),
    inconclusive: counted(at('inconclusive')),
    below: counted((line) => line.profile !== null && isBelowThreshold(line.profile)),
    notCovered: counted((line) => line.coverage?.isIncluded === false),
  });
}

/** A mean gap with its range and valid cases (IHM-45, SEN-38), none while the values have none (CL-SEN-15). */
function meanGapOf({ gaps, tally }: CalculationValues, context: LineContext): ReactNode {
  const { meanGap, rangeLow, rangeHigh } = gaps;
  return meanGap === null || rangeLow === null || rangeHigh === null ? null : (
    <MeanGap
      meanGap={meanGap}
      rangeLow={rangeLow}
      rangeHigh={rangeHigh}
      validCount={tally.validCount}
      plain={context.isShownBefore('range')}
    />
  );
}

/** The verdict with its profile confidence and valid cases (IHM-45, SEN-38). */
function verdictOf(values: CalculationValues, context: LineContext): ReactNode {
  return (
    <Verdict
      verdict={values.verdict}
      confidence={values.profileConfidence}
      validCount={values.tally.validCount}
      plain={context.isShownBefore('verdict')}
    />
  );
}

/** The valid cases split by origin (IHM-46, CA-IHM-09, CL-IHM-24). */
const originsOf = ({ tally }: CalculationValues): ReactElement => (
  <OriginBreakdown historical={tally.historicalValidCount} tracked={tally.trackedValidCount} />
);

/**
 * A profile below the case threshold of its own calculation: inconclusive for the
 * player, his mean gap and valid cases, then the type's trend under the title that says
 * it does not describe him (SEN-30, SEN-31, CL-SEN-15).
 */
function belowThreshold(profile: ProfileDetail, context: LineContext): ReactNode {
  const { values, trend } = profile;
  const k = formatCount(values.tally.validCount);
  const n = formatCount(values.validCaseThreshold);
  return (
    <>
      <p className="font-semibold first-letter:uppercase">
        {sentence('sensitivity.inconclusiveForPlayer', { k, n })}
      </p>
      {meanGapOf(values, context)}
      {originsOf(values)}
      {trend !== null && (
        <div className="flex flex-col gap-1 rounded-lg border border-line p-3">
          <h4 className="font-semibold first-letter:uppercase">
            {sentence('sensitivity.generalTrendTitle')}
          </h4>
          {verdictOf(trend.values, context)}
          {meanGapOf(trend.values, context)}
          <p className="text-sm text-ink-muted">{sentence('sensitivity.generalTrendReminder')}</p>
        </div>
      )}
    </>
  );
}

/** The notices of a profile: archived, and a calculation under way with the date of its last complete values (SEN-19, SEN-36, IHM-48). */
function noticesOf({ notices, values }: ProfileDetail, timeZone: string): ReactNode {
  const isRecalculating = notices.includes('recalculating');
  const isAwaitingStatistics = notices.includes('awaiting_statistics');
  const date = formatInstant(values.computedAt, timeZone, 'full');
  return (
    <>
      {notices.includes('archived') && <StatusPill label={sentence('sensitivity.archived')} />}
      {isRecalculating && (
        <StatusPill label={sentence('sensitivity.recalculationInProgress')} tone="info" />
      )}
      {isAwaitingStatistics && (
        <StatusPill label={sentence('sensitivity.awaitingStatistics')} tone="info" />
      )}
      {(isRecalculating || isAwaitingStatistics) && (
        <p className="text-sm text-ink-muted">
          {sentence('sensitivity.lastCompleteValuesOf', { date })}
        </p>
      )}
    </>
  );
}

/** A type without a profile: no event found by the backtest that last covered it, or no case yet for a type that no backtest covers (IHM-56). */
function noProfile(entry: TypeCoverageEntry | undefined, timeZone: string): ReactNode {
  if (entry === undefined) {
    return <p>{sentence('sensitivity.noCaseForType')}</p>;
  }
  const [lastImportAt] = entry.coveredPeriods
    .map((period) => period.recordedAt)
    .toSorted((left, right) => right - left);
  if (lastImportAt === undefined) {
    return null;
  }
  const date = formatDate(userDay(lastImportAt, timeZone));
  return <p className="first-letter:uppercase">{sentence('interface.noEventOfType', { date })}</p>;
}

/** The warnings of a line, its coverage's first, then its calendar mentions. */
function warningsOf({ profile, coverage: entry }: BlockLine): ReactNode {
  const mentions = (profile?.warnings ?? []).flatMap((warning) => calendarMention(warning));
  const texts = [...coverageWarnings(entry), ...mentions];
  return texts.length === 0 ? null : (
    <ul className="flex flex-col gap-1 text-sm">
      {texts.map((text) => (
        <li key={text} className="first-letter:uppercase">
          {text}
        </li>
      ))}
    </ul>
  );
}

/**
 * A profile: its notices; its verdict, mean gap and valid cases, or its presentation below
 * the case threshold; its warnings; its cases on an earlier sheet version and the player's
 * remaining refusals, each while there are some (SEN-46, CL-SEN-22); and the link to its
 * detail (IHM-24).
 */
function profileParts(line: ProfiledLine, context: LineContext): ReactNode {
  const { profile } = line;
  const { values, earlierVersionCaseCount: earlier } = profile;
  return (
    <>
      {noticesOf(profile, context.timeZone)}
      {isBelowThreshold(profile) ? (
        belowThreshold(profile, context)
      ) : (
        <>
          {verdictOf(values, context)}
          {meanGapOf(values, context)}
          {originsOf(values)}
        </>
      )}
      {warningsOf(line)}
      {earlier > 0 && (
        <p className="flex flex-wrap gap-x-2 text-sm">
          <span>{sentence('sensitivity.earlierVersionCases')}</span>
          <span>{formatCount(earlier)}</span>
        </p>
      )}
      {context.refusals > 0 && (
        <p className="flex flex-wrap gap-x-2 text-sm">
          <GlossaryTerm
            term="remainingRefusals"
            plain={context.isShownBefore('remainingRefusals')}
          />
          <span>{formatCount(context.refusals)}</span>
        </p>
      )}
      <LinkButton
        href={paths.profile(profile.playerId, profile.eventTypeId)}
        label={sentence('sensitivity.openProfile', { type: line.typeName })}
      />
    </>
  );
}

/** One line of the block, named by its type: its profile, or why it has none and its warnings (IHM-23). */
function lineItem(line: BlockLine, context: LineContext): ReactElement {
  const { profile } = line;
  const id = `profiles-block-${line.typeId}`;
  return (
    <li key={id} aria-labelledby={id} className="flex flex-col gap-2 border-t border-line pt-4">
      <h3 id={id} className="text-base font-semibold">
        {line.typeName}
      </h3>
      {profile === null ? (
        <>
          {noProfile(line.coverage, context.timeZone)}
          {warningsOf(line)}
        </>
      ) : (
        profileParts({ ...line, profile }, context)
      )}
    </li>
  );
}

/** The lines of the validated types and the archived profiles, each with its profile and his coverage of its type, and what every line reads. */
async function blockData(db: Database, playerId: string) {
  const [types, listing, covered, refusals, timeZone] = await Promise.all([
    validatedSheets(db, 'calculation'),
    listProfiles(db, { playerId }),
    coverage(db, playerId),
    remainingRefusalSum(db, playerId),
    getParam(db, 'display.timeZone'),
  ]);
  const archived = listing.profiles.filter((line) => line.isArchived);
  const archivedTypeIds = new Set(archived.map((line) => line.eventTypeId));
  const lineOf = async ({ id, name }: TypeRef): Promise<BlockLine> => ({
    typeId: id,
    typeName: name,
    profile: await getProfile(db, { playerId, eventTypeId: id }),
    coverage: covered.find((entry) => entry.eventTypeId === id),
  });
  const shown = types.filter((type) => !archivedTypeIds.has(type.id));
  const archivedTypes = archived.map((line) => ({ id: line.eventTypeId, name: line.typeName }));
  const context: LineContext = { refusals, timeZone, isShownBefore: firstLabels() };
  return {
    lines: await Promise.all(shown.map(async (type) => lineOf(type))),
    archived: await Promise.all(archivedTypes.map(async (type) => lineOf(type))),
    context,
  };
}

/**
 * The profiles block of the player page (IHM-23, IHM-45, IHM-46, SEN-19, SEN-31,
 * SEN-46, CL-JOU-23, CL-SEN-03, CL-SEN-22): a summary line, then one line per validated
 * type in the order of the taxonomy, whatever its verdict, with the verdict, the mean
 * gap with its range, the valid cases split by origin and the profile confidence, or,
 * below the case threshold, "inconclusive for this player" and the type's general trend
 * under its own title; the coverage warnings of a research type and the mentions of a
 * calendar-derived one; and the archived profiles apart, each marked archived.
 */
export async function ProfilesBlock({
  playerId,
}: Readonly<{ playerId: string }>): Promise<ReactNode> {
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The profiles cannot be read: ${database.error.kind}.`);
  }
  const { lines, archived, context } = await blockData(database.db, playerId);
  return (
    <Card title={sentence('interface.profiles')}>
      {lines.length === 0 ? (
        <EmptyState
          title={sentence('interface.noValidatedType')}
          reason={sentence('backtests.noRequestPossible')}
          headingLevel="h3"
        />
      ) : (
        <>
          <p>{summaryOf(lines)}</p>
          <ul className="flex flex-col gap-4">{lines.map((line) => lineItem(line, context))}</ul>
        </>
      )}
      {archived.length > 0 && (
        <>
          <h3 className="text-lg font-semibold">{sentence('sensitivity.archived')}</h3>
          <ul className="flex flex-col gap-4">{archived.map((line) => lineItem(line, context))}</ul>
        </>
      )}
    </Card>
  );
}
