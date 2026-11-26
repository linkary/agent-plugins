import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FixtureTransaction } from '../scripts/client-probes/files.js';
import { runProcess } from '../scripts/client-probes/process.js';

let root: string;
const id = 'fixture-probe-test';
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), id + '-')); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });
const transaction = () => new FixtureTransaction(path.join(root, 'journal'), id);

describe('real-client probe cleanup', () => {
  it('removes only run-owned usage counters while preserving concurrent configuration and the fixture journal', async () => {
    const p = path.join(root, 'settings.json'); await fs.writeFile(p, '{"theme":"old","skillUsage":{"existing":{"count":2}}}');
    const tx = transaction(); await tx.jsonEntry(p, ['mcpServers'], 'probe', { command: 'local' });
    const value = JSON.parse(await fs.readFile(p, 'utf8')); value.theme = 'new';
    const owned = `ap-probe-${id}-skill`; value.skillUsage[owned] = { count: 1 }; await fs.writeFile(p, JSON.stringify(value));
    await expect(tx.pruneGeneratedJsonKeys(p, ['skillUsage'], ['existing'])).rejects.toThrow('uniquely owned');
    await tx.pruneGeneratedJsonKeys(p, ['skillUsage'], [owned]);
    expect((await tx.cleanup()).conflicts).toEqual([]);
    expect(JSON.parse(await fs.readFile(p, 'utf8'))).toEqual({ theme: 'new', skillUsage: { existing: { count: 2 } } });
  });
  it('restores original JSONC bytes, comments and mode; removes only created files', async () => {
    const p = path.join(root, 'settings.json'); const original = '// user comment\n{ "mcpServers": {"existing": {"command":"keep"}}, }\n';
    await fs.writeFile(p, original, { mode: 0o640 });
    const tx = transaction();
    await tx.jsonEntry(p, ['mcpServers'], 'probe', { command: 'local' });
    await tx.write(path.join(root, 'new', 'SKILL.md'), 'test');
    expect((await tx.cleanup()).conflicts).toEqual([]);
    expect(await fs.readFile(p, 'utf8')).toBe(original);
    expect((await fs.stat(p)).mode & 0o777).toBe(0o640);
    expect(await fs.stat(path.join(root, 'new')).catch(() => null)).toBeNull();
  });
  it('handles an originally empty native MCP file and recovers after a fresh runner starts', async () => {
    const p = path.join(root, 'empty.json'); await fs.writeFile(p, '');
    const tx = transaction(); await tx.jsonEntry(p, ['mcpServers'], 'probe', { command: 'local' });
    const recovered = await FixtureTransaction.recover(tx.journalPath);
    expect((await recovered.cleanup()).conflicts).toEqual([]);
    expect(await fs.readFile(p, 'utf8')).toBe('');
  });
  it('preserves concurrent unrelated settings instead of restoring a stale backup', async () => {
    const p = path.join(root, 'settings.json'); await fs.writeFile(p, '{"theme":"old"}');
    const tx = transaction(); await tx.jsonEntry(p, ['mcpServers'], 'probe', { command: 'local' });
    const changed = JSON.parse(await fs.readFile(p, 'utf8')); changed.theme = 'new';
    await fs.writeFile(p, JSON.stringify(changed));
    expect((await tx.cleanup()).conflicts).toEqual([]);
    expect(JSON.parse(await fs.readFile(p, 'utf8'))).toEqual({ theme: 'new' });
  });
  it('does not overwrite a concurrently modified probe entry', async () => {
    const p = path.join(root, 'settings.json'); const tx = transaction();
    await tx.jsonEntry(p, ['mcpServers'], 'probe', { command: 'local' });
    await fs.writeFile(p, '{"mcpServers":{"probe":{"command":"user-edit"}}}');
    expect((await tx.cleanup()).conflicts).toEqual([p]);
    expect(await fs.readFile(p, 'utf8')).toContain('user-edit');
  });
  it('removes only its appended instruction while preserving concurrent text', async () => {
    const p = path.join(root, 'AGENTS.md'); await fs.writeFile(p, 'original\n');
    const tx = transaction(); await tx.append(p, '\nPROBE_unique\n');
    await fs.appendFile(p, 'user addition\n');
    expect((await tx.cleanup()).conflicts).toEqual([]);
    expect(await fs.readFile(p, 'utf8')).toBe('original\nuser addition\n');
  });
  it('refuses collisions, invalid JSON and replacement symlinks', async () => {
    const p = path.join(root, 'existing'); await fs.writeFile(p, 'do not touch');
    const tx = transaction();
    await expect(tx.write(p, 'replace')).rejects.toThrow('overwrite');
    await expect(tx.jsonEntry(p, ['mcpServers'], 'probe', {})).rejects.toThrow('JSON');
    const owned = path.join(root, 'owned'); await tx.write(owned, 'probe');
    await fs.unlink(owned); await fs.symlink(p, owned);
    expect((await tx.cleanup()).conflicts).toEqual([owned]);
    expect(await fs.readFile(p, 'utf8')).toBe('do not touch');
  });
  it('preserves an original symlink while appending and restoring its target', async () => {
    const p = path.join(root, 'target'); const link = path.join(root, 'AGENTS.md');
    await fs.writeFile(p, 'original'); await fs.symlink(p, link);
    const tx = transaction(); await tx.append(link, 'probe\n');
    expect(await fs.readFile(p, 'utf8')).toBe('original\nprobe\n');
    expect((await tx.cleanup()).conflicts).toEqual([]);
    expect(await fs.readlink(link)).toBe(p); expect(await fs.readFile(p, 'utf8')).toBe('original');
  });
  it('cleans mutable event logs only when they were explicitly marked as owned generated artifacts', async () => {
    const tx = transaction(); const p = path.join(root, 'events.jsonl');
    await tx.write(p, ''); await tx.trackGenerated(p); await fs.appendFile(p, 'event\n');
    expect((await tx.cleanup()).conflicts).toEqual([]);
    expect(await fs.stat(p).catch(() => null)).toBeNull();
    await expect(tx.trackGenerated('/Users/shared/settings')).rejects.toThrow('uniquely owned');
  });
});

describe('probe protocol fixtures', () => {
  it('records actual MCP calls and returns a nonce only from the probe tool', async () => {
    const events = path.join(root, 'mcp.jsonl');
    const script = path.resolve('scripts/client-probes/fixtures/mcp-server.mjs');
    const messages = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'probe', arguments: {} } },
    ];
    const result = await runProcess(process.execPath, [script, events, 'p123', 'NONCE_TEST'], { stdin: messages.map(m => JSON.stringify(m)).join('\n') + '\n' });
    expect(result.code).toBe(0);
    const replies = result.stdout.trim().split('\n').map(l => JSON.parse(l));
    expect(replies[1].result.tools[0].name).toBe('probe');
    expect(replies[2].result.content[0].text).toBe('NONCE_TEST');
    const log = (await fs.readFile(events, 'utf8')).trim().split('\n').map(l => JSON.parse(l));
    expect(log.some(v => v.method === 'tools/call')).toBe(true);
    expect(log.some(v => v.method === 'RESULT' && v.nonce === 'NONCE_TEST')).toBe(true);
  });
  it('records only approved hook fields, never prompt bodies or credentials', async () => {
    const events = path.join(root, 'hook.jsonl');
    const result = await runProcess(process.execPath, [path.resolve('scripts/client-probes/fixtures/hook-recorder.mjs'), events], {
      stdin: JSON.stringify({ hook_event_name: 'InstructionsLoaded', file_path: '/test/rule.md', load_reason: 'path_glob_match', prompt: 'private', api_key: 'secret' }),
    });
    expect(result.code).toBe(0);
    const text = await fs.readFile(events, 'utf8'); expect(text).not.toContain('private'); expect(text).not.toContain('secret');
    expect(JSON.parse(text).load_reason).toBe('path_glob_match');
  });
  it('times out a stuck child and bounds its output', async () => {
    const result = await runProcess(process.execPath, ['-e', 'console.log("x".repeat(10000));setInterval(()=>{},1000)'], { timeoutMs: 150, maxOutputBytes: 128 });
    expect(result.timedOut).toBe(true); expect(result.truncated).toBe(true); expect(result.stdout.length).toBeLessThanOrEqual(128);
  });
});
