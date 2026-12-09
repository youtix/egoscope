import { createDecipheriv } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import { parseServerEnv } from '@/lib/env';

import { decrypt, encrypt } from './encryption';

import type { Secret } from '@/lib/env';

// Two backup keys of 32 bytes in base64, as the deployment configuration holds them.
const KEY_TEXT = Buffer.alloc(32, 7).toString('base64');
const OTHER_KEY_TEXT = Buffer.alloc(32, 9).toString('base64');
const ARCHIVE = new TextEncoder().encode('PK an archive of every table, for the test');
// The layout of operations.md §5.2.
const MARK = 'EGOSCOPE-BACKUP1';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/** The backup key that the configuration gives for `text`. */
function keyOf(text: string): Secret {
  const env = parseServerEnv({ BACKUP_ENCRYPTION_KEY: text });
  if (!env.ok || env.env.BACKUP_ENCRYPTION_KEY === undefined) {
    throw new Error('The test key is not a valid backup key.');
  }
  return env.env.BACKUP_ENCRYPTION_KEY;
}

/** The encryption module, over a configuration whose backup key is `text`, or none. */
async function loadWith(text: string) {
  vi.resetModules();
  vi.stubEnv('BACKUP_ENCRYPTION_KEY', text);
  return import('./encryption');
}

describe('the encryption of a backup file', () => {
  it('[TRV-50] [CL-TRV-04] encrypts with AES-256-GCM under the key, in the layout of a backup file, and decrypts back to the archive', () => {
    const file = encrypt(ARCHIVE, keyOf(KEY_TEXT));
    const bytes = Buffer.from(file);
    const nonce = bytes.subarray(MARK.length, MARK.length + NONCE_BYTES);
    const tag = bytes.subarray(bytes.byteLength - TAG_BYTES);
    const decipher = createDecipheriv('aes-256-gcm', Buffer.alloc(32, 7), nonce);
    decipher.setAuthTag(tag);
    const body = bytes.subarray(MARK.length + NONCE_BYTES, bytes.byteLength - TAG_BYTES);
    const opened = Buffer.concat([decipher.update(body), decipher.final()]);

    expect(bytes.subarray(0, MARK.length).toString('ascii')).toBe(MARK);
    expect(file.byteLength).toBe(MARK.length + NONCE_BYTES + ARCHIVE.byteLength + TAG_BYTES);
    expect(new Uint8Array(opened)).toStrictEqual(ARCHIVE);
    expect(decrypt(file, keyOf(KEY_TEXT))).toStrictEqual({ ok: true, value: ARCHIVE });
  });

  it('[CL-TRV-04] holds neither the key nor the archive in clear, and draws a new nonce each time', () => {
    const first = Buffer.from(encrypt(ARCHIVE, keyOf(KEY_TEXT)));
    const second = Buffer.from(encrypt(ARCHIVE, keyOf(KEY_TEXT)));

    expect([
      first.indexOf(Buffer.alloc(32, 7)),
      first.indexOf(Buffer.from(KEY_TEXT)),
      first.indexOf(Buffer.from('every table')),
    ]).toStrictEqual([-1, -1, -1]);
    expect(first.subarray(MARK.length, MARK.length + NONCE_BYTES)).not.toStrictEqual(
      second.subarray(MARK.length, MARK.length + NONCE_BYTES),
    );
  });

  it('[TRV-53] [CL-TRV-04] refuses another key and a changed byte, and a file that is not a backup', () => {
    const file = encrypt(ARCHIVE, keyOf(KEY_TEXT));
    const changed = new Uint8Array(file);
    changed[MARK.length + NONCE_BYTES] = (changed[MARK.length + NONCE_BYTES] ?? 0) ^ 1;
    const unmarked = new Uint8Array(file);
    unmarked[0] = 0;
    const markOnly = Buffer.concat([Buffer.from(MARK), Buffer.alloc(NONCE_BYTES + TAG_BYTES - 1)]);
    const empty = Buffer.concat([Buffer.from(MARK), Buffer.alloc(NONCE_BYTES + TAG_BYTES)]);
    const nothing = encrypt(new Uint8Array(), keyOf(KEY_TEXT));
    const key = keyOf(KEY_TEXT);

    expect(decrypt(file, keyOf(OTHER_KEY_TEXT))).toStrictEqual({
      ok: false,
      error: 'not_authentic',
    });
    expect([decrypt(changed, key), decrypt(empty, key)]).toStrictEqual([
      { ok: false, error: 'not_authentic' },
      { ok: false, error: 'not_authentic' },
    ]);
    expect([decrypt(unmarked, key), decrypt(markOnly, key)]).toStrictEqual([
      { ok: false, error: 'not_a_backup' },
      { ok: false, error: 'not_a_backup' },
    ]);
    expect(decrypt(nothing, key)).toStrictEqual({ ok: true, value: new Uint8Array() });
  });

  it('[CL-TRV-04] reads the backup key from the configuration, and none when it is missing or the configuration is invalid', async () => {
    const configured = await loadWith(KEY_TEXT);
    const key = configured.backupKey();
    const missing = await loadWith('');
    vi.stubEnv('LOG_LEVEL', 'INFO');
    const invalid = await loadWith(KEY_TEXT);

    expect(key?.reveal()).toBe(KEY_TEXT);
    expect(String(key)).toBe('[secret]');
    expect(missing.backupKey()).toBeNull();
    expect(invalid.backupKey()).toBeNull();
  });
});
