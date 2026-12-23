import 'server-only';

import { createHash } from 'node:crypto';

import { z } from 'zod';

import { backups } from '@/lib/db';
import { err, ok } from '@/lib/result';
import { parseTimestamp } from '@/lib/time';

import { archivedTables, columnsOf } from './archive';
import { partsOf } from './zip';

import type { ArchiveTable, BackupKind } from './archive';
import type { Result } from '@/lib/result';
import type { EpochMs } from '@/lib/time';

/**
 * Why an archive is not restored (TRV-53, operations.md §5.1): it is no archive, or one
 * cut short; its manifest is unreadable; its tables or columns are not this build's, since
 * it holds the structure of another version of the application, as does the backup taken
 * before a migration that changed them (TRV-55); or a table's file is missing or is not the
 * one its manifest describes.
 */
export type ArchiveRefusal =
  | Readonly<{ kind: 'not_an_archive' }>
  | Readonly<{ kind: 'invalid_manifest' }>
  | Readonly<{ kind: 'foreign_schema' }>
  | Readonly<{ kind: 'changed_file'; table: string }>;

/** What a restore reads in the manifest besides its tables (operations.md §5.1). */
export type ArchiveManifest = Readonly<{
  exportedAt: EpochMs;
  withdrawnEventCount: number;
  backupKind: BackupKind | null;
  identitySequences: Readonly<Record<string, number>>;
}>;

/** A table of a restored archive: its definition in this build, its rows by the manifest, and its file's lines. */
export type ArchivedTable = Readonly<{
  definition: ArchiveTable;
  rows: number;
  /** The JSON lines of its file, in batches. */
  batches: () => AsyncGenerator<readonly string[]>;
}>;

/** An archive whose every file matches its manifest: the manifest, and its tables in loading order. */
export type OpenedArchive = Readonly<{
  manifest: ArchiveManifest;
  tables: readonly ArchivedTable[];
}>;

/** Where an entry's compressed data sit in the archive. */
type Entry = Readonly<{ start: number; compressedSize: number }>;

// The records of the ZIP format that the archive writes (PKWARE APPNOTE 4.3), and where
// their fields sit.
const END_OF_CENTRAL_DIRECTORY = 0x06_05_4b_50;
const CENTRAL_FILE_HEADER = 0x02_01_4b_50;
const LOCAL_FILE_HEADER = 0x04_03_4b_50;
const END_RECORD_BYTES = 22;
const END_ENTRY_COUNT = 10;
const END_DIRECTORY_OFFSET = 16;
const CENTRAL_HEADER_BYTES = 46;
const CENTRAL_COMPRESSED_SIZE = 20;
const CENTRAL_NAME_LENGTH = 28;
const CENTRAL_EXTRA_LENGTH = 30;
const CENTRAL_COMMENT_LENGTH = 32;
const CENTRAL_LOCAL_OFFSET = 42;
const LOCAL_HEADER_BYTES = 30;
const LOCAL_NAME_LENGTH = 26;
const LOCAL_EXTRA_LENGTH = 28;

const FORMAT_VERSION = '1.0';
const MANIFEST_FILE = 'manifest.json';
const NEWLINE = 0x0a;
// The rows sent to the database in one statement.
const BATCH_ROWS = 1000;

// The manifest, its keys read in camel case (`camelKeys`): a count, a column, a table, the whole.
const countSchema = z.int().nonnegative();
const columnSchema = z.object({
  name: z.string(),
  type: z.string(),
  nullable: z.boolean(),
  references: z.string().nullable(),
});
const tableSchema = z.object({
  name: z.string(),
  file: z.string(),
  rows: countSchema,
  sha256: z.string(),
  columns: z.array(columnSchema),
  secondPassColumns: z.array(z.string()),
});
const manifestSchema = z.object({
  format: z.literal('egoscope-export'),
  formatVersion: z.string(),
  exportedAt: z.string(),
  withdrawnEventCount: countSchema,
  tables: z.array(tableSchema),
  backupKind: z.enum(backups.kind.enumValues).optional(),
  identitySequences: z.record(z.string(), countSchema),
});
// The one key whose own keys are names of tables, kept as they are.
const TABLE_KEYED = 'identity_sequences';

type RawManifest = z.infer<typeof manifestSchema>;
type RawTable = RawManifest['tables'][number];

const decoder = new TextDecoder();

/** The bytes that `entry` holds once inflated, part by part. */
function inflated(bytes: Uint8Array, entry: Entry): AsyncGenerator<Uint8Array> {
  const compressed = bytes.slice(entry.start, entry.start + entry.compressedSize);
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      controller.enqueue(compressed);
      controller.close();
    },
  });
  return partsOf(source.pipeThrough(new DecompressionStream('deflate-raw')));
}

/** Where the data of the entry whose local header is at `offset` start, or null when no header is there. */
function dataStart(view: DataView, offset: number, end: number): number | null {
  if (offset + LOCAL_HEADER_BYTES > end || view.getUint32(offset, true) !== LOCAL_FILE_HEADER) {
    return null;
  }
  const name = view.getUint16(offset + LOCAL_NAME_LENGTH, true);
  return offset + LOCAL_HEADER_BYTES + name + view.getUint16(offset + LOCAL_EXTRA_LENGTH, true);
}

/** An entry of the central directory: its name, where its data sit, and where the next header starts. */
type CentralEntry = Readonly<{ name: string; entry: Entry; next: number }>;

/** The entry whose central header is at `at`, or null when no complete entry is there. */
function centralEntry(bytes: Uint8Array, at: number, end: number): CentralEntry | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (at + CENTRAL_HEADER_BYTES > end || view.getUint32(at, true) !== CENTRAL_FILE_HEADER) {
    return null;
  }
  const nameLength = view.getUint16(at + CENTRAL_NAME_LENGTH, true);
  const compressedSize = view.getUint32(at + CENTRAL_COMPRESSED_SIZE, true);
  const start = dataStart(view, view.getUint32(at + CENTRAL_LOCAL_OFFSET, true), end);
  if (start === null || start + compressedSize > end) {
    return null;
  }
  const nameStart = at + CENTRAL_HEADER_BYTES;
  const next =
    nameStart +
    nameLength +
    view.getUint16(at + CENTRAL_EXTRA_LENGTH, true) +
    view.getUint16(at + CENTRAL_COMMENT_LENGTH, true);
  const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLength));
  return { name, entry: { start, compressedSize }, next };
}

/**
 * The entries of the archive `bytes` by name, read from its central directory, or null for
 * bytes that hold no complete ZIP archive: a file cut short loses its end record first.
 */
function directory(bytes: Uint8Array): ReadonlyMap<string, Entry> | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.byteLength - END_RECORD_BYTES;
  if (end < 0 || view.getUint32(end, true) !== END_OF_CENTRAL_DIRECTORY) {
    return null;
  }
  const entries = new Map<string, Entry>();
  let at = view.getUint32(end + END_DIRECTORY_OFFSET, true);
  for (let index = 0; index < view.getUint16(end + END_ENTRY_COUNT, true); index += 1) {
    const found = centralEntry(bytes, at, end);
    if (found === null) {
      return null;
    }
    entries.set(found.name, found.entry);
    at = found.next;
  }
  return entries;
}

/** The manifest's text, inflated whole, or null when its data do not inflate. */
async function manifestText(bytes: Uint8Array, entry: Entry): Promise<string | null> {
  const parts: Uint8Array[] = [];
  const file = inflated(bytes, entry);
  try {
    for await (const part of file) {
      parts.push(part);
    }
  } catch {
    return null;
  }
  return decoder.decode(Buffer.concat(parts));
}

/** `text` read as JSON, or undefined when it is not JSON. */
function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** `value` with every key in snake case, at any depth, turned to camel case, but the keys of `identity_sequences`. */
function camelKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => camelKeys(item));
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key.replaceAll(/_(?<letter>[a-z])/gu, (_match, letter: string) => letter.toUpperCase()),
      key === TABLE_KEYED ? item : camelKeys(item),
    ]),
  );
}

/** A table of the manifest beside the table of this build that it must describe. */
type Pair = readonly [definition: ArchiveTable, listed: RawTable];

/** `columns` by name, the order in which two lists of the same columns are compared. */
const byName = (columns: Readonly<RawTable['columns']>) =>
  columns.toSorted((left, right) => left.name.localeCompare(right.name, 'en'));

/**
 * Each table of this build beside the manifest's table at its place, or null when the
 * manifest has another format version, or another table, file, column (its name, type,
 * nullability or reference) or second-pass column: the archive holds the structure of another
 * version of the application. The order of the columns is no difference, since the load reads
 * each value by its column's name: the backup that a later version takes before it drops or
 * renames a column lists that column last, and this version, whose structure it holds, must
 * restore it (TRV-55, CA-TRV-25).
 */
function pairedWithBuild(manifest: RawManifest): readonly Pair[] | null {
  const built = archivedTables();
  if (manifest.formatVersion !== FORMAT_VERSION || manifest.tables.length !== built.length) {
    return null;
  }
  const pairs: Pair[] = [];
  for (const [index, definition] of built.entries()) {
    const listed = manifest.tables[index];
    const file = `${definition.name}.jsonl`;
    const layout = [definition.name, file, byName(columnsOf(definition)), definition.secondPass];
    if (
      listed === undefined ||
      JSON.stringify([
        listed.name,
        listed.file,
        byName(listed.columns),
        listed.secondPassColumns,
      ]) !== JSON.stringify(layout)
    ) {
      return null;
    }
    pairs.push([definition, listed]);
  }
  return pairs;
}

/** The manifest as the restore reads it, or null when its instant or an identity sequence is missing. */
function readManifest(raw: RawManifest): ArchiveManifest | null {
  const exportedAt = parseTimestamp(raw.exportedAt);
  const identities = archivedTables().filter((table) => table.identity !== undefined);
  if (
    !exportedAt.ok ||
    exportedAt.timestamp.kind !== 'instant' ||
    identities.some((table) => raw.identitySequences[table.name] === undefined)
  ) {
    return null;
  }
  return {
    exportedAt: exportedAt.timestamp.at,
    withdrawnEventCount: raw.withdrawnEventCount,
    backupKind: raw.backupKind ?? null,
    identitySequences: raw.identitySequences,
  };
}

/** The number of lines that end in `part`. */
function newlinesIn(part: Uint8Array): number {
  let count = 0;
  for (let at = part.indexOf(NEWLINE); at !== -1; at = part.indexOf(NEWLINE, at + 1)) {
    count += 1;
  }
  return count;
}

/** Whether the file of `entry` inflates to as many lines as `expected` gives, with its SHA-256. */
async function isUnchanged(bytes: Uint8Array, entry: Entry, expected: RawTable): Promise<boolean> {
  const hash = createHash('sha256');
  let rows = 0;
  const file = inflated(bytes, entry);
  try {
    for await (const part of file) {
      hash.update(part);
      rows += newlinesIn(part);
    }
  } catch {
    return false;
  }
  return rows === expected.rows && hash.digest('hex') === expected.sha256;
}

/**
 * The JSON lines of `entry`, in batches of `BATCH_ROWS`, once its file has matched its manifest.
 * @yields {readonly string[]} The lines of each batch.
 */
async function* lineBatches(bytes: Uint8Array, entry: Entry): AsyncGenerator<readonly string[]> {
  const text = new TextDecoder();
  const file = inflated(bytes, entry);
  let rest = '';
  let batch: readonly string[] = [];
  for await (const part of file) {
    const buffered = `${rest}${text.decode(part, { stream: true })}`;
    const cut = buffered.lastIndexOf('\n') + 1;
    rest = buffered.slice(cut);
    batch = [...batch, ...buffered.slice(0, cut).split('\n').slice(0, -1)];
    while (batch.length >= BATCH_ROWS) {
      yield batch.slice(0, BATCH_ROWS);
      batch = batch.slice(BATCH_ROWS);
    }
  }
  if (batch.length > 0) {
    yield batch;
  }
}

/** The manifest of `bytes`, read and checked against this build, or why it cannot be. */
async function checkedManifest(
  bytes: Uint8Array,
  entries: ReadonlyMap<string, Entry>,
): Promise<
  Result<Readonly<{ pairs: readonly Pair[]; manifest: ArchiveManifest }>, ArchiveRefusal>
> {
  const entry = entries.get(MANIFEST_FILE);
  const text = entry === undefined ? null : await manifestText(bytes, entry);
  if (text === null) {
    return err({ kind: 'not_an_archive' });
  }
  const parsed = manifestSchema.safeParse(camelKeys(parsedJson(text)));
  if (!parsed.success) {
    return err({ kind: 'invalid_manifest' });
  }
  const pairs = pairedWithBuild(parsed.data);
  if (pairs === null) {
    return err({ kind: 'foreign_schema' });
  }
  const manifest = readManifest(parsed.data);
  return manifest === null ? err({ kind: 'invalid_manifest' }) : ok({ pairs, manifest });
}

/**
 * Opens the archive `bytes`, a full export or a decrypted backup, for a restore (TRV-53,
 * operations.md §5.1, §2.5 step 1): reads its central directory and its manifest, which
 * must be complete, readable and of this build's format version, tables and columns, an
 * archive of another version's structure being refused so that it is restored with that
 * version; then checks, before anything is loaded, that the file of each table inflates to
 * the rows and the SHA-256 that the manifest gives it. The archive is read again table by
 * table as it is loaded.
 */
export async function openArchive(
  bytes: Uint8Array,
): Promise<Result<OpenedArchive, ArchiveRefusal>> {
  const entries = directory(bytes);
  if (entries === null) {
    return err({ kind: 'not_an_archive' });
  }
  const checked = await checkedManifest(bytes, entries);
  if (!checked.ok) {
    return checked;
  }
  const tables: ArchivedTable[] = [];
  for (const [definition, listed] of checked.value.pairs) {
    const entry = entries.get(listed.file);
    if (entry === undefined || !(await isUnchanged(bytes, entry, listed))) {
      return err({ kind: 'changed_file', table: definition.name });
    }
    tables.push({ definition, rows: listed.rows, batches: () => lineBatches(bytes, entry) });
  }
  return ok({ manifest: checked.value.manifest, tables });
}
