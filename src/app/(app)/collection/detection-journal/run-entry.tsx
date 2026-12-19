import { formatInstant } from '@/lib/time';
import { DefinitionList } from '@/lib/ui';
import { formatCount, sentence } from '@/lib/wording';

import type { DetectionCounters, DetectionJournalEntry } from '@/lib/detection';
import type { SentenceKey } from '@/lib/wording';
import type { ReactNode } from 'react';

type CounterKey = keyof DetectionCounters;

/** A group of counters that count in one unit, its label and its counters in the order of DET-55. */
type CounterGroup = Readonly<{
  unit: SentenceKey;
  counters: readonly (readonly [CounterKey, SentenceKey])[];
}>;

// The counters by unit (CL-DET-25): per article, per fact, then the quota in calls. The
// facts below the coverage threshold (CL-DET-27) count per fact, beside those below the
// detection threshold.
const COUNTER_GROUPS = [
  {
    unit: 'detection.perArticle',
    counters: [
      ['articlesReceived', 'detection.articlesReceived'],
      ['articlesNotPrefilteredIn', 'detection.articlesNotPrefilteredIn'],
      ['articlesClassified', 'detection.articlesClassified'],
      ['articlesClassifiedWithoutFact', 'detection.articlesClassifiedWithoutFact'],
      ['articlesFailed', 'detection.articlesFailed'],
      ['articlesStillQueued', 'detection.articlesStillQueued'],
    ],
  },
  {
    unit: 'detection.perFact',
    counters: [
      ['factsAttachedToExistingEvent', 'detection.factsAttachedToExistingEvent'],
      ['factsBelowThreshold', 'detection.factsBelowThreshold'],
      ['factsBelowCoverageThreshold', 'detection.factsBelowCoverageThreshold'],
      ['factsOld', 'detection.factsOld'],
      ['factsAlreadyReportedByBacktest', 'detection.factsAlreadyReportedByBacktest'],
      ['proposalsSubmitted', 'detection.proposalsSubmitted'],
      ['occurrencesAdded', 'detection.occurrencesAdded'],
      ['descriptionsReplaced', 'detection.descriptionsReplaced'],
      ['eventsCreated', 'detection.eventsCreated'],
    ],
  },
  {
    unit: 'detection.calls',
    counters: [
      ['quotaCallsUsed', 'detection.quotaCallsUsed'],
      ['quotaCallsLeft', 'detection.quotaCallsLeft'],
    ],
  },
] as const satisfies readonly CounterGroup[];

// The names of the two tasks whose runs write an entry (DET-55, DET-10).
const TASK_NAMES = {
  detection: 'detection.taskDetection',
  'classification-resume': 'detection.taskClassificationResume',
} as const satisfies Readonly<Record<DetectionJournalEntry['taskKey'], SentenceKey>>;

/** A counter as the screen writes it: a count, or "Not known" for the calls left that no answer gave. */
function counterText(value: number | null): string {
  return value === null ? sentence('detection.quotaLeftUnknown') : formatCount(value);
}

/**
 * One entry of the detection journal (DET-55, CA-DET-33, CL-DET-25): the task that ran and
 * when it started, in the owner's zone that the screen names once, then its counters, in
 * one group per unit, each group labeled with its unit.
 */
export function RunEntry({
  entry,
  zone,
}: Readonly<{ entry: DetectionJournalEntry; zone: string }>): ReactNode {
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <p className="font-medium">
        {sentence('detection.journalRunStarted', {
          task: sentence(TASK_NAMES[entry.taskKey]),
          at: formatInstant(entry.startedAt, zone, 'short'),
        })}
      </p>
      {COUNTER_GROUPS.map((group) => (
        <div
          key={group.unit}
          role="group"
          aria-label={sentence(group.unit)}
          className="flex flex-col gap-2"
        >
          <p className="text-sm font-semibold">{sentence(group.unit)}</p>
          <DefinitionList
            items={group.counters.map(([key, label]) => ({
              term: sentence(label),
              details: counterText(entry.counters[key]),
            }))}
          />
        </div>
      ))}
    </div>
  );
}
