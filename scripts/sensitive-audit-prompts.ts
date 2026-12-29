/**
 * The audit of the prompts that leave the application (DSN-04), run by the unit suite alone:
 * the research prompt of a request and the exploration prompts, written under a configuration
 * of the owner that holds a marker wherever a text goes and every parameter away from its
 * default, and searched for the markers, a time zone and an address of the configuration.
 */
import { eq } from 'drizzle-orm';

import { createRequest } from '@/lib/backtests';
import { backtestRequests } from '@/lib/db';
import { listRegistry, setParam } from '@/lib/params';
import { generateExplorationPrompt } from '@/lib/taxonomy';

import type { Database, Transaction } from '@/lib/db';
import type { Lot, OverridableKey, ParamValue, RegistryRow } from '@/lib/params';
import type { ExplorationPromptChoice } from '@/lib/taxonomy';

/** The word that every text of the owner holds, and that no prompt may. */
export const MARKER = 'zzmarker';

/** The prompts that the owner copies into an outside tool, each under its name. */
export type Prompts = ReadonlyMap<string, string>;

type Setting = NonNullable<RegistryRow['setting']>;
type OwnerValue = ParamValue<OverridableKey>;

const EVERY_LOT: Lot = 2;
// The same day as the default zone's, at the instant that the test chooses.
const OTHER_ZONE = 'Africa/Nairobi';
const TOOL_ADDRESS = `https://tool.${MARKER}.example.com/research`;
// Times away from the defaults, the earliest and the latest for a bound between two of them.
const TIMES = ['02:17', '11:17', '21:17'];
const [EARLY = '', MIDDAY = ''] = TIMES;

// The values of the kinds of parameter whose default needs no reading, by the kind's name.
const VALUES_BY_KIND: ReadonlyMap<string, readonly OwnerValue[]> = new Map<
  string,
  readonly OwnerValue[]
>([
  ['time_of_day', TIMES],
  ['times_of_day', [[EARLY, MIDDAY]]],
  ['time_range', [{ start: EARLY, end: MIDDAY }]],
  ['increasing_minutes', [[1, 2]]],
  ['domain_list', [[`${MARKER}.example.com`]]],
  ['model_id', [`${MARKER}-model`]],
  ['time_zone', [OTHER_ZONE]],
  ['optional_https_address', [TOOL_ADDRESS]],
]);

/** Values of a parameter other than its default, the first of which its bounds may refuse. */
function otherValues({ input, defaultValue }: Setting): readonly OwnerValue[] {
  if (input.kind === 'toggle') {
    return [defaultValue !== true];
  }
  if (input.kind === 'choice') {
    return input.options.map(({ code }) => code).filter((code) => code !== defaultValue);
  }
  if ('min' in input) {
    // A quota limit has no number before the owner enters one.
    const value = typeof defaultValue === 'number' ? defaultValue : input.min;
    const step = 'step' in input ? input.step : 1;
    return [value + step, value - step];
  }
  return VALUES_BY_KIND.get(input.kind) ?? [];
}

/** Saves the first value other than the default that the registry accepts for `key`. */
async function changeParameter(
  tx: Transaction,
  key: OverridableKey,
  setting: Setting,
): Promise<void> {
  for (const value of otherValues(setting)) {
    const saved = await setParam(tx, { key, value, expectedVersion: setting.version });
    if (saved.ok) {
      return;
    }
  }
  throw new Error(`The registry accepts no other value of ${key} that the audit knows.`);
}

/** Moves every parameter of the registry away from its default, a marker in every text. */
export async function changeEveryParameter(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    const rows = await listRegistry(tx, EVERY_LOT);
    for (const row of rows) {
      if (row.setting !== null) {
        await changeParameter(tx, row.key, row.setting);
      }
    }
  });
}

/** The prompt of the request that the owner asks for `playerId`, as it is stored. */
async function researchPrompt(tx: Transaction, playerId: string): Promise<string> {
  const request = await createRequest(tx, playerId);
  if (!request.ok) {
    throw new Error(`No request for the player: ${request.error}`);
  }
  const [stored] = await tx
    .select({ prompt: backtestRequests.promptText })
    .from(backtestRequests)
    .where(eq(backtestRequests.id, request.value.id));
  return stored?.prompt ?? '';
}

async function explorationPrompt(
  tx: Transaction,
  choice: ExplorationPromptChoice,
): Promise<string> {
  const prompt = await generateExplorationPrompt(tx, choice);
  if (!prompt.ok) {
    throw new Error(`No exploration prompt: ${prompt.error.kind}`);
  }
  return prompt.value;
}

/**
 * Writes the research prompt of a new request for `playerId` and the exploration prompts,
 * general and targeted on an idea and on the proposal `typeId`, in the caller's transaction,
 * which a test rolls back to write them again under the same request reference.
 */
export async function writePrompts(
  tx: Transaction,
  { playerId, typeId }: Readonly<{ playerId: string; typeId: string }>,
): Promise<Prompts> {
  const idea = 'A public ranking leaves the player out.';
  return new Map([
    ['research', await researchPrompt(tx, playerId)],
    ['general exploration', await explorationPrompt(tx, { mode: 'general' })],
    [
      'exploration of an idea',
      await explorationPrompt(tx, { mode: 'targeted', aim: { kind: 'idea', idea } }),
    ],
    [
      'exploration of a proposal',
      await explorationPrompt(tx, { mode: 'targeted', aim: { kind: 'proposal', typeId } }),
    ],
  ]);
}

/** What each prompt holds of the owner: a marker or the name of a time zone (DSN-04). */
export function auditPrompts(prompts: Prompts): readonly string[] {
  // A zone without a slash, such as UTC, is also a word of the prompts.
  const zones = Intl.supportedValuesOf('timeZone').filter((zone) => zone.includes('/'));
  return [...prompts].flatMap(([name, prompt]) =>
    [MARKER, ...zones]
      .filter((text) => prompt.toLowerCase().includes(text.toLowerCase()))
      .map((text) => `${name}: ${text}`),
  );
}
