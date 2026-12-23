/**
 * The holder record of a slot of scripts/with-lock.ts, which its hold shell writes beside
 * the lock file: the reading of it, and what a waiter knows from it of the slots it waits
 * for, moved here from the wrapper unchanged so that the wrapper keeps room.
 */
import { readFileSync } from 'node:fs';

import { isAlive, unknownSince } from './lock-queue';

import type { Holder, SlotState } from './lock-queue';

/** A slot that a waiter waits for, and whether its last attempt found it busy. */
export type Waiting = Readonly<{ lockPath: string; busy: boolean }>;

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

/**
 * What a waiter knows, after a poll, of each slot it waits for, given what it knew
 * `before`: the slot's live holder, or how long it has found the slot busy without one.
 */
export function viewSlots(
  waiting: readonly Waiting[],
  before: readonly SlotState[],
  now: number,
): SlotState[] {
  const counts = new Map(before.map((slot) => [slot.lockPath, slot.unknownSince]));
  return waiting.map(({ lockPath, busy }) => {
    const holder = readHolder(`${lockPath}.json`);
    const since = unknownSince(counts.get(lockPath), { holder, busy, now });
    return { lockPath, holder, unknownSince: since };
  });
}
