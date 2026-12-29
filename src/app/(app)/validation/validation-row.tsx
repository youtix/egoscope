import { Disclosure } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { assessmentText, CaseSetFigures } from './case-set-figures';
import { SeparateParts } from './separate-parts';

import type { RowDisplayParams } from './case-set-figures';
import type { ValidationRow } from '@/lib/stats-engine';
import type { ReactNode } from 'react';

type ValidationRowBlockProps = RowDisplayParams &
  Readonly<{
    /** The row, as the engine's `validationRows` gives it. */
    row: ValidationRow;
    /** What the row is the row of, as the screen writes it: a type, a player, a pair, the overall row or one of its sub-rows. */
    name: string;
    /**
     * Whether the terms are written as plain text, for a row after the first on the screen,
     * whose definitions the first row gives (IHM-15, CL-IHM-26).
     */
    plain: boolean;
    /** What the open block shows after its separate parts: the link of the row and its late sheets (IHM-35). */
    children?: ReactNode;
  }>;

/**
 * A row of the validation table as an expandable block, readable on a phone without
 * scrolling sideways (IHM-35, SUI-23 to SUI-27): closed, its name and its assessment, or "too
 * few tracked cases to conclude (k of 10)"; open, the figures of its testing set, each beside
 * its number of cases, then its separate parts apart from them (SUI-25), then
 * what the screen adds as `children`.
 */
export function ValidationRowBlock({
  row,
  name,
  plain,
  countsBelowCases,
  minTrackedCasesForAssessment,
  children,
}: ValidationRowBlockProps): ReactNode {
  const params = { countsBelowCases, minTrackedCasesForAssessment };
  return (
    <Disclosure
      summary={sentence('tracking.rowSummary', {
        name,
        assessment: assessmentText(row.assessment, minTrackedCasesForAssessment),
      })}
    >
      <div className="flex flex-col gap-6">
        <CaseSetFigures
          values={row}
          historicalMeanGap={row.currentHistoricalMeanGap}
          level="h3"
          plain={plain}
          definedAbove={[]}
          {...params}
        />
        <SeparateParts row={row} plain={plain} {...params} />
        {children}
      </div>
    </Disclosure>
  );
}
