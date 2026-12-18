import { DefinitionList, PageHeader } from '@/lib/ui';
import { formatCount, formatExpectedCount, sentence } from '@/lib/wording';

import { Pitfalls } from './pitfalls';

import type { ProfileListing } from '@/lib/sensitivity';
import type { ReactNode } from 'react';

type SectionProps = Readonly<{
  /** The section's id, which names its region. */
  id: string;
  title: string;
  children: ReactNode;
}>;

/** A titled block of the page, a region that screen readers can jump to (IHM-61). */
function Section({ id, title, children }: SectionProps): ReactNode {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h2 id={id} className="text-lg leading-snug font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** The conditional hypothesis of 00, in four short paragraphs (VUE-09). */
function Hypothesis(): ReactNode {
  return (
    <Section id="method-hypothesis" title={sentence('overview.hypothesisHeading')}>
      <p>{sentence('overview.hypothesis')}</p>
      <p>{sentence('overview.hypothesisCondition')}</p>
      <p>{sentence('overview.hypothesisGeneralTrend')}</p>
      <p>{sentence('overview.hypothesisSymmetric')}</p>
    </Section>
  );
}

/** The five known limits of 00 (VUE-09, CL-VUE-11). */
function KnownLimits(): ReactNode {
  return (
    <Section id="method-limits" title={sentence('overview.knownLimits')}>
      <ul className="flex list-disc flex-col gap-2 pl-5">
        <li>{sentence('overview.limitUnproven')}</li>
        <li>{sentence('overview.limitSmallSamples')}</li>
        <li>{sentence('overview.limitNoStoppingRule')}</li>
        <li>{sentence('overview.limitLateAlert')}</li>
        <li>{sentence('overview.limitHighStakes')}</li>
      </ul>
    </Section>
  );
}

/**
 * The two caution notes of 00 (CL-VUE-11): the chosen population, and the many profiles,
 * explained together with the number of evaluated pairs and of verdicts chance alone would
 * produce, the very figures of the profile list (SEN-41, CL-SEN-20).
 */
function CautionNotes({
  chance,
}: Readonly<{ chance: ProfileListing['expectedFalseSignals'] }>): ReactNode {
  return (
    <Section id="method-caution" title={sentence('taxonomy.fieldCautionNotes')}>
      <p>{sentence('overview.cautionChosenPopulation')}</p>
      <p>{sentence('overview.cautionManyProfiles')}</p>
      <DefinitionList
        items={[
          {
            term: sentence('overview.evaluatedPairs'),
            details: formatCount(chance.evaluatedPairCount),
          },
        ]}
      />
      <p>
        {sentence('overview.chanceVerdicts', {
          n: formatExpectedCount(chance.atLeastPossibleCount),
          m: formatExpectedCount(chance.probableCount),
        })}
      </p>
    </Section>
  );
}

/** What the rulings say of the statistics source: its rounded minutes (CL-STA-06) and its missing ejections (CL-SEN-11). */
function DataNotes(): ReactNode {
  return (
    <Section id="method-data" title={sentence('overview.dataNotesHeading')}>
      <ul className="flex list-disc flex-col gap-2 pl-5">
        <li>{sentence('overview.minutesRounded')}</li>
        <li>{sentence('sensitivity.noEjectionReported')}</li>
      </ul>
    </Section>
  );
}

/**
 * The global count of withdrawn events, with its sentence, and never a date, a player or
 * a type (DSN-29, CL-DSN-04). The region is named by the label, so that the number reads
 * as "Withdrawn events".
 */
function WithdrawnEvents({ count }: Readonly<{ count: number }>): ReactNode {
  return (
    <Section id="method-withdrawn" title={sentence('overview.withdrawnEvents')}>
      <p className="text-3xl font-semibold">{formatCount(count)}</p>
      <p className="text-ink-muted">{sentence('overview.withdrawnEventsNote')}</p>
    </Section>
  );
}

type MethodAndLimitsProps = Readonly<{
  /** The global count of withdrawn events, `withdrawnEventCount` of `@/lib/events`. */
  withdrawnCount: number;
  /** The evaluated pairs and the verdicts chance alone would produce, from `listProfiles` (SEN-41). */
  chance: ProfileListing['expectedFalseSignals'];
}>;

/**
 * The Method and limits page (VUE-09, CA-VUE-09, IHM-69, CL-VUE-11): the conditional
 * hypothesis, the five known limits, the two caution notes with the current number of
 * evaluated pairs and of verdicts chance alone would produce, the notes on the data that
 * the rulings send here, the withdrawn-events counter with its sentence, and the
 * interpretation pitfalls of 08, each one opening on demand. Every text is in plain
 * words, for a reader without statistics.
 */
export function MethodAndLimits({ withdrawnCount, chance }: MethodAndLimitsProps): ReactNode {
  return (
    <>
      <PageHeader title={sentence('interface.methodAndLimits')} />
      <Hypothesis />
      <KnownLimits />
      <CautionNotes chance={chance} />
      <DataNotes />
      <WithdrawnEvents count={withdrawnCount} />
      <Section id="method-pitfalls" title={sentence('overview.interpretationPitfalls')}>
        <Pitfalls />
      </Section>
    </>
  );
}
