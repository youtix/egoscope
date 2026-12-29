import { activeLot } from '@/lib/env';
import { paths } from '@/lib/navigation';
import { usageReport } from '@/lib/quotas';
import { Card, LinkButton, StatusPill } from '@/lib/ui';
import { label, sentence } from '@/lib/wording';

import { statusContext } from './queries';

import type { LimitKey, QuotaStatus, UsageLine } from '@/lib/quotas';
import type { Tone } from '@/lib/ui';
import type { ReactNode } from 'react';

// The month's compute, whose use the storage section shows, so that the screen gives it once.
const COMPUTE_KEY: LimitKey = 'quotas.database.computeHoursPerMonth';
// The limits that give the report no line once they are entered.
const SILENT_KEYS = [
  'quotas.database.capacityMegabytes',
  'quotas.backupStorage.maxFileMegabytes',
] as const satisfies readonly LimitKey[];

const TONES: Readonly<Record<Exclude<QuotaStatus, 'normal'>, Tone>> = {
  warning: 'warning',
  reached: 'danger',
};

/** A list that `title` names, each line by its own text, a use at its warning or reached with its status (IHM-61). */
function LineList({
  title,
  lines,
}: Readonly<{ title: string; lines: readonly UsageLine[] }>): ReactNode {
  return (
    <ul aria-label={title} className="flex flex-col gap-3">
      {lines.map((line) => (
        <li key={line.key} className="flex flex-col items-start gap-1">
          <span>{line.text}</span>
          {line.kind === 'usage' && line.status !== 'normal' && (
            <StatusPill label={label('QuotaStatus', line.status)} tone={TONES[line.status]} />
          )}
        </li>
      ))}
    </ul>
  );
}

/** A list under its title, with what follows it, or nothing when it is empty. */
function TitledList({
  title,
  lines,
  children,
}: Readonly<{ title: string; lines: readonly UsageLine[]; children?: ReactNode }>): ReactNode {
  return lines.length === 0 ? null : (
    <div className="flex flex-col items-start gap-3">
      <h3 className="font-semibold">{title}</h3>
      <LineList title={title} lines={lines} />
      {children}
    </div>
  );
}

/**
 * The quotas on the status screen (TRV-46, CL-TRV-12): the use of each limit of the active
 * lot in plain words, with its reset in the owner's zone and its warning; the limits not
 * entered yet, with the link to enter them; and the values that the app does not enforce.
 */
export async function QuotasSection(): Promise<ReactNode> {
  const { db, zone, params } = await statusContext();
  const report = await usageReport(db, { timeZone: zone, lot: activeLot() });
  const uses = report.filter(
    ({ kind, key }) => (kind === 'usage' || kind === 'rate') && key !== COMPUTE_KEY,
  );
  const isNoneEntered =
    report.every(({ kind }) => kind === 'not_entered') &&
    SILENT_KEYS.every((key) => params.get(key) === null);
  const title = sentence('crossCutting.statusQuotas');
  return (
    <Card title={title}>
      {isNoneEntered && <p>{sentence('crossCutting.statusNoLimitEntered')}</p>}
      {uses.length > 0 && <LineList title={title} lines={uses} />}
      <TitledList
        title={sentence('crossCutting.statusLimitsNotEntered')}
        lines={report.filter(({ kind }) => kind === 'not_entered')}
      >
        <LinkButton href={paths.parameters()} label={sentence('crossCutting.statusEnterLimits')} />
      </TitledList>
      <TitledList
        title={sentence('crossCutting.statusReferenceValues')}
        lines={report.filter(({ kind }) => kind === 'reference')}
      />
    </Card>
  );
}
