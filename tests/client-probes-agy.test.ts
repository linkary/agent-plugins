import { afterEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { appendFileSync } from 'node:fs';
import { mkdtemp, mkdir, writeFile, readFile, rm, access, stat, chmod, readdir, realpath } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { agyDriver, agyBackendBlocked, agyContextOutcome, classifyAgyMcp } from '../scripts/client-probes/drivers/agy.js';
import { AgySessionState, parseAgyEvents, readAgyContexts, removeAgySummaryEntries, replaceAgyStateUnchanged, withAgyReadonlyDatabase, decodeAgyPromptInputs } from '../scripts/client-probes/drivers/agy-state.js';
import type { McpProbe, ProbeContext } from '../scripts/client-probes/types.js';
import { FixtureTransaction } from '../scripts/client-probes/files.js';
import { classifyAgyStartupConfig, inspectAgyStartup, safeAgyError } from '../scripts/client-probes/drivers/agy-safety.js';
import { diagnoseAgyFailure } from '../scripts/client-probes/drivers/agy-diagnostics.js';
import { auditAgyObservationalHooks, inspectAgyHookFile, AGY_OTTY_SCRIPT_SHA256, AGY_OTTY_HELPER_SHA256, type AgyHookFile } from '../scripts/client-probes/drivers/agy-observational-hooks.js';

const temporary: string[] = [];
afterEach(async () => { for (const dir of temporary.splice(0)) await rm(dir, { recursive: true, force: true }); });
async function temp() { const dir = await mkdtemp(path.join(os.tmpdir(), 'ap-agy-unit-')); temporary.push(dir); return dir; }
async function put(file: string, text: string | Buffer) { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, text); }
async function exists(file: string) { try { await access(file); return true; } catch { return false; } }
const own = '11111111-1111-4111-8111-111111111111';
const old = '22222222-2222-4222-8222-222222222222';
const other = '33333333-3333-4333-8333-333333333333';
const varint = (number: number): Buffer => {
  const result = [];
  do { const byte = number & 127; number = Math.floor(number / 128); result.push(byte | (number ? 128 : 0)); } while (number);
  return Buffer.from(result);
};
const field = (number: number, data: string | Buffer) => { const bytes = Buffer.from(data); return Buffer.concat([varint(number * 8 + 2), varint(bytes.length), bytes]); };
const summary = (key: string, content: string) => field(1, Buffer.concat([field(1, key), field(2, content)]));
async function conversation(file: string, text: string) {
  await mkdir(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.run('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB)');
  db.query('INSERT INTO gen_metadata VALUES (1, ?)').run(field(1, field(1, text)));
  db.close();
}

describe('agy discovery evidence', () => {
  it('retains exact allowed protocol codes and cause labels without messages, credentials, or prompts', () => {
    const result = { code: 1, stdout: '', stderr: 'Bearer SECRET_TOKEN HTTP 403 PERMISSION_DENIED', timedOut: false, truncated: false };
    const diagnostics = diagnoseAgyFailure([{ event: 'init' }, { event: 'result', result: { status: 'ERROR', error: { code: 403, message: 'This model is not available in your country. SECRET_PROMPT https://private/api?token=SECRET_TOKEN' } } }], result, 'ERROR private-user: region is not supported\nINFO user prompt SECRET_PROMPT\nWARN background refresh not authenticated\nWARN background service failed to resolve');
    expect(diagnostics.codes).toEqual(['HTTP_403', 'PERMISSION_DENIED']);
    expect(diagnostics.resultStatuses).toEqual(['ERROR']);
    expect(diagnostics.signatures.some(item => item.kind === 'geographic-restriction')).toBe(true);
    expect(diagnostics.signatures.some(item => item.kind === 'quota-exhausted')).toBe(false);
    expect(diagnostics.terminalSignatures).toEqual(['geographic-restriction', 'model-unavailable']);
    expect(diagnostics.backgroundOnlySignatures).toEqual(['authentication-required', 'dns-failure']);
    expect(JSON.stringify(diagnostics)).not.toMatch(/SECRET_|private-user|https:\/\//);
  });

  it('does not infer region or quota from a generic error or a bare number', () => {
    const diagnostics = diagnoseAgyFailure([{ event: 'result', result: { status: 'ERROR', message: 'request 403-abc failed' } }], { code: 1, stdout: '', stderr: '', timedOut: false, truncated: false });
    expect(diagnostics.codes).toEqual([]);
    expect(diagnostics.signatures).toEqual([]);
    expect(diagnostics.errorFieldShapes).toContain('result.message:string');
  });

  it('requires context and same-family native controls before classifying absence', () => {
    expect(agyContextOutcome('a marker', 'marker', 'control', true)).toBe('inconclusive');
    expect(agyContextOutcome('control marker', 'marker', 'control', false)).toBe('observed');
    expect(agyContextOutcome('control', 'marker', 'control', true)).toBe('not-observed');
    expect(agyContextOutcome('control <skills></skills>', 'marker', 'control', false)).toBe('inconclusive');
  });

  it('keeps model failure separate from locally assembled context', () => {
    const events = parseAgyEvents('noise\n{"event":"result","result":{"status":"ERROR"}}\n');
    expect(agyBackendBlocked(events, '')).toBe(true);
    expect(agyContextOutcome('control rule', 'rule', 'control', true)).toBe('observed');
  });

  it('requires a complete own-server MCP handshake and nonce-bearing result', () => {
    const probe: McpProbe = { name: 'a1', nonce: 'secret-marker', config: { command: 'node', args: [] }, eventsPath: '/unused' };
    const steps = [{ server: 'a1', method: 'initialize' }, { server: 'a1', method: 'tools/list' }];
    expect(classifyAgyMcp(steps, probe)).toEqual({ handshake: true, called: false });
    expect(classifyAgyMcp([...steps, { server: 'other', method: 'tools/call', tool: 'probe' }, { server: 'other', method: 'RESULT', nonce: 'secret-marker' }], probe).called).toBe(false);
    expect(classifyAgyMcp([...steps, { server: 'a1', method: 'tools/call', tool: 'probe' }, { server: 'a1', method: 'RESULT', nonce: 'wrong' }], probe).called).toBe(false);
    expect(classifyAgyMcp([...steps, { server: 'a1', method: 'tools/call', tool: 'probe' }, { server: 'a1', method: 'RESULT', nonce: 'secret-marker' }], probe).called).toBe(true);
  });

  it('reads a recorded context without mutating the client database', async () => {
    const file = path.join(await temp(), 'conversation.db');
    await conversation(file, 'assembled rule marker');
    const before = await readFile(file);
    expect(readAgyContexts(file)).toEqual([{ index: 1, text: 'assembled rule marker', inputFields: ['chat_model.system_prompt'] }]);
    expect((await readFile(file)).equals(before)).toBe(true);
  });

  it('accepts only known protobuf model input fields and rejects marker echoes in debug/config/output', () => {
    const message = (source: number, text: string) => field(2, Buffer.concat([varint(2 * 8), varint(source), field(3, text)]));
    const record = Buffer.concat([
      field(9, 'DEBUG_MARKER'), field(3, 'CONFIG_MARKER'), field(7, 'INJECTED_RESPONSE_MARKER'),
      field(1, Buffer.concat([field(1, 'SYSTEM_INPUT'), message(1, 'USER_INPUT'), message(4, 'TOOL_INPUT'),
        message(5, 'SYSTEM_PROMPT_INPUT'), message(6, 'CONTEXT_INPUT'), message(2, 'ASSISTANT_ECHO'),
        message(3, 'UNKNOWN_SOURCE'), field(16, 'SECTION_INDEX'), field(20, 'CUSTOM_METADATA')]))]);
    const decoded = decodeAgyPromptInputs(record);
    expect(decoded.text).toBe('SYSTEM_INPUT\nUSER_INPUT\nTOOL_INPUT\nSYSTEM_PROMPT_INPUT\nCONTEXT_INPUT');
    expect(decoded.toolText).toBe('TOOL_INPUT');
    expect(decoded.text).not.toMatch(/DEBUG|CONFIG|INJECTED|ASSISTANT|UNKNOWN|INDEX|METADATA/);
    expect(decodeAgyPromptInputs(Buffer.from('raw text marker'))).toEqual({ text: '', inputFields: [] });
  });

  it('falls back only for a stable checkpoint after a lazy readonly query CANTOPEN', async () => {
    const file = path.join(await temp(), 'checkpoint.db'); await conversation(file, 'OWNED_INPUT');
    const before = await readFile(file); const modes: string[] = []; let opens = 0;
    const failure = Object.assign(new Error('unavailable readonly sidecar'), { code: 'SQLITE_CANTOPEN' });
    const result = withAgyReadonlyDatabase(file, db => db.query('SELECT COUNT(*) AS count FROM gen_metadata').get(), mode => modes.push(mode), (name, flags) => {
      if (++opens === 1) return { query() { throw failure; }, close() {} } as any;
      expect(name).toContain('immutable=1'); return new Database(name, flags);
    });
    expect(result).toEqual({ count: 1 }); expect(modes).toEqual(['immutable-checkpoint']);
    expect((await readFile(file)).equals(before)).toBe(true);
  });

  it('never bypasses a nonempty WAL or accepts a changing immutable checkpoint', async () => {
    const file = path.join(await temp(), 'checkpoint.db'); await conversation(file, 'OWNED_INPUT');
    const failure = Object.assign(new Error('unavailable readonly sidecar'), { code: 'SQLITE_CANTOPEN' });
    let opens = 0;
    await writeFile(file + '-wal', 'active WAL');
    expect(() => withAgyReadonlyDatabase(file, () => [], undefined, () => { opens++; throw failure; })).toThrow('unavailable readonly sidecar');
    expect(opens).toBe(1); await rm(file + '-wal'); opens = 0;
    expect(() => withAgyReadonlyDatabase(file, db => { const result = db.query('SELECT COUNT(*) FROM gen_metadata').get(); appendFileSync(file, 'concurrent change'); return result; }, undefined,
      (name, flags) => { if (++opens === 1) throw failure; return new Database(name, flags); })).toThrow('unavailable readonly sidecar');
  });
});

describe('agy startup isolation', () => {
  it('rejects existing executable MCP/hooks/plugins and malformed configuration', () => {
    expect(classifyAgyStartupConfig('mcp', '{"mcpServers":{"production":{"command":"secret-command"}}}')).toBe('existing-executable-customization');
    expect(classifyAgyStartupConfig('mcp', '{"mcpServers":{"production":{"disabled":true,"command":"secret-command"}}}')).toBeUndefined();
    expect(classifyAgyStartupConfig('hooks', '{"user-hook":{"PreInvocation":[{"command":"secret-command"}]}}')).toBe('existing-executable-customization');
    expect(classifyAgyStartupConfig('hooks', '{"user-hook":{"enabled":false,"PreInvocation":[{"command":"secret-command"}]}}')).toBeUndefined();
    expect(classifyAgyStartupConfig('plugins', '{"entries":[{"path":"external-plugin"}]}')).toBe('existing-executable-customization');
    expect(classifyAgyStartupConfig('mcp', '{invalid')).toBe('unclassified-configuration');
    expect(classifyAgyStartupConfig('settings', '{"model":"user-choice","trustedWorkspaces":["/user/project"]}')).toBeUndefined();
    expect(classifyAgyStartupConfig('settings', '{"enabledPlugins":{"plugin":true}}')).toBe('existing-executable-customization');
  });

  it('only allows exact owned MCP definitions during the final preflight', () => {
    const server = { command: '/local/probe', args: ['owned'] };
    expect(classifyAgyStartupConfig('mcp', JSON.stringify({ mcpServers: { p: server } }), { p: server })).toBeUndefined();
    expect(classifyAgyStartupConfig('mcp', JSON.stringify({ mcpServers: { p: { ...server, args: ['changed'] } } }), { p: server })).toBe('existing-executable-customization');
    expect(classifyAgyStartupConfig('mcp', JSON.stringify({ mcpServers: { p: server, other: server } }), { p: server })).toBe('existing-executable-customization');
  });

  it('reports candidate paths without retaining command/config secrets', async () => {
    const root = await temp();
    await put(path.join(root, '.gemini/config/hooks.json'), '{"hook":{"PreInvocation":[{"command":"sensitive-hook-command"}]}}');
    await put(path.join(root, '.gemini/config/plugins/p/plugin.json'), '{"token":"sensitive-plugin-token"}');
    const { issues } = await inspectAgyStartup(root, path.join(root, 'work'));
    expect(issues.map(issue => issue.kind).sort()).toEqual(['hooks', 'plugins']);
    expect(JSON.stringify(issues)).not.toContain('sensitive-');
  });

  it('sanitizes cleanup errors without copying arbitrary name, code, or message', () => {
    expect(safeAgyError({ name: 'secret-name', code: 'secret-code', message: 'secret-content' })).toEqual({ name: 'Error' });
    expect(safeAgyError({ name: 'SQLiteError', code: 'SQLITE_BUSY', message: 'secret-content' })).toEqual({ name: 'SQLiteError', code: 'SQLITE_BUSY' });
  });

  it('only accepts the exact audited Otty lifecycle command, script/helper bytes, and owned local socket', async () => {
    const home = '/unit-home';
    const command = (state: string) => `OTTY_CLI='/Applications/Otty.app/Contents/MacOS/otty-cli' OTTY_SOCKET='${home}/Library/Application Support/io.appmakes.otty/otty.sock' '/Applications/Otty.app/Contents/Resources/agent-integration/antigravity/otty-hook.sh' ${state} "$PPID"`;
    const config = { _otty: { PreInvocation: [{ type: 'command', command: command('processing') }], Stop: [{ type: 'command', command: command('idle') }] } };
    const text = JSON.stringify(config);
    const inspect = async (file: string): Promise<AgyHookFile> => ({ kind: file.endsWith('.sock') ? 'socket' : 'file', canonical: true, owner: process.getuid!(), ...(file.endsWith('.sh') ? { sha256: AGY_OTTY_SCRIPT_SHA256 } : file.endsWith('otty-cli') ? { sha256: AGY_OTTY_HELPER_SHA256 } : {}) });
    expect((await auditAgyObservationalHooks(text, home, inspect))?.mode).toBe('existing-observational-hooks');
    expect(await auditAgyObservationalHooks(text.replace('processing', 'processing; arbitrary-command'), home, inspect)).toBeUndefined();
    expect(await auditAgyObservationalHooks(text.replace('/Applications/Otty.app/', '/unverified/Otty.app/'), home, inspect)).toBeUndefined();
    expect(await auditAgyObservationalHooks(text.replace('otty.sock', 'other.sock'), home, inspect)).toBeUndefined();
    expect(await auditAgyObservationalHooks(JSON.stringify({ ...config, extra: { Stop: [{ command: 'unknown' }] } }), home, inspect)).toBeUndefined();
    expect(await auditAgyObservationalHooks(text, home, async file => ({ ...await inspect(file), sha256: 'changed' }))).toBeUndefined();
    expect(await auditAgyObservationalHooks(text, home, async file => ({ ...await inspect(file), canonical: false }))).toBeUndefined();
    expect(await auditAgyObservationalHooks(text, home, async file => ({ ...await inspect(file), kind: file.endsWith('.sock') ? 'file' : 'file' }))).toBeUndefined();
    expect(await auditAgyObservationalHooks(text, home, async file => ({ ...await inspect(file), owner: -1 }))).toBeUndefined();
  });

  it('verifies a real local socket without requiring realpath on the socket inode', async () => {
    const file = path.join(await realpath(await temp()), 's');
    const server = createServer();
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(file, resolve); });
    try { expect(await inspectAgyHookFile(file)).toEqual({ kind: 'socket', canonical: true, owner: process.getuid!() }); }
    finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  });
});

describe('agy scoped cleanup', () => {
  it('waits for delayed owned metadata commit after the CLI result without recording unrelated content', async () => {
    const root = await temp(); const work = path.join(root, 'work');
    const tx = new FixtureTransaction(path.join(root, 'journal'), 'delayed-context-test');
    const state = new AgySessionState(root, work, 'delayed-context-test', { files: tx, runId: 'delayed-context-test' });
    await state.snapshot();
    await conversation(path.join(root, '.gemini/antigravity-cli/conversations', other + '.db'), 'UNRELATED_PRIVATE_CONTEXT');
    const write = new Promise<void>((resolve, reject) => setTimeout(() => {
      conversation(path.join(root, '.gemini/antigravity-cli/conversations', own + '.db'), `${work} delayed-context-test OWNED_INPUT`).then(resolve, reject);
    }, 60));
    const records = await state.contexts({ settleMs: 500, pollMs: 10 }); await write;
    expect(records).toHaveLength(1); expect(records[0].text).toContain('OWNED_INPUT');
    expect(state.contextCollection?.initialRecords).toBe(0); expect(state.contextCollection?.attempts).toBeGreaterThan(1);
    expect(state.contextCollection?.settled).toBe(true); expect(JSON.stringify(state.contextCollection)).not.toContain('PRIVATE_CONTEXT');
    expect(await state.cleanup()).toBe(1); expect(await exists(path.join(root, '.gemini/antigravity-cli/conversations', other + '.db'))).toBe(true);
    await tx.cleanup();
  });

  it('bounds missing-context polling and reports pending persistence without asserting absence', async () => {
    const root = await temp(); const work = path.join(root, 'work');
    const tx = new FixtureTransaction(path.join(root, 'journal'), 'missing-context-test');
    const state = new AgySessionState(root, work, 'missing-context-test', { files: tx, runId: 'missing-context-test' });
    await state.snapshot();
    expect(await state.contexts({ settleMs: 20, pollMs: 5 })).toEqual([]);
    expect(state.contextCollection?.settled).toBe(false); expect(state.contextCollection?.elapsedMs).toBeLessThan(500);
    await expect(state.contexts({ settleMs: 10001 })).rejects.toThrow('Invalid bounded');
    await tx.cleanup();
  });

  it('collects owned context when init does not expose a usable workspace field', async () => {
    const root = await temp(); const work = path.join(root, 'work');
    const tx = new FixtureTransaction(path.join(root, 'journal'), 'context-test');
    const state = new AgySessionState(root, work, 'context-test', { files: tx, runId: 'context-test' });
    await state.snapshot();
    await conversation(path.join(root, '.gemini/antigravity-cli/conversations', own + '.db'), `${work} context-test OWNED_INPUT`);
    state.record([{ event: 'init', conversation_id: own, init: {} }]);
    expect((await state.contexts()).map(record => record.text)).toEqual([`${work} context-test OWNED_INPUT`]);
    expect(await state.cleanup()).toBe(1);
    await tx.cleanup();
  });
  it('journals same-directory temporary ownership before creation, atomically replaces, and preserves mode', async () => {
    const root = await temp(); const file = path.join(root, 'settings.json');
    const runId = path.basename(root);
    const transaction = new FixtureTransaction(path.join(root, 'journal'), runId);
    await put(file, '{"before":true}'); await chmod(file, 0o640);
    const before = await stat(file); const tracked: string[] = [];
    await replaceAgyStateUnchanged(file, Buffer.from('{"before":true}'), Buffer.from('{"after":true}'), {
      runId,
      files: { trackGenerated: async temporary => {
        expect(path.dirname(temporary)).toBe(root);
        expect(temporary).toContain(runId);
        expect(await exists(temporary)).toBe(false);
        tracked.push(temporary);
        await transaction.trackGenerated(temporary);
      } },
    });
    expect(await readFile(file, 'utf8')).toBe('{"after":true}');
    const after = await stat(file);
    expect(after.mode & 0o777).toBe(0o640);
    expect(after.ino).not.toBe(before.ino);
    expect(tracked).toHaveLength(1);
    expect(await exists(tracked[0])).toBe(false);
    expect((await transaction.cleanup()).conflicts).toEqual([]);
    expect(await readFile(file, 'utf8')).toBe('{"after":true}');
  });

  it('rechecks changes after temporary-file preparation and preserves concurrent content', async () => {
    const root = await temp(); const file = path.join(root, 'cache.json');
    await put(file, 'original');
    const tracked: string[] = [];
    await expect(replaceAgyStateUnchanged(file, Buffer.from('original'), Buffer.from('our-next'), {
      runId: path.basename(root), files: { trackGenerated: async temporary => { tracked.push(temporary); await writeFile(file, 'concurrent-content'); } },
    })).rejects.toThrow('changed during atomic preparation');
    expect(await readFile(file, 'utf8')).toBe('concurrent-content');
    expect(tracked).toHaveLength(1);
    expect(await exists(tracked[0])).toBe(false);
  });

  it('does not create a temporary file if ownership journaling fails', async () => {
    const root = await temp(); const file = path.join(root, 'cache.json');
    await put(file, 'original');
    await expect(replaceAgyStateUnchanged(file, Buffer.from('original'), Buffer.from('next'), {
      runId: path.basename(root), files: { trackGenerated: async () => { throw new Error('journal unavailable'); } },
    })).rejects.toThrow('journal unavailable');
    expect(await readFile(file, 'utf8')).toBe('original');
    expect(await readdir(root)).toEqual(['cache.json']);
  });

  it('removes exact protobuf map keys and preserves unrelated references byte-for-byte', () => {
    const keep = Buffer.concat([summary(other, `references test ${own}`), field(9, 'future schema field')]);
    const bytes = Buffer.concat([summary(own, 'test'), keep]);
    expect(removeAgySummaryEntries(bytes, new Set([own])).equals(keep)).toBe(true);
    expect(() => removeAgySummaryEntries(Buffer.from([10, 99, 1]), new Set([own]))).toThrow('Truncated');
  });

  it('preserves user history, concurrent other sessions, cache values, and original trust entries', async () => {
    const root = await temp();
    const home = path.join(root, 'home');
    const work = path.join(root, 'work');
    const app = path.join(home, '.gemini', 'antigravity-cli');
    await conversation(path.join(app, 'conversations', `${old}.db`), 'old user context');
    await put(path.join(app, 'settings.json'), JSON.stringify({ model: 'user-choice', trustedWorkspaces: ['/keep'] }));
    await put(path.join(app, 'cache', 'last_conversations.json'), JSON.stringify({ '/keep': old }));
    const state = new AgySessionState(home, work, 'run-marker', { runId: path.basename(root), files: new FixtureTransaction(path.join(root, 'journal'), path.basename(root)) });
    await state.snapshot();
    await state.trackMcp('probe_a1');
    await put(path.join(app, 'mcp', 'probe_a1', 'probe.json'), '{}');
    await put(path.join(app, 'mcp', 'user-server', 'tool.json'), '{}');
    await conversation(path.join(app, 'conversations', `${own}.db`), `run-marker ${work} assembled context`);
    await conversation(path.join(app, 'conversations', `${other}.db`), 'concurrently created user context');
    state.record([{ event: 'init', conversation_id: own, init: { cwd: work } }, { event: 'init', conversation_id: old, init: { cwd: work } }, { event: 'init', conversation_id: other, init: { cwd: '/unrelated' } }]);
    const db = new Database(path.join(app, 'conversation_summaries.db'));
    db.run('CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT)');
    db.run('CREATE TABLE conversations_fts (conversation_id TEXT, user_body TEXT)');
    for (const id of [old, own, other]) { db.query('INSERT INTO conversation_summaries VALUES (?, ?)').run(id, 'keep unrelated'); db.query('INSERT INTO conversations_fts VALUES (?, ?)').run(id, 'body'); }
    db.close();
    const retainedProto = Buffer.concat([summary(old, 'old'), summary(other, `parent ${own}`)]);
    await put(path.join(app, 'jetbox_summaries_proto.pb'), Buffer.concat([summary(own, 'test'), retainedProto]));
    await put(path.join(app, 'settings.json'), JSON.stringify({ model: 'concurrent-new-model', trustedWorkspaces: ['/keep', work, '/concurrently-trusted'] }));
    await put(path.join(app, 'cache', 'last_conversations.json'), JSON.stringify({ '/keep': old, [work]: own, '/other': other }));
    await put(path.join(app, 'brain', own, 'log.txt'), 'test');
    expect(await state.cleanup()).toBe(1);
    expect(await exists(path.join(app, 'conversations', `${own}.db`))).toBe(false);
    expect(await exists(path.join(app, 'conversations', `${old}.db`))).toBe(true);
    expect(await exists(path.join(app, 'conversations', `${other}.db`))).toBe(true);
    expect(await exists(path.join(app, 'mcp', 'probe_a1'))).toBe(false);
    expect(await exists(path.join(app, 'mcp', 'user-server'))).toBe(true);
    expect((await readFile(path.join(app, 'jetbox_summaries_proto.pb'))).equals(retainedProto)).toBe(true);
    expect(JSON.parse(await readFile(path.join(app, 'settings.json'), 'utf8'))).toEqual({ model: 'concurrent-new-model', trustedWorkspaces: ['/keep', '/concurrently-trusted'] });
    expect(JSON.parse(await readFile(path.join(app, 'cache', 'last_conversations.json'), 'utf8'))).toEqual({ '/keep': old, '/other': other });
    const after = new Database(path.join(app, 'conversation_summaries.db'), { readonly: true });
    expect(after.query('SELECT COUNT(*) AS n FROM conversation_summaries').get()).toEqual({ n: 2 });
    expect(after.query('SELECT COUNT(*) AS n FROM conversations_fts').get()).toEqual({ n: 2 });
    after.close();
  });

  it('aborts cleanup before deleting conversation files on unrecognized shared protobuf state', async () => {
    const root = await temp(); const work = path.join(root, 'work'); const app = path.join(root, '.gemini', 'antigravity-cli');
    const state = new AgySessionState(root, work, 'run-marker', { runId: path.basename(root), files: new FixtureTransaction(path.join(root, 'journal'), path.basename(root)) }); await state.snapshot();
    await conversation(path.join(app, 'conversations', `${own}.db`), `run-marker ${work}`);
    state.record([{ event: 'init', conversation_id: own, init: { cwd: work } }]);
    await put(path.join(app, 'jetbox_summaries_proto.pb'), Buffer.from([10, 99]));
    await expect(state.cleanup()).rejects.toThrow('Truncated');
    expect(await exists(path.join(app, 'conversations', `${own}.db`))).toBe(true);
  });

  it('rejects malformed partial JSONC before modifying shared protobuf, index, or test conversations', async () => {
    const root = await temp(); const work = path.join(root, 'work'); const app = path.join(root, '.gemini/antigravity-cli');
    const transaction = new FixtureTransaction(path.join(root, 'journal'), path.basename(root));
    await put(path.join(app, 'settings.json'), '{"trustedWorkspaces":[]}');
    await put(path.join(app, 'cache/last_conversations.json'), '{}');
    const state = new AgySessionState(root, work, 'run-marker', { runId: path.basename(root), files: transaction });
    await state.snapshot();
    await conversation(path.join(app, 'conversations', `${own}.db`), `run-marker ${work}`);
    state.record([{ event: 'init', conversation_id: own, init: { cwd: work } }]);
    const originalProto = summary(own, 'test');
    await put(path.join(app, 'jetbox_summaries_proto.pb'), originalProto);
    const db = new Database(path.join(app, 'conversation_summaries.db'));
    db.run('CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY)');
    db.query('INSERT INTO conversation_summaries VALUES (?)').run(own); db.close();
    const malformed = `{ "${work}": "${own}", broken`;
    await put(path.join(app, 'cache/last_conversations.json'), malformed);
    await expect(state.cleanup()).rejects.toThrow('cache JSONC');
    expect(await readFile(path.join(app, 'cache/last_conversations.json'), 'utf8')).toBe(malformed);
    expect((await readFile(path.join(app, 'jetbox_summaries_proto.pb'))).equals(originalProto)).toBe(true);
    expect(await exists(path.join(app, 'conversations', `${own}.db`))).toBe(true);
    const check = new Database(path.join(app, 'conversation_summaries.db'), { readonly: true });
    expect(check.query('SELECT COUNT(*) AS n FROM conversation_summaries').get()).toEqual({ n: 1 }); check.close();
  });

  it('accepts valid JSONC comments/trailing commas while removing only its owned cache entry', async () => {
    const root = await temp(); const work = path.join(root, 'work'); const app = path.join(root, '.gemini/antigravity-cli');
    const transaction = new FixtureTransaction(path.join(root, 'journal'), path.basename(root));
    await put(path.join(app, 'cache/last_conversations.json'), '{\n// user comment\n"/user": "keep",\n}');
    const state = new AgySessionState(root, work, 'run-marker', { runId: path.basename(root), files: transaction }); await state.snapshot();
    await conversation(path.join(app, 'conversations', `${own}.db`), `run-marker ${work}`);
    state.record([{ event: 'init', conversation_id: own, init: { cwd: work } }]);
    await put(path.join(app, 'cache/last_conversations.json'), `{\n// user comment\n"/user": "keep",\n"${work}": "${own}",\n}`);
    expect(await state.cleanup()).toBe(1);
    const cleaned = await readFile(path.join(app, 'cache/last_conversations.json'), 'utf8');
    expect(cleaned).toContain('// user comment');
    expect(cleaned).toContain('"/user": "keep"');
    expect(cleaned).not.toContain(own);
    expect((await transaction.cleanup()).conflicts).toEqual([]);
  });
});

describe('agy driver orchestration without a real client', () => {
  it('blocks before fixtures or client startup when user hooks cannot be isolated', async () => {
    const root = await temp(); const home = path.join(root, 'home'); const work = path.join(root, 'work');
    await put(path.join(home, '.gemini/config/hooks.json'), '{"user":{"SessionStart":[{"command":"sensitive-command"}]}}');
    let calls = 0; let writes = 0;
    const failWrite = async () => { writes++; throw new Error('unexpected fixture'); };
    const ctx: ProbeContext = {
      target: 'agy', executable: '/never-executed', version: '1.5.1', home, work, root, runId: 'unit-run', families: ['rules'], scopes: ['user', 'project'], node: process.execPath, hookRecorder: '/unused',
      marker: label => label, skillName: label => label, mcp: () => { throw new Error('unexpected fixture'); }, note: () => {},
      files: { write: failWrite, append: failWrite, restore: failWrite, jsonEntry: failWrite, trackGenerated: failWrite, pruneGeneratedJsonKeys: failWrite },
      run: async () => { calls++; throw new Error('unexpected client startup'); },
    };
    const checks = await agyDriver.run(ctx);
    expect(calls).toBe(0); expect(writes).toBe(0);
    expect(checks.map(check => check.outcome)).toEqual(['blocked', 'blocked']);
    expect(JSON.stringify(checks)).not.toContain('sensitive-command');
  });

  it('supports all families with the real no-clobber transaction and restores existing empty MCP and memory files', async () => {
    const root = await temp(); const home = path.join(root, 'home'); const work = path.join(root, 'work');
    const transaction = new FixtureTransaction(path.join(root, 'journal'), 'unit-run');
    const originalMemory = 'User memory must survive unchanged.\n';
    await put(path.join(work, 'AGENTS.md'), originalMemory);
    await put(path.join(home, '.gemini', 'config', 'mcp_config.json'), '');
    const ctx: ProbeContext = {
      target: 'agy', executable: '/never-executed', version: '1.5.1', home, work, root, runId: 'unit-run', families: ['memory', 'rules', 'skills', 'mcp'], scopes: ['user', 'project'], node: process.execPath, hookRecorder: '/unused',
      marker: label => `MARKER_${label}`, skillName: label => `ap-unit-${label}`, note: () => {}, files: transaction,
      mcp: label => ({ name: label, nonce: `nonce-${label}`, config: { command: '/never-executed', args: [] }, eventsPath: path.join(root, label + '.jsonl') }),
      run: async () => ({ code: 1, stdout: '', stderr: 'authentication required', timedOut: false, truncated: false }),
    };
    const checks = await agyDriver.run(ctx);
    expect(checks.filter(check => check.stage === 'context').every(check => check.outcome === 'inconclusive')).toBe(true);
    const cleanup = await transaction.cleanup();
    expect(cleanup.conflicts).toEqual([]);
    expect(await readFile(path.join(work, 'AGENTS.md'), 'utf8')).toBe(originalMemory);
    expect(await readFile(path.join(home, '.gemini', 'config', 'mcp_config.json'), 'utf8')).toBe('');
  });

  it('reports source observations despite 403 and does not put hidden markers in the user prompt', async () => {
    const root = await temp(); const home = path.join(root, 'home'); const work = path.join(root, 'work');
    const written = new Map<string, string>(); const notes: string[] = []; let calls = 0;
    const ctx: ProbeContext = {
      target: 'agy', executable: '/never-executed', version: '1.5.1', home, work, root, runId: 'unit-run', families: ['rules', 'skills'], scopes: ['user', 'project'], node: process.execPath, hookRecorder: '/unused',
      marker: label => `MARKER_${label}`, skillName: label => `ap-unit-${label}`, mcp: () => { throw new Error('not requested'); }, note: text => notes.push(text),
      files: {
        write: async (file, text) => { if (written.has(file)) throw new Error('collision'); written.set(file, text); await put(file, text); },
        append: async (file, text) => { const next = (written.get(file) ?? '') + text; written.set(file, next); await put(file, next); },
        restore: async () => {}, jsonEntry: async () => { throw new Error('not requested'); }, trackGenerated: async () => {}, pruneGeneratedJsonKeys: async () => { throw new Error('not requested'); },
      },
      run: async (_executable, args) => {
        calls++; const prompt = args[args.length - 1];
        expect(prompt).not.toContain('MARKER_');
        expect(JSON.parse(args[args.indexOf('--settings') + 1])).toEqual({ toolPermission: 'strict' });
        const eligible = [...written].filter(([file]) => file.startsWith(work) || file.includes('/.gemini/config/') || file.includes('/.gemini/antigravity-cli/skills/') || file.includes('/.gemini/skills/'));
        const context = `<skills>\n${eligible.map(([, text]) => text).join('\n')}\n</skills>\nUnrelated private instructions PRIVATE_USER_CONTEXT_SECRET`;
        await conversation(path.join(home, '.gemini', 'antigravity-cli', 'conversations', `${own}.db`), context);
        return { code: 1, stdout: JSON.stringify({ event: 'init', conversation_id: own, init: { cwd: work } }) + '\n' + JSON.stringify({ event: 'result', result: { status: 'ERROR' } }), stderr: 'PERMISSION_DENIED 403', timedOut: false, truncated: false };
      },
    };
    const checks = await agyDriver.run(ctx);
    expect(calls).toBe(1);
    expect(checks.find(check => check.id === 'agy.rules_user_config')?.outcome).toBe('observed');
    expect(checks.find(check => check.id === 'agy.rules_user_shared')?.outcome).toBe('not-observed');
    expect(checks.find(check => check.id === 'agy.skills_user_shared')?.outcome).toBe('not-observed');
    expect(checks.find(check => check.id === 'agy.rules.glob.hit')?.outcome).toBe('blocked');
    expect(notes.some(note => note.includes('cleanup removed only 1'))).toBe(true);
    expect(JSON.stringify(checks)).not.toContain('MARKER_');
    expect(JSON.stringify(checks)).not.toContain('PRIVATE_USER_CONTEXT_SECRET');
  });

  it('uses independent family-native positive controls for absent skills, rules, and MCP', async () => {
    for (const nativeFamily of ['rules', 'skills', 'mcp'] as const) {
      const root = await temp(); const home = path.join(root, 'home'); const work = path.join(root, 'work');
      const runId = path.basename(root);
      const transaction = new FixtureTransaction(path.join(root, 'journal'), runId);
      const ctx: ProbeContext = {
        target: 'agy', executable: '/never-executed', version: '1.5.1', home, work, root, runId, families: ['rules', 'skills', 'mcp'], scopes: ['user', 'project'], node: process.execPath, hookRecorder: '/unused',
        marker: label => `MARKER_${label}`, skillName: label => `ap-unit-${label}`, note: () => {}, files: transaction,
        mcp: label => ({ name: label, nonce: `nonce-${label}`, config: { command: '/never-executed', args: [] }, eventsPath: path.join(root, label + '.jsonl') }),
        run: async () => {
          const context = `MARKER_agy_control <skills></skills><user_rules></user_rules> ${nativeFamily === 'mcp' ? '' : `MARKER_agy_${nativeFamily}_project_shared`}`;
          await conversation(path.join(home, '.gemini/antigravity-cli/conversations', `${own}.db`), context);
          if (nativeFamily === 'mcp') await put(path.join(root, 'aps.jsonl'), [{ server: 'aps', method: 'initialize' }, { server: 'aps', method: 'tools/list' }].map(event => JSON.stringify(event)).join('\n'));
          return { code: 1, stdout: JSON.stringify({ event: 'init', conversation_id: own, init: { cwd: work } }), stderr: 'PERMISSION_DENIED 403', timedOut: false, truncated: false };
        },
      };
      try {
        const checks = await agyDriver.run(ctx);
        for (const family of ['rules', 'skills'] as const) {
          const negative = checks.find(check => check.id === `agy.${family}_user_shared`)!;
          expect(negative.outcome).toBe(nativeFamily === family ? 'not-observed' : 'inconclusive');
          expect(negative.evidence[0].data?.familyControlPresent).toBe(nativeFamily === family);
        }
        expect(checks.find(check => check.id === 'agy.rules.glob.baseline.body')?.outcome).toBe(nativeFamily === 'rules' ? 'not-observed' : 'inconclusive');
        const mcpNegative = checks.find(check => check.id === 'agy.mcp.ags.handshake')!;
        expect(mcpNegative.outcome).toBe(nativeFamily === 'mcp' ? 'not-observed' : 'inconclusive');
        expect(mcpNegative.evidence[0].data?.familyControlPresent).toBe(nativeFamily === 'mcp');
      } finally {
        expect((await transaction.cleanup()).conflicts).toEqual([]);
      }
    }
  });
});
