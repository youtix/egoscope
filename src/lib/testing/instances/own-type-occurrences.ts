import assert from 'node:assert/strict';

import { eq } from 'drizzle-orm';

import { followedPlayers } from '@/lib/db';
import { addOccurrence, receiveDetectionProposal } from '@/lib/taxonomy';
import { now, toEpochMs } from '@/lib/time';

import { insertUnmappedPlayer } from '../factories/players';

import type { InstanceKey, InstanceScenario } from '../instance-scenario';
import type { Database, Transaction } from '@/lib/db';
import type { DetectedFact, DetectionProposal } from '@/lib/taxonomy';

/** What a journey reads of an occurrence: its article's outlet and title, and its justification. */
type Copied = Readonly<{ outlet: string; title: string; justification: string }>;

/** A detection proposal of the instance, with the fact it was born from. */
type Proposal = Readonly<{ id: string; name: string; originating: Copied }>;

/** What `ownTypeOccurrences` wrote under one key: two close detection proposals and their player. */
export type OwnTypeOccurrences = Readonly<{
  player: Readonly<{ id: string; name: string; status: 'paused' }>;
  first: Proposal & Readonly<{ ordinary: Copied }>;
  second: Proposal;
}>;

const HOUR_MS = 3_600_000;
const FIRST_ORIGINATING_HOURS_AGO = 3;
const ORDINARY_HOURS_AGO = 2;
const SECOND_ORIGINATING_HOURS_AGO = 1;

/** What one article of the instance says, before the key is written into it. */
type Article = Readonly<{
  slug: string;
  outlet: string;
  title: string;
  justification: string;
  hoursAgo: number;
  precision: DetectedFact['article']['publicationPrecision'];
}>;

// The names of the proposals share one word before the key, so that they stay close with
// each other (CL-TAX-05) even if the key were not counted. Their definitions share none, so
// that only the names join them. Each stays short enough for its identifier to keep the key.
const FIRST = {
  name: 'Podcast quarrel',
  definition: 'Sharp words with a former teammate are traded during an audio show.',
  originating: {
    slug: 'first',
    outlet: 'Harbor Courier',
    title: 'An audio show turns sour',
    justification: 'No validated type covers a dispute aired on a show',
    hoursAgo: FIRST_ORIGINATING_HOURS_AGO,
    precision: 'exact',
  },
  ordinary: {
    slug: 'ordinary',
    outlet: 'Lakeside Gazette',
    title: 'The dispute goes on',
    justification: 'The same dispute is told again',
    hoursAgo: ORDINARY_HOURS_AGO,
    precision: 'approximate',
  },
} as const;
const SECOND = {
  name: 'Podcast feud',
  definition: 'An interview revives an old grudge between two locker rooms.',
  originating: {
    slug: 'second',
    outlet: 'Ridge Herald',
    title: 'An old grudge returns',
    justification: 'No validated type covers a grudge revived in an interview',
    hoursAgo: SECOND_ORIGINATING_HOURS_AGO,
    precision: 'exact',
  },
} as const;

/** The name of the player of the instance `key`, an invented one. */
const nameOf = (key: InstanceKey): string => `Caspian Lorrimer ${key}`;

/** Whether the player of the instance `key` is in `db`. */
async function isWritten(db: Database, key: InstanceKey): Promise<boolean> {
  const players = await db
    .select({ id: followedPlayers.id })
    .from(followedPlayers)
    .where(eq(followedPlayers.displayName, nameOf(key)));
  return players.length > 0;
}

/** The fact of `article` about the player `playerId`, and what a journey reads of it. */
function factOf(
  key: InstanceKey,
  playerId: string,
  article: Article,
): Readonly<{ fact: DetectedFact; copied: Copied }> {
  const copied = {
    outlet: `${article.outlet} ${key}`,
    title: `${article.title} ${key}`,
    justification: `${article.justification}, instance ${key}.`,
  };
  const fact = {
    playerId,
    justification: copied.justification,
    article: {
      url: `https://news.example.test/own-type-occurrences/${key}/${article.slug}`,
      outlet: copied.outlet,
      title: copied.title,
      publishedAt: toEpochMs(now() - article.hoursAgo * HOUR_MS),
      publicationPrecision: article.precision,
    },
  };
  return { fact, copied };
}

/** Creates the detection proposal `proposal`, and answers its identifier and name. */
async function propose(
  tx: Transaction,
  proposal: DetectionProposal,
): Promise<Readonly<{ id: string; name: string }>> {
  const received = await receiveDetectionProposal(tx, proposal);
  assert.ok(received.ok, `The proposal was refused: ${JSON.stringify(received)}`);
  return { id: received.value.typeId, name: proposal.name };
}

/**
 * Writes the instance `key`: a paused player `Caspian Lorrimer <key>`, two pending detection
 * proposals named `Podcast quarrel <key>` and `Podcast feud <key>`, each with its
 * originating occurrence about that player, and one ordinary occurrence more on the first.
 * Each article is published in the last hours of the server's clock. It writes no validated
 * type. Answers what a journey reads of them.
 */
async function write(db: Database, key: InstanceKey): Promise<OwnTypeOccurrences> {
  const player = await insertUnmappedPlayer(db, { displayName: nameOf(key), status: 'paused' });
  const originating = factOf(key, player.id, FIRST.originating);
  const ordinary = factOf(key, player.id, FIRST.ordinary);
  const other = factOf(key, player.id, SECOND.originating);
  return db.transaction(async (tx) => {
    const first = await propose(tx, {
      name: `${FIRST.name} ${key}`,
      definition: FIRST.definition,
      fact: originating.fact,
    });
    const added = await addOccurrence(tx, first.id, ordinary.fact);
    assert.ok(added.ok, `The occurrence was refused: ${JSON.stringify(added)}`);
    const second = await propose(tx, {
      name: `${SECOND.name} ${key}`,
      definition: SECOND.definition,
      fact: other.fact,
    });
    return {
      player: { id: player.id, name: player.displayName, status: 'paused' },
      first: { ...first, originating: originating.copied, ordinary: ordinary.copied },
      second: { ...second, originating: other.copied },
    };
  });
}

/**
 * A per-caller scenario (TRV-76, TAX-18): two close detection proposals, their occurrences
 * and the paused player whom they name, which the journeys of the occurrences on a type's
 * sheet read, attach and detach without touching any other journey or device. The player is
 * paused, so that an instance takes no place under `players.maxActive`, and no type it
 * writes is validated, so that no screen of another journey serves them.
 */
export const ownTypeOccurrences: InstanceScenario<OwnTypeOccurrences> = {
  exists: isWritten,
  write,
};
