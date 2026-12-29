import { Card, DefinitionList, GlossaryTerm, Notice } from '@/lib/ui';
import { formatCount, sentence, valueLabel } from '@/lib/wording';

import type { Preview } from '@/lib/imports';
import type { DefinitionItem } from '@/lib/ui';
import type { ReactNode } from 'react';

export type PreviewSummaryProps = Readonly<{
  /** What the summary reads of the preview. */
  preview: Pick<
    Preview,
    'request' | 'mode' | 'formatVersion' | 'events' | 'tally' | 'noNewEvent' | 'replacement'
  >;
  /** The player's name as the result writes it, undefined when it gives none (IHM-29). */
  resultPlayerName: string | undefined;
}>;

/** What the result is about and how it is imported: both players, the reference, the mode and the format version. */
function factsOf({ preview, resultPlayerName }: PreviewSummaryProps): readonly DefinitionItem[] {
  const { request, mode, formatVersion } = preview;
  return [
    {
      term: <GlossaryTerm term="followedPlayer" />,
      key: 'player',
      details: request.player.displayName,
    },
    {
      term: sentence('imports.resultPlayer'),
      details: resultPlayerName ?? sentence('backtests.requestNotProvided'),
    },
    { term: sentence('backtests.requestReference'), details: request.reference },
    { term: sentence('imports.importMode'), details: valueLabel('ImportMode', mode) },
    { term: sentence('imports.formatVersion'), details: formatVersion },
  ];
}

/** A line of the tally that shows only above zero. */
function aboveZero(term: string, count: number): readonly DefinitionItem[] {
  return count > 0 ? [{ term, details: formatCount(count) }] : [];
}

/** What a replacement deletes, the events corrected by hand among them (IMP-29, CL-IMP-20); nothing in another mode. */
function deletionsOf(replacement: Preview['replacement']): readonly DefinitionItem[] {
  if (replacement === null) {
    return [];
  }
  return [
    {
      term: sentence('imports.eventsDeleted'),
      details: sentence('imports.eventsCorrectedByHand', {
        k: formatCount(replacement.deletedCount),
        m: formatCount(replacement.correctedCount),
      }),
    },
  ];
}

/** What saving would do, counted (IMP-22, CA-IMP-11), with the events that wait for the owner or that he declined. */
function tallyOf({
  tally,
  replacement,
}: PreviewSummaryProps['preview']): readonly DefinitionItem[] {
  return [
    {
      term: sentence('imports.eventsToAdd'),
      details: sentence('imports.eventsWithWarning', {
        k: formatCount(tally.added),
        m: formatCount(tally.addedWithWarning),
      }),
    },
    {
      term: valueLabel('ImportOutcome', 'duplicate_not_added'),
      details: formatCount(tally.duplicates),
    },
    { term: sentence('imports.sourcesAttached'), details: formatCount(tally.sourcesAttached) },
    { term: valueLabel('ImportOutcome', 'ignored'), details: formatCount(tally.ignored) },
    { term: valueLabel('ImportOutcome', 'refused'), details: formatCount(tally.refused) },
    ...aboveZero(sentence('imports.awaitingTypeChoice'), tally.awaitingSplitChoice),
    ...aboveZero(valueLabel('ImportOutcome', 'not_recorded_sensitive_data'), tally.notRecorded),
    ...deletionsOf(replacement),
  ];
}

/**
 * The summary that the preview shows before its detail (IMP-22, IHM-29): the request's
 * player beside the one that the result names, the reference, the mode, the format version
 * and the tally; "no new event" when an addition adds none (IMP-28); and, for a result
 * without any event, that an empty history over several seasons is unusual, which refuses
 * nothing (06 « Cas limites »).
 */
export function PreviewSummary(props: PreviewSummaryProps): ReactNode {
  const { preview } = props;
  return (
    <Card title={sentence('imports.previewTitle')}>
      <DefinitionList items={factsOf(props)} />
      <DefinitionList items={tallyOf(preview)} />
      {preview.noNewEvent && (
        <p className="font-semibold first-letter:uppercase">{sentence('imports.noNewEvent')}</p>
      )}
      {preview.events.length === 0 && (
        <Notice tone="info" message={sentence('imports.emptyResult')} />
      )}
    </Card>
  );
}
