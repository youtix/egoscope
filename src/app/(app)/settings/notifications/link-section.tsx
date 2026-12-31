import 'server-only';

import { io } from 'next/cache';

import { getDb } from '@/lib/db';
import { logger } from '@/lib/log';
import { failedCount, linkStatus } from '@/lib/notifications';
import { getParam } from '@/lib/params';
import { formatDate, formatInstant, userDay } from '@/lib/time';
import { Card, DefinitionList, Notice, StatusPill } from '@/lib/ui';
import { formatCount, label, sentence } from '@/lib/wording';

import { unlinkAction } from './link-section-actions';
import { UnlinkForm } from './unlink-form';

import type { LinkStatus } from '@/lib/notifications';
import type { EpochMs } from '@/lib/time';
import type { Tone } from '@/lib/ui';
import type { ReactNode } from 'react';

/** What the section reads of the link. */
type LinkFacts = Readonly<{ link: LinkStatus; failed: number; zone: string }>;

/** One state of the link as the section tells it: its label, its tone and one sentence. */
type StateView = Readonly<{ status: string; tone: Tone; text: string }>;

/** `instant` in full, with the zone it is written in, which the section cannot count on a page to state (CL-IHM-04). */
const inFull = (instant: EpochMs, zone: string): string => formatInstant(instant, zone, 'full');

/** The state of the link in words (TEL-28, TEL-32, TEL-37). */
function stateView(link: LinkStatus, zone: string): StateView {
  switch (link.status) {
    case 'not_linked': {
      return {
        status: label('TelegramLinkStatus', 'not_linked'),
        tone: 'neutral',
        text: sentence('interface.telegramNotLinked'),
      };
    }
    case 'awaiting_confirmation': {
      const date = inFull(link.codeExpiresAt, zone);
      return {
        status: label('TelegramLinkStatus', 'awaiting_confirmation'),
        tone: 'info',
        text: sentence('interface.telegramCodeValidUntil', { date }),
      };
    }
    case 'linked': {
      const since = formatDate(userDay(link.since, zone), 'full');
      return {
        status: label('TelegramLinkStatus', 'linked', { date: since }),
        tone: 'success',
        text:
          link.codeExpiresAt === null
            ? sentence('interface.telegramSendsToChat')
            : sentence('interface.telegramOtherCodeWaits', {
                date: inFull(link.codeExpiresAt, zone),
              }),
      };
    }
    case 'broken': {
      return {
        status: label('TelegramLinkStatus', 'broken'),
        tone: 'danger',
        text: sentence('interface.telegramNothingSent'),
      };
    }
  }
}

/** The state of the link, its last successful send and the number of failed messages (TEL-32). */
function LinkDetails({ link, failed, zone }: LinkFacts): ReactNode {
  const { status, tone, text } = stateView(link, zone);
  const { lastSuccessfulSendAt } = link;
  return (
    <>
      <p>
        <StatusPill label={status} tone={tone} />
      </p>
      <p>{text}</p>
      <DefinitionList
        items={[
          {
            term: sentence('interface.telegramLastSend'),
            details:
              lastSuccessfulSendAt === null
                ? sentence('interface.telegramNoSend')
                : inFull(lastSuccessfulSendAt, zone),
          },
          { term: sentence('interface.telegramFailedMessages'), details: formatCount(failed) },
        ]}
      />
    </>
  );
}

/**
 * What the section reads of the link, or null while the database cannot be reached, the kind
 * of its error alone logged (TRV-64).
 */
async function readFacts(): Promise<LinkFacts | null> {
  const database = await getDb();
  if (!database.ok) {
    logger.error('The Telegram link could not be read.', { cause: database.error.kind });
    return null;
  }
  const { db } = database;
  const [link, failed, zone] = await Promise.all([
    linkStatus(db),
    failedCount(db),
    getParam(db, 'display.timeZone'),
  ]);
  return { link, failed, zone };
}

/**
 * The Telegram link of the notification settings (TEL-28, TEL-30, TEL-32): its state in words,
 * the last successful send and the number of failed messages, read at this request, and
 * "Unlink" while there is something to unlink. No chat identifier shows. The form stays at the
 * same place in every state, so that what it tells outlives a change of state.
 */
export async function LinkSection(): Promise<ReactNode> {
  // The state of a code depends on the clock: the link is read at the request.
  await io();
  const facts = await readFacts();
  return (
    <Card title={sentence('interface.telegramLink')}>
      {facts === null ? (
        <Notice tone="danger" message={sentence('interface.telegramLinkNotRead')} />
      ) : (
        <LinkDetails {...facts} />
      )}
      <UnlinkForm
        action={unlinkAction}
        isOffered={facts !== null && facts.link.status !== 'not_linked'}
      />
    </Card>
  );
}
