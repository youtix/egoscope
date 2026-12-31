import 'server-only';

import { and, asc, eq, isNotNull, isNull, ne } from 'drizzle-orm';

import { backtestRequests, eventTypes, followedPlayers, sensitivityProfiles } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { getUiSetting } from '@/lib/params';
import { sentence } from '@/lib/wording';

import { lot2GuideSteps } from './first-launch-steps-lot2';

import type { Database } from '@/lib/db';
import type { Route } from 'next';

/** The steps of the getting-started guide, in the order they are done (IHM-53). */
export type GuideStepKey =
  | 'install-app'
  | 'validate-type'
  | 'add-player'
  | 'request-backtest'
  | 'save-result'
  | 'view-profile'
  | 'link-telegram'
  | 'check-press-sources';

/** Where a step leads: its screen, or why it cannot be opened yet (CA-IHM-13). */
export type GuideStepAccess =
  Readonly<{ kind: 'open'; href: GuideHref }> | Readonly<{ kind: 'inactive'; reason: string }>;

/** The screens that a step leads to: the fixed ones, and a player, a request or a profile by its identifier. */
type GuideHref =
  | Route
  | Route<`/players/${string}`>
  | Route<`/backtests/${string}`>
  | Route<`/players/${string}/profiles/${string}`>;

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

const open = (href: GuideHref): GuideStepAccess => ({ kind: 'open', href });
const inactive = (reason: string): GuideStepAccess => ({ kind: 'inactive', reason });

/** The identifier of the player who was followed first and is not withdrawn, if any. */
async function firstPlayerId(db: Database): Promise<string | undefined> {
  const [player] = await db
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .where(ne(followedPlayers.status, 'withdrawn'))
    .orderBy(asc(followedPlayers.addedAt))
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
 * A request to do whose prompt was copied, an imported request, and any request to do, each
 * with its identifier (IHM-53): the first two are the ways in which the owner went through
 * the request step; when neither exists, the third is a request to do whose prompt waits to
 * be copied.
 */
async function requestsOfGuide(db: Database) {
  const [copied] = await db
    .select({ id: backtestRequests.id })
    .from(backtestRequests)
    .where(and(eq(backtestRequests.status, 'to_do'), isNotNull(backtestRequests.lastCopiedAt)))
    .limit(1);
  const [imported] = await db
    .select({ id: backtestRequests.id })
    .from(backtestRequests)
    .where(eq(backtestRequests.status, 'imported'))
    .limit(1);
  const [toDo] = await db
    .select({ id: backtestRequests.id })
    .from(backtestRequests)
    .where(eq(backtestRequests.status, 'to_do'))
    .limit(1);
  return { copied, imported, toDo };
}

/** The screen of the first profile of a player who is not withdrawn, if any profile exists. */
async function firstProfile(db: Database): Promise<GuideHref | undefined> {
  const [profile] = await db
    .select({ playerId: sensitivityProfiles.playerId, typeId: sensitivityProfiles.eventTypeId })
    .from(sensitivityProfiles)
    .innerJoin(followedPlayers, eq(followedPlayers.id, sensitivityProfiles.playerId))
    .where(ne(followedPlayers.status, 'withdrawn'))
    .orderBy(asc(sensitivityProfiles.id))
    .limit(1);
  return profile === undefined ? undefined : paths.profile(profile.playerId, profile.typeId);
}

/**
 * Where "Request a backtest and copy the prompt" leads, or why it cannot yet (IHM-55,
 * CA-IHM-13): to the request that still waits for its prompt to be copied when there is one,
 * else to the first player's page, where a backtest is requested.
 */
function requestAccess(
  hasType: boolean,
  playerId: string | undefined,
  waitingRequestId: number | undefined,
): GuideStepAccess {
  if (!hasType) {
    return inactive(sentence('interface.noValidatedType'));
  }
  if (waitingRequestId !== undefined) {
    return open(paths.request(waitingRequestId));
  }
  return playerId === undefined
    ? inactive(sentence('interface.guideNoPlayer'))
    : open(paths.player(playerId));
}

/**
 * Where "Paste and save the result" leads, or why it cannot yet (IHM-53): to its request once
 * the prompt was copied or the result is saved, else it says whether a request waits for its
 * prompt to be copied or no request was made.
 */
function saveResultAccess(
  requestId: number | undefined,
  hasWaitingRequest: boolean,
): GuideStepAccess {
  if (requestId !== undefined) {
    return open(paths.request(requestId));
  }
  return inactive(
    sentence(hasWaitingRequest ? 'interface.guidePromptNotCopied' : 'interface.guideNoRequest'),
  );
}

/**
 * Where "Look at the first profile" leads, or why it cannot yet (IHM-53): a saved result
 * writes no profile at once, a scheduled calculation does, so the reason says which of the
 * two the owner waits for.
 */
function profileAccess(profile: GuideHref | undefined, isResultSaved: boolean): GuideStepAccess {
  if (profile !== undefined) {
    return open(profile);
  }
  return inactive(
    sentence(isResultSaved ? 'interface.guideProfilePending' : 'interface.guideNoProfile'),
  );
}

/**
 * The steps of the getting-started guide, six in Lot 1 and two more in Lot 2, each checked by
 * stored data alone (the validated research types, the followed players, the requests, the
 * interface setting `firstProfileViewedAt`, and in Lot 2 the Telegram link and the press
 * sources), never by hand, and each leading to its screen or saying why not yet (IHM-53,
 * CA-IHM-13, CL-IHM-28). The first, installing the app, is optional and blocks none: only
 * this device can tell that it is done, so it carries no answer. A withdrawn player counts
 * for no step.
 */
export async function guideSteps(db: Database): Promise<readonly GuideStep[]> {
  const [hasType, playerId, requests, profile, firstViewed] = await Promise.all([
    hasResearchType(db),
    firstPlayerId(db),
    requestsOfGuide(db),
    firstProfile(db),
    getUiSetting(db, 'firstProfileViewedAt'),
  ]);
  const { copied, imported, toDo } = requests;
  const requestId = copied?.id ?? imported?.id;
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
      done: requestId !== undefined,
      access: requestAccess(hasType, playerId, requestId === undefined ? toDo?.id : undefined),
    },
    {
      key: 'save-result',
      label: sentence('interface.guideSaveResult'),
      done: imported !== undefined,
      access: saveResultAccess(requestId, toDo !== undefined),
    },
    {
      key: 'view-profile',
      label: sentence('interface.guideViewProfile'),
      done: firstViewed.value !== null,
      access: profileAccess(profile, imported !== undefined),
    },
    // --- Slot: the two steps of Lot 2, "Link Telegram" and "Check the press sources" (IHM-53),
    // which UI-home-lot2 adds, each shown only while EGOSCOPE_LOT is 2 ---
    ...(await lot2GuideSteps(db)),
  ];
}
