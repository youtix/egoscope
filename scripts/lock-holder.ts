/**
 * The holder record of a slot of scripts/with-lock.ts, which its hold shell writes beside
 * the lock file: the reading of it, moved here from the wrapper unchanged so that the
 * wrapper keeps room for the commit lint's class.
 */
import { readFileSync } from 'node:fs';

import { isAlive } from './lock-queue';

import type { Holder } from './lock-queue';

/** Reads the record that the lock holder writes, if it is complete. */
export function parseHolder(text: string): Holder | undefined {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null) {
      return undefined;
    }
    const record: Partial<Record<keyof Holder, unknown>> = value;
    const { pid, startedAt, command, cwd } = record;
    return typeof pid === 'number' &&
      typeof startedAt === 'number' &&
      typeof command === 'string' &&
      typeof cwd === 'string'
      ? { pid, startedAt, command, cwd }
      : undefined;
  } catch {
    return undefined;
  }
}

/** Reads the record at `infoPath`, if it is complete, whether or not its process runs. */
export function readRecord(infoPath: string): Holder | undefined {
  try {
    return parseHolder(readFileSync(infoPath, 'utf8'));
  } catch {
    return undefined;
  }
}

/** The holder of the lock, if its record is readable and its process still runs. */
export function readHolder(infoPath: string): Holder | undefined {
  const holder = readRecord(infoPath);
  return holder !== undefined && isAlive(holder.pid) ? holder : undefined;
}
