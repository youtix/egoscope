// How the guard of the seeds (issue #993) compares two databases that were seeded in another
// order, which fixed-point-order.test.ts does. Internal to the module.
import { pruned } from './fixed-point';

// What two databases that show the same differ by: an identifier follows the order of the
// seeds, and the database itself stamps the writing of a row, by a clock that no test stops.
const OF_ONE_DATABASE = /(?:^id|Ids?|^createdAt|^updatedAt)$/u;

/** `reads` without the identifiers and the stamps of the rows, at any depth: what two databases that were seeded in another order have in common. */
export function acrossDatabases(reads: ReadonlyMap<string, unknown>): unknown {
  return pruned(reads, (key) => OF_ONE_DATABASE.test(key));
}
