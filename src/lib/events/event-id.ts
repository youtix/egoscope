// An identifier of an `events` row: a whole number of at least 1, which its integer
// identity column holds up to 2^31 - 1; any other text names no event.
const EVENT_ID = /^[1-9]\d{0,9}$/u;
const MAX_EVENT_ID = 2_147_483_647;

/** The event that `segment`, the parameter of an event's route, names, if it can name one (CL-IHM-19, CL-DSN-05). */
export function eventIdOf(segment: string): number | null {
  const id = EVENT_ID.test(segment) ? Number(segment) : null;
  return id !== null && id <= MAX_EVENT_ID ? id : null;
}
