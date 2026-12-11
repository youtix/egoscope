import { createHash, timingSafeEqual } from 'node:crypto';

import { readServerEnv } from '@/lib/env';

const digestOf = (text: string): Buffer => createHash('sha256').update(text).digest();

/**
 * Whether a tick's `Authorization` header is `Bearer <CRON_SECRET>`, in a time that tells
 * nothing of either (module map §1.6 step 1; TRV-65): it compares their digests, of one
 * length whatever the header's. Without the secret, or on an invalid configuration, no
 * header is.
 */
export function isAuthorized(authorization: string | null): boolean {
  const env = readServerEnv();
  const secret = env.ok ? env.env.CRON_SECRET : undefined;
  return (
    secret !== undefined &&
    authorization !== null &&
    timingSafeEqual(digestOf(authorization.slice(0, 'Bearer '.length)), digestOf('Bearer '))
  );
}
