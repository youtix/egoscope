/**
 * The tables that an earlier version of the schema held and this build no longer declares, by
 * name, each classified as the archive held it: `archived`, its rows in the archive, or
 * `outside` the archive, as the build's `isOutsideArchive` keeps its tables out (CL-TRV-05,
 * CL-DSN-08). The backup taken before a migration reads the structure that the database still
 * has, and fails on a table that neither the build nor these lists classify (TRV-55, CL-TRV-19).
 */
export type FormerTables = Readonly<{ archived: readonly string[]; outside: readonly string[] }>;

// A migration that drops or renames a table adds its old name here, in one of the lists, as
// the archive held it; former-tables.test.ts checks every table of drizzle/meta/ against them.
// No table has been dropped or renamed yet.
export const FORMER_TABLES: FormerTables = { archived: [], outside: [] };
