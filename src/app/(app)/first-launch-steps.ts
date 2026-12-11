import 'server-only';

import { and, asc, eq, isNotNull, isNull, ne, sql } from 'drizzle-orm';

import { backtestRequests, eventTypes, followedPlayers, sensitivityProfiles } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { getUiSetting } from '@/lib/params';
import { sentence } from '@/lib/wording';

import type { Database } from '@/lib/db';
import type { Route } from 'next';

/** The steps of the getting-started guide in Lot 1, in the order they are done (IHM-53). */
export type GuideStepKey =
  | 'install-app'
  | 'validate-type'
  | 'add-player'
  | 'request-backtest'
  | 'save-result'
  | 'view-profile';

/** Where a step leads: its screen, or why it cannot be opened yet (CA-IHM-13). */
export type GuideStepAccess =
  Readonly<{ kind: 'open'; href: Route }> | Readonly<{ kind: 'inactive'; reason: string }>;

/**
 * One step of the guide as Home shows it: its words, whether the stored data say it is
 * done, which is `null` for the one step that this device alone can tell, and where it leads.
 */
export type GuideStep = Readonly<{
  key: GuideStepKey;
  label: string;
  done: boolean | null;
  access: GuideStepAccess;
}>;

const open = (href: Route): GuideStepAccess => ({ kind: 'open', href });
const inactive = (reason: string): GuideStepAccess => ({ kind: 'inactive', reason });

/** The identifier of the player who was followed first and is not withdrawn, if any. */
async function firstPlayerId(db: Database): Promise<string | undefined> {
  const [player] = await db
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .where(ne(followedPlayers.status, 'withdrawn'))
    .orderBy(asc(followedPlayers.addedAt), asc(followedPlayers.id))
    .limit(1);
  return player?.id;
}

/**
 * Whether a validated research type exists: a validated type without a calendar
 * derivation, the only kind that a backtest can ask for (CL-IHM-28, CL-BKT-03).
 */
async function hasResearchType(db: Database): Promise<boolean> {
  const [type] = await db
    .select({ id: eventTypes.id })
    .from(eventTypes)
    .where(and(eq(eventTypes.status, 'validated'), isNull(eventTypes.calendarDerivation)))
    .limit(1);
  return type !== undefined;
}

/**
 * The request still to do, one whose prompt was copied first, and the first imported
 * request, each with its identifier (IHM-53).
 */
async function requestsOfGuide(db: Database) {
  const [toDo] = await db
    .select({ id: backtestRequests.id, copied: isNotNull(backtestRequests.lastCopiedAt) })
    .from(backtestRequests)
    .where(eq(backtestRequests.status, 'to_do'))
    .orderBy(sql`${backtestRequests.lastCopiedAt} IS NULL`, asc(backtestRequests.id))
    .limit(1);
  const [imported] = await db
    .select({ id: backtestRequests.id })
    .from(backtestRequests)
    .where(eq(backtestRequests.status, 'imported'))
    .orderBy(asc(backtestRequests.id))
    .limit(1);
  return { toDo, imported };
}

/** The screen of the first profile of a player who is not withdrawn, if any profile exists. */
async function firstProfile(db: Database): Promise<Route | undefined> {
  const [profile] = await db
    .select({ playerId: sensitivityProfiles.playerId, typeId: sensitivityProfiles.eventTypeId })
    .from(sensitivityProfiles)
    .innerJoin(followedPlayers, eq(followedPlayers.id, sensitivityProfiles.playerId))
    .where(ne(followedPlayers.status, 'withdrawn'))
    .orderBy(asc(sensitivityProfiles.id))
    .limit(1);
  return profile === undefined ? undefined : paths.profile(profile.playerId, profile.typeId);
}

/** Where "Request a backtest and copy the prompt" leads, or why it cannot yet (IHM-55, CA-IHM-13). */
function requestAccess(hasType: boolean, playerId: string | undefined): GuideStepAccess {
  if (!hasType) {
    return inactive(sentence('interface.noValidatedType'));
  }
  return playerId === undefined
    ? inactive(sentence('interface.guideNoPlayer'))
    : open(paths.player(playerId));
}

/**
 * The six steps of the getting-started guide of Lot 1, each checked by stored data alone
 * (the validated research types, the followed players, the requests, the interface setting
 * `firstProfileViewedAt`), never by hand, and each leading to its screen or saying why not
 * yet (IHM-53, CA-IHM-13, CL-IHM-28). The first, installing the app, is optional and blocks
 * none: only this device can tell that it is done, so it carries no answer. A withdrawn
 * player counts for no step.
 */
export async function guideSteps(db: Database): Promise<readonly GuideStep[]> {
  const [hasType, playerId, requests, profile, firstViewed] = await Promise.all([
    hasResearchType(db),
    firstPlayerId(db),
    requestsOfGuide(db),
    firstProfile(db),
    getUiSetting(db, 'firstProfileViewedAt'),
  ]);
  const { toDo, imported } = requests;
  const wasPromptCopied = imported !== undefined || toDo?.copied === true;
  const requestId = wasPromptCopied ? (toDo?.id ?? imported?.id) : undefined;
  return [
    {
      key: 'install-app',
      label: sentence('interface.guideInstall'),
      done: null,
      access: open(paths.help()),
    },
    {
      key: 'validate-type',
      label: sentence('interface.guideValidateType'),
      done: hasType,
      access: open(paths.types()),
    },
    {
      key: 'add-player',
      label: sentence('interface.guideAddPlayer'),
      done: playerId !== undefined,
      access: open(paths.newPlayer()),
    },
    {
      key: 'request-backtest',
      label: sentence('interface.guideRequestBacktest'),
      done: wasPromptCopied,
      access: requestAccess(hasType, playerId),
    },
    {
      key: 'save-result',
      label: sentence('interface.guideSaveResult'),
      done: imported !== undefined,
      access:
        requestId === undefined
          ? inactive(sentence('interface.guideNoRequest'))
          : open(paths.request(requestId)),
    },
    {
      key: 'view-profile',
      label: sentence('interface.guideViewProfile'),
      done: firstViewed.value !== null,
      access:
        profile === undefined ? inactive(sentence('interface.guideNoProfile')) : open(profile),
    },
    // --- Slot: the two steps of Lot 2, "Link Telegram" and "Check the press sources" (IHM-53),
    // which UI-home-lot2 adds, each shown only while EGOSCOPE_LOT is 2 ---
  ];
}
