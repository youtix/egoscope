import 'server-only';

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

import { readServerEnv } from '@/lib/env';
import { err, ok } from '@/lib/result';

import type { Secret } from '@/lib/env';
import type { Result } from '@/lib/result';

// The layout of a backup file (operations.md §5.2): the 16 ASCII bytes of its mark, a
// 12-byte random nonce, the ciphertext, then the 16-byte authentication tag.
const CIPHER = 'aes-256-gcm';
const MARK = Buffer.from('EGOSCOPE-BACKUP1', 'ascii');
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MARK.byteLength + NONCE_BYTES;

/** Why a file does not decrypt: it is not a backup file, or its key or its bytes are not those it was made with. */
type DecryptionError = 'not_a_backup' | 'not_authentic';

/**
 * The backup key of the deployment configuration, or null when it is missing, which
 * fails a backup with the cause `missing_key` before any storage call (CL-TRV-04).
 */
export function backupKey(): Secret | null {
  const env = readServerEnv();
  return env.ok ? (env.env.BACKUP_ENCRYPTION_KEY ?? null) : null;
}

/** The 32 bytes of `key`, revealed here alone, where the cipher takes them (TRV-64). */
function keyBytes(key: Secret): Buffer {
  return Buffer.from(key.reveal(), 'base64');
}

/**
 * `archive` encrypted with AES-256-GCM under `key`, in the layout of a backup file:
 * its mark, a random nonce, the ciphertext and the authentication tag (operations.md
 * §5.2, CL-TRV-04, ADR 0018). The file holds neither the key nor the token (TRV-64).
 */
export function encrypt(archive: Uint8Array, key: Secret): Uint8Array {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(CIPHER, keyBytes(key), nonce);
  const ciphertext = Buffer.concat([cipher.update(archive), cipher.final()]);
  return Buffer.concat([MARK, nonce, ciphertext, cipher.getAuthTag()]);
}

/**
 * The archive that `file` holds, decrypted under `key` and authenticated (operations.md
 * §5.2, CL-TRV-04): `not_a_backup` for bytes without the mark of a backup file, and
 * `not_authentic` for another key or bytes changed since the encryption (TRV-53).
 */
export function decrypt(file: Uint8Array, key: Secret): Result<Uint8Array, DecryptionError> {
  const bytes = Buffer.from(file);
  if (
    bytes.byteLength < HEADER_BYTES + TAG_BYTES ||
    !bytes.subarray(0, MARK.byteLength).equals(MARK)
  ) {
    return err('not_a_backup');
  }
  const decipher = createDecipheriv(
    CIPHER,
    keyBytes(key),
    bytes.subarray(MARK.byteLength, HEADER_BYTES),
  );
  decipher.setAuthTag(bytes.subarray(bytes.byteLength - TAG_BYTES));
  try {
    const body = bytes.subarray(HEADER_BYTES, bytes.byteLength - TAG_BYTES);
    const archive = Buffer.concat([decipher.update(body), decipher.final()]);
    return ok(new Uint8Array(archive));
  } catch {
    return err('not_authentic');
  }
}
