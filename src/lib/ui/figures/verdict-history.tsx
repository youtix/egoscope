import { useId } from 'react';

import { Card } from '../card';
import { DefinitionList } from '../definition-list';
import { EmptyState } from '../empty-state';
import { labelOf, LEVEL_BELOW } from './case-list';

import type { CaseListLabel, FigureHeadingLevel } from './case-list';
import type { ReactNode } from 'react';

/** A verdict and a profile confidence, as the wording module wrote them: "possible, increase" and "Medium". */
export type VerdictHistoryState = Readonly<{ verdict: string; confidence: string }>;

/** One change of the history: its date as written, the values before and after it, and its cause (SEN-37). */
export type VerdictHistoryEntry = Readonly<{
  key: string;
  changedAt: string;
  before: VerdictHistoryState;
  after: VerdictHistoryState;
  cause: string;
}>;

export type VerdictHistoryProps = Readonly<{
  heading: string;
  /** The level of the history's heading in the screen's outline; the empty state's comes one below. */
  headingLevel?: FigureHeadingLevel;
  /**
   * The labels of the facts of a change: the verdict and the profile confidence, each
   * as its glossary term, the words that set the old value apart from the new one, and
   * the cause. The first change writes the terms as given; every later one writes them
   * plain, so that each definition opens from its first label alone (CL-IHM-26).
   */
  labels: Readonly<{
    verdict: CaseListLabel;
    confidence: CaseListLabel;
    before: string;
    after: string;
    cause: string;
  }>;
  /** The changes, in the order the screen gives them. */
  entries: readonly VerdictHistoryEntry[];
  /** What the history shows before any change, and why (IHM-56). */
  empty: Readonly<{ title: string; reason: string }>;
}>;

type Change = Readonly<{ before: string; after: string }>;

/** The old and the new value of a fact, one per line, each after its word. */
function BeforeAfter({ words, values }: Readonly<{ words: Change; values: Change }>): ReactNode {
  return (
    <span className="flex flex-col">
      <span>
        <span className="text-ink-muted">{words.before}</span> <span>{values.before}</span>
      </span>
      <span>
        <span className="text-ink-muted">{words.after}</span> <span>{values.after}</span>
      </span>
    </span>
  );
}

/**
 * The verdict history of a profile or a trend: each change of its verdict or its
 * profile confidence, dated, with the old and the new values and the cause in words
 * (SEN-37), in a list named by its heading, or why it holds none yet (IHM-56). Every
 * text comes written in its props.
 */
export function VerdictHistory({
  heading,
  headingLevel = 'h2',
  labels,
  entries,
  empty,
}: VerdictHistoryProps): ReactNode {
  const words = { before: labels.before, after: labels.after };
  const headingId = useId();
  return (
    <Card title={<span id={headingId}>{heading}</span>} headingLevel={headingLevel}>
      {entries.length === 0 ? (
        <EmptyState
          title={empty.title}
          reason={empty.reason}
          headingLevel={LEVEL_BELOW[headingLevel]}
        />
      ) : (
        <ol aria-labelledby={headingId} className="flex flex-col gap-4">
          {entries.map(({ key, changedAt, before, after, cause }, index) => {
            const isLater = index > 0;
            const termOf = (label: CaseListLabel): ReactNode =>
              labelOf(isLater ? { ...label, plain: true } : label);
            return (
              <li
                key={key}
                className="flex flex-col gap-3 border-t border-line pt-4 first:border-t-0 first:pt-0"
              >
                <p className="font-semibold">{changedAt}</p>
                <DefinitionList
                  items={[
                    {
                      key: 'verdict',
                      term: termOf(labels.verdict),
                      details: (
                        <BeforeAfter
                          words={words}
                          values={{ before: before.verdict, after: after.verdict }}
                        />
                      ),
                    },
                    {
                      key: 'confidence',
                      term: termOf(labels.confidence),
                      details: (
                        <BeforeAfter
                          words={words}
                          values={{ before: before.confidence, after: after.confidence }}
                        />
                      ),
                    },
                    { term: labels.cause, details: cause },
                  ]}
                />
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}
