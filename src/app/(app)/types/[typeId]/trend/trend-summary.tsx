import { notFound } from 'next/navigation';

import { paths } from '@/lib/navigation';
import { noTrendState, ParameterChange, ProfileTally } from '@/lib/screen-parts';
import { formatInstant } from '@/lib/time';
import { Card, DefinitionList, EmptyState, GlossaryTerm, LinkButton, MethodNotice } from '@/lib/ui';
import { formatCount, sentence } from '@/lib/wording';

import { screenContext, trendScreen } from './queries';
import { TrendFigures } from './trend-summary-figures';
import { TrendNotices } from './trend-summary-notices';

import type { ShownTrend, TrendScreen } from './queries';
import type { TrendDetail } from '@/lib/sensitivity';
import type { TypeDetail } from '@/lib/taxonomy';
import type { DefinitionItem } from '@/lib/ui';
import type { ReactNode } from 'react';

/** The type that the screen is about, by its name. */
function TypeName({ type }: Readonly<{ type: TypeDetail }>): ReactNode {
  return (
    <DefinitionList
      items={[{ key: 'type', term: <GlossaryTerm term="eventType" />, details: type.sheet.name }]}
    />
  );
}

/** Why the type has no trend, and the backtest that gives it one only where one can (IHM-56, SEN-19, CL-BKT-03). */
function NoTrend({ type }: Readonly<{ type: TypeDetail }>): ReactNode {
  const { title, reason, canRequestBacktest } = noTrendState(type);
  return (
    <Card>
      <TypeName type={type} />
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
      />
    </Card>
  );
}

/** The case threshold that the calculation applied, the date of the calculation and that of the last parameter change (SEN-20, IHM-51). */
function calculationFacts(trend: TrendDetail, zone: string): readonly DefinitionItem[] {
  const { values, lastCalculationChange: change } = trend;
  return [
    {
      term: sentence('sensitivity.caseThreshold'),
      details: formatCount(values.validCaseThreshold),
    },
    {
      term: sentence('sensitivity.lastCalculation'),
      details: formatInstant(values.computedAt, zone, 'short'),
    },
    ...(change === null
      ? []
      : [
          {
            term: sentence('sensitivity.lastParameterChange'),
            details: <ParameterChange change={change} zone={zone} journalPath={paths.journal} />,
          },
        ]),
  ];
}

/** A trend as a profile: its state and its figures, its tally, then its calculation and the method notice (SEN-28, IHM-48, IHM-50). */
function TrendCards({
  type,
  shown,
  zone,
}: Readonly<{ type: TypeDetail; shown: ShownTrend; zone: string }>): ReactNode {
  const { trend } = shown;
  return (
    <div className="flex flex-col gap-6">
      <Card>
        <TypeName type={type} />
        <TrendNotices trend={trend} zone={zone} />
        <TrendFigures shown={shown} />
      </Card>
      <ProfileTally values={trend.values} />
      <Card>
        <DefinitionList items={calculationFacts(trend, zone)} />
        <MethodNotice href={paths.method()} />
      </Card>
    </div>
  );
}

/**
 * The summary of a type's general trend, presented as a profile (SEN-28 to SEN-31, SEN-46,
 * IHM-45, IHM-46, IHM-48, IHM-50, IHM-51): the type; the trend's notices and warning; the
 * reminder that it describes all observed players; its figures; its tally; and its
 * calculation; or why the type has no trend (IHM-56). `zone` is the owner's, in which every
 * date is written.
 */
export function TrendSummaryView({
  screen: { type, shown },
  zone,
}: Readonly<{ screen: TrendScreen; zone: string }>): ReactNode {
  return shown === null ? (
    <NoTrend type={type} />
  ) : (
    <TrendCards type={type} shown={shown} zone={zone} />
  );
}

/**
 * The summary of the general trend of the type that the address names, read for the request
 * (SEN-28); an address that names no type shows "This item no longer exists" (CL-IHM-19).
 */
export async function TrendSummary({ typeId }: Readonly<{ typeId: string }>): Promise<ReactNode> {
  const { db, zone } = await screenContext();
  const screen = await trendScreen(db, typeId);
  if (screen === null) {
    notFound();
  }
  return <TrendSummaryView screen={screen} zone={zone} />;
}
