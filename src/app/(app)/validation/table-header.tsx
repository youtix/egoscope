import { paths } from '@/lib/navigation';
import { ParameterChange } from '@/lib/screen-parts';
import { DefinitionList, GlossaryTerm, MethodNotice, PageHeader } from '@/lib/ui';
import { formatCount, sentence } from '@/lib/wording';

import type { ValidationScreen } from './queries';
import type { ReactNode } from 'react';

type TableHeaderProps = Pick<
  ValidationScreen,
  'withdrawnEventCount' | 'lastCalculationChange' | 'zone'
>;

const RULES_HEADING_ID = 'validation-reading-rules';

/** The three reading rules, always shown (SUI-28). */
function ReadingRules(): ReactNode {
  return (
    <section aria-labelledby={RULES_HEADING_ID} className="flex flex-col gap-2">
      <h2 id={RULES_HEADING_ID} className="text-lg font-semibold">
        {sentence('tracking.readingRules')}
      </h2>
      <ul className="flex list-disc flex-col gap-2 pl-5">
        <li>{sentence('tracking.ruleSmallerGap')}</li>
        <li>{sentence('tracking.ruleManyRows')}</li>
        <li>{sentence('tracking.ruleOverallRowFirst')}</li>
      </ul>
    </section>
  );
}

/**
 * The head of the validation table (IHM-35): the global count of withdrawn events with its
 * note, and never a player, a type or a date (DSN-29, CL-DSN-04); the date of the last change
 * of a calculation parameter, linked to its journal entry, or that none was made (IHM-51,
 * CL-SUI-04, CL-IHM-12); the three reading rules (SUI-28); and the short notice with its link
 * to Method and limits (IHM-50).
 */
export function TableHeader({
  withdrawnEventCount,
  lastCalculationChange,
  zone,
}: TableHeaderProps): ReactNode {
  return (
    <>
      <PageHeader title={<GlossaryTerm term="validationTable" />} />
      <DefinitionList
        items={[
          {
            term: sentence('overview.withdrawnEvents'),
            details: (
              <>
                <p className="text-xl font-semibold tabular-nums">
                  {formatCount(withdrawnEventCount)}
                </p>
                <p className="text-sm text-ink-muted">{sentence('overview.withdrawnEventsNote')}</p>
              </>
            ),
          },
          {
            term: sentence('sensitivity.lastParameterChange'),
            details:
              lastCalculationChange === null ? (
                sentence('tracking.noParameterChange')
              ) : (
                <ParameterChange
                  change={lastCalculationChange}
                  zone={zone}
                  journalPath={paths.journal}
                />
              ),
          },
        ]}
      />
      <ReadingRules />
      <MethodNotice href={paths.method()} />
    </>
  );
}
