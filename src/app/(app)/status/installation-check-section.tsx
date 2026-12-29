'use client';

import { useActionState } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import { formatInstant } from '@/lib/time';
import { Card, DefinitionList, Form, Notice, StatusPill } from '@/lib/ui';
import { formatCount, sentence, valueLabel } from '@/lib/wording';

import type { InstallationCheckAnswer } from './installation-check-actions';
import type { InstallationCheck, ServiceCheck } from '@/lib/tasks';
import type { ReactNode } from 'react';

export type InstallationCheckSectionProps = Readonly<{
  /** The owner's zone, in which the date of the check is written. */
  zone: string;
  /** The Server Action that runs the check. */
  start: () => Promise<InstallationCheckAnswer>;
}>;

/** The last results, which a refusal leaves in place, and the message of the last attempt when it was refused. */
type State = Readonly<{ check?: InstallationCheck; message?: string }>;

const NOT_CHECKED: State = {};

const isFailed = ({ result }: ServiceCheck): boolean => result === 'failure';

/** The name of what the check calls: a service, or the runtime cache, which has no role. */
function serviceName({ service }: ServiceCheck): string {
  return service === 'runtime_cache'
    ? sentence('crossCutting.statusRuntimeCache')
    : valueLabel('ServiceRole', service);
}

/** The result of one service in words, then each problem in full: its cause and what to do. */
function ServiceResult({ service }: Readonly<{ service: ServiceCheck }>): ReactNode {
  return (
    <div className="flex flex-col items-start gap-2">
      <StatusPill
        label={valueLabel('InstallationCheckResult', service.result)}
        tone={isFailed(service) ? 'danger' : 'success'}
      />
      {service.problems.map((problem) => (
        <p key={problem}>{problem}</p>
      ))}
    </div>
  );
}

/**
 * What the last check came to. Failures are a `warning`, as the check itself ended: both
 * tones keep the region the same polite one, there before any result, whose change screen
 * readers announce.
 */
function Outcome({ check }: Readonly<{ check: InstallationCheck | undefined }>): ReactNode {
  if (check === undefined) {
    return <Notice tone="success" message={undefined} />;
  }
  const failedCount = check.services.filter((service) => isFailed(service)).length;
  return failedCount === 0 ? (
    <Notice tone="success" message={sentence('crossCutting.statusCheckPassed')} />
  ) : (
    <Notice
      tone="warning"
      message={sentence('crossCutting.statusCheckFailed', { n: formatCount(failedCount) })}
    />
  );
}

/** The date of a check, then its results, one per service in the order of the check. */
function Results({ check, zone }: Readonly<{ check: InstallationCheck; zone: string }>): ReactNode {
  return (
    <>
      <p className="text-ink-muted">
        {sentence('crossCutting.statusCheckedOn', {
          date: formatInstant(check.checkedAt, zone, 'short'),
        })}
      </p>
      <DefinitionList
        items={check.services.map((service) => ({
          term: serviceName(service),
          details: <ServiceResult service={service} />,
        }))}
      />
    </>
  );
}

/**
 * The installation check on the status screen (TRV-47, IHM-70): one button, which waits while
 * a check runs and needs the server (IHM-58), then the last results with their date, one per
 * service, each failure with its probable cause and what to do. They stay while a new check
 * runs, after one that could not start and when the screen is read again, as long as the
 * screen is open: nothing stores them, and the activity journal keeps the outcome.
 */
export function InstallationCheckSection({
  zone,
  start,
}: InstallationCheckSectionProps): ReactNode {
  const [{ check, message }, dispatch] = useActionState(async (last: State): Promise<State> => {
    const answer = await start();
    return answer.ok ? { check: answer.check } : { ...last, message: answer.message };
  }, NOT_CHECKED);
  return (
    <Card title={sentence('crossCutting.statusInstallationCheck')}>
      <p>{sentence('crossCutting.statusInstallationCheckPurpose')}</p>
      <Form
        action={dispatch}
        message={message}
        errorSummaryTitle={sentence('crossCutting.statusInstallationNotChecked')}
      >
        <div>
          <OnlineOnlySubmit label={sentence('crossCutting.statusCheckInstallation')} />
        </div>
      </Form>
      <Outcome check={check} />
      {check !== undefined && <Results check={check} zone={zone} />}
    </Card>
  );
}
