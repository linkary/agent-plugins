import { describe, expect, test } from 'bun:test';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { FixtureTransaction } from '../scripts/client-probes/files.ts';
import { evaluateCoverage, validateCaseDefinitions } from '../scripts/client-probes/contracts.ts';
import { describeClaudeExtensions, runClaudeExtensions, claudeToolReturned } from '../scripts/client-probes/drivers/claude-extensions.ts';
import { parseClaudeLinkedEvents, readClaudeJson, runClaudeSession, summarizeClaudeToolResults, type ClaudeSessionResult } from '../scripts/client-probes/drivers/claude.ts';
import type { Family, ProbeContext, ProcessResult } from '../scripts/client-probes/types.ts';

const ALL: Family[] = ['commands', 'agents', 'hooks', 'plugins', 'settings'];
const result = (stdout: string, code = 0): ProcessResult => ({ code, stdout, stderr: '', timedOut: false, truncated: false });
const readJson = async (file: string): Promise<any> => { try { return JSON.parse(await readFile(file, 'utf8')); } catch { return {}; } };
async function filesBelow(root: string): Promise<string[]> {
  try { return (await Promise.all((await readdir(root, { withFileTypes: true })).map(entry => entry.isDirectory() ? filesBelow(path.join(root, entry.name)) : [path.join(root, entry.name)]))).flat(); }
  catch { return []; }
}

/** A deliberately small client emulator. No installed AI client or real HOME is used. */
async function harness(options: { userHooks?: boolean; loseChildLink?: boolean; corruptArguments?: boolean; ignoreHookDenial?: boolean } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ap-extensionunit-'));
  const home = path.join(root, 'home'), work = path.join(root, 'work');
  await mkdir(path.join(home, '.claude'), { recursive: true }); await mkdir(work);
  const originalSettings = JSON.stringify({ env: { KEEP_USER_ENV: 'untouched' }, enabledPlugins: { 'private@example': true },
    ...(options.userHooks ? { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'DO_NOT_EXECUTE_USER_HOOK' }] }] } } : { hooks: {} }) });
  await writeFile(path.join(home, '.claude/settings.json'), originalSettings);
  await writeFile(path.join(home, '.claude.json'), JSON.stringify({ skillUsage: { unrelated: { count: 8 } }, unrelated: true }));
  const tx = new FixtureTransaction(root, 'extensionunit'); await tx.initialize();
  const calls: string[][] = [];
  const ctx: ProbeContext = {
    target: 'claude', executable: '/fake/claude', version: 'test', root, home, work, runId: 'extensionunit', families: ALL, scopes: ['user', 'project'],
    files: tx, node: process.execPath, hookRecorder: path.resolve('scripts/client-probes/fixtures/hook-recorder.mjs'), note: () => {},
    marker: label => `MARKER_${label.replace(/\W/g, '_').toUpperCase()}`,
    skillName: label => `ap-probe-extensionunit-${label}`, mcp: () => { throw new Error('MCP must not be used by these suites'); },
    run: async (_executable, args, runOptions) => {
      calls.push(args);
      if (args[0] === '--help') return result('--settings --strict-mcp-config --no-session-persistence --setting-sources --permission-mode --agent --forward-subagent-text --disable-slash-commands --plugin-dir');
      expect(runOptions?.env).not.toHaveProperty('HOME'); expect(args).toContain('--no-session-persistence'); expect(args).toContain('--strict-mcp-config');
      const flag = (name: string) => args[args.indexOf(name) + 1];
      const injected = JSON.parse(flag('--settings'));
      expect(injected.enabledPlugins['private@example']).toBe(false);
      const sources = args.includes('--setting-sources') ? flag('--setting-sources').split(',').filter(Boolean) : ['user', 'project', 'local'];
      const nativePaths: Record<string, string> = { user: path.join(home, '.claude/settings.json'), project: path.join(work, '.claude/settings.json'), local: path.join(work, '.claude/settings.local.json') };
      const loaded = await Promise.all(sources.map(source => readJson(nativePaths[source])));
      const mergedEnv = Object.assign({}, ...loaded.map(settings => settings.env ?? {}), injected.env ?? {});
      const hooks = [...loaded, injected].flatMap(settings => settings.hooks?.PreToolUse ?? []);
      if (!injected.disableAllHooks) expect([...loaded, injected].flatMap(settings => settings.hooks?.SessionStart ?? []).length).toBe(0);
      const commands = new Map<string, string>(), agents = new Map<string, string>();
      if (!args.includes('--disable-slash-commands')) {
        for (const base of [path.join(home, '.claude'), path.join(work, '.claude')]) {
          for (const file of await filesBelow(path.join(base, 'commands'))) if (file.endsWith('.md')) commands.set(path.basename(file, '.md'), await readFile(file, 'utf8'));
          for (const file of await filesBelow(path.join(base, 'skills'))) if (file.endsWith('SKILL.md')) commands.set(path.basename(path.dirname(file)), await readFile(file, 'utf8'));
        }
      }
      for (const base of [path.join(home, '.claude'), path.join(work, '.claude')]) for (const file of await filesBelow(path.join(base, 'agents'))) if (file.endsWith('.md')) agents.set(path.basename(file, '.md'), await readFile(file, 'utf8'));
      for (let i = 0; i < args.length; i++) if (args[i] === '--plugin-dir') {
        const directory = args[++i], manifest = await readJson(path.join(directory, '.claude-plugin/plugin.json'));
        expect(manifest.name).toStartWith('ap-probe-extensionunit-');
        const usageFile = path.join(home, '.claude.json'), usage = await readJson(usageFile);
        usage.pluginUsage ??= {}; usage.pluginUsage[`${manifest.name}@inline`] = { usageCount: 1 };
        await writeFile(usageFile, JSON.stringify(usage));
        if (!args.includes('--disable-slash-commands')) {
          for (const file of await filesBelow(path.join(directory, 'commands'))) if (file.endsWith('.md')) commands.set(`${manifest.name}:${path.basename(file, '.md')}`, await readFile(file, 'utf8'));
          for (const file of await filesBelow(path.join(directory, 'skills'))) if (file.endsWith('SKILL.md')) commands.set(`${manifest.name}:${path.basename(path.dirname(file))}`, await readFile(file, 'utf8'));
        }
      }
      const stream: any[] = [{ type: 'system', subtype: 'init', slash_commands: [...commands.keys()] }];
      const usage = async (name: string) => { const file = path.join(home, '.claude.json'), value = await readJson(file); value.skillUsage ??= {}; value.skillUsage[name] = { count: 1 }; await writeFile(file, JSON.stringify(value)); };
      async function conversation(selectedAgent?: string, parentId?: string): Promise<string> {
        const system = selectedAgent ? agents.get(selectedAgent) ?? '' : `Available agents: ${[...agents.keys()].join(',')}\nAvailable skills: ${[...commands.keys()].join(',')}`;
        const tools = selectedAgent ? ['Read'] : ['Read', 'Skill', 'Agent', 'Bash'];
        let prompt = args[1];
        const slash = /^\/(\S+)(?:\s+(.+))?$/.exec(prompt);
        if (slash && commands.has(slash[1])) { prompt = commands.get(slash[1])!.replaceAll('$ARGUMENTS', options.corruptArguments ? 'DROPPED' : slash[2] ?? ''); await usage(slash[1]); }
        const messages: any[] = [{ role: 'user', content: prompt }];
        for (let turn = 0; turn < 25; turn++) {
          const response = await fetch(`${runOptions!.env!.ANTHROPIC_BASE_URL}/v1/messages`, { method: 'POST', body: JSON.stringify({ stream: false, system, tools: tools.map(name => ({ name })), messages }) });
          expect(response.status).toBe(200);
          const reply: any = await response.json(), action = reply.content[0];
          if (action.type === 'text') return action.text;
          if (parentId && !options.loseChildLink) stream.push({ type: 'assistant', parent_tool_use_id: parentId, message: { content: [action] } });
          messages.push({ role: 'assistant', content: [action] });
          let content = '', error = false;
          if (action.name === 'Read') {
            let deny = false;
            if (!injected.disableAllHooks) for (const matcher of hooks) if (matcher.matcher === 'Read') for (const hook of matcher.hooks) {
              expect(hook.command).not.toContain('DO_NOT_EXECUTE');
              const run = spawnSync('/bin/sh', ['-c', hook.command], { input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_use_id: action.id }), encoding: 'utf8', timeout: 5000 });
              expect(run.status).toBe(0);
              if (run.stdout.trim()) deny ||= JSON.parse(run.stdout).hookSpecificOutput?.permissionDecision === 'deny';
            }
            if (deny && !options.ignoreHookDenial) { error = true; content = 'Owned hook denied the Read'; }
            else content = await readFile(action.input.file_path, 'utf8');
          } else if (action.name === 'Skill') {
            content = commands.get(action.input.skill)?.replaceAll('$ARGUMENTS', options.corruptArguments ? 'DROPPED' : action.input.args ?? '') ?? 'Unknown skill';
            error = !commands.has(action.input.skill); if (!error) await usage(action.input.skill);
          } else if (action.name === 'Agent') {
            if (agents.has(action.input.subagent_type)) content = await conversation(action.input.subagent_type, action.id);
            else { error = true; content = 'Unknown agent'; }
          } else if (action.name === 'Bash') {
            expect(action.input.command).toContain('process.env[key]');
            const run = spawnSync('/bin/sh', ['-c', action.input.command], { encoding: 'utf8', env: { ...process.env, ...mergedEnv }, timeout: 5000 });
            content = run.stdout; error = run.status !== 0;
          } else throw new Error(`Unexpected tool ${action.name}`);
          const toolResult = { type: 'tool_result', tool_use_id: action.id, content, ...(error ? { is_error: true } : {}) };
          if (parentId && !options.loseChildLink) stream.push({ type: 'user', parent_tool_use_id: parentId, message: { content: [toolResult] } });
          messages.push({ role: 'user', content: [toolResult] });
        }
        throw new Error('Fake client exceeded deterministic action budget');
      }
      const selected = args.includes('--agent') ? flag('--agent') : undefined;
      if (selected && !agents.has(selected)) return result('', 1);
      await conversation(selected);
      return result(stream.map(event => JSON.stringify(event)).join('\n'));
    },
  };
  return { ctx, calls, originalSettings, cleanup: async () => { const cleanup = await tx.cleanup(); await rm(root, { recursive: true, force: true }); return cleanup; } };
}

describe('Claude extension evidence contracts', () => {
  test('isolates recorder files for consecutive same-label sessions in one real transaction', async () => {
    const h = await harness(); const paths: string[] = [];
    h.ctx.run = async (_executable, args) => {
      const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
      const command = settings.hooks.InstructionsLoaded[0].hooks[0].command;
      const file = command.match(/'([^']*)'/g).at(-1).slice(1, -1); paths.push(file);
      await writeFile(file, JSON.stringify({ hook_event_name: 'InstructionsLoaded', ownedSession: paths.length }) + '\n');
      return result('');
    };
    try {
      const options = { label: 'ap-skills-catalog', markers: [], skills: [], actions: () => [] };
      const first = await runClaudeSession(h.ctx, options);
      const second = await runClaudeSession(h.ctx, options);
      expect(new Set(paths).size).toBe(2);
      expect(first.hookEvents.map(event => event.ownedSession)).toEqual([1]);
      expect(second.hookEvents.map(event => event.ownedSession)).toEqual([2]);
    } finally {
      const cleanup = await h.cleanup(); expect(cleanup.conflicts).toEqual([]);
      for (const file of paths) expect(cleanup.removed).toContain(file);
    }
  });

  test('can retry a same-label Claude session after a client exception without reusing its recorder', async () => {
    const h = await harness(); let attempts = 0;
    h.ctx.run = async () => { if (++attempts === 1) throw new Error('Controlled Claude failure'); return result(''); };
    try {
      const options = { label: 'retry', markers: [], skills: [], actions: () => [] };
      await expect(runClaudeSession(h.ctx, options)).rejects.toThrow('Controlled Claude failure');
      expect((await runClaudeSession(h.ctx, options)).code).toBe(0);
      expect(attempts).toBe(2);
    } finally { expect((await h.cleanup()).conflicts).toEqual([]); }
  });

  test('unparseable or unreadable native settings are never treated as hook-free', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'ap-claude-json-unit-'));
    try {
      const file = path.join(root, 'settings.json');
      await writeFile(file, '{"hooks": /* valid comment */ {},}');
      expect(await readClaudeJson(file)).toEqual({ hooks: {} });
      await writeFile(file, '{"hooks":');
      await expect(readClaudeJson(file)).rejects.toThrow('Cannot safely inspect Claude configuration');
      expect(await readClaudeJson(path.join(root, 'missing.json'))).toEqual({});
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  test('declares a unique complete denominator for each requested scope', () => {
    for (const scopes of [['user'], ['project'], ['user', 'project']] as const) {
      const definitions = describeClaudeExtensions([...scopes]);
      expect(() => validateCaseDefinitions(definitions)).not.toThrow();
      expect(new Set(definitions.map(c => c.family))).toEqual(new Set(ALL));
      expect(definitions.every(c => c.implementation === 'implemented' && c.expectedEvidence.length > 0)).toBe(true);
    }
  });

  test('an echoed marker or an unowned tool result is not execution evidence', () => {
    const results = summarizeClaudeToolResults({ system: 'SECRET', messages: [
      { content: [{ type: 'text', text: 'SECRET' }, { type: 'tool_result', tool_use_id: 'unowned', content: 'SECRET' }, { type: 'tool_result', tool_use_id: 'ap_probe_tool_1', content: 'SECRET', is_error: true }] },
    ] }, ['SECRET']);
    expect(results).toEqual([{ id: 'ap_probe_tool_1', error: true, markers: ['SECRET'] }]);
    const session = { issued: [{ id: 'ap_probe_tool_1', route: 'main', name: 'Read' }], requests: [{ route: 'main', results }] } as ClaudeSessionResult;
    expect(claudeToolReturned(session, 'SECRET')).toBe(false);
    expect(parseClaudeLinkedEvents(JSON.stringify({ type: 'assistant', parent_tool_use_id: 'unowned', message: { content: [{ type: 'tool_use', id: 'ap_probe_tool_2' }] } }), ['ap_probe_tool_2'])).toEqual([]);
  });
});

describe('Claude extension driver with a local fake client', () => {
  test('covers all declared cases and restores settings and generated usage without touching a real client', async () => {
    const h = await harness();
    try {
      const checks = await runClaudeExtensions(h.ctx);
      const coverage = evaluateCoverage(describeClaudeExtensions(h.ctx.scopes), checks);
      expect(checks.filter(check => check.failure)).toEqual([]);
      expect(coverage.undeclaredChecks).toEqual([]);
      expect(coverage.complete).toBe(true);
      expect(coverage.executed).toBe(coverage.expected);
      expect(checks.filter(check => check.source === 'shared').every(check => check.outcome === 'not-observed')).toBe(true);
      expect(await readFile(path.join(h.ctx.home, '.claude/settings.json'), 'utf8')).toBe(h.originalSettings);
      expect((await readJson(path.join(h.ctx.home, '.claude.json'))).skillUsage).toEqual({ unrelated: { count: 8 } });
      expect((await readJson(path.join(h.ctx.home, '.claude.json'))).pluginUsage).toEqual({});
      expect(h.calls.some(args => args.includes('--forward-subagent-text'))).toBe(true);
      expect(h.calls.every(args => !args.includes('install'))).toBe(true);
    } finally { expect((await h.cleanup()).conflicts).toEqual([]); }
  }, 30_000);

  test('native user hooks remain blocked without being replaced by explicit runtime success', async () => {
    const h = await harness({ userHooks: true }); h.ctx.families = ['hooks', 'settings'];
    try {
      const checks = await runClaudeExtensions(h.ctx);
      expect(checks.filter(check => check.family === 'hooks' && check.scope === 'user' && check.source !== 'combined').every(check => check.outcome === 'blocked')).toBe(true);
      expect(checks.find(check => check.scenario === 'explicit-settings-runtime')?.outcome).toBe('observed');
      expect(checks.some(check => check.failure)).toBe(false);
      expect(await readFile(path.join(h.ctx.home, '.claude/settings.json'), 'utf8')).toBe(h.originalSettings);
    } finally { expect((await h.cleanup()).conflicts).toEqual([]); }
  }, 30_000);

  test('a child request and returned nonce do not pass when the parent tool association is missing', async () => {
    const h = await harness({ loseChildLink: true }); h.ctx.families = ['agents']; h.ctx.scopes = ['project'];
    try {
      const checks = await runClaudeExtensions(h.ctx);
      expect(checks.filter(check => check.failure).map(check => check.scenario)).toEqual(['subagent-dispatch']);
      expect(checks.find(check => check.scenario === 'subagent-dispatch')?.evidence.some(e => e.data?.childRequestObserved === true && e.data?.nonceReturned === true && e.data?.parentChildToolLink === false)).toBe(true);
    } finally { await h.cleanup(); }
  }, 30_000);

  test('command arguments and hook denial have independent negative controls', async () => {
    const h = await harness({ corruptArguments: true, ignoreHookDenial: true }); h.ctx.families = ['commands', 'hooks']; h.ctx.scopes = ['project'];
    try {
      const checks = await runClaudeExtensions(h.ctx);
      expect(checks.filter(check => check.failure).map(check => check.scenario).sort()).toEqual(['deny-effect', 'slash-argument-expansion']);
      expect(checks.find(check => check.family === 'commands' && check.source === 'native' && check.scenario === 'body-and-arguments')?.outcome).toBe('not-observed');
    } finally { await h.cleanup(); }
  }, 30_000);
});
