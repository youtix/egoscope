import 'server-only';

import { getParam, listRegistry } from '@/lib/params';

import type { Executor, Lot, RegistryRow, SpecFile } from '@/lib/params';

/** The parameters of one owning spec file, in the order of the registry. */
export type ParameterGroup = Readonly<{ file: SpecFile; rows: readonly RegistryRow[] }>;

/** What the parameters screen shows: the groups by owning file, and the owner's zone for the dates. */
export type ParametersScreen = Readonly<{ groups: readonly ParameterGroup[]; zone: string }>;

/** The order of two spec files, "01" before "14". */
const byFile = (left: ParameterGroup, right: ParameterGroup): number =>
  left.file < right.file ? -1 : 1;

/**
 * Every parameter of the registry that the lots up to `lot` read, grouped by owning spec file
 * in the order of the files, each group in the order of the registry (TRV-34, TRV-38,
 * CL-IHM-23), and the owner's time zone, in which the screen writes each last change: three
 * reads, whatever the number of parameters.
 */
export async function parametersScreen(db: Executor, lot: Lot): Promise<ParametersScreen> {
  const rows = await listRegistry(db, lot);
  const grouped = Map.groupBy(rows, (row) => row.file);
  const groups = Array.from(grouped, ([file, ofFile]) => ({ file, rows: ofFile })).toSorted(byFile);
  return { groups, zone: await getParam(db, 'display.timeZone') };
}
