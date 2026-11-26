import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { modify, parse, type ParseError } from 'jsonc-parser';
import type { FixtureFiles } from './types.js';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
interface Snapshot { content: string; mode: number }
interface Entry {
  path: string;
  logicalPath: string;
  before: Snapshot | null;
  afterHash: string;
  appendText?: string;
  jsonKey?: { objectPath: string[]; key: string; value: unknown; createdParents: string[][] };
  restored?: boolean;
}
interface Journal { version: 2; runId: string; root: string; entries: Entry[]; directories: string[]; generated: string[]; temporaryFiles: string[] }
export interface CleanupResult { restored: string[]; removed: string[]; conflicts: string[] }

async function snapshot(file: string): Promise<Snapshot | null> {
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile()) throw new Error(`Not a regular file: ${file}`);
    return { content: await fs.readFile(file, 'utf8'), mode: stat.mode & 0o777 };
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}
function sameSnapshot(a: Snapshot | null, b: Snapshot | null): boolean {
  return a?.content === b?.content && a?.mode === b?.mode;
}
async function syncDirectory(directory: string): Promise<void> {
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    handle = await fs.open(directory, 'r');
    await handle.sync();
  } catch (error) {
    // Some platforms/filesystems cannot fsync directories. Actual I/O failures
    // such as ENOSPC and EIO must still prevent us from claiming durability.
    const code = (error as NodeJS.ErrnoException).code;
    if (!['EINVAL', 'ENOTSUP', 'EBADF', 'EISDIR'].includes(code ?? '') && !(process.platform === 'win32' && ['EPERM', 'EACCES'].includes(code ?? ''))) throw error;
  } finally { await handle?.close(); }
}
function json(text: string): Record<string, unknown> {
  if (!text.trim()) return {};
  const errors: ParseError[] = [];
  const value = parse(text, errors, { allowTrailingComma: true });
  if (errors.length || !value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Existing configuration is not a JSON/JSONC object; refusing to modify it');
  return value;
}
function at(value: any, keys: string[]): any { return keys.reduce((v, key) => v?.[key], value); }
function edit(text: string, keys: string[], value: unknown): string {
  const source = text.trim() ? text : '{}';
  return modify(source, keys, value, { formattingOptions: { insertSpaces: true, tabSize: 2 } })
    .sort((a, b) => b.offset - a.offset)
    .reduce((s, e) => s.slice(0, e.offset) + e.content + s.slice(e.offset + e.length), source);
}

/** A durable, no-clobber journal. Reports never contain these private backups. */
export class FixtureTransaction implements FixtureFiles {
  readonly journalPath: string;
  private journal: Journal;
  get runId(): string { return this.journal.runId; }
  constructor(root: string, runId: string, journal?: Journal) {
    this.journalPath = path.join(root, 'cleanup-journal.json');
    this.journal = journal ?? { version: 2, root, runId, entries: [], directories: [], generated: [], temporaryFiles: [] };
  }
  static async recover(journalPath: string): Promise<FixtureTransaction> {
    const j = JSON.parse(await fs.readFile(journalPath, 'utf8')) as Journal;
    if (j.version !== 2 || !path.isAbsolute(j.root) || !Array.isArray(j.temporaryFiles) || path.resolve(journalPath) !== path.join(j.root, 'cleanup-journal.json')) throw new Error('Invalid cleanup journal');
    return new FixtureTransaction(j.root, j.runId, j);
  }
  /** Persist an empty transaction before launching any client process. */
  async initialize(): Promise<void> { await this.save(); }
  private async save() {
    await fs.mkdir(this.journal.root, { recursive: true, mode: 0o700 });
    const temp = this.journalPath + '.tmp';
    const existing = await fs.lstat(temp).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
    if (existing && (!existing.isFile() || existing.isSymbolicLink())) throw new Error('Refusing unsafe journal temporary file');
    const handle = await fs.open(temp, 'w', 0o600);
    try { await handle.writeFile(JSON.stringify(this.journal, null, 2)); await handle.sync(); }
    finally { await handle.close(); }
    await fs.rename(temp, this.journalPath);
    await syncDirectory(this.journal.root);
  }
  private async parents(file: string) {
    const missing: string[] = [];
    let dir = path.dirname(file);
    while (true) {
      try { const s = await fs.stat(dir); if (!s.isDirectory()) throw new Error(`Not a directory: ${dir}`); break; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      missing.push(dir); const parent = path.dirname(dir); if (parent === dir) throw new Error('Cannot create filesystem root'); dir = parent;
    }
    for (const d of missing.reverse()) {
      this.journal.directories.push(d); await this.save();
      try { await fs.mkdir(d, { mode: 0o700 }); }
      catch (error) { this.journal.directories = this.journal.directories.filter(x => x !== d); await this.save(); throw error; }
    }
  }
  private async prepare(logicalPath: string): Promise<{ file: string; before: Snapshot | null }> {
    if (!path.isAbsolute(logicalPath)) throw new Error(`Fixture path must be absolute: ${logicalPath}`);
    const file = await fs.realpath(logicalPath).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return logicalPath; throw error; });
    if (this.journal.entries.some(e => !e.restored && e.path === file)) throw new Error(`File already owned by this transaction: ${logicalPath}`);
    const stat = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
    if (stat?.isSymbolicLink()) throw new Error(`Refusing dangling or replaced symlink: ${logicalPath}`);
    if (stat && stat.nlink > 1) throw new Error(`Refusing to replace hard-linked file: ${logicalPath}`);
    return { file, before: await snapshot(file) };
  }
  /** Publish complete bytes, preserving a pre-existing logical symlink's target.
   * The final comparison catches changes during staging; it is not an OS-level
   * compare-and-swap against writers that ignore this runner's lock.
   */
  private async atomicWrite(file: string, content: string, expected: Snapshot | null, mode: number) {
    const temp = path.join(path.dirname(file), `.${path.basename(file)}.ap-probe-${this.journal.runId}-${randomBytes(8).toString('hex')}.tmp`);
    this.journal.temporaryFiles.push(temp);
    await this.save(); // Recovery knows the path before any bytes are created.
    let handle: Awaited<ReturnType<typeof fs.open>>;
    try { handle = await fs.open(temp, 'wx', 0o600); }
    catch (error) {
      // A failed exclusive create does not give us ownership of an existing
      // staging path, even though the random name makes collisions unlikely.
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        this.journal.temporaryFiles = this.journal.temporaryFiles.filter((entry) => entry !== temp);
        await this.save();
      }
      throw error;
    }
    try { await handle.writeFile(content); await handle.chmod(mode); await handle.sync(); }
    finally { await handle.close(); }
    const stat = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
    if (stat?.isSymbolicLink() || (stat && (!stat.isFile() || stat.nlink > 1)) || !sameSnapshot(await snapshot(file), expected)) {
      throw new Error(`Concurrent change before atomic fixture publish: ${file}`);
    }
    if (expected) {
      await fs.rename(temp, file);
    } else {
      // rename would overwrite a file created concurrently. A hard link publishes
      // the completed temporary inode exclusively, then its staging name is removed.
      await fs.link(temp, file);
      await fs.unlink(temp);
    }
    await syncDirectory(path.dirname(file));
    this.journal.temporaryFiles = this.journal.temporaryFiles.filter((entry) => entry !== temp);
    await this.save();
  }
  private async commit(entry: Entry, content: string) {
    await this.parents(entry.path);
    this.journal.entries.push(entry); await this.save();
    const current = await snapshot(entry.path);
    if (!sameSnapshot(current, entry.before)) {
      entry.restored = true; await this.save(); throw new Error(`Concurrent change before fixture write: ${entry.logicalPath}`);
    }
    await this.atomicWrite(entry.path, content, entry.before, entry.before?.mode ?? 0o600);
  }
  async write(file: string, contents: string) {
    const p = await this.prepare(file);
    if (p.before) throw new Error(`Refusing to overwrite existing fixture: ${file}`);
    // A dangling symlink must not be used as a new-file destination.
    try { await fs.lstat(file); throw new Error(`Refusing existing path: ${file}`); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    await this.commit({ path: p.file, logicalPath: file, before: null, afterHash: digest(contents) }, contents);
  }
  async append(file: string, contents: string) {
    const p = await this.prepare(file);
    const addition = (p.before?.content && !p.before.content.endsWith('\n') ? '\n' : '') + contents;
    const text = (p.before?.content ?? '') + addition;
    await this.commit({ path: p.file, logicalPath: file, before: p.before, afterHash: digest(text), appendText: addition }, text);
  }
  async jsonEntry(file: string, objectPath: string[], key: string, value: unknown) {
    const p = await this.prepare(file);
    const initial = p.before?.content ?? '{}'; const tree = json(initial);
    if (at(tree, [...objectPath, key]) !== undefined) throw new Error(`Refusing existing configuration key: ${key}`);
    const createdParents: string[][] = [];
    for (let i = 1; i <= objectPath.length; i++) {
      const keys = objectPath.slice(0, i); const node = at(tree, keys);
      if (node === undefined) createdParents.push(keys);
      else if (!node || typeof node !== 'object' || Array.isArray(node)) throw new Error(`Configuration parent is not an object: ${keys.join('.')}`);
    }
    const text = edit(initial, [...objectPath, key], value);
    await this.commit({ path: p.file, logicalPath: file, before: p.before, afterHash: digest(text), jsonKey: { objectPath, key, value, createdParents } }, text);
  }
  async trackGenerated(file: string) {
    if (!path.isAbsolute(file) || !file.includes(this.journal.runId) || file === this.journal.root) throw new Error(`Generated artifact is not uniquely owned by this run: ${file}`);
    if (!this.journal.generated.includes(file)) { this.journal.generated.push(file); await this.save(); }
  }
  async pruneGeneratedJsonKeys(logicalPath: string, objectPath: string[], keys: string[], options: { removeFileIfEmpty?: boolean } = {}) {
    if (!keys.length && !options.removeFileIfEmpty) return;
    if (!path.isAbsolute(logicalPath) || keys.some(key => !key.startsWith(`ap-probe-${this.journal.runId}-`))) throw new Error('Metadata keys are not uniquely owned by this run');
    const file = await fs.realpath(logicalPath).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
    if (!file) return;
    const current = await snapshot(file);
    if (!current) return;
    let text = current.content;
    for (const key of keys) if (at(json(text), [...objectPath, key]) !== undefined) text = edit(text, [...objectPath, key], undefined);
    if (text !== current.content) await this.atomicWrite(file, text, current, current.mode);
    // Only callers that observed absence before the client started may request
    // deletion. An unrelated key, a changed inode, or changed bytes preserves it.
    if (options.removeFileIfEmpty && Object.keys(json(text)).length === 0) {
      const stat = await fs.lstat(file);
      const checked = await snapshot(file);
      const lastStat = await fs.lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1 || !lastStat.isFile() || lastStat.isSymbolicLink()
        || stat.dev !== lastStat.dev || stat.ino !== lastStat.ino || checked?.content !== text || checked.mode !== current.mode) {
        throw new Error('Concurrent change before empty client usage metadata removal');
      }
      await fs.unlink(file); await syncDirectory(path.dirname(file));
    }
  }
  private async restoreEntry(e: Entry): Promise<'restored' | 'removed' | 'conflict'> {
    if (e.restored) return e.before ? 'restored' : 'removed';
    const stat = await fs.lstat(e.path).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
    if (stat?.isSymbolicLink()) return 'conflict';
    const current = await snapshot(e.path);
    if (!current) { if (e.before) return 'conflict'; e.restored = true; await this.save(); return 'removed'; }
    // A crash may happen before publishing the fixture, or after restoring the
    // original but before the journal records completion. Both are already safe.
    if (e.before && sameSnapshot(current, e.before)) {
      e.restored = true; await this.save(); return 'restored';
    }
    const generated = !e.before && this.journal.generated.some(p => p === e.path || e.path.startsWith(p + path.sep));
    if (generated || digest(current.content) === e.afterHash) {
      if (e.before) await this.atomicWrite(e.path, e.before.content, current, e.before.mode);
      else { await fs.unlink(e.path); await syncDirectory(path.dirname(e.path)); }
    } else if (e.jsonKey) {
      const tree = json(current.content); const j = e.jsonKey; const keys = [...j.objectPath, j.key];
      if (JSON.stringify(at(tree, keys)) !== JSON.stringify(j.value)) return 'conflict';
      let updated = edit(current.content, keys, undefined);
      for (const parent of [...j.createdParents].reverse()) {
        const value = at(json(updated), parent);
        if (value && typeof value === 'object' && Object.keys(value).length === 0) updated = edit(updated, parent, undefined);
      }
      await this.atomicWrite(e.path, updated, current, current.mode);
    } else if (e.appendText && current.content.split(e.appendText).length === 2) {
      await this.atomicWrite(e.path, current.content.replace(e.appendText, ''), current, current.mode);
    } else return 'conflict';
    e.restored = true; await this.save(); return e.before ? 'restored' : 'removed';
  }
  async restore(file: string) {
    const entry = [...this.journal.entries].reverse().find(e => e.logicalPath === file && !e.restored);
    if (!entry) throw new Error(`Not an owned fixture: ${file}`);
    if (await this.restoreEntry(entry) === 'conflict') throw new Error(`Cleanup conflict; preserved concurrent changes: ${file}`);
  }
  /** Read only new, unchanged direct-child snapshots registered by this journal. */
  async readOwnedSnapshots(root: string, prefix: string): Promise<Array<{ file: string; content: string }>> {
    if (!path.isAbsolute(root) || path.resolve(root) !== path.resolve(this.journal.root) || !/^[a-zA-Z0-9_-]+-$/.test(prefix)) {
      throw new Error('Invalid owned snapshot root or prefix');
    }
    const records: Array<{ file: string; content: string }> = [];
    for (const entry of this.journal.entries) {
      if (entry.restored || !path.basename(entry.logicalPath).startsWith(prefix)) continue;
      if (entry.before !== null || entry.path !== entry.logicalPath || path.dirname(entry.path) !== root || entry.appendText || entry.jsonKey) {
        throw new Error('Recovery snapshot is not a new journal-owned direct child');
      }
      const before = await fs.lstat(entry.path).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
      // restore() removes the file before saving the restored flag. A crash in
      // that window is safe: its metadata cleanup has already completed.
      if (!before) continue;
      if (!before.isFile() || before.isSymbolicLink() || before.nlink > 1 || (before.mode & 0o077)) throw new Error('Recovery snapshot is not a private regular file');
      const content = await fs.readFile(entry.path, 'utf8');
      const after = await fs.lstat(entry.path);
      if (!after.isFile() || after.isSymbolicLink() || after.nlink > 1 || (after.mode & 0o077) || before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
        || before.mtimeMs !== after.mtimeMs || digest(content) !== entry.afterHash) throw new Error('Recovery snapshot changed after journal registration');
      records.push({ file: entry.logicalPath, content });
    }
    return records;
  }
  async cleanup(): Promise<CleanupResult> {
    const result: CleanupResult = { restored: [], removed: [], conflicts: [] };
    for (const e of [...this.journal.entries].reverse()) {
      if (e.restored) continue;
      try { const outcome = await this.restoreEntry(e); result[outcome === 'conflict' ? 'conflicts' : outcome].push(e.logicalPath); }
      catch { result.conflicts.push(e.logicalPath); }
    }
    for (const file of [...this.journal.temporaryFiles]) {
      try {
        await fs.unlink(file).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
        await syncDirectory(path.dirname(file));
        this.journal.temporaryFiles = this.journal.temporaryFiles.filter((entry) => entry !== file);
        result.removed.push(file);
      } catch { result.conflicts.push(file); }
    }
    for (const file of this.journal.generated) {
      try { await fs.rm(file, { recursive: true, force: true }); result.removed.push(file); }
      catch { result.conflicts.push(file); }
    }
    for (const d of [...this.journal.directories].reverse()) {
      try { await fs.rmdir(d); }
      catch (error) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) result.conflicts.push(d); }
    }
    await this.save();
    return result;
  }
}
