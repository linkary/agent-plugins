import { describe, expect, test } from 'bun:test';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import claudeDriver, { claudeObservation, claudeResponseEvents, parseClaudeCatalog, summarizeClaudeRequest } from '../scripts/client-probes/drivers/claude.ts';
import type { ProbeContext, ProcessResult } from '../scripts/client-probes/types.ts';
import { describeNativeCases, bindNativeChecks } from '../scripts/client-probes/native-cases.ts';
import { evaluateCoverage } from '../scripts/client-probes/contracts.ts';

describe('Claude probe evidence', () => {
  test('retains only requested markers and typed catalog events, not arbitrary model text', () => {
    const snapshot = summarizeClaudeRequest({ system: 'private content NATIVE_TOKEN', tools: [{ name: 'Read' }], messages: [{ content: 'skill-native' }] }, ['NATIVE_TOKEN', 'SHARED_TOKEN'], ['skill-native', 'skill-shared']);
    expect(snapshot).toEqual({ markers: ['NATIVE_TOKEN'], skillNames: ['skill-native'], toolNames: ['Read'] });
    expect(JSON.stringify(snapshot)).not.toContain('private content');
    const stdout = [
      JSON.stringify({ type: 'assistant', content: 'skill-shared' }),
      JSON.stringify({ type: 'system', subtype: 'init', slash_commands: ['skill-native', 'unrelated'] }),
      JSON.stringify({ type: 'system', subtype: 'commands_changed', commands: [{ name: 'skill-refreshed' }] }),
      'non-json diagnostic',
    ].join('\n');
    expect(parseClaudeCatalog(stdout, ['skill-native', 'skill-shared', 'skill-refreshed'])).toEqual(['skill-native', 'skill-refreshed']);
  });

  test('negative evidence requires a successful session and positive control', () => {
    expect(claudeObservation(false, true, true)).toBe('not-observed');
    expect(claudeObservation(false, false, true)).toBe('inconclusive');
    expect(claudeObservation(false, true, false)).toBe('blocked');
    expect(claudeObservation(true, false, false)).toBe('observed');
  });

  test('local responder emits valid tool input and distinct stop reason', () => {
    const events = claudeResponseEvents({ name: 'Read', input: { file_path: '/owned/probe.ts' } });
    expect(events.find(([name]) => name === 'content_block_start')?.[1].content_block.type).toBe('tool_use');
    expect(JSON.parse(events.find(([name]) => name === 'content_block_delta')![1].delta.partial_json)).toEqual({ file_path: '/owned/probe.ts' });
    expect(events.find(([name]) => name === 'message_delta')?.[1].delta.stop_reason).toBe('tool_use');
    expect(claudeResponseEvents().find(([name]) => name === 'message_delta')?.[1].delta.stop_reason).toBe('end_turn');
  });
});

async function filesBelow(directory: string): Promise<string[]> {
  let entries;
  try { entries = await readdir(directory, { withFileTypes: true }); } catch { return []; }
  return (await Promise.all(entries.map(async (entry) => entry.isDirectory() ? filesBelow(path.join(directory, entry.name)) : [path.join(directory, entry.name)]))).flat();
}

function processResult(stdout: string, code = 0): ProcessResult {
  return { code, stdout, stderr: '', timedOut: false, truncated: false };
}

/** An in-process fake client exercises the driver without starting Claude or touching the real home. */
async function harness(options: { badConditional?: boolean; unsupported?: boolean; nativeMcp?: 'missing' | 'failed' | 'truncated' | 'thrown'; sharedMcp?: 'failed' | 'wrong-name' } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ap-claude-unit-'));
  const home = path.join(root, 'home');
  const work = path.join(root, 'work');
  await mkdir(path.join(home, '.claude'), { recursive: true });
  await mkdir(work);
  await writeFile(path.join(home, '.claude/settings.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'DO_NOT_EXECUTE_USER_HOOK' }] }] }, enabledPlugins: { 'private-plugin@test': true } }));
  const notes: string[] = [];
  const calls: string[][] = [];
  const generated: string[] = [];
  const probes = new Map<string, ReturnType<ProbeContext['mcp']>>();
  const originals = new Map<string, string | null>();
  const save = async (file: string) => {
    if (originals.has(file)) return;
    try { originals.set(file, await readFile(file, 'utf8')); } catch { originals.set(file, null); }
  };
  const write = async (file: string, data: string) => { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, data); };
  const ctx: ProbeContext = {
    target: 'claude', executable: '/fake/claude', version: '2.1.317', home, work, root, runId: 'unit', families: ['memory', 'rules', 'skills', 'mcp'], scopes: ['user', 'project'],
    marker: (name) => `MARKER_${name.replaceAll('-', '_').toUpperCase()}`,
    skillName: (name) => `ap-probe-unit-${name}`,
    mcp: (name) => {
      const probe = { name: `ap_${name.replaceAll('-', '_')}`, nonce: `NONCE_${name}`, config: { command: '/fake/node', args: ['/owned/mcp', name] }, eventsPath: path.join(root, `${name}-mcp-events.jsonl`) };
      probes.set(probe.name, probe); return probe;
    },
    node: '/fake/node', hookRecorder: '/owned/recorder.mjs', note: (note) => notes.push(note),
    files: {
      write: async (file, contents) => {
        await save(file);
        try { await readFile(file); throw new Error(`Attempted overwrite: ${file}`); } catch (error: any) { if (error.code !== 'ENOENT') throw error; }
        await write(file, contents);
      },
      append: async (file, contents) => { await save(file); let previous = ''; try { previous = await readFile(file, 'utf8'); } catch {} await write(file, previous + contents); },
      restore: async (file) => { const previous = originals.get(file); if (previous == null) await rm(file, { force: true }); else await write(file, previous); originals.delete(file); },
      jsonEntry: async (file, objectPath, key, value) => {
        await save(file); let data: any = {}; try { data = JSON.parse(await readFile(file, 'utf8')); } catch {}
        let cursor = data; for (const part of objectPath) cursor = cursor[part] ||= {};
        expect(cursor[key]).toBeUndefined(); cursor[key] = value; await write(file, JSON.stringify(data));
      },
      trackGenerated: async (file) => { generated.push(file); },
      pruneGeneratedJsonKeys: async (file, objectPath, keys) => {
        const data = JSON.parse(await readFile(file, 'utf8')); let cursor = data;
        for (const part of objectPath) cursor = cursor[part];
        for (const key of keys) delete cursor[key];
        await write(file, JSON.stringify(data));
      },
    },
    run: async (_executable, args, runOptions) => {
      calls.push(args);
      if (args[0] === '--help') return processResult(options.unsupported ? 'old client' : '--settings --strict-mcp-config --no-session-persistence --output-format --permission-mode');
      if (args[0] === 'mcp') {
        const name = args[2];
        if (name.includes('_native')) {
          if (options.nativeMcp === 'missing') return processResult(`No MCP server named "${name}"`, 1);
          if (options.nativeMcp === 'failed') return { ...processResult('resolver failure', 1), timedOut: true };
          if (options.nativeMcp === 'truncated') return { ...processResult(`${name}:\nStatus: Connected`), truncated: true };
          if (options.nativeMcp === 'thrown') throw new Error('PRIVATE_RESOLVER_ERROR');
        } else {
          if (options.sharedMcp === 'failed') return { ...processResult(`No MCP server named "${name}"`, 1), timedOut: true };
          if (options.sharedMcp === 'wrong-name') return processResult('No MCP server named "another-service"', 1);
        }
        return name.includes('_native') ? processResult(`${name}:\nScope: native\nStatus: Connected`) : processResult(`No MCP server named "${name}"`, 1);
      }
      const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
      expect(settings.disableAllHooks).toBe(true);
      expect(settings.enabledPlugins['private-plugin@test']).toBe(false);
      expect(args).toContain('--strict-mcp-config');
      expect(args).toContain('--no-session-persistence');
      expect(runOptions?.env?.ANTHROPIC_BASE_URL).toMatch(/^http:\/\/127\.0\.0\.1:/);
      expect(runOptions?.env).not.toHaveProperty('HOME');
      expect(runOptions?.env).not.toHaveProperty('CODEX_HOME');
      const nativeRoots = [path.join(home, '.claude'), path.join(work, '.claude')];
      const nativeFiles = (await Promise.all(nativeRoots.map(filesBelow))).flat();
      const skillFiles = nativeFiles.filter((file) => file.endsWith('/SKILL.md'));
      const skills = new Map<string, { body: string }>();
      for (const file of skillFiles) {
        const body = await readFile(file, 'utf8');
        const name = /^name: (.+)$/m.exec(body)![1];
        skills.set(name, { body });
      }
      const rules = await Promise.all(nativeFiles.filter((file) => file.includes('/rules/')).map((file) => readFile(file, 'utf8')));
      let memory = '';
      for (const file of [path.join(home, '.claude/CLAUDE.md'), path.join(work, 'CLAUDE.md')]) {
        try { memory += await readFile(file, 'utf8'); } catch {}
      }
      const active = rules.filter((rule) => !rule.startsWith('---'));
      if (options.badConditional) active.push(...rules.filter((rule) => rule.includes('probe-match')));
      const configured = JSON.parse(args[args.indexOf('--mcp-config') + 1]).mcpServers;
      const toolNames = ['Read', 'Skill', ...Object.keys(configured).map((name) => `mcp__${name}__probe`)];
      const messages: any[] = [{ role: 'user', content: 'AP_DISCOVERY_CHECK' }];
      for (let turn = 0; turn < 20; turn++) {
        const response = await fetch(`${settings.env.ANTHROPIC_BASE_URL}/v1/messages`, { method: 'POST', body: JSON.stringify({ stream: false, system: `${memory}\n${active.join('\n')}\nAvailable skills: ${[...skills.keys()].join(',')}`, messages, tools: toolNames.map((name) => ({ name })) }) });
        expect(response.status).toBe(200);
        const message: any = await response.json();
        const action = message.content[0];
        if (action.type === 'text') break;
        messages.push({ role: 'assistant', content: [action] });
        let result = '';
        if (action.name === 'Read') {
          result = await readFile(action.input.file_path, 'utf8');
          if (action.input.file_path.includes('/probe-match/')) active.push(...rules.filter((rule) => rule.includes('probe-match')));
        } else if (action.name === 'Skill') {
          result = skills.get(action.input.skill)?.body || 'Unknown skill';
          const configFile = path.join(home, '.claude.json');
          let config: any = {}; try { config = JSON.parse(await readFile(configFile, 'utf8')); } catch {}
          config.skillUsage ??= {}; config.skillUsage[action.input.skill] = { count: 1 };
          config.skillUsage.unrelated = { count: 7 };
          await write(configFile, JSON.stringify(config));
        } else {
          const name = action.name.slice('mcp__'.length, -'__probe'.length);
          const probe = probes.get(name)!;
          expect(configured[name]).toBeDefined();
          await write(probe.eventsPath, [
            { method: 'tools/call', tool: 'probe' },
            { method: 'RESULT', tool: 'probe', nonce: probe.nonce },
          ].map(event => JSON.stringify(event)).join('\n') + '\n');
          result = probe.nonce;
        }
        messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: action.id, content: result }] });
      }
      return processResult(JSON.stringify({ type: 'system', subtype: 'init', slash_commands: [...skills.keys()] }));
    },
  };
  return { ctx, calls, notes, generated, cleanup: () => rm(root, { recursive: true, force: true }) };
}

describe('Claude driver with a deterministic fake client', () => {
  test('covers scopes, conditional reads, skill bodies, collisions, refresh and MCP calls', async () => {
    const h = await harness();
    try {
      const checks = await claudeDriver.run(h.ctx);
      expect(checks.some((check) => check.failure)).toBe(false);
      for (const scope of ['user', 'project']) {
        expect(checks.find((check) => check.id === `claude.memory.${scope}.native.initial-context`)?.outcome).toBe('observed');
        expect(checks.find((check) => check.id === `claude.memory.${scope}.shared.initial-context`)?.outcome).toBe('not-observed');
        expect(checks.find((check) => check.id === `claude.rules.${scope}.native.matching-read-activates`)?.outcome).toBe('observed');
        expect(checks.find((check) => check.id === `claude.rules.${scope}.native.unmatched-read-control`)?.outcome).toBe('observed');
        expect(checks.find((check) => check.id === `claude.skills.${scope}.native.explicit-body-expansion`)?.outcome).toBe('observed');
        expect(checks.find((check) => check.id === `claude.skills.${scope}.shared.catalog`)?.outcome).toBe('not-observed');
      }
      const mcpExecution = checks.filter((check) => check.family === 'mcp' && check.stage === 'execution');
      expect(mcpExecution.filter(check => check.source === 'native').map(check => check.outcome)).toEqual(['observed', 'observed']);
      expect(mcpExecution.filter(check => check.source === 'shared').map(check => check.outcome)).toEqual(Array(8).fill('not-applicable'));
      const definitions = describeNativeCases('claude', ['mcp'], h.ctx.scopes);
      const coverage = evaluateCoverage(definitions, bindNativeChecks('claude', checks.filter(check => check.family === 'mcp'), definitions));
      expect(coverage.expected).toBe(20); expect(coverage.counts['not-run']).toBe(0); expect(coverage.complete).toBe(true);
      for (const call of h.calls.filter(args => args.includes('--mcp-config'))) {
        const servers = JSON.parse(call[call.indexOf('--mcp-config') + 1]).mcpServers;
        expect(Object.keys(servers).every(name => name.includes('_native'))).toBe(true);
      }
      expect(checks.find((check) => check.stage === 'refresh')?.outcome).toBe('observed');
      expect(h.notes.some((note) => note.includes('not an unchanged default session'))).toBe(true);
      expect(h.generated.some((file) => file.includes('.claude/projects/'))).toBe(true);
      expect(JSON.parse(await readFile(path.join(h.ctx.home, '.claude.json'), 'utf8')).skillUsage).toEqual({ unrelated: { count: 7 } });
    } finally { await h.cleanup(); }
  });

  for (const nativeMcp of ['missing', 'failed', 'truncated', 'thrown'] as const) test(`MCP ${nativeMcp} native control leaves no un-emitted cases and never licenses N/A`, async () => {
    const h = await harness({ nativeMcp }); h.ctx.families = ['mcp'];
    try {
      const checks = await claudeDriver.run(h.ctx);
      const execution = checks.filter(check => check.stage === 'execution');
      expect(execution).toHaveLength(10);
      expect(execution.every(check => check.outcome === (nativeMcp === 'missing' ? 'inconclusive' : 'blocked'))).toBe(true);
      expect(checks.some(check => check.outcome === 'not-applicable')).toBe(false);
      expect(h.calls.some(args => args.includes('--mcp-config'))).toBe(false);
      expect(JSON.stringify(checks)).not.toContain('PRIVATE_RESOLVER_ERROR');
      const definitions = describeNativeCases('claude', ['mcp'], h.ctx.scopes);
      const coverage = evaluateCoverage(definitions, bindNativeChecks('claude', checks, definitions));
      expect(coverage.expected).toBe(20); expect(coverage.counts['not-run']).toBe(0); expect(coverage.complete).toBe(false);
    } finally { await h.cleanup(); }
  });

  for (const sharedMcp of ['failed', 'wrong-name'] as const) test(`MCP ${sharedMcp} candidate resolver cannot claim absent-directory applicability`, async () => {
    const h = await harness({ sharedMcp }); h.ctx.families = ['mcp'];
    try {
      const checks = await claudeDriver.run(h.ctx);
      const shared = checks.filter(check => check.source === 'shared');
      expect(shared).toHaveLength(16); expect(shared.every(check => check.outcome === 'blocked')).toBe(true);
      expect(checks.filter(check => check.source === 'native' && check.stage === 'execution').map(check => check.outcome)).toEqual(['observed', 'observed']);
    } finally { await h.cleanup(); }
  });

  test('detects a conditional rule incorrectly loaded before a matching read', async () => {
    const h = await harness({ badConditional: true });
    h.ctx.families = ['rules'];
    try {
      const checks = await claudeDriver.run(h.ctx);
      expect(checks.filter((check) => check.failure).map((check) => check.id)).toEqual([
        'claude.rules.user.native.unmatched-read-control', 'claude.rules.project.native.unmatched-read-control',
      ]);
    } finally { await h.cleanup(); }
  });

  test('unsupported CLI returns blocked before making any fixtures', async () => {
    const h = await harness({ unsupported: true });
    try {
      const checks = await claudeDriver.run(h.ctx);
      expect(checks.every((check) => check.outcome === 'blocked')).toBe(true);
      expect(h.calls).toEqual([['--help']]);
      expect(await filesBelow(h.ctx.work)).toEqual([]);
    } finally { await h.cleanup(); }
  });
});
