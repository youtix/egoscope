import { notFound } from 'next/navigation';

import { getDb } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { getTrend } from '@/lib/sensitivity';
import { getType } from '@/lib/taxonomy';
import { formatInstant } from '@/lib/time';
import {
  Banner,
  Card,
  DefinitionList,
  EmptyState,
  GlossaryTerm,
  LinkButton,
  StatusPill,
  Verdict,
} from '@/lib/ui';
import { formatCount, sentence } from '@/lib/wording';

import type { SwitchableCriterion, TrendDetail } from '@/lib/sensitivity';
import type { TypeDetail } from '@/lib/taxonomy';
import type { ReactNode } from 'react';

/** The glossary's label of a criterion that a type sheet can switch off (section 4.1, `DoubtfulCaseCriterion`). */
function criterionLabel(criterion: SwitchableCriterion): string {
  switch (criterion) {
    case 'playing_time_too_low': {
      return sentence('sensitivity.playingTimeTooLow');
    }
    case 'injury_return': {
      return sentence('sensitivity.injuryReturn');
    }
    case 'unusual_stakes': {
      return sentence('sensitivity.unusualStakes');
    }
    case 'opponent_strength': {
      return sentence('sensitivity.opponentStrength');
    }
    case 'co_occurring': {
      return sentence('sensitivity.coOccurring');
    }
  }
}

/** The heading of the block, whose label is the first occurrence of the term "general trend" (IHM-15). */
function TrendHeading(): ReactNode {
  return (
    <h2 className="text-lg leading-snug font-semibold">
      <GlossaryTerm term="generalTrend" />
    </h2>
  );
}

type NoTrendState = Readonly<{ title: string; reason: string; canRequestBacktest: boolean }>;

/**
 * Why a type has no trend, and whether a backtest can give it one: only a validated research
 * type, since a proposed, rejected or withdrawn type serves no calculation and a
 * calendar-derived type takes its events from the calendar (SEN-19, BKT-02, CL-BKT-03).
 */
function noTrendState(type: TypeDetail): NoTrendState {
  const noTrend = (reason: string): NoTrendState => ({
    title: sentence('sensitivity.noTrendForType'),
    reason,
    canRequestBacktest: false,
  });
  switch (type.status) {
    case 'proposed': {
      return noTrend(sentence('sensitivity.noTrendProposed'));
    }
    case 'rejected': {
      return noTrend(sentence('sensitivity.noTrendRejected'));
    }
    case 'withdrawn': {
      return noTrend(sentence('sensitivity.noTrendWithdrawn'));
    }
    case 'validated': {
      const isResearchType = type.calendarDerivation === null;
      return {
        title: sentence('sensitivity.noCaseForType'),
        reason: isResearchType
          ? sentence('sensitivity.noCaseForTypeReason')
          : sentence('sensitivity.noCaseForCalendarTypeReason'),
        canRequestBacktest: isResearchType,
      };
    }
  }
}

/** The empty state of a type with no trend, which says why and offers the backtest only where one fills it (IHM-56). */
function NoTrend({ type }: Readonly<{ type: TypeDetail }>): ReactNode {
  const { title, reason, canRequestBacktest } = noTrendState(type);
  return (
    <Card>
      <TrendHeading />
      <EmptyState
        title={title}
        reason={reason}
        action={
          canRequestBacktest ? (
            <LinkButton
              href={paths.backtestRequests()}
              label={sentence('interface.requestBacktest')}
            />
          ) : null
        }
        headingLevel="h3"
      />
    </Card>
  );
}

/** The trend of the type: its verdict with its valid cases and confidence, its distinct players, the reminder, its notices and its warning (IHM-31, IHM-48, SEN-28 to SEN-30, SEN-38, CL-SEN-13, CL-SEN-16). */
function TrendSummary({
  typeId,
  trend,
  timeZone,
}: Readonly<{ typeId: string; trend: TrendDetail; timeZone: string }>): ReactNode {
  const { values } = trend;
  const isRecalculating = trend.notices.includes('recalculating');
  const isAwaitingStatistics = trend.notices.includes('awaiting_statistics');
  return (
    <Card
      actions={
        <LinkButton
          href={paths.generalTrend(typeId)}
          label={sentence('sensitivity.openGeneralTrend')}
        />
      }
    >
      <TrendHeading />
      {trend.notices.includes('archived') && (
        <StatusPill label={sentence('sensitivity.archived')} />
      )}
      {isRecalculating && (
        <StatusPill label={sentence('sensitivity.recalculationInProgress')} tone="info" />
      )}
      {isAwaitingStatistics && (
        <StatusPill label={sentence('sensitivity.awaitingStatistics')} tone="info" />
      )}
      {(isRecalculating || isAwaitingStatistics) && (
        <p className="text-sm text-ink-muted">
          {sentence('sensitivity.lastCompleteValuesOf', {
            date: formatInstant(values.computedAt, timeZone, 'full'),
          })}
        </p>
      )}
      {trend.warnings
        .filter((warning) => warning.kind === 'confounder_not_separable')
        .map((warning) => (
          <Banner
            key={warning.kind}
            tone="warning"
            message={sentence('sensitivity.criterionSwitchedOff', {
              criterion: criterionLabel(warning.criterion),
            })}
          />
        ))}
      <Verdict
        verdict={values.verdict}
        confidence={values.profileConfidence}
        validCount={values.tally.validCount}
      />
      <DefinitionList
        items={[
          {
            term: sentence('sensitivity.distinctPlayers'),
            details: formatCount(trend.distinctPlayerCount),
          },
        ]}
      />
      <p className="text-sm text-ink-muted">{sentence('sensitivity.generalTrendReminder')}</p>
    </Card>
  );
}

/**
 * The general-trend block of the type sheet (IHM-31, IHM-56, SEN-19, SEN-28 to SEN-30,
 * SEN-38, IHM-48, SEN-36, CL-SEN-13, CL-SEN-16): the trend's verdict with its valid cases,
 * its profile confidence and its distinct players, the reminder that it describes all
 * observed players, and the link to the trend screen; marked archived for a withdrawn
 * type; marked "Recalculation in progress" or "Awaiting statistics", with the date of the
 * last complete values, while it is; with the permanent warning of a criterion switched
 * off for the type; for a type without a trend, why it has none by its state, and the
 * backtest that fills it for a validated research type only (BKT-02, CL-BKT-03). An
 * unknown type is a missing page.
 */
export async function TrendBlock({ typeId }: Readonly<{ typeId: string }>): Promise<ReactNode> {
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The general trend cannot be read: ${database.error.kind}.`);
  }
  const trend = await getTrend(database.db, { eventTypeId: typeId });
  if (trend === null) {
    const type = await getType(database.db, typeId);
    if (type === null) {
      notFound();
    }
    return <NoTrend type={type} />;
  }
  const timeZone = await getParam(database.db, 'display.timeZone');
  return <TrendSummary typeId={typeId} trend={trend} timeZone={timeZone} />;
}
