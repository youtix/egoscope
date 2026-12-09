// An identifier of a `backtest_requests` row: a whole number of at least 1, which its
// integer identity column holds up to 2^31 - 1; any other text names no request.
const REQUEST_ID = /^[1-9]\d{0,9}$/u;
const MAX_REQUEST_ID = 2_147_483_647;

/**
 * The request that `segment`, the route's parameter, names, or null when no request can
 * have that identifier, which the page answers as a missing object (CL-IHM-19).
 */
export function requestIdOf(segment: string): number | null {
  const id = REQUEST_ID.test(segment) ? Number(segment) : null;
  return id !== null && id <= MAX_REQUEST_ID ? id : null;
}
