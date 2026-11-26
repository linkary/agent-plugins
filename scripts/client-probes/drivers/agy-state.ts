import { Database, constants } from 'bun:sqlite';
import { lstatSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readFile, readdir, lstat, rm, open, rename } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parse as parseJsonc, modify, applyEdits, type ParseError } from 'jsonc-parser';
import type { FixtureFiles } from '../types.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function optionalRead(file: string): Promise<Buffer | undefined> {
  try { return await readFile(file); } catch (error: any) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

export function parseAgyEvents(text: string): Record<string, any>[] {
  return text.split('\n').flatMap(line => {
    try {
      const value = JSON.parse(line);
      return value && typeof value === 'object' ? [value] : [];
    } catch { return []; }
  });
}

export interface AgyContextRecord { index: number; text: string; inputFields: string[]; toolText?: string }
type AgySqliteReadMode = 'readonly' | 'immutable-checkpoint';
export interface AgyContextCollection { attempts: number; elapsedMs: number; initialRecords: number; finalRecords: number; ownedConversations: number; settled: boolean; databaseStates?: AgyDatabaseState[]; readModes?: AgySqliteReadMode[] }
export interface AgyDatabaseState { present: boolean; tables?: Record<string, number>; readMode?: AgySqliteReadMode }

function noActiveWal(file: string): boolean {
  try { const wal = lstatSync(file + '-wal'); return wal.isFile() && !wal.isSymbolicLink() && wal.size === 0; }
  catch (error: any) { if (error.code === 'ENOENT') return true; throw error; }
}

/** Bun's read-only SQLite can fail after a WAL-mode DB removes its sidecars.
 * Immutable mode is allowed only for an unchanged checkpoint file with no WAL
 * content before/after the read. Never ignore a live writer's committed WAL.
 */
export function withAgyReadonlyDatabase<T>(file: string, read: (db: Database) => T,
  onMode?: (mode: AgySqliteReadMode) => void, openDatabase: (file: string, flags: ConstructorParameters<typeof Database>[1]) => Database = (name, flags) => new Database(name, flags)): T {
  let db: Database | undefined; let original: unknown;
  try {
    db = openDatabase(file, { readonly: true, create: false });
    const result = read(db); onMode?.('readonly'); return result;
  } catch (error: any) {
    if (error.code !== 'SQLITE_CANTOPEN') throw error;
    original = error;
  } finally { db?.close(); }
  const before = lstatSync(file, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink() || !noActiveWal(file)) throw original;
  db = undefined;
  try {
    db = openDatabase(pathToFileURL(file).href + '?mode=ro&immutable=1', constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_URI);
    const result = read(db);
    const after = lstatSync(file, { bigint: true });
    if (!after.isFile() || after.isSymbolicLink() || before.dev !== after.dev || before.ino !== after.ino
      || before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs || !noActiveWal(file)) throw original;
    onMode?.('immutable-checkpoint'); return result;
  } finally { db?.close(); }
}

/** Schema/count diagnostics only, from already-owned IDs; never reads message payloads. */
export function inspectAgyDatabase(file: string): AgyDatabaseState {
  let readMode: AgySqliteReadMode | undefined;
  try {
    const tables = withAgyReadonlyDatabase(file, db => {
    const tables: Record<string, number> = {};
    for (const name of ['trajectory_meta', 'steps', 'gen_metadata', 'executor_metadata', 'trajectory_metadata_blob']) {
      if (db.query("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name)) {
        tables[name] = Number((db.query(`SELECT COUNT(*) AS count FROM ${name}`).get() as { count: number }).count);
      }
    }
      return tables;
    }, mode => { readMode = mode; });
    return { present: true, tables, readMode };
  } catch (error: any) {
    if (error.code === 'ENOENT' || error.code === 'SQLITE_CANTOPEN') return { present: false };
    throw error;
  }
}

/** Internal, version-sensitive evidence. Never include full text in a report. */
export function readAgyContexts(file: string, onMode?: (mode: AgySqliteReadMode) => void): AgyContextRecord[] {
  return withAgyReadonlyDatabase(file, db => {
    const schema = db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='gen_metadata'").get();
    if (!schema) return [];
    return (db.query('SELECT idx, data FROM gen_metadata ORDER BY idx').all() as { idx: number; data: Uint8Array }[])
      .flatMap(row => {
        const input = decodeAgyPromptInputs(Buffer.from(row.data));
        return input.text ? [{ index: row.idx, ...input }] : [];
      });
  }, onMode);
}

/** Schema inspected in installed agy 1.5.2:
 * CortexStepGeneratorMetadata.chat_model(1) -> ChatModelMetadata
 * system_prompt(1), message_prompts(2) -> ChatMessagePrompt.prompt(3).
 * Debug strings, planner config, indexes, tools, injected responses and assistant
 * history are deliberately excluded; no unknown-protobuf/raw-text fallback.
 */
export function decodeAgyPromptInputs(data: Buffer): { text: string; inputFields: string[]; toolText?: string } {
  const text: string[] = [], toolText: string[] = []; const inputFields = new Set<string>();
  try {
    for (const model of protobufFields(data).filter(f => f.number === 1 && f.wire === 2 && f.data)) {
      for (const field of protobufFields(model.data!)) {
        if (field.number === 1 && field.wire === 2 && field.data) {
          text.push(field.data.toString('utf8')); inputFields.add('chat_model.system_prompt');
        }
        if (field.number !== 2 || field.wire !== 2 || !field.data) continue;
        const message = protobufFields(field.data);
        const source = message.find(f => f.number === 2 && f.wire === 0);
        if (!source) continue;
        const [, offset] = readVarint(source.raw, 0); const [kind] = readVarint(source.raw, offset);
        // USER=1, TOOL=4, SYSTEM_PROMPT=5, CONTEXT=6. SYSTEM=2 is
        // generated assistant history in this protocol and is not our evidence.
        if (![1, 4, 5, 6].includes(kind)) continue;
        for (const prompt of message.filter(f => f.number === 3 && f.wire === 2 && f.data)) {
          text.push(prompt.data!.toString('utf8')); inputFields.add(`chat_model.message_prompts.prompt[source=${kind}]`);
          if (kind === 4) toolText.push(prompt.data!.toString('utf8'));
        }
      }
    }
  } catch { return { text: '', inputFields: [] }; }
  return { text: text.join('\n'), inputFields: [...inputFields], ...(toolText.length ? { toolText: toolText.join('\n') } : {}) };
}

function readVarint(bytes: Buffer, start: number): [number, number] {
  let value = 0;
  let shift = 0;
  let pos = start;
  while (pos < bytes.length && shift <= 49) {
    const byte = bytes[pos++];
    value += (byte & 127) * 2 ** shift;
    if (!(byte & 128)) return [value, pos];
    shift += 7;
  }
  throw new Error('Unrecognized agy summary protobuf varint; refusing cleanup mutation');
}

function protobufFields(bytes: Buffer): { number: number; wire: number; raw: Buffer; data?: Buffer }[] {
  const fields = [];
  let pos = 0;
  while (pos < bytes.length) {
    const start = pos;
    let tag: number;
    [tag, pos] = readVarint(bytes, pos);
    const wire = tag & 7;
    let data: Buffer | undefined;
    if (wire === 0) [, pos] = readVarint(bytes, pos);
    else if (wire === 1) pos += 8;
    else if (wire === 5) pos += 4;
    else if (wire === 2) {
      let size: number;
      [size, pos] = readVarint(bytes, pos);
      if (pos + size > bytes.length) throw new Error('Truncated agy summary protobuf; refusing cleanup mutation');
      data = bytes.subarray(pos, pos + size);
      pos += size;
    } else throw new Error(`Unknown agy summary protobuf wire ${wire}; refusing cleanup mutation`);
    if (pos > bytes.length || tag < 8) throw new Error('Invalid agy summary protobuf; refusing cleanup mutation');
    fields.push({ number: Math.floor(tag / 8), wire, raw: bytes.subarray(start, pos), data });
  }
  return fields;
}

/** Remove exact map keys, never entries merely referencing a test conversation. */
export function removeAgySummaryEntries(bytes: Buffer, ids: Set<string>): Buffer {
  return Buffer.concat(protobufFields(bytes).flatMap(field => {
    if (field.number !== 1 || field.wire !== 2 || !field.data) return [field.raw];
    const key = protobufFields(field.data).find(entry => entry.number === 1 && entry.wire === 2)?.data?.toString('utf8');
    return key && ids.has(key) ? [] : [field.raw];
  }));
}

export interface AgyAtomicOptions {
  runId: string;
  files: Pick<FixtureFiles, 'trackGenerated'>;
}

/** Atomic publication prevents a killed writer from truncating shared state.
 * The final stat/content recheck is optimistic concurrency protection, not a
 * filesystem compare-and-swap: another writer must not run concurrently.
 */
export async function replaceAgyStateUnchanged(file: string, original: Buffer, next: Buffer, options: AgyAtomicOptions): Promise<void> {
  if (original.equals(next)) return;
  if (!/^[A-Za-z0-9_-]+$/.test(options.runId)) throw new Error('Invalid agy cleanup run ID');
  const initialStat = await lstat(file);
  if (!initialStat.isFile() || initialStat.isSymbolicLink() || initialStat.nlink !== 1) throw new Error('Refusing to rewrite non-regular or linked agy state');
  const current = await optionalRead(file);
  if (!current?.equals(original)) throw new Error('agy state changed concurrently; refusing to overwrite');
  const temporary = path.join(path.dirname(file), `.${path.basename(file)}.ap-agy-cleanup-${options.runId}-${randomUUID()}.tmp`);
  // Journal ownership before the file can exist, so --recover can remove it.
  await options.files.trackGenerated(temporary);
  let created = false;
  try {
    const handle = await open(temporary, 'wx', initialStat.mode & 0o7777);
    created = true;
    try {
      await handle.writeFile(next);
      await handle.chmod(initialStat.mode & 0o7777);
      await handle.sync();
    } finally { await handle.close(); }
    const beforePublish = await lstat(file);
    if (!beforePublish.isFile() || beforePublish.isSymbolicLink() || beforePublish.nlink !== 1
      || beforePublish.dev !== initialStat.dev || beforePublish.ino !== initialStat.ino
      || beforePublish.mode !== initialStat.mode || beforePublish.mtimeMs !== initialStat.mtimeMs
      || beforePublish.size !== initialStat.size || !(await readFile(file)).equals(original)) {
      throw new Error('agy state changed during atomic preparation; refusing to overwrite');
    }
    await rename(temporary, file);
  } finally {
    if (created) await rm(temporary, { force: true });
  }
}

function parseStateJson(bytes: Buffer, kind: 'cache' | 'settings'): Record<string, any> {
  const errors: ParseError[] = [];
  const value = parseJsonc(bytes.toString(), errors, { allowTrailingComma: true });
  if (errors.length || !value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Unrecognized agy ${kind} JSONC; refusing cleanup mutation`);
  }
  if (kind === 'settings' && value.trustedWorkspaces !== undefined && !Array.isArray(value.trustedWorkspaces)) {
    throw new Error('Unrecognized agy trusted-workspace schema; refusing cleanup mutation');
  }
  return value;
}

export class AgySessionState {
  readonly appDir: string;
  private readonly initialIds = new Set<string>();
  private readonly ids = new Set<string>();
  private readonly mcpNames = new Set<string>();
  private initialCache?: Buffer;
  private initialSettings?: Buffer;
  private collection?: AgyContextCollection;

  constructor(private home: string, private work: string, private ownershipMarker: string, private atomic: AgyAtomicOptions) {
    this.appDir = path.join(home, '.gemini', 'antigravity-cli');
  }

  async snapshot(): Promise<void> {
    try {
      for (const name of await readdir(path.join(this.appDir, 'conversations'))) {
        if (name.endsWith('.db')) this.initialIds.add(name.slice(0, -3));
      }
    } catch (error: any) { if (error.code !== 'ENOENT') throw error; }
    this.initialCache = await optionalRead(path.join(this.appDir, 'cache', 'last_conversations.json'));
    this.initialSettings = await optionalRead(path.join(this.appDir, 'settings.json'));
    if (this.initialCache) parseStateJson(this.initialCache, 'cache');
    if (this.initialSettings) parseStateJson(this.initialSettings, 'settings');
  }

  record(events: Record<string, any>[]): void {
    for (const event of events) {
      const id = event.conversation_id;
      const cwd = event.init?.cwd;
      if (event.event === 'init' && typeof cwd === 'string' && this.ownsWorkspace(cwd)
        && typeof id === 'string' && UUID.test(id) && !this.initialIds.has(id)) this.ids.add(id);
    }
  }

  private ownsWorkspace(directory: string): boolean {
    const absolute = path.resolve(directory);
    return absolute === this.work || absolute.startsWith(this.work + path.sep);
  }

  async trackMcp(name: string): Promise<void> {
    if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error('Unsafe MCP probe name');
    try {
      await lstat(path.join(this.appDir, 'mcp', name));
      throw new Error(`MCP cache already exists for ${name}; refusing to claim it`);
    } catch (error: any) { if (error.code !== 'ENOENT') throw error; }
    this.mcpNames.add(name);
  }

  get contextCollection(): AgyContextCollection | undefined { return this.collection && { ...this.collection }; }

  async contexts(options: { settleMs?: number; pollMs?: number } = {}): Promise<AgyContextRecord[]> {
    const settleMs = options.settleMs ?? 0;
    const pollMs = options.pollMs ?? 50;
    if (!Number.isFinite(settleMs) || settleMs < 0 || settleMs > 10000 || !Number.isFinite(pollMs) || pollMs < 1) {
      throw new Error('Invalid bounded agy context collection interval');
    }
    const started = Date.now();
    let attempts = 0; let initialRecords = 0;
    // Optional bounded readiness observation retries only the same ownership-checked files.
    // No default delay: a successful response does not guarantee metadata is persisted.
    while (true) {
      await this.discoverOwned();
      const contexts: AgyContextRecord[] = [];
      const readModes = new Set<AgySqliteReadMode>();
      for (const id of this.ids) {
        const file = path.join(this.appDir, 'conversations', `${id}.db`);
        try { contexts.push(...readAgyContexts(file, mode => readModes.add(mode))); }
        catch (error: any) { if (error.code !== 'ENOENT' && !String(error.message).includes('unable to open')) throw error; }
      }
      if (++attempts === 1) initialRecords = contexts.length;
      const elapsedMs = Date.now() - started;
      this.collection = { attempts, elapsedMs, initialRecords, finalRecords: contexts.length, ownedConversations: this.ids.size, settled: contexts.length > 0, readModes: [...readModes] };
      if (contexts.length || elapsedMs >= settleMs) {
        this.collection.databaseStates = [...this.ids].map(id => inspectAgyDatabase(path.join(this.appDir, 'conversations', `${id}.db`)));
        return contexts;
      }
      await new Promise(resolve => setTimeout(resolve, Math.min(pollMs, settleMs - elapsedMs)));
    }
  }

  /** Discover a new test-owned DB even if stdout was interrupted before init. */
  private async discoverOwned(): Promise<void> {
    let names: string[];
    try { names = await readdir(path.join(this.appDir, 'conversations')); }
    catch (error: any) { if (error.code === 'ENOENT') return; throw error; }
    for (const name of names) {
      if (!name.endsWith('.db')) continue;
      const id = name.slice(0, -3);
      if (!UUID.test(id) || this.initialIds.has(id) || this.ids.has(id)) continue;
      let records: AgyContextRecord[];
      try { records = readAgyContexts(path.join(this.appDir, 'conversations', name)); }
      catch (error: any) {
        // A new DB can appear before SQLite publishes its readable schema/WAL.
        // Unknown or concurrently locked files cannot establish ownership; preserve them.
        if (['SQLITE_CANTOPEN', 'SQLITE_BUSY', 'SQLITE_LOCKED', 'ENOENT'].includes(error.code)) continue;
        throw error;
      }
      if (records.some(record => record.text.includes(this.work) && record.text.includes(this.ownershipMarker))) this.ids.add(id);
    }
  }

  async cleanup(): Promise<number> {
    await this.discoverOwned();
    if (!this.ids.size) {
      for (const name of this.mcpNames) await rm(path.join(this.appDir, 'mcp', name), { force: true, recursive: true });
      return 0;
    }
    // Parse every shared format before touching any persistent state.
    const protoPath = path.join(this.appDir, 'jetbox_summaries_proto.pb');
    const proto = await optionalRead(protoPath);
    const nextProto = proto ? removeAgySummaryEntries(proto, this.ids) : undefined;
    const cachePath = path.join(this.appDir, 'cache', 'last_conversations.json');
    const cache = await optionalRead(cachePath);
    let nextCache: Buffer | undefined;
    if (cache) {
      let next = cache.toString();
      const parsed = parseStateJson(cache, 'cache');
      const initial = this.initialCache ? parseStateJson(this.initialCache, 'cache') : {};
      for (const [key, value] of Object.entries(parsed)) {
        if (typeof value === 'string' && this.ids.has(value) && this.ownsWorkspace(key)) {
          next = applyEdits(next, modify(next, [key], initial?.[key], {}));
        }
      }
      nextCache = Buffer.from(next);
      parseStateJson(nextCache, 'cache');
    }
    const settingsPath = path.join(this.appDir, 'settings.json');
    const settings = await optionalRead(settingsPath);
    let nextSettings: Buffer | undefined;
    if (settings) {
      const parsed = parseStateJson(settings, 'settings');
      const initial = this.initialSettings ? parseStateJson(this.initialSettings, 'settings') : {};
      if (Array.isArray(parsed?.trustedWorkspaces)) {
        const next = parsed.trustedWorkspaces.filter((entry: unknown) => typeof entry !== 'string' || !this.ownsWorkspace(entry) || initial?.trustedWorkspaces?.includes(entry));
        if (next.length !== parsed.trustedWorkspaces.length) {
          const text = applyEdits(settings.toString(), modify(settings.toString(), ['trustedWorkspaces'], next, {}));
          nextSettings = Buffer.from(text);
          parseStateJson(nextSettings, 'settings');
        }
      }
    }
    if (proto && nextProto) await replaceAgyStateUnchanged(protoPath, proto, nextProto, this.atomic);
    const summaryPath = path.join(this.appDir, 'conversation_summaries.db');
    if (await optionalRead(summaryPath)) {
      const db = new Database(summaryPath, { create: false, readwrite: true });
      try {
        db.transaction(() => {
          for (const table of ['conversation_summaries', 'conversations_fts']) {
            if (!db.query("SELECT name FROM sqlite_master WHERE name=?").get(table)) continue;
            const remove = db.query(`DELETE FROM ${table} WHERE conversation_id=?`);
            for (const id of this.ids) remove.run(id);
          }
        })();
      } finally { db.close(); }
    }
    if (cache && nextCache) await replaceAgyStateUnchanged(cachePath, cache, nextCache, this.atomic);
    if (settings && nextSettings) await replaceAgyStateUnchanged(settingsPath, settings, nextSettings, this.atomic);
    for (const id of this.ids) {
      for (const suffix of ['.db', '.db-wal', '.db-shm']) await rm(path.join(this.appDir, 'conversations', id + suffix), { force: true });
      await rm(path.join(this.appDir, 'presence', `${id}.lock`), { force: true });
      await rm(path.join(this.appDir, 'brain', id), { force: true, recursive: true });
    }
    for (const name of this.mcpNames) await rm(path.join(this.appDir, 'mcp', name), { force: true, recursive: true });
    return this.ids.size;
  }
}
