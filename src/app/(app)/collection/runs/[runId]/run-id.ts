// An identifier of a `task_runs` row: a whole number of at least 1, which its integer
// identity column holds up to 2^31 - 1; any other text names no run.
const RUN_ID = /^[1-9]\d{0,9}$/u;
const MAX_RUN_ID = 2_147_483_647;

/**
 * The collection run that `segment`, the route's parameter, names, or null when no run can
 * have that identifier, which the page answers as a missing object (CL-IHM-19).
 */
export function runIdOf(segment: string): number | null {
  const id = RUN_ID.test(segment) ? Number(segment) : null;
  return id !== null && id <= MAX_RUN_ID ? id : null;
}
