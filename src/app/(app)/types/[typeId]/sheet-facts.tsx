import { paths } from '@/lib/navigation';
import { sheetFieldLabel } from '@/lib/screen-parts';
import { formatDate, formatInstant } from '@/lib/time';
import { DefinitionList, GlossaryTerm, StatusPill, TextLink } from '@/lib/ui';
import { formatCount, label, sentence, valueLabel } from '@/lib/wording';

import type { DateOrInstant } from '@/lib/events';
import type { SheetField } from '@/lib/screen-parts';
import type { IllustrationSource, StatusTransition, TypeDetail, TypeRef } from '@/lib/taxonomy';
import type { DefinitionItem } from '@/lib/ui';
import type { ReactNode } from 'react';

const NONE = sentence('taxonomy.valueNone');
const YES = sentence('taxonomy.valueYes');
const NO = sentence('taxonomy.valueNo');
const HARD = 'hard';

/** The text fields of a sheet, which read "None" while empty (TAX-01). */
type TextField = 'definition' | 'inclusionCriteria' | 'exclusionCriteria' | 'genericExample';

/** One item of a stored list and its position in it, from 1. */
type Positioned<T> = Readonly<{ position: number; item: T }>;

/** The items of a stored list with their positions, which tell two equal items apart. */
function positioned<T>(items: readonly T[]): readonly Positioned<T>[] {
  return items.map((item, index) => ({ position: index + 1, item }));
}

/** The fact of a text field of the sheet, "None" while it is empty. */
function textFact(type: TypeDetail, field: TextField | 'cautionNotes'): DefinitionItem {
  return { term: sheetFieldLabel(field), details: type.sheet[field] ?? NONE };
}

/** The fact of a number of the coverage threshold, "None" while the sheet has none (CL-TAX-14). */
function countFact(field: SheetField, count: number | null): DefinitionItem {
  return { term: sheetFieldLabel(field), details: count === null ? NONE : formatCount(count) };
}

/** A dated change of status: "Proposed to Rejected, <date>", or the first status alone (TAX-10). */
function transitionText(transition: StatusTransition, zone: string): string {
  const to = label('EventTypeStatus', transition.to);
  const date = formatInstant(transition.at, zone, 'short');
  return transition.from === null
    ? sentence('taxonomy.statusSet', { to, date })
    : sentence('taxonomy.statusChange', {
        from: label('EventTypeStatus', transition.from),
        to,
        date,
      });
}

/** The status, with the archived mark of a withdrawn type (SEN-19). */
function StatusDetails({ status }: Readonly<{ status: TypeDetail['status'] }>): ReactNode {
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span>{label('EventTypeStatus', status)}</span>
      {status === 'withdrawn' && <StatusPill label={sentence('sensitivity.archived')} />}
    </span>
  );
}

/** The dating rule, with its "Known in advance" and "derived from the calendar" marks (TAX-01, CL-TAX-20). */
function DatingRule({ type }: Readonly<{ type: TypeDetail }>): ReactNode {
  return (
    <span className="flex flex-col gap-2">
      <span>{type.sheet.datingRule ?? NONE}</span>
      <span className="flex flex-wrap gap-2">
        {type.sheet.knownInAdvance && (
          <StatusPill label={sentence('taxonomy.fieldKnownInAdvance')} />
        )}
        {type.calendarDerivation !== null && (
          <StatusPill label={sentence('taxonomy.derivedFromCalendar')} />
        )}
      </span>
    </span>
  );
}

/** The documentation difficulty, and the risk that a hard type alone carries (TAX-08). */
function Difficulty({
  difficulty,
}: Readonly<{ difficulty: TypeDetail['sheet']['documentationDifficulty'] }>): ReactNode {
  if (difficulty === null) {
    return NONE;
  }
  return (
    <span className="flex flex-col gap-1">
      <span>{valueLabel('DocumentationDifficulty', difficulty)}</span>
      {difficulty === HARD && <span>{sentence('taxonomy.hardTypeRisk')}</span>}
    </span>
  );
}

/** The names of `types` in one text, for "Split into {types}": "Public feud, Locker-room feud". */
function joinedNames(types: readonly TypeRef[]): string {
  return types.map((type) => type.name).join(', ');
}

/** A reason that names types, with a link to the sheet of each (TAX-27, TAX-29). */
function ReasonWithLinks({
  text,
  types,
}: Readonly<{ text: string; types: readonly TypeRef[] }>): ReactNode {
  return (
    <span className="flex flex-col gap-1">
      <span>{text}</span>
      <span className="flex flex-wrap gap-3">
        {types.map((type) => (
          <TextLink key={type.id} href={paths.typeSheet(type.id)} label={type.name} />
        ))}
      </span>
    </span>
  );
}

/**
 * The reason of a withdrawal: the owner's text, or "Merged into {type}" and "Split into
 * {types}" with links to those types, which a merge and a split write (CL-TAX-11).
 */
function withdrawalReason(type: TypeDetail): ReactNode {
  if (type.withdrawalReasonKind === 'merged_into' && type.mergedInto !== null) {
    const text = valueLabel('TypeWithdrawalReasonKind', 'merged_into', {
      type: type.mergedInto.name,
    });
    return <ReasonWithLinks text={text} types={[type.mergedInto]} />;
  }
  if (type.withdrawalReasonKind === 'split_into') {
    const text = valueLabel('TypeWithdrawalReasonKind', 'split_into', {
      types: joinedNames(type.splitInto),
    });
    return <ReasonWithLinks text={text} types={type.splitInto} />;
  }
  return type.withdrawalReason ?? NONE;
}

/** The facts of a rejection or a withdrawal, when the type carries one (TAX-13, TAX-31, CL-TAX-11). */
function reasonFacts(type: TypeDetail): readonly DefinitionItem[] {
  const facts: DefinitionItem[] = [];
  if (type.rejectionReason !== null) {
    facts.push(
      {
        term: sentence('taxonomy.rejectionReason'),
        details: valueLabel('TypeRejectionReason', type.rejectionReason),
      },
      { term: sentence('taxonomy.rejectionComment'), details: type.rejectionComment ?? NONE },
    );
  }
  if (type.withdrawalReasonKind !== null) {
    facts.push({ term: sentence('taxonomy.withdrawalReason'), details: withdrawalReason(type) });
  }
  return facts;
}

/**
 * The whole sheet of a type (IHM-31, TAX-01, TAX-08, TAX-10, SEN-19): name, identifier,
 * status with the archived mark of a withdrawn type, origin, creation and dated changes of
 * status, definition, criteria, the dating rule with its marks, whose term opens its
 * definition (IHM-15), coverage threshold, example, documentation difficulty with the risk
 * of a hard type, caution notes, intimate subject, switched-off criterion, then the reasons
 * of a rejection or a withdrawal. An empty element reads "None".
 */
export function SheetFacts({
  type,
  zone,
}: Readonly<{ type: TypeDetail; zone: string }>): ReactNode {
  const { sheet } = type;
  const items: readonly DefinitionItem[] = [
    { term: sheetFieldLabel('name'), details: sheet.name },
    { term: sentence('taxonomy.typeIdentifier'), details: type.id },
    { term: sentence('taxonomy.typeStatus'), details: <StatusDetails status={type.status} /> },
    { term: sentence('taxonomy.origin'), details: valueLabel('EventTypeOrigin', type.origin) },
    {
      term: sentence('taxonomy.typeCreated'),
      details: formatInstant(type.createdAt, zone, 'short'),
    },
    {
      term: sentence('taxonomy.statusChanges'),
      details:
        type.transitions.length === 0 ? (
          NONE
        ) : (
          <ol className="flex flex-col gap-1">
            {positioned(type.transitions).map(({ position, item }) => (
              <li key={position}>{transitionText(item, zone)}</li>
            ))}
          </ol>
        ),
    },
    textFact(type, 'definition'),
    textFact(type, 'inclusionCriteria'),
    textFact(type, 'exclusionCriteria'),
    {
      term: <GlossaryTerm term="datingRule" />,
      key: 'datingRule',
      details: <DatingRule type={type} />,
    },
    countFact('coverageThresholdOutlets', sheet.coverageThresholdOutlets),
    countFact('coverageThresholdDays', sheet.coverageThresholdDays),
    textFact(type, 'genericExample'),
    {
      term: sheetFieldLabel('documentationDifficulty'),
      details: <Difficulty difficulty={sheet.documentationDifficulty} />,
    },
    textFact(type, 'cautionNotes'),
    { term: sheetFieldLabel('isIntimateSubject'), details: sheet.isIntimateSubject ? YES : NO },
    {
      term: sheetFieldLabel('switchedOffCriterion'),
      details:
        type.switchedOffCriterion === null
          ? NONE
          : valueLabel('DoubtfulCaseCriterion', type.switchedOffCriterion),
    },
    ...reasonFacts(type),
  ];
  return <DefinitionList items={items} />;
}

/**
 * The date of a source as published (CL-IHM-04): a date alone as `formatDate` writes it,
 * a date with a time as `formatInstant` writes it in the owner's zone.
 */
function publicationText(date: DateOrInstant, zone: string): string {
  return date.at === null ? formatDate(date.on, 'short') : formatInstant(date.at, zone, 'short');
}

/** The facts of one illustration source: its link, outlet and title when it has them, and its date (DSN-08). */
function sourceItems(source: IllustrationSource, zone: string): readonly DefinitionItem[] {
  return [
    {
      term: sentence('interface.sourceLink'),
      details: <TextLink href={new URL(source.url)} label={source.url} />,
    },
    ...(source.outlet === null
      ? []
      : [{ term: sentence('interface.sourceOutlet'), details: source.outlet }]),
    ...(source.title === null
      ? []
      : [{ term: sentence('interface.sourceTitle'), details: source.title }]),
    {
      term: sentence('interface.sourcePublished'),
      details: publicationText(source.publicationDate, zone),
    },
  ];
}

/** The illustration sources of a proposal, in their stored order (TAX-03, CL-TAX-16). */
export function IllustrationSources({
  sources,
  zone,
}: Readonly<{ sources: readonly IllustrationSource[]; zone: string }>): ReactNode {
  return (
    <ol className="flex flex-col gap-4">
      {positioned(sources).map(({ position, item }) => (
        <li key={position}>
          <DefinitionList items={sourceItems(item, zone)} />
        </li>
      ))}
    </ol>
  );
}
