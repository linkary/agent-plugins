import { afterEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describeQoderExtensions, qoderExtensionFailureKind, qoderExtensionSession, qoderReadHookEffect, QODER_EXTENSION_RECORDER, runQoderExtensions } from '../scripts/client-probes/drivers/qoder-extensions.js';
import { QODER_FAKE_FINGERPRINTS } from '../scripts/client-probes/drivers/qoder-fake.js';
import { artifactCleanupTracker, qoderDriver } from '../scripts/client-probes/drivers/qoder.js';
import { qoderSkillBodyEvidence } from '../scripts/client-probes/drivers/qoder-transcript.js';
import { FixtureTransaction } from '../scripts/client-probes/files.js';
import { runProcess } from '../scripts/client-probes/process.js';
import type { ProbeContext, ProcessResult } from '../scripts/client-probes/types.js';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }); });
const success = (stdout = ''): ProcessResult => ({ stdout, stderr: '', code: 0, truncated: false, timedOut: false });
async function context() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ap-qoder-extension-test-'))); roots.push(root);
  const home = path.join(root, 'home'); const work = path.join(root, 'work');
  await fs.mkdir(home); await fs.mkdir(work);
  const executable = path.join(root, 'qoder-fixture'); await fs.writeFile(executable, QODER_FAKE_FINGERPRINTS.join('\n'));
  const tx = new FixtureTransaction(path.join(root, 'journal'), path.basename(root));
  const calls: string[][] = [];
  const ctx: ProbeContext = { target: 'qodercli', home, work, root, runId: path.basename(root), executable, version: '1.1.81',
    scopes: ['project'], families: ['commands', 'agents', 'hooks', 'plugins', 'settings'], files: tx,
    node: process.execPath, hookRecorder: '', note() {}, marker: label => `NONCE_${label}`, skillName: label => `ap-fixture-${label}`,
    mcp() { throw new Error('No MCP allowed in extension unit test'); },
    async run(_exe, args) { calls.push(args); return success(JSON.stringify({ type: 'system', subtype: 'init', slash_commands: [], tools: ['Read', 'Write'], agents: [], plugins: [] })); } };
  return { ctx, tx, calls };
}

describe('Qoder extension contracts and evidence', () => {
  it('predeclares every native/shared case and separates catalog, selection, and dispatch', () => {
    const defs = describeQoderExtensions(['user', 'project']);
    expect(new Set(defs.map(d => d.id)).size).toBe(defs.length);
    expect(defs).toHaveLength(46);
    for (const family of ['commands', 'agents', 'hooks', 'plugins', 'settings']) expect(defs.some(d => d.family === family)).toBe(true);
    expect(defs.filter(d => d.family === 'agents' && d.scope === 'project').map(d => d.scenario)).toEqual(['catalog', 'catalog', 'selection', 'selection', 'child', 'child']);
    expect(defs.every(d => d.layer === 'native' && d.origin === 'handwritten-native' && d.expectedEvidence.length)).toBe(true);
  });

  it('gates all task execution on the inspected fake response implementation', async () => {
    const { ctx, calls, tx } = await context(); ctx.version = 'other';
    const checks = await runQoderExtensions(ctx);
    expect(checks).toHaveLength(23); expect(checks.every(c => c.outcome === 'blocked')).toBe(true); expect(calls).toHaveLength(0);
    expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('removes newly created shared usage counters even when an extension client fails', async () => {
    const { ctx, tx } = await context(); ctx.families = ['commands'];
    const file = path.join(ctx.home, '.qoder/skill-usage.json');
    ctx.run = async () => {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, JSON.stringify({ [`ap-probe-${ctx.runId}-command`]: { usageCount: 1 } }));
      throw new Error('Controlled client failure');
    };
    await expect(runQoderExtensions(ctx)).rejects.toThrow('Controlled client failure');
    expect(await fs.access(file).then(() => true, () => false)).toBe(false);
    expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('never treats assistant echoes as command expansion or agent dispatch', async () => {
    const { ctx, tx } = await context(); ctx.families = ['commands', 'agents'];
    ctx.run = async (_exe, args) => success(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: args.join(' ') + ' NONCE_command-project-native task_started' }] } }));
    const checks = await runQoderExtensions(ctx);
    expect(checks.some(c => c.outcome === 'observed')).toBe(false);
    expect(checks.every(c => describeQoderExtensions(['project']).some(d => d.id === c.caseId))).toBe(true);
    expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('preserves real user hooks and blocks user tasks without suppressing sources', async () => {
    const { ctx, calls, tx } = await context(); ctx.scopes = ['user'];
    const file = path.join(ctx.home, '.qoder', 'settings.json'); await fs.mkdir(path.dirname(file), { recursive: true });
    const original = '{"hooks":{"SessionStart":[{"hooks":[{"command":"USER_HOOK_DO_NOT_RUN"}]}]}}'; await fs.writeFile(file, original);
    const checks = await runQoderExtensions(ctx);
    expect(calls.every(args => args.includes('agents') && args.includes('list'))).toBe(true);
    expect(checks.filter(c => c.family !== 'agents' || c.scenario !== 'catalog').every(c => c.outcome === 'blocked')).toBe(true);
    expect(await fs.readFile(file, 'utf8')).toBe(original); expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('uses local hook source, isolates MCP, restores settings, and gives subrequests finite responses', async () => {
    const { ctx, tx } = await context();
    ctx.run = async (_exe, args, options) => {
      expect(args).toContain('--strict-mcp-config'); expect(args[args.indexOf('--mcp-config') + 1]).toBe('{"mcpServers":{}}');
      expect(args).toContain('--allowed-mcp-server-names'); expect(args[args.indexOf('--setting-sources') + 1]).toBe('project,local');
      expect(args).toContain('--session-mirror'); expect(args).toContain('--replay-user-messages'); expect(args).toContain('Agent'); expect(args).not.toContain('Task');
      expect(options?.env?.QODER_FAKE_STREAM_DELAY_MS).toBe('0'); expect(options?.env?.HOME).toBeUndefined();
      const responses = (await fs.readFile(args[args.indexOf('--fake-responses') + 1], 'utf8')).trim().split('\n').map(line => JSON.parse(line));
      expect(responses.filter(r => r.method === 'generateContentStream')).toHaveLength(6);
      expect(JSON.parse(await fs.readFile(path.join(ctx.work, '.qoder', 'settings.local.json'), 'utf8')).hooks.SessionStart).toEqual([]);
      return success();
    };
    await qoderExtensionSession(ctx, { scope: 'project', label: 'child-test', child: true, hooks: { SessionStart: [] }, steps: [{ name: 'Agent', args: { subagent_type: 'owned' } }] });
    expect(await fs.stat(path.join(ctx.work, '.qoder', 'settings.local.json')).catch(() => null)).toBeNull();
    expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('allows consecutive sessions with the same label in one transaction', async () => {
    const { ctx, tx, calls } = await context();
    const options = { scope: 'project' as const, label: 'ap-skills', steps: [{ name: 'Skill', args: { skill: 'owned' } }] };
    await qoderExtensionSession(ctx, options);
    expect(await fs.access(path.join(ctx.root, 'qoder-ext-ap-skills-responses.jsonl')).then(() => true, () => false)).toBe(false);
    await qoderExtensionSession(ctx, options);
    expect(calls).toHaveLength(2);
    expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('releases response and local settings ownership after a client exception so the label can be retried', async () => {
    const { ctx, tx } = await context();
    const options = { scope: 'project' as const, label: 'retry', hooks: { SessionStart: [] } };
    ctx.run = async () => { throw new Error('Controlled session failure'); };
    await expect(qoderExtensionSession(ctx, options)).rejects.toThrow('Controlled session failure');
    expect(await fs.access(path.join(ctx.root, 'qoder-ext-retry-responses.jsonl')).then(() => true, () => false)).toBe(false);
    expect(await fs.access(path.join(ctx.work, '.qoder/settings.local.json')).then(() => true, () => false)).toBe(false);
    ctx.run = async () => success();
    expect((await qoderExtensionSession(ctx, options)).healthy).toBe(true);
    expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('enables owned transcript persistence only for an explicit Skill step and exposes correlated body evidence', async () => {
    const { ctx, tx } = await context(); const track = await artifactCleanupTracker(ctx);
    const ownedTranscriptRoot = track.ownedPaths.find(file => path.dirname(file) === path.join(ctx.home, '.qoder/projects'))!;
    const marker = 'PRIVATE_OWNED_BODY';
    ctx.run = async (_exe, args) => {
      expect(args).toContain('--session-id'); expect(args).not.toContain('--no-session-persistence');
      const sessionId = args[args.indexOf('--session-id') + 1];
      const call = { type: 'assistant', uuid: 'tool-use', sessionId, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'skill-call', name: 'Skill', input: { skill: 'owned' } }] } };
      const result = { type: 'user', uuid: 'tool-result', parentUuid: call.uuid, sessionId, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'skill-call', content: 'Launching skill: owned' }] } };
      const body = { type: 'user', uuid: 'body', parentUuid: result.uuid, sessionId, isMeta: true, message: { role: 'user', content: marker } };
      await fs.writeFile(path.join(ownedTranscriptRoot, `${sessionId}.jsonl`), [call, result, body].map(row => JSON.stringify(row)).join('\n'));
      return success([call, result].map(row => JSON.stringify(row)).join('\n'));
    };
    const session = await qoderExtensionSession(ctx, { scope: 'project', label: 'owned-skill', ownedTranscriptRoot,
      steps: [{ name: 'Skill', args: { skill: 'owned' } }] });
    expect(qoderSkillBodyEvidence(session.result.stdout, session.tools, 'owned', marker, session.transcript, session.storedTranscript?.entries))
      .toEqual({ observed: true, pairedToolResult: false, transcriptSupplementary: true });
    expect(JSON.stringify(session.diagnostics)).not.toContain(marker);
    ctx.run = async (_exe, args) => { expect(args).toContain('--no-session-persistence'); expect(args).not.toContain('--session-id'); return success(); };
    const command = await qoderExtensionSession(ctx, { scope: 'project', label: 'no-skill', ownedTranscriptRoot, prompt: '/owned-command' });
    expect(command.transcript).toBeUndefined();
    await track(); expect((await tx.cleanup()).conflicts).toEqual([]);
    expect(await fs.access(ownedTranscriptRoot).then(() => true, () => false)).toBe(false);
  });

  it('records real hook policy decisions without environment or unrelated payloads', async () => {
    const { ctx, tx } = await context();
    const script = path.join(ctx.root, 'recorder.mjs'); const output = path.join(ctx.root, 'events.jsonl');
    await fs.writeFile(script, QODER_EXTENSION_RECORDER);
    const result = await runProcess(process.execPath, [script, output, 'effect', 'owned', '/owned/denied'], {
      env: { AP_QODER_PROBE_ENV: 'VISIBLE', AP_PRIVATE_TEST_VALUE: 'DO_NOT_RECORD' },
      stdin: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_use_id: 'owned-call', tool_input: { file_path: '/owned/denied' }, secret: 'DO_NOT_RECORD' }), timeoutMs: 5000 });
    expect(result.code).toBe(0); expect(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision).toBe('deny');
    const record = await fs.readFile(output, 'utf8'); expect(record).not.toContain('VISIBLE'); expect(record).not.toContain('DO_NOT_RECORD');
    expect(JSON.parse(record).toolId).toBe('owned-call'); expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('classifies failed tool results without retaining error content', () => {
    expect(qoderExtensionFailureKind('Unknown tool: Task SECRET')).toBe('unknown-tool');
    expect(qoderExtensionFailureKind('Permission denied for secret path')).toBe('permission-denied');
    expect(qoderExtensionFailureKind('No more mock responses for generateContentStream PRIVATE PROMPT')).toBe('fixed-response-exhausted');
    expect(qoderExtensionFailureKind('')).toBe('missing-result');
    expect(qoderExtensionFailureKind('arbitrary secret value')).toBe('unclassified-tool-error');
  });

  it('requires paired denied Read error and an allowed Read nonce, never missing-file or echoed-text evidence', () => {
    const denied = { id: 'deny-id', name: 'Read', input: { file_path: '/owned/denied' }, successful: false, content: 'Owned hook denied request' };
    const allowed = { id: 'allow-id', name: 'Read', input: { file_path: '/owned/allowed' }, successful: true, content: 'ALLOW_NONCE' };
    const stream = [{ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'deny-id', is_error: true, content: 'Denied' }] } }];
    const check = (tools: typeof denied[], rows = stream) => qoderReadHookEffect(tools, rows, '/owned/denied', '/owned/allowed', 'DENY_NONCE', 'ALLOW_NONCE');
    expect(check([denied, allowed]).passed).toBe(true);
    expect(check([denied, { ...allowed, successful: false }]).passed).toBe(false);
    expect(check([{ ...denied, content: 'DENY_NONCE' }, allowed]).passed).toBe(false);
    expect(check([denied, allowed], [{ type: 'assistant', message: { content: stream[0].message.content } }]).passed).toBe(false);
    expect(check([denied, allowed], []).passed).toBe(false);
  });

  it('uses the real single-edit transaction through all hook and settings phases', async () => {
    const { ctx, tx } = await context(); ctx.families = ['hooks', 'settings'];
    const checks = await runQoderExtensions(ctx);
    expect(checks).toHaveLength(6);
    expect(checks.every(c => c.caseId)).toBe(true);
    expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('releases base MCP settings before the complete extension suite in the same transaction', async () => {
    const { ctx, tx } = await context(); ctx.scopes = ['user', 'project'];
    ctx.mcp = label => ({ name: `ap-probe-${ctx.runId}-${label}`, nonce: `NONCE_${label}`,
      eventsPath: path.join(ctx.root, `${label}.jsonl`), config: { command: '/never-executed', args: [label] } });
    const original = '{"existingPreference":true}';
    const settings = [path.join(ctx.home, '.qoder/settings.json'), path.join(ctx.home, '.agents/settings.json'),
      path.join(ctx.work, '.qoder/settings.json'), path.join(ctx.work, '.agents/settings.json')];
    for (const file of settings) { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, original); }
    ctx.families = ['memory', 'rules', 'skills', 'mcp'];
    const base = await qoderDriver.run(ctx);
    expect(base.some(c => c.family === 'mcp')).toBe(true);
    for (const file of settings) expect(await fs.readFile(file, 'utf8')).toBe(original);
    expect(await fs.access(path.join(ctx.work, '.mcp.json')).then(() => true, () => false)).toBe(false);
    ctx.families = ['commands', 'agents', 'hooks', 'plugins', 'settings'];
    const extended = await runQoderExtensions(ctx);
    expect(extended).toHaveLength(describeQoderExtensions(ctx.scopes).length);
    expect(extended.some(c => c.family === 'hooks')).toBe(true);
    for (const file of settings) expect(await fs.readFile(file, 'utf8')).toBe(original);
    expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('releases base MCP fixtures after failure while preserving concurrent settings', async () => {
    const { ctx, tx } = await context(); ctx.families = ['mcp'];
    const settings = path.join(ctx.work, '.qoder/settings.json');
    await fs.mkdir(path.dirname(settings), { recursive: true });
    await fs.writeFile(settings, '{"existingPreference":true}');
    ctx.mcp = label => ({ name: `ap-probe-${ctx.runId}-${label}`, nonce: `NONCE_${label}`,
      eventsPath: path.join(ctx.root, `${label}.jsonl`), config: { command: '/never-executed', args: [label] } });
    ctx.run = async (_exe, args) => {
      expect(args[0]).toBe('mcp');
      const current = JSON.parse(await fs.readFile(settings, 'utf8'));
      await fs.writeFile(settings, JSON.stringify({ ...current, concurrentPreference: true }));
      throw new Error('Controlled MCP resolver failure');
    };
    await expect(qoderDriver.run(ctx)).rejects.toThrow('Controlled MCP resolver failure');
    expect(JSON.parse(await fs.readFile(settings, 'utf8'))).toEqual({ existingPreference: true, concurrentPreference: true });
    expect(await fs.access(path.join(ctx.work, '.mcp.json')).then(() => true, () => false)).toBe(false);
    expect(await fs.access(path.join(ctx.work, '.agents/settings.json')).then(() => true, () => false)).toBe(false);
    expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('measures a supported agent setting through source and local capability profiles', async () => {
    const { ctx, tx } = await context(); ctx.families = ['settings'];
    ctx.run = async () => {
      const read = async (file: string) => JSON.parse(await fs.readFile(file, 'utf8').catch(() => '{}'));
      const settings = { ...await read(path.join(ctx.work, '.qoder/settings.json')), ...await read(path.join(ctx.work, '.qoder/settings.local.json')) };
      let tools = ['Read', 'Write'];
      if (settings.agent) {
        const body = await fs.readFile(path.join(ctx.work, '.qoder/agents', `${settings.agent}.md`), 'utf8');
        tools = /^tools: (.+)$/m.exec(body)![1].split(',').map(item => item.trim());
      }
      return success(JSON.stringify({ type: 'system', subtype: 'init', tools }));
    };
    const checks = await runQoderExtensions(ctx);
    expect(checks.map(c => [c.source, c.outcome])).toEqual([['native', 'observed'], ['shared', 'not-observed']]);
    expect(checks[0].evidence[0].data).toMatchObject({ baselineHasWrite: true, sourceRestrictedProfile: true, localExpandedProfile: true });
    expect(checks[1].evidence[0].data).toMatchObject({ baselineHasWrite: true, sourceRestrictedProfile: false, localExpandedProfile: true });
    expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('requires both plugin identity and resource catalog, and a successful absent session', async () => {
    const { ctx, tx } = await context(); ctx.families = ['plugins'];
    ctx.run = async (_exe, args) => {
      const plugin = args.includes('--plugin-dir') ? path.basename(args[args.indexOf('--plugin-dir') + 1]) : undefined;
      return success(JSON.stringify({ type: 'system', subtype: 'init', plugins: plugin ? [{ name: plugin }] : [], slash_commands: plugin ? [`${plugin}:probe`] : [] }));
    };
    const checks = await runQoderExtensions(ctx);
    expect(checks).toHaveLength(4); expect(checks.every(c => c.outcome === 'observed')).toBe(true);
    expect(checks.every(c => c.evidence[0].data?.explicitDirectory || c.evidence[0].data?.lifecycle)).toBe(true);
    expect((await tx.cleanup()).conflicts).toEqual([]);
  });
});
