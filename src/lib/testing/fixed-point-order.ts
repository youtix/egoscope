// How the guard of the seeds (issue #993) compares two databases that were seeded in another
// order, which fixed-point-order.test.ts does. Internal to the module.
import { pruned } from './fixed-point';

import type { PlayerReads } from './fixed-point';

// What two databases that show the same differ by: an identifier follows the order of the
// seeds, and the database itself stamps the writing of a row, by a clock that no test stops.
const OF_ONE_DATABASE = /(?:^id|Ids?|^createdAt|^updatedAt)$/u;

/** The order of two texts by their code units, the same on every machine. */
const compareText = (one: string, other: string): number =>
  one < other ? -1 : Number(one > other);

/**
 * `reads` without the identifiers and the stamps of the rows, at any depth: what two
 * databases that were seeded in another order have in common. The players of one name, whose
 * order follows their identifiers, come in the order of what is left of them.
 */
export function acrossDatabases(reads: PlayerReads): unknown {
  return Array.from(reads, ([name, players]) => {
    const common = players.map((player) => pruned(player, (key) => OF_ONE_DATABASE.test(key)));
    return [
      name,
      common.toSorted((one, other) => compareText(JSON.stringify(one), JSON.stringify(other))),
    ];
  });
}
