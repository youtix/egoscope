import { connection } from 'next/server';
import { z } from 'zod';

import { getDb } from '@/lib/db';
import { isHermetic } from '@/lib/env';
import { applySeed, INSTANCE_KEY, readCommand } from '@/lib/testing';

import type { Result } from '@/lib/result';
import type { InstanceKey, InstanceRefusal, Seeded, SeedError } from '@/lib/testing';

const BAD_REQUEST = 400;
const NOT_FOUND = 404;
const CONFLICT = 409;
const SERVICE_UNAVAILABLE = 503;
const NO_STORE = { 'Cache-Control': 'no-store' };

const seedRequest = z.strictObject({
  scenarios: z.array(z.string()),
  instance: z.string().regex(INSTANCE_KEY).optional(),
});
const EXPECTED_REQUEST =
  'Expected { "scenarios": [names] }, with an optional "instance" key of ten lowercase hexadecimal digits.';

/**
 * The answer to a seed under `instance`, or under no key: what it applied, and with a key,
 * the key and what each per-caller scenario wrote; or its refusal, a conflict for an
 * instance that exists already.
 */
function seedAnswer(
  seeded: Result<Seeded, SeedError | InstanceRefusal>,
  instance: InstanceKey | undefined,
): Response {
  if (!seeded.ok) {
    const status = seeded.error.kind === 'instance_exists' ? CONFLICT : BAD_REQUEST;
    return Response.json(seeded.error, { status, headers: NO_STORE });
  }
  const { applied, written } = seeded.value;
  return Response.json(instance === undefined ? { applied } : { applied, instance, written }, {
    headers: NO_STORE,
  });
}

/**
 * End-to-end control of the running app, in the hermetic mode only (TRV-76): applies
 * the scenarios named, `{ "scenarios": ["<name>", …], "instance": "<key>" }`, in the order
 * given, after the reference data, to the server's in-memory database. Without a key, it
 * answers which it applied, `{ applied }`; with one, the key of ten lowercase hexadecimal
 * digits that belongs to one test, it writes each per-caller scenario named as an instance
 * of that test and answers `{ applied, instance, written }`, what each wrote by name. An
 * unknown name, or a per-caller one without a key, applies none (400); an instance that
 * exists already, or one named twice, applies none either (409). Not found on any other
 * server.
 */
export async function POST(request: Request): Promise<Response> {
  await connection();
  if (!isHermetic()) {
    return new Response(null, { status: NOT_FOUND, headers: NO_STORE });
  }
  const parsed = seedRequest.safeParse(await readCommand(request));
  if (!parsed.success) {
    return Response.json({ error: EXPECTED_REQUEST }, { status: BAD_REQUEST, headers: NO_STORE });
  }
  const database = await getDb();
  return database.ok
    ? seedAnswer(await applySeed(database.db, parsed.data), parsed.data.instance)
    : Response.json(database.error, { status: SERVICE_UNAVAILABLE, headers: NO_STORE });
}
