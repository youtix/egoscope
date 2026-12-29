/** What the address of the import screen names: its request, and the saved import whose summary it shows, if any. */
export type ImportAddress = Readonly<{ requestId: number; importId: number | null }>;

// An identifier of a request or of an import: a whole number of at least 1, which its integer
// identity column holds up to 2^31 - 1; any other text names no object.
const IDENTIFIER = /^[1-9]\d{0,9}$/u;
const MAX_IDENTIFIER = 2_147_483_647;

/** The identifier that `written` is, or null when no object can have it. */
function identifierOf(written: string): number | null {
  const id = IDENTIFIER.test(written) ? Number(written) : null;
  return id !== null && id <= MAX_IDENTIFIER ? id : null;
}

/**
 * The request and the saved import that the address of the import screen names, from its
 * segment `requestId` and its search parameters as Next.js gives them (IHM-17): `importId` is
 * null without the parameter `import`, which `paths.importSummary` writes. Null when either
 * identifier is malformed, the parameter empty or repeated included, which the page answers as
 * a missing object (CL-IHM-19).
 */
export function importAddressOf(
  requestId: string,
  query: Readonly<Record<string, string | string[] | undefined>>,
): ImportAddress | null {
  const request = identifierOf(requestId);
  const named = query['import'];
  if (request === null || Array.isArray(named)) {
    return null;
  }
  if (named === undefined) {
    return { requestId: request, importId: null };
  }
  const importId = identifierOf(named);
  return importId === null ? null : { requestId: request, importId };
}
