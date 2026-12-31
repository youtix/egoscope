import { Card, DefinitionList } from '@/lib/ui';
import { readPlan } from '@/lib/wake-plan';
import { sentence, valueLabel } from '@/lib/wording';

import { dueInstantText, PastInstant } from './instants';
import { statusContext, triggerReading } from './queries';
import { ServiceStatusPill } from './service-status-pill';

import type { StatusContext } from './queries';
import type { PlanReading, PlanUnusable } from '@/lib/wake-plan';
import type { SentenceKey } from '@/lib/wording';
import type { ReactNode } from 'react';

// Why a tick cannot trust the wake plan, in words.
const UNUSABLE_PLANS = {
  missing: 'crossCutting.statusPlanMissing',
  invalidated: 'crossCutting.statusPlanMissing',
  unreadable: 'crossCutting.statusPlanUnreadable',
  foreign: 'crossCutting.statusPlanForeign',
  stale: 'crossCutting.statusPlanStale',
  unavailable: 'crossCutting.statusPlanUnavailable',
} as const satisfies Readonly<Record<PlanUnusable['kind'], SentenceKey>>;

/** The next wake-up of the plan, that nothing is due, or why the plan cannot be used (TRV-46). */
function nextWakeText(plan: PlanReading, context: StatusContext): string {
  if (!plan.ok) {
    return sentence(UNUSABLE_PLANS[plan.error.kind]);
  }
  return plan.earliestDueAt === null
    ? sentence('crossCutting.statusNothingDue')
    : dueInstantText(plan.earliestDueAt, context);
}

/**
 * The task trigger on the status screen (TRV-32, TRV-46): the status of the service with
 * its last accepted call, each caller's last call, the status of the runtime cache and the
 * next wake-up of the wake plan, all from the runtime cache, without a query of its own.
 * While the cache fails, what it would say is unknown.
 */
export async function TriggerSection(): Promise<ReactNode> {
  const context = await statusContext();
  const [reading, plan] = await Promise.all([triggerReading(), readPlan(context.at)]);
  const { trigger, lastAcceptedAt, callers, runtimeCache } = reading;
  const noCall = sentence(
    runtimeCache === 'normal' ? 'crossCutting.statusNoCall' : 'interface.unknownValue',
  );
  return (
    <Card title={valueLabel('ServiceRole', 'trigger_service')}>
      <DefinitionList
        items={[
          {
            term: sentence('crossCutting.statusServiceStatus'),
            details: <ServiceStatusPill status={trigger} />,
          },
          {
            term: sentence('crossCutting.statusLastCall'),
            details:
              lastAcceptedAt === null ? (
                noCall
              ) : (
                <PastInstant instant={lastAcceptedAt} moment={context} />
              ),
          },
          {
            term: sentence('crossCutting.statusCallers'),
            details:
              callers.length === 0 ? (
                noCall
              ) : (
                <ul className="flex flex-col gap-2">
                  {callers.map(({ caller, lastCallAt }) => (
                    <li key={caller} className="flex flex-wrap gap-x-2">
                      <span className="wrap-anywhere">{caller}</span>
                      <PastInstant instant={lastCallAt} moment={context} />
                    </li>
                  ))}
                </ul>
              ),
          },
          {
            term: sentence('crossCutting.statusRuntimeCache'),
            details: <ServiceStatusPill status={runtimeCache} />,
          },
          {
            term: sentence('crossCutting.statusNextWake'),
            details: nextWakeText(plan, context),
          },
        ]}
      />
    </Card>
  );
}
