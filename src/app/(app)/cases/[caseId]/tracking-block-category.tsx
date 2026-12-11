import { formatInstant } from '@/lib/time';
import { Badge, Card, GlossaryTerm, StatusPill } from '@/lib/ui';
import { definition, formatGap, label, sentence, valueLabel } from '@/lib/wording';

import { Facts, Part, TermHeading, TermSubheading } from './case-block-facts';

import type { Fact } from './case-block-facts';
import type { CategoryChange, TrackedCase } from '@/lib/tracking';
import type { ReactNode } from 'react';

type TrackingCategoryProps = Readonly<{
  tracked: Pick<TrackedCase, 'category' | 'categoryHistory'>;
  zone: string;
}>;

/** A category, or the sentence of a case that left the measured status and has none (SUI-21, SUI-22). */
function categoryText(category: CategoryChange['category']): string {
  return category === null ? sentence('tracking.noCategory') : valueLabel('CaseCategory', category);
}

/** A change of category: when, its category, and its gap with its status, provisional or final (SUI-22, SEN-37). */
function changeFact(change: CategoryChange, zone: string): Fact {
  return {
    key: `${String(change.changedAt)}-${change.category ?? 'none'}`,
    term: formatInstant(change.changedAt, zone, 'short'),
    details: (
      <>
        <span className="font-medium">{categoryText(change.category)}</span>
        {change.normalizedGap !== null && (
          <span>
            {formatGap(change.normalizedGap)}
            {change.gapStatus !== null && <> {label('GapStatus', change.gapStatus)}</>}
          </span>
        )}
      </>
    ),
  };
}

/**
 * The category of a tracked case with its history, oldest first (SUI-21, SUI-22): the
 * current category, marked provisional while the gap of its last change is, and each change
 * with its date and its gap. Nothing for a case with no category and no change.
 */
export function TrackingCategory({ tracked, zone }: TrackingCategoryProps): ReactNode {
  const { category, categoryHistory } = tracked;
  if (category === null && categoryHistory.length === 0) {
    return null;
  }
  const isProvisional = categoryHistory.at(-1)?.gapStatus === 'provisional';
  return (
    <Part name={definition('caseCategory').label}>
      <Card>
        <TermHeading>
          <GlossaryTerm term="caseCategory" />
        </TermHeading>
        <p className="flex flex-wrap items-center gap-2">
          {category === null ? (
            sentence('tracking.noCategory')
          ) : (
            <StatusPill label={valueLabel('CaseCategory', category)} />
          )}
          {isProvisional && <Badge label={label('GapStatus', 'provisional')} />}
        </p>
        {categoryHistory.length > 0 && (
          <>
            <TermSubheading>{sentence('tracking.categoryHistory')}</TermSubheading>
            <Facts facts={categoryHistory.map((change) => changeFact(change, zone))} />
          </>
        )}
      </Card>
    </Part>
  );
}
