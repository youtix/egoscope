import { paths } from '@/lib/navigation';
import { GlossaryTerm, TextLink } from '@/lib/ui';
import { formatCount, label, sentence, valueLabel } from '@/lib/wording';

import type { HistoricalEvent, ImportWarning } from '@/lib/events';
import type { EventTrace, TracedSource } from '@/lib/imports';
import type { DefinitionItem } from '@/lib/ui';
import type { SentenceKey } from '@/lib/wording';
import type { ReactNode } from 'react';

/** What the facts of the historical block are written from. */
export type HistoricalFactsInput = Readonly<{
  event: Pick<
    HistoricalEvent,
    'researchConfidence' | 'unverifiedNote' | 'precedence' | 'importWarnings'
  >;
  trace: EventTrace;
  /** The event's own type, read only when a warning names it: the surviving type of a merge. */
  type: NamedType | null;
}>;

/** A type, as far as a warning names it: its sheet's name. */
type NamedType = Readonly<{ sheet: Readonly<{ name: string }> }>;

// The stored keys of the texts that a text warning names (CL-IMP-02).
const WARNING_TEXT_FIELDS = ['description', 'unverified_note', 'detail'] as const;

/** The stored key of the text that a text warning names. */
type WarningTextField = (typeof WARNING_TEXT_FIELDS)[number];

/**
 * The words that write a stored key in a warning's label, those that the import's own
 * messages write (glossary section 7.3, coordinator decision of 9 December): one case per
 * key, which the exhaustive switch keeps from being forgotten.
 */
function fieldSentence(field: WarningTextField): SentenceKey {
  switch (field) {
    case 'description': {
      return 'imports.warningFieldDescription';
    }
    case 'unverified_note': {
      return 'imports.warningFieldUnverifiedNote';
    }
    case 'detail': {
      return 'imports.warningFieldContextDetail';
    }
  }
}

/** A value that the checks of `event_import_warnings` or a foreign key guarantee, found missing: a bug. */
function stored<T>(value: T | null, what: string): T {
  if (value === null) {
    throw new Error(
      `A warning or a historical event lacks ${what}, which the database guarantees.`,
    );
  }
  return value;
}

/** Whether a stored key is one of the texts that a warning may name. */
function isWarningTextField(field: string): field is WarningTextField {
  return WARNING_TEXT_FIELDS.some((known) => known === field);
}

/** The words of the text that a text warning names; any other stored key is a bug, never shown. */
function fieldWords(field: string | null): string {
  const key = stored(field, 'the text it names');
  if (!isWarningTextField(key)) {
    throw new Error(`A text warning names the unknown text ${key}.`);
  }
  return sentence(fieldSentence(key));
}

/** A label that a placeholder starts, begun with a capital: "Description too long, ignored". */
function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The position of the source that a warning concerns, written. */
function positionOf(warning: ImportWarning): string {
  return formatCount(stored(warning.relatedPosition, 'the position of its source'));
}

/**
 * The warning that the same link is cited for another event: its label written around a
 * link to that event's page, which names it by reference, never by its rank in the import
 * (IMP-17, IMP-37).
 */
function sharedLink(eventId: number): ReactNode {
  const linkText = sentence('imports.otherEvent');
  const text = valueLabel('ImportWarningKind', 'shared_link', { event: linkText });
  const at = text.indexOf(linkText);
  return (
    <>
      {text.slice(0, at)}
      <TextLink href={paths.event(eventId)} label={linkText} />
      {text.slice(at + linkText.length)}
    </>
  );
}

// The kinds of warning whose label names no value: the label alone writes them (IMP-19).
const PLAIN_WARNING_KINDS = [
  'type_not_declared_covered',
  'outside_declared_period',
  'possible_statistics',
  'confidence_defaulted',
  'context_defaulted',
  'non_standard_date',
  'time_ignored',
] as const;

/** A kind of warning whose label names no value. */
type PlainWarningKind = (typeof PLAIN_WARNING_KINDS)[number];

/** A kind of warning whose label names a value: a type, a source, a text or another event. */
type ValuedWarningKind = Exclude<ImportWarning['kind'], PlainWarningKind>;

/** Whether a kind of warning is written by its label alone. */
function isPlainKind(kind: ImportWarning['kind']): kind is PlainWarningKind {
  return PLAIN_WARNING_KINDS.some((plain) => plain === kind);
}

/**
 * A warning whose label names a value, written with it (IMP-19, CL-IMP-02): one case per kind,
 * which the exhaustive switch keeps from forgetting a new one.
 */
function valuedLine(
  kind: ValuedWarningKind,
  warning: ImportWarning,
  type: NamedType | null,
): ReactNode {
  switch (kind) {
    case 'attached_to_surviving_type': {
      const { name } = stored(type, 'its type').sheet;
      return valueLabel('ImportWarningKind', kind, { type: name });
    }
    case 'source_dropped': {
      const cause = valueLabel('SourceDropCause', stored(warning.sourceDropCause, 'its cause'));
      return valueLabel('ImportWarningKind', kind, { n: positionOf(warning), cause });
    }
    case 'source_outlet_or_title_missing': {
      return valueLabel('ImportWarningKind', kind, { n: positionOf(warning) });
    }
    case 'text_too_long_ignored':
    case 'text_quotation_mark_ignored':
    case 'possible_citation_marker': {
      const field = fieldWords(warning.field);
      return capitalized(valueLabel('ImportWarningKind', kind, { field }));
    }
    case 'shared_link': {
      return sharedLink(stored(warning.relatedPlayerEventId, 'the other event'));
    }
  }
}

/** One warning of the import, with its label and the values it names (IMP-19, CL-IMP-02). */
function warningLine(warning: ImportWarning, type: NamedType | null): ReactNode {
  const { kind } = warning;
  return isPlainKind(kind)
    ? valueLabel('ImportWarningKind', kind)
    : valuedLine(kind, warning, type);
}

/** One line of a list, with what keys it: its own values, which no other line repeats. */
type Line = Readonly<{ key: string; line: ReactNode }>;

/** A fact whose value is a list, shown only when the list holds something. */
function listFact(term: string, lines: readonly Line[]): readonly DefinitionItem[] {
  if (lines.length === 0) {
    return [];
  }
  return [
    {
      term,
      details: (
        <ul className="flex flex-col gap-1">
          {lines.map(({ key, line }) => (
            <li key={key}>{line}</li>
          ))}
        </ul>
      ),
    },
  ];
}

/** The number of an import, as the owner reads it (IMP-31). */
function importNumber(sequenceNumber: number): string {
  return sentence('imports.importNumber', { n: formatCount(sequenceNumber) });
}

/** The sources that the link check found missing, and those that a spot check judged (IMP-17, IMP-23). */
function sourceMarkFacts(sources: readonly TracedSource[]): readonly DefinitionItem[] {
  const mark = (position: number, text: string): Line => ({
    key: String(position),
    line: sentence('imports.sourceMark', { n: formatCount(position), mark: text }),
  });
  return [
    ...listFact(
      sentence('imports.linkCheck'),
      sources.flatMap(({ position, linkStatus }) =>
        linkStatus === null ? [] : [mark(position, label('LinkStatus', linkStatus))],
      ),
    ),
    ...listFact(
      sentence('imports.spotCheck'),
      sources.flatMap(({ position, spotCheckVerdict }) =>
        spotCheckVerdict === null
          ? []
          : [mark(position, valueLabel('SpotCheckVerdict', spotCheckVerdict))],
      ),
    ),
  ];
}

/**
 * The facts of the historical block, in their order: the research confidence, the
 * unverified note when there is one, the precedence, the import's warnings, the origin
 * import and the imports that added sources, then the marks of the sources (IMP-15,
 * IMP-17 to IMP-19, IMP-23, IMP-31). A part shows only when it holds something.
 */
export function historicalFacts({
  event,
  trace,
  type,
}: HistoricalFactsInput): readonly DefinitionItem[] {
  return [
    {
      term: <GlossaryTerm term="researchConfidence" />,
      key: 'research-confidence',
      details: valueLabel('ResearchConfidence', event.researchConfidence),
    },
    ...(event.unverifiedNote === null
      ? []
      : [{ term: sentence('imports.unverifiedNote'), details: event.unverifiedNote }]),
    {
      term: <GlossaryTerm term="precedence" />,
      key: 'precedence',
      details: valueLabel('Precedence', event.precedence),
    },
    ...listFact(
      sentence('imports.importWarnings'),
      // A warning is stored once: its values, which tell it from the others, key it.
      event.importWarnings.map((warning) => ({
        key: JSON.stringify(warning),
        line: warningLine(warning, type),
      })),
    ),
    {
      term: sentence('imports.originImport'),
      details: importNumber(stored(trace.originImportNumber, 'its origin import')),
    },
    ...listFact(
      sentence('imports.sourceImports'),
      trace.sourceImportNumbers.map((number) => ({
        key: String(number),
        line: importNumber(number),
      })),
    ),
    ...sourceMarkFacts(trace.sources),
  ];
}
