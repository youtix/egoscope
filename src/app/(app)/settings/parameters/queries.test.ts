import { readFileSync } from 'node:fs';
import path from 'node:path';

import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import { listRegistry, setParam } from '@/lib/params';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';

import { parametersScreen } from './queries';

import type { Database } from '@/lib/db';

// The register of the parameters in file 14: TRV-38, document by document, and TRV-39.
const SPEC_14 = readFileSync(
  path.join(import.meta.dirname, '../../../../../docs/14-exigences-transverses.md'),
  'utf8',
);
// A requirement of a spec file, "SEN-12", or a range of them, "SEN-12 à SEN-15"; never the
// tail of a hypothesis, "H-BKT-09", whose prefix comes before its own hyphen.
const REQUIREMENT =
  /(?<![\p{L}-])(?<prefix>[A-Z]{3})-(?<first>\d{2})(?: à \k<prefix>-(?<last>\d{2}))?/gu;
// The sentence of TRV-38 that names what is not a parameter, because the journal fixes it.
const NOT_PARAMETERS = 'Ne sont pas des paramètres';
// The register's own requirements, which it cites without defining a value: TRV-34 for the
// screen, TRV-38 and TRV-39 for the register.
const SELF_REFERENCES = ['TRV-34', 'TRV-38', 'TRV-39'];
// SEN-12 states that its threshold is the playing-time threshold of STA-14, which the
// registry cites; TRV-38 names it inside "SEN-12 à SEN-15".
const NO_VALUE_OF_ITS_OWN = ['SEN-12'];
// The parameters that only Lot 2 reads.
const LOT_2_KEYS = new Set(['players.exposureWindowDays', 'notifications.quietHours']);

/** The order of two texts, in English. */
const byText = (left: string, right: string): number => left.localeCompare(right, 'en');

/** The text of a requirement of file 14, from its bullet to the next one. */
function requirementText(id: string): string {
  const start = SPEC_14.indexOf(`- **${id}**`);
  return SPEC_14.slice(start, SPEC_14.indexOf('\n- **', start + 1));
}

/** Every requirement that TRV-38 and TRV-39 list as defining a tunable value, a range read as its every ID. */
function registerRequirements(): readonly string[] {
  const trv38 = requirementText('TRV-38');
  const register = `${trv38.slice(0, trv38.indexOf(NOT_PARAMETERS))}${requirementText('TRV-39')}`;
  return [...register.matchAll(REQUIREMENT)].flatMap(({ groups }) => {
    const { prefix = '', first = '', last = first } = groups ?? {};
    const count = Number(last) - Number(first) + 1;
    return Array.from(
      { length: count },
      (_, offset) => `${prefix}-${String(Number(first) + offset).padStart(2, '0')}`,
    );
  });
}

describe('parametersScreen', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TRV-34] [CL-IHM-23] groups the parameters of Lot 1 by owning file, in the order of the files, without a Lot 2 one', async () => {
    const { groups } = await parametersScreen(db, 1);
    const keys = groups.flatMap((group) => group.rows.map((row) => row.key));

    expect(groups.map((group) => group.file)).toStrictEqual([
      '01',
      '02',
      '05',
      '06',
      '07',
      '08',
      '12',
      '13',
      '14',
    ]);
    expect(groups[0]?.rows.map((row) => row.key)).toStrictEqual([
      'players.maxActive',
      'players.indicativeMin',
      'players.prolongedAbsenceGames',
    ]);
    expect(groups.every((group) => group.rows.every((row) => row.file === group.file))).toBe(true);
    expect(keys.filter((key) => LOT_2_KEYS.has(key))).toStrictEqual([]);
  });

  it('[TRV-34] [CL-IHM-23] keeps every parameter that the registry of Lot 1 lists, and none more', async () => {
    const { groups } = await parametersScreen(db, 1);
    const rows = await listRegistry(db, 1);

    expect(
      groups.flatMap((group) => group.rows.map((row) => row.key)).toSorted(byText),
    ).toStrictEqual(rows.map((row) => row.key).toSorted(byText));
  });

  it('[TRV-34] [CL-IHM-23] adds the files and the parameters of Lot 2 once Lot 2 runs, each group in the order of the registry', async () => {
    const { groups } = await parametersScreen(db, 2);

    expect(groups.map((group) => group.file)).toStrictEqual([
      '01',
      '02',
      '03',
      '04',
      '05',
      '06',
      '07',
      '08',
      '09',
      '10',
      '11',
      '12',
      '13',
      '14',
    ]);
    expect(groups[0]?.rows.map((row) => row.key)).toStrictEqual([
      'players.maxActive',
      'players.indicativeMin',
      'players.prolongedAbsenceGames',
      'players.exposureWindowDays',
    ]);
    const rows = await listRegistry(db, 2);
    expect(groups.flatMap((group) => group.rows)).toHaveLength(rows.length);
  });

  it("[TRV-34] gives the owner's zone, in which the screen dates each change", async () => {
    const before = await parametersScreen(db, 1);
    const saved = await db.transaction(async (tx) =>
      setParam(tx, { key: 'display.timeZone', value: 'America/New_York', expectedVersion: 0 }),
    );
    const after = await parametersScreen(db, 1);

    expect(saved.ok).toBe(true);
    expect([before.zone, after.zone]).toStrictEqual(['Europe/Paris', 'America/New_York']);
  });

  it('[CA-TRV-28] [TRV-38] [TRV-39] gives an entry to every requirement that the register lists as defining a tunable value', async () => {
    const listed = new Set(registerRequirements());
    const rows = await listRegistry(db, 2);
    const owning = new Set<string>(rows.map((row) => row.requirement));
    const exceptions = [...SELF_REFERENCES, ...NO_VALUE_OF_ITS_OWN];

    // The reading of the register: its ranges in full, its own exceptions, and nothing of
    // its list of what is not a parameter.
    expect(
      ['JOU-04', 'SEN-13', 'SEN-14', 'SEN-15', 'TRV-62', ...exceptions, 'BKT-09', 'COL-05'].map(
        (id) => listed.has(id),
      ),
    ).toStrictEqual([true, true, true, true, true, true, true, true, true, false, false]);
    expect(exceptions.filter((id) => owning.has(id))).toStrictEqual([]);
    expect([...listed].filter((id) => !exceptions.includes(id) && !owning.has(id))).toStrictEqual(
      [],
    );
  });
});
