import { afterEach, beforeEach, describe, expect, test, spyOn } from 'bun:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { FixtureTransaction } from '../scripts/client-probes/files.ts';

let root: string;
const id = 'atomic-recovery-test';
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), `${id}-`)); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });
const createTransaction = () => new FixtureTransaction(path.join(root, 'journal'), id);
const readJournal = async (tx: FixtureTransaction) => JSON.parse(await fs.readFile(tx.journalPath, 'utf8'));

describe('atomic probe fixture publication and recovery', () => {
  test('replaces existing target atomically, preserves logical symlink and permission bits', async () => {
    const target = path.join(root, 'real.md');
    const logical = path.join(root, 'AGENTS.md');
    await fs.writeFile(target, 'original\n', { mode: 0o640 });
    await fs.symlink(target, logical);
    const before = await fs.stat(target);
    const linkBefore = await fs.lstat(logical);
    const tx = createTransaction();
    await tx.append(logical, 'PROBE\n');
    expect(await fs.readFile(target, 'utf8')).toBe('original\nPROBE\n');
    expect((await fs.stat(target)).ino).not.toBe(before.ino);
    expect((await fs.stat(target)).mode & 0o777).toBe(0o640);
    expect((await fs.lstat(logical)).ino).toBe(linkBefore.ino);
    expect((await readJournal(tx)).temporaryFiles).toEqual([]);
    expect((await tx.cleanup()).conflicts).toEqual([]);
    expect(await fs.readFile(target, 'utf8')).toBe('original\n');
    expect(await fs.readlink(logical)).toBe(target);
    expect((await fs.stat(target)).mode & 0o777).toBe(0o640);
  });

  test('publication failure keeps all original bytes and a recoverable temporary-file record', async () => {
    const file = path.join(root, 'settings.json');
    const original = '{"auth":"do-not-truncate","other":42}\n';
    await fs.writeFile(file, original);
    const physical = await fs.realpath(file);
    const tx = createTransaction();
    const rename = fs.rename.bind(fs);
    const fault = spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(to) === physical) throw Object.assign(new Error('simulated publish failure'), { code: 'EIO' });
      return rename(from, to);
    });
    try { await expect(tx.jsonEntry(file, ['mcpServers'], 'probe', { command: 'local' })).rejects.toThrow('publish failure'); }
    finally { fault.mockRestore(); }
    expect(await fs.readFile(file, 'utf8')).toBe(original);
    const staged = (await readJournal(tx)).temporaryFiles;
    expect(staged).toHaveLength(1);
    expect(path.dirname(staged[0])).toBe(path.dirname(physical));
    expect(await fs.readFile(staged[0], 'utf8')).toContain('probe');
    const recovered = await FixtureTransaction.recover(tx.journalPath);
    expect((await recovered.cleanup()).conflicts).toEqual([]);
    expect(await fs.readFile(file, 'utf8')).toBe(original);
    expect(await fs.lstat(staged[0]).catch(() => null)).toBeNull();
    expect((await readJournal(recovered)).temporaryFiles).toEqual([]);
  });

  test('recovery is idempotent if original bytes were restored before completion was journaled', async () => {
    const file = path.join(root, 'memory.md');
    const original = 'original without newline';
    await fs.writeFile(file, original, { mode: 0o600 });
    const tx = createTransaction();
    await tx.append(file, '\nPROBE\n');
    // Simulate the state after successful restoration and before its journal save.
    await fs.writeFile(file, original);
    expect((await readJournal(tx)).entries[0].restored).toBeUndefined();
    const recovered = await FixtureTransaction.recover(tx.journalPath);
    const cleanup = await recovered.cleanup();
    expect(cleanup.conflicts).toEqual([]);
    expect(cleanup.restored).toContain(file);
    expect(await fs.readFile(file, 'utf8')).toBe(original);
    expect((await readJournal(recovered)).entries[0].restored).toBe(true);
    expect((await recovered.cleanup()).conflicts).toEqual([]);
  });

  test('detects a concurrent write during staging and never publishes over it', async () => {
    const file = path.join(root, 'memory.md');
    await fs.writeFile(file, 'original\n');
    const tx = createTransaction();
    const rename = fs.rename.bind(fs);
    let saves = 0;
    const concurrent = spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      await rename(from, to);
      if (String(to) === tx.journalPath && ++saves === 2) await fs.writeFile(file, 'concurrent user change\n');
    });
    try { await expect(tx.append(file, 'PROBE\n')).rejects.toThrow('Concurrent change before atomic fixture publish'); }
    finally { concurrent.mockRestore(); }
    expect(await fs.readFile(file, 'utf8')).toBe('concurrent user change\n');
    const staged = (await readJournal(tx)).temporaryFiles;
    const cleanup = await tx.cleanup();
    expect(cleanup.conflicts).toEqual([file]);
    expect(await fs.readFile(file, 'utf8')).toBe('concurrent user change\n');
    for (const temp of staged) expect(await fs.lstat(temp).catch(() => null)).toBeNull();
  });

  test('exclusive publication of a new fixture preserves a racing destination', async () => {
    const file = path.join(root, 'new.md');
    const tx = createTransaction();
    const link = fs.link.bind(fs);
    const concurrent = spyOn(fs, 'link').mockImplementation(async (from, to) => {
      if (String(to) === file) await fs.writeFile(file, 'user created this file', { flag: 'wx' });
      return link(from, to);
    });
    try { await expect(tx.write(file, 'PROBE')).rejects.toThrow(); }
    finally { concurrent.mockRestore(); }
    expect(await fs.readFile(file, 'utf8')).toBe('user created this file');
    expect((await tx.cleanup()).conflicts).toEqual([file]);
    expect(await fs.readFile(file, 'utf8')).toBe('user created this file');
    expect((await readJournal(tx)).temporaryFiles).toEqual([]);
  });

  test('does not claim or delete a staging name whose exclusive creation failed', async () => {
    const file = path.join(root, 'memory.md');
    await fs.writeFile(file, 'original');
    const tx = createTransaction();
    const open = fs.open.bind(fs);
    let collision = '';
    const concurrent = spyOn(fs, 'open').mockImplementation(async (name, flags, mode) => {
      if (String(name).includes(`.ap-probe-${id}-`) && flags === 'wx') {
        collision = String(name);
        await fs.writeFile(collision, 'unrelated staging file', { flag: 'wx' });
      }
      return open(name, flags, mode);
    });
    try { await expect(tx.append(file, 'PROBE')).rejects.toThrow(); }
    finally { concurrent.mockRestore(); }
    expect(collision).not.toBe('');
    expect((await readJournal(tx)).temporaryFiles).toEqual([]);
    expect((await tx.cleanup()).conflicts).toEqual([]);
    expect(await fs.readFile(collision, 'utf8')).toBe('unrelated staging file');
    expect(await fs.readFile(file, 'utf8')).toBe('original');
  });

  test('refuses replacing a target that became a symlink while bytes were staged', async () => {
    const file = path.join(root, 'memory.md');
    const other = path.join(root, 'other.md');
    await fs.writeFile(file, 'original');
    await fs.writeFile(other, 'unrelated file');
    const tx = createTransaction();
    const rename = fs.rename.bind(fs);
    let saves = 0;
    const concurrent = spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      await rename(from, to);
      if (String(to) === tx.journalPath && ++saves === 2) { await fs.unlink(file); await fs.symlink(other, file); }
    });
    try { await expect(tx.append(file, 'PROBE')).rejects.toThrow('Concurrent change before atomic fixture publish'); }
    finally { concurrent.mockRestore(); }
    expect(await fs.readlink(file)).toBe(other);
    expect(await fs.readFile(other, 'utf8')).toBe('unrelated file');
    expect((await tx.cleanup()).conflicts).toEqual([file]);
    expect(await fs.readlink(file)).toBe(other);
    expect(await fs.readFile(other, 'utf8')).toBe('unrelated file');
  });

  test('refuses pre-existing hardlinks instead of silently severing their shared inode', async () => {
    const file = path.join(root, 'memory.md');
    const alias = path.join(root, 'alias.md');
    await fs.writeFile(file, 'original');
    await fs.link(file, alias);
    const tx = createTransaction();
    await expect(tx.append(alias, 'PROBE')).rejects.toThrow('hard-linked');
    expect(await fs.readFile(file, 'utf8')).toBe('original');
    expect((await fs.stat(alias)).ino).toBe((await fs.stat(file)).ino);
    expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  test('refuses dangling symlinks for append and JSON mutation too', async () => {
    const destination = path.join(root, 'missing');
    const logical = path.join(root, 'logical');
    await fs.symlink(destination, logical);
    const tx = createTransaction();
    await expect(tx.append(logical, 'PROBE')).rejects.toThrow('symlink');
    await expect(tx.jsonEntry(logical, [], 'probe', {})).rejects.toThrow('symlink');
    expect(await fs.readlink(logical)).toBe(destination);
    expect(await fs.lstat(destination).catch(() => null)).toBeNull();
  });
});
