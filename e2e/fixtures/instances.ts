/**
 * The instances of the end-to-end tests: the rows of a per-caller scenario that one test
 * alone owns, on its project and its server, named with its key, so that it may change or
 * remove them while the other journeys and the other device run against the same server
 * (CLAUDE.md, "End-to-end tests"). Nothing here loads a file of src/: the answers of the
 * seed control are validated with zod.
 */
import { createHash } from 'node:crypto';

import { expect } from '@playwright/test';
import { z } from 'zod';

import { LOT2_INSTANCE_SCHEMAS, NAMED_PLAYER } from './instances-lot2';

import type { APIRequestContext } from '@playwright/test';

// The control that seeds, and its answer to a seed that it applied.
const SEED = '/api/test/seed';
const OK = 200;
// How many hexadecimal digits of the hash make a key, as `INSTANCE_KEY` of the test
// support says: ten.
const KEY_DIGITS = 10;

/**
 * The key of the test that Playwright names `testId`, at its `retry`: the first ten
 * hexadecimal digits of the SHA-256 of `<testId>:<retry>`. The identifier differs from one
 * project, file, title path and repetition to another, so the key is the test's own on its
 * project, the same in a fixture and in the test's body; a retried test gets a fresh one.
 */
export function instanceKey({
  testId,
  retry,
}: Readonly<{ testId: string; retry: number }>): string {
  return createHash('sha256')
    .update(`${testId}:${String(retry)}`)
    .digest('hex')
    .slice(0, KEY_DIGITS);
}

// A type and a historical event of own-types-to-merge, which it answers in lists.
const OWN_TYPE_TO_MERGE = z.strictObject({ id: z.string(), name: z.string() });
const OWN_EVENT_TO_MERGE = z.strictObject({
  id: z.int(),
  typeId: z.string(),
  description: z.string(),
});
// An illustration source of a proposal, as `own-type-to-reject` answers it.
const SOURCE = z.strictObject({ url: z.string(), outlet: z.string(), title: z.string() });

// An event of own-bereavement-event, which it answers in a list.
const OWN_BEREAVEMENT_EVENT = z.strictObject({
  id: z.int(),
  referenceDateOn: z.iso.date(),
  description: z.string(),
  sourceTitle: z.string(),
  entryId: z.int(),
});
// A case of own-player-with-cases, which it answers in a list.
const OWN_CASE = z.strictObject({ id: z.int(), gameDay: z.iso.date() });

// A player of a per-caller scenario with his request to do, whose prompt was copied.
const COPIED_REQUEST = z.strictObject({
  player: NAMED_PLAYER,
  request: z.strictObject({ id: z.int(), reference: z.string() }),
});

// A type of an instance, and its events, as the events to review give them.
const OWN_TYPE = z.strictObject({ id: z.string(), name: z.string() });
const OWN_EVENTS = z.array(z.strictObject({ id: z.int(), description: z.string() }));

// An identity that own-remappable-player offers for its player, which it answers in a list.
const REMAPPABLE_IDENTITY = z.strictObject({
  sourcePlayerRef: z.string(),
  season: z.string(),
  team: z.strictObject({ id: z.int(), name: z.string() }),
});

// What each per-caller scenario of src/lib/testing/instances/ answers, by name: one schema
// per scenario. A task that adds a Lot 2 scenario adds its schema in instances-lot2.ts, and
// one that adds any other scenario adds it here. The spread stays the last member: TypeScript
// then refuses a name that both files hold, while a member written before a spread would be
// replaced without an error by one of the same name that the spread brings.
const INSTANCE_SCHEMAS = {
  'own-backtest-block': z.strictObject({
    withoutBacktest: z.strictObject({
      id: z.uuid(),
      name: z.string(),
      status: z.literal('paused'),
    }),
    profiled: z.strictObject({ id: z.uuid(), name: z.string(), status: z.literal('paused') }),
    request: z.strictObject({ id: z.int(), reference: z.string() }),
    eventType: z.strictObject({ id: z.string(), name: z.string() }),
    firstUncoveredOn: z.iso.date(),
  }),
  'own-copied-requests': z.strictObject({ first: COPIED_REQUEST, second: COPIED_REQUEST }),
  'own-bereavement-event': z.strictObject({
    player: z.strictObject({ id: z.uuid(), name: z.string(), status: z.literal('paused') }),
    eventType: z.strictObject({ id: z.string(), name: z.string() }),
    request: z.strictObject({ id: z.int(), reference: z.string() }),
    imported: z.strictObject({ id: z.int(), sequenceNumber: z.int() }),
    day: z.iso.date(),
    events: z.tuple([OWN_BEREAVEMENT_EVENT, OWN_BEREAVEMENT_EVENT]),
  }),
  'own-bereavement-request-to-do': z.strictObject({
    player: z.strictObject({ id: z.uuid(), name: z.string(), status: z.literal('paused') }),
    request: z.strictObject({
      id: z.int(),
      reference: z.string(),
      startOn: z.string(),
      endOn: z.string(),
    }),
    eventType: z.strictObject({ id: z.string(), name: z.string() }),
  }),
  'own-directory-identity': z.strictObject({
    identity: z.strictObject({
      sourcePlayerRef: z.string(),
      name: z.string(),
      season: z.string(),
    }),
    team: z.strictObject({ id: z.int(), name: z.string() }),
  }),
  'own-events-to-review': z.strictObject({
    player: z.strictObject({ id: z.uuid(), name: z.string(), status: z.literal('paused') }),
    narrowed: z.strictObject({ id: z.string(), name: z.string(), events: OWN_EVENTS }),
    split: z.strictObject({
      id: z.string(),
      name: z.string(),
      events: OWN_EVENTS,
      into: z.array(OWN_TYPE),
    }),
    target: OWN_TYPE,
  }),
  'own-journal-entries': z.strictObject({
    player: z.strictObject({ id: z.uuid(), name: z.string() }),
    firstDay: z.iso.date(),
    secondDay: z.iso.date(),
    lateEntry: z.strictObject({ id: z.int(), messageKey: z.string() }),
    earlyEntry: z.strictObject({ id: z.int(), messageKey: z.string() }),
  }),
  'own-player-to-delete': z.strictObject({
    player: z.strictObject({ id: z.uuid(), name: z.string(), status: z.literal('paused') }),
    request: z.strictObject({ id: z.int(), reference: z.string() }),
    imported: z.strictObject({ id: z.int(), sequenceNumber: z.int() }),
    requestToDo: z.strictObject({ id: z.int(), reference: z.string() }),
    historicalEvent: z.strictObject({ id: z.int(), description: z.string() }),
    calendarEvent: z.strictObject({ id: z.int(), description: z.string() }),
    validCase: z.strictObject({ id: z.int() }),
    trackedCase: z.strictObject({ id: z.int() }),
  }),
  'own-player-with-cases': z.strictObject({
    player: z.strictObject({ id: z.uuid(), name: z.string(), status: z.literal('paused') }),
    eventType: z.strictObject({ id: z.string(), name: z.string() }),
    cases: z.array(OWN_CASE),
  }),
  'own-profiled-player': z.strictObject({
    player: z.strictObject({ id: z.uuid(), name: z.string(), status: z.literal('paused') }),
    request: z.strictObject({ id: z.int(), reference: z.string() }),
    imported: z.strictObject({ id: z.int(), sequenceNumber: z.int() }),
    eventType: z.strictObject({ id: z.string(), name: z.string() }),
    event: z.strictObject({ id: z.int(), description: z.string(), referenceDateOn: z.string() }),
    source: z.strictObject({ id: z.int(), url: z.string(), outlet: z.string(), title: z.string() }),
  }),
  'own-remappable-player': z.strictObject({
    player: z.strictObject({ id: z.uuid(), name: z.string(), status: z.literal('paused') }),
    identities: z.array(REMAPPABLE_IDENTITY),
  }),
  'own-request-to-do': z.strictObject({
    player: z.strictObject({ id: z.uuid(), name: z.string(), status: z.literal('paused') }),
    request: z.strictObject({ id: z.int(), reference: z.string(), promptText: z.string() }),
  }),
  'own-request-to-edit': z.strictObject({
    player: z.strictObject({ id: z.uuid(), name: z.string(), status: z.literal('paused') }),
    request: z.strictObject({ id: z.int(), reference: z.string() }),
  }),
  'own-type-to-edit': z.strictObject({
    eventType: z.strictObject({ id: z.string(), name: z.string(), definition: z.string() }),
  }),
  'own-type-to-modify': z.strictObject({
    eventType: z.strictObject({ id: z.string(), name: z.string() }),
    player: z.strictObject({ id: z.uuid(), name: z.string(), status: z.literal('paused') }),
    event: z.strictObject({ id: z.int(), description: z.string() }),
  }),
  'own-types-to-merge': z.strictObject({
    types: z.array(OWN_TYPE_TO_MERGE),
    player: z.strictObject({ id: z.uuid(), name: z.string(), status: z.literal('paused') }),
    events: z.array(OWN_EVENT_TO_MERGE),
  }),
  'own-type-to-reject': z.strictObject({
    type: z.strictObject({ id: z.string(), name: z.string() }),
    sources: z.tuple([SOURCE, SOURCE]),
  }),
  'own-type-to-split': z.strictObject({
    eventType: z.strictObject({ id: z.string(), name: z.string() }),
    player: z.strictObject({ id: z.uuid(), name: z.string(), status: z.literal('paused') }),
    eventCount: z.int(),
  }),
  'own-type-to-withdraw': z.strictObject({
    type: z.strictObject({ id: z.string(), name: z.string() }),
  }),
  'own-types-to-validate': z.strictObject({
    undated: z.strictObject({ id: z.string(), name: z.string() }),
    research: z.strictObject({ id: z.string(), name: z.string() }),
    calendarDerived: z.strictObject({ id: z.string(), name: z.string() }),
  }),
  ...LOT2_INSTANCE_SCHEMAS,
};

// What each per-caller scenario answers, by name, and the schema of each answer as a plain
// reader of that answer, so that a name chosen at run time gives its own answer's type.
type Answers = {
  [Name in keyof typeof INSTANCE_SCHEMAS]: z.output<(typeof INSTANCE_SCHEMAS)[Name]>;
};
const INSTANCE_ANSWERS: { [Name in keyof Answers]: z.ZodType<Answers[Name]> } = INSTANCE_SCHEMAS;

/** The name of a per-caller scenario. */
export type InstanceName = keyof Answers;

/** What the per-caller scenario `Name` answers. */
export type InstanceAnswer<Name extends InstanceName> = Answers[Name];

// What the seed answers a seed under a key.
const SEEDED = z.strictObject({
  applied: z.array(z.string()),
  instance: z.string(),
  written: z.record(z.string(), z.unknown()),
});

/**
 * Seeds the instance `key` of the per-caller scenario `name` through `request`, on the
 * server of its project, and gives what the scenario wrote. The server refuses an instance
 * that it holds already: a test seeds one instance once per server start.
 */
export async function seedInstance<Name extends InstanceName>(
  request: APIRequestContext,
  key: string,
  name: Name,
): Promise<InstanceAnswer<Name>> {
  const response = await request.post(SEED, { data: { scenarios: [name], instance: key } });
  expect(
    response.status(),
    `The seed refused the instance ${key} of ${name}: ${await response.text()}. A test seeds an instance once per server start: to run it again, start the server again.`,
  ).toBe(OK);
  const seeded = SEEDED.parse(await response.json());
  expect(seeded.instance).toBe(key);
  expect(seeded.applied).toStrictEqual([name]);
  return INSTANCE_ANSWERS[name].parse(seeded.written[name]);
}
