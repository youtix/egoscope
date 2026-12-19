// The messages that the settings in force refuse (TEL-24 to TEL-26, CL-TEL-20, notifications
// domain model §2.2): turning the master switch, a category or a sub-option off abandons every
// message not yet sent that it governs, at that moment and for good.

import { and, eq, inArray, ne, or } from 'drizzle-orm';

import {
  alertSheetSections,
  alertSheetSnapshots,
  notificationMessageFacts,
  notificationMessages,
} from '@/lib/db';
import { getParams } from '@/lib/params';

import { discardUnsent } from './linking';
import { isOn } from './switches';

import type { Transaction } from '@/lib/db';

const MESSAGE_KINDS = notificationMessages.kind.enumValues;

/** The alerts whose sheet's verdict at issue is inconclusive (TEL-11, CL-ALE-07). */
function inconclusiveAlerts(tx: Transaction) {
  const facts = notificationMessageFacts;
  const initial = and(
    eq(alertSheetSections.alertSheetId, facts.alertSheetId),
    eq(alertSheetSections.kind, 'initial'),
  );
  const profile = and(
    eq(alertSheetSnapshots.alertSheetSectionId, alertSheetSections.id),
    eq(alertSheetSnapshots.kind, 'profile'),
  );
  const alerts = tx
    .select({ id: facts.messageId })
    .from(facts)
    .innerJoin(alertSheetSections, initial)
    .innerJoin(alertSheetSnapshots, profile)
    .where(
      and(eq(facts.messageKind, 'alert'), eq(alertSheetSnapshots.verdictLevel, 'inconclusive')),
    );
  return inArray(notificationMessages.id, alerts);
}

/**
 * Discards every message not yet sent, to send, deferred or failed, that the settings in force
 * refuse (TEL-24 to TEL-26, CL-TEL-20; coordinator decision of 19 December, which extends the
 * failed messages of domain model §2.2 to the categories): every one but the link confirmation
 * as `notifications_suspended` while the master switch is off (TEL-16), else those of a
 * category or a sub-option that is off as `category_disabled`, a digest, a catch-up and a
 * service message staying; each one to send or deferred is journaled. The settings change
 * calls it in its transaction, and the dispatch first in each run.
 */
export async function discardRefused(tx: Transaction): Promise<void> {
  const params = await getParams(tx);
  const { kind } = notificationMessages;
  if (!params.get('notifications.enabled')) {
    await discardUnsent(tx, 'notifications_suspended', ne(kind, 'link_confirmation'));
    return;
  }
  const refused = MESSAGE_KINDS.filter((each) => !isOn(params, each));
  const which = or(
    refused.length === 0 ? undefined : inArray(kind, refused),
    isOn(params, 'alert', true) ? undefined : inconclusiveAlerts(tx),
  );
  if (which !== undefined) {
    await discardUnsent(tx, 'category_disabled', which);
  }
}
