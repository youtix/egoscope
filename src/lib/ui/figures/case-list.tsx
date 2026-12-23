import { useId } from 'react';

import { Badge } from '../badge';
import { Card } from '../card';
import { DefinitionList } from '../definition-list';
import { EmptyState } from '../empty-state';
import { FilterForm } from '../filter-form';
import { Heading } from '../heading';
import { TextLink } from '../link-button';
import { DrillDownLink } from './drill-down-link';
import { GlossaryTerm } from './glossary-term';

import type { DefinitionItem } from '../definition-list';
import type { FilterFormProps } from '../filter-form';
import type { HeadingLevel } from '../heading';
import type { Href } from '../link-button';
import type { DefinedTerm } from '@/lib/wording';
import type { ReactNode } from 'react';

/**
 * A label of the list: its words, and the glossary term that it names, if any, whose
 * first label on the screen opens the definition and whose later ones are `plain`
 * (IHM-15, CL-IHM-26). The screen decides which label is the first.
 */
export type CaseListLabel = Readonly<{ text: string; term?: DefinedTerm; plain?: boolean }>;

/** A fact of a case: its label, its values one per line, and the marks that qualify them. */
export type CaseListFact = Readonly<{
  key: string;
  label: CaseListLabel;
  /** The values as the wording and time modules wrote them: a game, then its opponent. */
  values: readonly string[];
  /** The marks of the values, such as "partial" or "uncertain precedence" (SEN-40). */
  marks: readonly string[];
}>;

/** An event of a case: its date or instant as written, and its short description (IHM-24). */
export type CaseListEvent = Readonly<{ key: string; when: string; description: string }>;

/** A case of the list, which opens its page from its link and from its gap (IHM-24, IHM-52). */
export type CaseListItem<C extends string> = Readonly<{
  key: string;
  href: Href<C>;
  events: readonly CaseListEvent[];
  facts: readonly CaseListFact[];
  /** Its normalized gap with its marks, such as "Provisional", or none while it has none. */
  gap: Readonly<{ label: CaseListLabel; value: number; marks: readonly string[] }> | null;
}>;

/** A group of cases of one status, with its count and the sentence it shows when empty (IHM-48). */
export type CaseListGroup<C extends string> = Readonly<{
  key: string;
  heading: CaseListLabel;
  count: string;
  empty: string;
  cases: readonly CaseListItem<C>[];
}>;

/** The level of the list's heading in the screen's outline; its groups' headings come one below. */
export type FigureHeadingLevel = 'h2' | 'h3';

export type CaseListProps<F extends string, C extends string> = Readonly<{
  heading: CaseListLabel;
  headingLevel?: FigureHeadingLevel;
  /** The filter by origin, a form of the screen's own address (IHM-46). */
  filter: FilterFormProps<F>;
  /** The cases that the filter leaves of the total, while a filter applies (IHM-46). */
  filterStatus: string | null;
  /** What the list states once, that the source rounds minutes to the minute (CL-STA-06). */
  notice: string;
  /** The groups by status, each shown even when empty (IHM-24, IHM-48). */
  groups: readonly CaseListGroup<C>[];
  /** The label of the link that opens a case. */
  openLabel: string;
  /** Why the filter leaves no case, and the way back, shown above the empty groups (IHM-56). */
  noMatch: Readonly<{
    title: string;
    reason: string;
    clearLabel: string;
    clearHref: Href<F>;
  }> | null;
}>;

/** The level of the headings inside a figure, one below its own. */
export const LEVEL_BELOW: Readonly<Record<FigureHeadingLevel, HeadingLevel>> = {
  h2: 'h3',
  h3: 'h4',
};

/**
 * A label as text, or as the glossary term it names, the verdict history's too: the term
 * opens its definition unless the label is `plain` (IHM-15, CL-IHM-26).
 */
export function labelOf({ text, term, plain }: CaseListLabel): ReactNode {
  return term === undefined ? text : <GlossaryTerm term={term} label={text} plain={plain} />;
}

/** The marks of a fact, each a badge after its values. */
function Marks({ marks }: Readonly<{ marks: readonly string[] }>): ReactNode {
  return marks.map((mark) => <Badge key={mark} label={mark} />);
}

/** A fact as a term and its details: its values, one per line, then its marks. */
function factItem({ key, label, values, marks }: CaseListFact): DefinitionItem {
  return {
    key,
    term: labelOf(label),
    details: (
      <span className="flex flex-wrap items-center gap-2">
        <span className="flex flex-col">
          {values.map((value) => (
            <span key={value}>{value}</span>
          ))}
        </span>
        <Marks marks={marks} />
      </span>
    ),
  };
}

/** A case: its events, its facts, its gap linked to its page, and the link that opens it. */
function CaseRow<C extends string>({
  item,
  openLabel,
}: Readonly<{ item: CaseListItem<C>; openLabel: string }>): ReactNode {
  const { gap } = item;
  const facts = item.facts.map((fact) => factItem(fact));
  const items: readonly DefinitionItem[] =
    gap === null
      ? facts
      : [
          ...facts,
          {
            key: 'gap',
            term: labelOf(gap.label),
            details: (
              <span className="flex flex-wrap items-center gap-2">
                <DrillDownLink gap={gap.value} href={item.href} />
                <Marks marks={gap.marks} />
              </span>
            ),
          },
        ];
  return (
    <li className="flex flex-col gap-3 border-t border-line pt-4 first:border-t-0 first:pt-0">
      <ul className="flex flex-col gap-2">
        {item.events.map((event) => (
          <li key={event.key} className="flex flex-col">
            <span className="font-semibold">{event.when}</span>
            <span>{event.description}</span>
          </li>
        ))}
      </ul>
      <DefinitionList items={items} />
      <TextLink href={item.href} label={openLabel} />
    </li>
  );
}

/** A group of cases, a region named by its heading and count, or the sentence that says it is empty. */
function Group<C extends string>({
  group,
  openLabel,
  level,
}: Readonly<{ group: CaseListGroup<C>; openLabel: string; level: HeadingLevel }>): ReactNode {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <Heading level={level} className="font-semibold">
        <span id={headingId} className="flex flex-wrap items-center gap-2">
          {labelOf(group.heading)}
          <Badge label={group.count} />
        </span>
      </Heading>
      {group.cases.length === 0 ? (
        <p className="text-ink-muted">{group.empty}</p>
      ) : (
        <ol className="flex flex-col gap-4">
          {group.cases.map((item) => (
            <CaseRow key={item.key} item={item} openLabel={openLabel} />
          ))}
        </ol>
      )}
    </section>
  );
}

/**
 * The cases of a profile or a trend, in groups by status, each case with its events,
 * its origin in full, its reason or criteria, its reference instant, its measured game,
 * its minutes, its index, its baseline and its gap, and the link that opens it, from
 * which every counted event opens its sources or its game (SEN-40, IHM-24, IHM-46,
 * IHM-48, VUE-05, CL-VUE-15); the filter by origin with the cases it leaves of the
 * total; the statement that the source rounds minutes (CL-STA-06); and, when the filter
 * leaves no case, why and the way back, above the four groups, which stay shown and say
 * that they are empty (IHM-48, IHM-56). Every text and value comes written in its props.
 */
export function CaseList<F extends string, C extends string>({
  heading,
  headingLevel = 'h2',
  filter,
  filterStatus,
  notice,
  groups,
  openLabel,
  noMatch,
}: CaseListProps<F, C>): ReactNode {
  const below = LEVEL_BELOW[headingLevel];
  return (
    <Card title={<span>{labelOf(heading)}</span>} headingLevel={headingLevel}>
      <FilterForm {...filter} />
      {filterStatus !== null && <p className="font-medium">{filterStatus}</p>}
      <p className="text-ink-muted">{notice}</p>
      {noMatch !== null && (
        <EmptyState
          title={noMatch.title}
          reason={noMatch.reason}
          action={<TextLink href={noMatch.clearHref} label={noMatch.clearLabel} />}
          headingLevel={below}
        />
      )}
      {groups.map((group) => (
        <Group key={group.key} group={group} openLabel={openLabel} level={below} />
      ))}
    </Card>
  );
}
