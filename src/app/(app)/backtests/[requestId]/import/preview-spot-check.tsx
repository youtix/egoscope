'use client';

import { formatDate, formatInstant, toEpochMs, toIsoDate } from '@/lib/time';
import { Card, LinkButton, Notice, RadioGroup, StatusPill } from '@/lib/ui';
import { formatCount, sentence, valueLabel } from '@/lib/wording';

import type { AcceptedEvent, CheckedSource, ExchangeDate } from '@/lib/ai-exchange';
import type { PreviewEvent, SampledSource, SpotCheck, SpotCheckVerdict } from '@/lib/imports';
import type { ReactNode } from 'react';

const VERDICTS: readonly SpotCheckVerdict[] = ['consistent', 'inconsistent', 'inaccessible'];

/** A drawn source with the event that cites it. */
type Drawn = Readonly<{ event: AcceptedEvent; source: CheckedSource }>;

/** The drawn source, found by its own position, which a dropped source sets apart from its rank. */
function drawnSource(events: readonly PreviewEvent[], drawn: SampledSource): Drawn {
  const previewed = events.find(({ position }) => position === drawn.position);
  if (previewed !== undefined && 'event' in previewed) {
    const { event } = previewed;
    const source = event.sources.find(({ position }) => position === drawn.sourcePosition);
    if (source !== undefined) {
      return { event, source };
    }
  }
  throw new Error(
    `The preview holds no source ${String(drawn.sourcePosition)} of event ${String(drawn.position)}, which its spot check drew.`,
  );
}

/** A public date as the result gives it: a day alone, or an instant in the owner's zone (CL-IHM-04). */
function writtenDate(date: ExchangeDate, timeZone: string): string {
  return date.kind === 'date'
    ? formatDate(toIsoDate(date.on), 'full')
    : formatInstant(toEpochMs(date.at), timeZone, 'full');
}

/**
 * The link to a source, which opens only on the owner's tap and in a new tab, so that the
 * preview stays (IMP-16), or its address as text when no link can be made of it.
 */
function SourceLink({ url, label }: Readonly<{ url: string; label: string }>): ReactNode {
  return URL.canParse(url) ? (
    <div>
      <LinkButton href={new URL(url)} label={label} />
    </div>
  ) : (
    <p className="wrap-anywhere">{sentence('imports.choiceSourceUnreadable', { url })}</p>
  );
}

/** A drawn source: its event's date and description, its link and the three verdicts (IMP-23). */
function SourceToCheck({
  drawn,
  name,
  position,
  timeZone,
  verdict,
}: Readonly<{
  drawn: Drawn;
  name: string;
  position: SampledSource;
  timeZone: string;
  verdict: SpotCheckVerdict | undefined;
}>): ReactNode {
  const { event, source } = drawn;
  const numbers = { n: formatCount(position.position), k: formatCount(position.sourcePosition) };
  return (
    <li className="flex flex-col gap-3">
      <p className="font-semibold">{writtenDate(event.publicDate, timeZone)}</p>
      <p className="wrap-anywhere">{event.description}</p>
      <SourceLink url={source.url} label={sentence('imports.choiceOpenSource', numbers)} />
      <RadioGroup
        name={name}
        legend={sentence('imports.choiceSourceVerdict', numbers)}
        options={VERDICTS.map((value) => ({ value, label: valueLabel('SpotCheckVerdict', value) }))}
        {...(verdict !== undefined && { defaultValue: verdict })}
      />
    </li>
  );
}

/**
 * The spot check of a preview (IMP-23, H-IMP-09): each drawn source to open and judge, with
 * the verdict already given chosen and none asked for, and the advice to correct the result
 * once a source is judged inconsistent. Nothing when no source was drawn.
 */
export function PreviewSpotCheck({
  spotCheck,
  events,
  timeZone,
  verdictName,
}: Readonly<{
  spotCheck: SpotCheck;
  events: readonly PreviewEvent[];
  timeZone: string;
  verdictName: (source: SampledSource) => string;
}>): ReactNode {
  const { sample, verdicts, recommendsCorrection } = spotCheck;
  if (sample.length === 0) {
    return null;
  }
  const verdictOn = ({ position, sourcePosition }: SampledSource): SpotCheckVerdict | undefined =>
    verdicts.find((given) => given.position === position && given.sourcePosition === sourcePosition)
      ?.verdict;
  return (
    <Card title={sentence('imports.spotCheck')}>
      <p className="text-ink-muted">{sentence('imports.choiceSpotCheckHint')}</p>
      <Notice
        tone="warning"
        message={recommendsCorrection ? sentence('imports.choiceCorrectFirst') : undefined}
      />
      <ul className="flex flex-col gap-8">
        {sample.map((source) => (
          <SourceToCheck
            key={`${String(source.position)}:${String(source.sourcePosition)}`}
            drawn={drawnSource(events, source)}
            name={verdictName(source)}
            position={source}
            timeZone={timeZone}
            verdict={verdictOn(source)}
          />
        ))}
      </ul>
    </Card>
  );
}

/** The written mark of an event that a source judged inconsistent (IMP-23, IHM-61). */
export function InconsistentSource(): ReactNode {
  return <StatusPill tone="warning" label={sentence('imports.choiceInconsistentSource')} />;
}
