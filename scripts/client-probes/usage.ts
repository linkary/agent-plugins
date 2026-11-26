import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { parse, type ParseError } from 'jsonc-parser';
import type { FixtureTransaction } from './files.js';
import type { FixtureFiles, ProbeContext } from './types.js';

type UsageClient = 'claude' | 'qodercli';
type UsageContext = Pick<ProbeContext, 'home' | 'root' | 'runId' | 'files' | 'note'>;
type Document = Record<string, unknown>;
type UsageSnapshot = { version: 1; client: UsageClient; runId: string; existed: boolean; beforeKeys: string[][] };
const prefixFor = (runId: string) => `ap-probe-${runId}-`;
const snapshotPrefix = (runId: string) => `client-usage-${runId}-`;
function validateRunId(runId: string): void {
  if (!/^[a-zA-Z0-9_-]+$/.test(runId)) throw new Error('Invalid usage cleanup run ID');
}
function store(home: string, client: UsageClient): { file: string; paths: string[][] } {
  if (client === 'claude') return { file: path.join(home, '.claude.json'), paths: [['skillUsage'], ['pluginUsage']] };
  if (client === 'qodercli') return { file: path.join(home, '.qoder/skill-usage.json'), paths: [[]] };
  throw new Error('Unknown client usage store');
}

async function document(file: string): Promise<Document | null> {
  let text: string;
  try { text = await fs.readFile(file, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  const errors: ParseError[] = [];
  const value: unknown = parse(text, errors, { allowTrailingComma: true });
  if (errors.length || !value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Client usage metadata is not a JSON object; raw contents omitted');
  }
  return value as Document;
}

function keysAt(value: Document | null, objectPath: string[]): string[] {
  let current: unknown = value;
  for (const key of objectPath) {
    if (current === null || current === undefined) return [];
    if (typeof current !== 'object' || Array.isArray(current)) throw new Error('Client usage metadata parent is not an object');
    current = (current as Document)[key];
  }
  if (current === null || current === undefined) return [];
  if (typeof current !== 'object' || Array.isArray(current)) throw new Error('Client usage metadata entries are not an object');
  return Object.keys(current);
}

function parseSnapshot(content: string, runId: string): UsageSnapshot {
  let value: UsageSnapshot;
  try { value = JSON.parse(content); } catch { throw new Error('Invalid client usage recovery snapshot'); }
  const prefix = prefixFor(runId);
  if (!value || value.version !== 1 || value.runId !== runId || !['claude', 'qodercli'].includes(value.client) || typeof value.existed !== 'boolean'
    || Object.keys(value).sort().join(',') !== 'beforeKeys,client,existed,runId,version'
    || !Array.isArray(value.beforeKeys) || value.beforeKeys.length !== (value.client === 'claude' ? 2 : 1)
    || value.beforeKeys.some(keys => !Array.isArray(keys) || keys.some(key => typeof key !== 'string' || !key.startsWith(prefix)))
    || !value.existed && value.beforeKeys.some(keys => keys.length)) throw new Error('Invalid client usage recovery snapshot');
  return value;
}
async function pruneSnapshot(home: string, snapshot: UsageSnapshot, files: FixtureFiles): Promise<number> {
  const { file, paths } = store(home, snapshot.client);
  let removed = 0;
  for (const [index, objectPath] of paths.entries()) {
    const current = await document(file);
    if (current === null) continue;
    const original = new Set(snapshot.beforeKeys[index]);
    const created = keysAt(current, objectPath).filter(key => key.startsWith(prefixFor(snapshot.runId)) && !original.has(key));
    // A previous cleanup may have committed {} and then been killed before
    // unlinking it. The durable absence baseline still authorizes this removal.
    if (!created.length && (snapshot.existed || Object.keys(current).length > 0)) continue;
    await files.pruneGeneratedJsonKeys(file, objectPath, created, { removeFileIfEmpty: !snapshot.existed });
    removed += created.length;
  }
  return removed;
}

/** Before client launch, persist only this run's existing key names, never values. */
export async function withClientUsageCleanup<T>(ctx: UsageContext, client: UsageClient, action: () => Promise<T>): Promise<T> {
  validateRunId(ctx.runId);
  const { file, paths } = store(ctx.home, client);
  const before = await document(file);
  const snapshot: UsageSnapshot = { version: 1, client, runId: ctx.runId, existed: before !== null,
    beforeKeys: paths.map(objectPath => keysAt(before, objectPath).filter(key => key.startsWith(prefixFor(ctx.runId)))) };
  const snapshotFile = path.join(ctx.root, `${snapshotPrefix(ctx.runId)}${randomBytes(8).toString('hex')}.json`);
  await ctx.files.write(snapshotFile, JSON.stringify(snapshot));
  try { return await action(); }
  finally {
    try {
      const removed = await pruneSnapshot(ctx.home, snapshot, ctx.files);
      await ctx.files.restore(snapshotFile);
      if (removed) ctx.note(`Removed ${removed} newly created ${client} test usage counters; pre-existing counters and unrelated metadata were preserved.`);
    } catch (error) {
      ctx.note(`${client} usage cleanup failed; the journal-owned recovery snapshot and shared metadata were preserved for inspection.`);
      throw error;
    }
  }
}

/** Call after stopping owned processes and before generic files.cleanup(). */
export async function recoverClientUsage(root: string, runId: string, home: string, files: FixtureTransaction): Promise<{ snapshots: number; removedCounters: number }> {
  validateRunId(runId);
  if (files.runId !== runId) throw new Error('Usage recovery run ID does not match the fixture journal');
  const records = await files.readOwnedSnapshots(root, snapshotPrefix(runId));
  // Validate every registered snapshot before any shared metadata is changed.
  const snapshots = records.map(record => ({ ...record, snapshot: parseSnapshot(record.content, runId) }));
  let removedCounters = 0;
  for (const record of snapshots) {
    removedCounters += await pruneSnapshot(home, record.snapshot, files);
    await files.restore(record.file);
  }
  return { snapshots: snapshots.length, removedCounters };
}
