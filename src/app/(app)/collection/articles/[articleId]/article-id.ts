import { isLotActive } from '@/lib/navigation';

// An identifier of an `articles` row: a whole number of at least 1, which its integer
// identity column holds up to 2^31 - 1; any other text names no article.
const ARTICLE_ID = /^[1-9]\d{0,9}$/u;
const MAX_ARTICLE_ID = 2_147_483_647;

/**
 * The article that `segment`, the route's parameter, names, or null when no article can
 * have that identifier, which the page answers as a missing object (CL-IHM-19, CL-DSN-05).
 */
export function articleIdOf(segment: string): number | null {
  const id = ARTICLE_ID.test(segment) ? Number(segment) : null;
  return id !== null && id <= MAX_ARTICLE_ID ? id : null;
}

/**
 * The article that the address of the page names, or null when the screen is not served
 * (the lot is 1, IHM-16) or no article can have that identifier (CL-IHM-19). The lot is
 * judged before the parameters are read, so that the page answers its missing status at
 * once.
 */
export async function requestedArticleId(
  params: Promise<Readonly<{ articleId: string }>>,
): Promise<number | null> {
  if (!isLotActive(2)) {
    return null;
  }
  const { articleId } = await params;
  return articleIdOf(articleId);
}
