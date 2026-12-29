// The memory of the tab for the two values that no row of an import keeps, and that the
// redirect of a save would lose with the state of the import screen (CL-IMP-04, IMP-37).
// A reload loses them, which is what is wanted: the correction message is never stored.

/** What the summary of an import shows and the database never holds: the correction message, when there is one, and how many events were not recorded as sensitive data. */
export type SavedResult = Readonly<{
  correctionText: string | undefined;
  notRecordedCount: number;
}>;

type Kept = Readonly<{
  requestId: number;
  /** The import whose summary read the values first; null until then. */
  importId: number | null;
  result: SavedResult;
}>;

const memory: { kept: Kept | null } = { kept: null };

/**
 * Keeps the two values of the save about to be sent for `requestId`, in place of any
 * others (CL-IMP-04, IMP-37). Call it in the browser only: on the server, requests share
 * the variables of a module.
 */
export function rememberSave(requestId: number, result: SavedResult): void {
  memory.kept = { requestId, importId: null, result };
}

/** Forgets the two values: nothing was saved, or the import screen opens without a summary (CL-IMP-04, IMP-37). */
export function forgetSave(): void {
  memory.kept = null;
}

/**
 * The two values of the last save of the request, for the first summary that asks for
 * them, whose import they are tied to from then on (CL-IMP-04, IMP-37): the same import
 * gets them again at each render, and another import or another request gets null.
 */
export function savedResult({
  requestId,
  importId,
}: Readonly<{ requestId: number; importId: number }>): SavedResult | null {
  const { kept } = memory;
  if (kept?.requestId !== requestId) {
    return null;
  }
  if (kept.importId === null) {
    memory.kept = { ...kept, importId };
    return kept.result;
  }
  return kept.importId === importId ? kept.result : null;
}
