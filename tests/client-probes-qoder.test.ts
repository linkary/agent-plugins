import { afterEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  catalogContains, initializationInput, initializationSucceeded, instructionEvent, parseHookEvents,
  qoderDesktopCapabilities, qoderDriver, qoderMcpConfigMatches, qoderOwnedArtifactCandidates, qoderRunLogOwned, qoderWorkspaceKey, startupSettingsRisk,
} from '../scripts/client-probes/drivers/qoder.js';
import type { ProbeContext, ProcessOptions, ProcessResult } from '../scripts/client-probes/types.js';
import { QODER_FAKE_FINGERPRINTS, qoderFakeCapability, qoderFakeResponses, qoderToolObservations,
  validateQoderFakeResponses } from '../scripts/client-probes/drivers/qoder-fake.js';
import { sameQoderFile } from '../scripts/client-probes/drivers/qoder-launch.js';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }); });

const success = (stdout = ''): ProcessResult => ({ code: 0, stdout, stderr: '', timedOut: false, truncated: false });

async function context(options: { userHooks?: boolean; silentHooks?: boolean; badCatalog?: boolean; fake?: boolean; prematureRule?: boolean; badMcp?: boolean; missingNativeMcp?: boolean } = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ap-qoder-unit-')));
  roots.push(root);
  const home = path.join(root, 'home');
  const work = path.join(root, 'project');
  await Promise.all([fs.mkdir(home), fs.mkdir(work)]);
  const writes = new Map<string, string>();
  const mcp = new Map<string, { file: string; config: unknown }>();
  const calls: { args: string[]; options?: ProcessOptions }[] = [];
  const tracked: string[] = [];
  const notes: string[] = [];
  const executable = options.fake ? path.join(root, 'qoder-fixture-binary') : '/fake/qodercli';
  if (options.fake) await fs.writeFile(executable, QODER_FAKE_FINGERPRINTS.join('\n'));
  const write = async (file: string, contents: string) => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, contents, { flag: 'wx' });
    writes.set(file, contents);
  };
  if (options.userHooks) await write(path.join(home, '.qoder', 'settings.json'), '{"hooks":{"SessionStart":[{"hooks":[{"command":"do-not-run"}]}]}}');
  const ctx: ProbeContext = {
    target: 'qodercli', executable, version: options.fake ? '1.1.81' : 'test', home, work, root, runId: 'test',
    families: ['memory', 'rules', 'skills', 'mcp'], scopes: ['user', 'project'],
    node: '/fake/node', hookRecorder: path.join(root, 'hook.mjs'), note(detail) { notes.push(detail); },
    marker: label => `NONCE_${label}`, skillName: label => `ap-test-${label}`,
    mcp: label => ({ name: `m_${label}`, nonce: `nonce_${label}`, eventsPath: path.join(root, `${label}.jsonl`),
      config: { command: '/fake/node', args: ['probe.mjs', label] } }),
    files: {
      write,
      async append(file, contents) {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.appendFile(file, contents);
        writes.set(file, (writes.get(file) ?? '') + contents);
      },
      async restore(file) {
        const entry = [...mcp].find(([, value]) => value.file === file);
        if (entry) { mcp.delete(entry[0]); return; }
        await fs.rm(file); writes.delete(file);
      }, async trackGenerated(file) { tracked.push(file); },
      async jsonEntry(file, _objectPath, key, value) { mcp.set(key, { file, config: value }); },
      async pruneGeneratedJsonKeys() { throw new Error('not requested'); },
    },
    async run(_executable, args, runOptions) {
      calls.push({ args, options: runOptions });
      if (args.includes('skills') && args.includes('list')) {
        if (options.badCatalog) return { ...success(), code: 1, stderr: 'unrelated client error' };
        return success([...writes.keys()].filter(file => file.includes(`${path.sep}.qoder${path.sep}skills${path.sep}`))
          .map(file => `  ${path.basename(path.dirname(file))}`).join('\n'));
      }
      if (args[0] === 'mcp') {
        if (options.badMcp) return success('{}');
        if (options.missingNativeMcp) return { ...success(), code: 1, stderr: 'Server not found' };
        const entry = mcp.get(args[2]);
        if (!entry || entry.file.includes(`${path.sep}.agents${path.sep}`)) return { ...success(), code: 1, stderr: 'Server not found' };
        return success(JSON.stringify({ [args[2]]: entry.config }));
      }
      if (args.includes('--fake-responses')) {
        expect(runOptions?.env?.QODER_FAKE_STREAM_DELAY_MS).toBe('0');
        expect(args).toContain('--strict-mcp-config');
        const config = JSON.parse(args[args.indexOf('--mcp-config') + 1]);
        const responseFile = args[args.indexOf('--fake-responses') + 1];
        const fixtureRows = (await fs.readFile(responseFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
        const steps = fixtureRows.filter(row => row.method === 'generateContentStream')
          .map(row => row.response[0].candidates[0].content.parts[0].functionCall).filter(Boolean);
        const rows: unknown[] = [];
        for (const [index, step] of steps.entries()) {
          const id = `tool-${index}`;
          rows.push({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: step.name, input: step.args }] } });
          let content = ''; let error = false;
          if (step.name === 'Read') content = await fs.readFile(step.args.file_path, 'utf8');
          else if (step.name === 'Skill') {
            const file = [...writes.keys()].find(file => path.basename(path.dirname(file)) === step.args.skill
              && file.includes(`${path.sep}.qoder${path.sep}`));
            if (file) content = writes.get(file)!; else { error = true; content = 'Skill not found'; }
          } else {
            expect(step.name.startsWith('mcp__')).toBe(true);
            const name = step.name.slice(5, -7);
            expect(config.mcpServers[name]).toBeDefined();
            const label = config.mcpServers[name].args.at(-1);
            content = `nonce_${label}`;
            await fs.writeFile(path.join(root, `${label}.jsonl`), [
              { server: name, method: 'tools/call', tool: 'probe' },
              { server: name, method: 'RESULT', tool: 'probe', nonce: content },
            ].map(row => JSON.stringify(row)).join('\n'));
          }
          rows.push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: error }] } });
        }
        rows.push({ type: 'assistant', message: { content: [{ type: 'text', text: 'AP_QODER_FAKE_DONE' }] } });
        const projectOnly = args[args.indexOf('--setting-sources') + 1] === 'project,local';
        const matched = steps.some(step => step.name === 'Read' && step.args.file_path.includes('/ap-probe-match/'));
        const hookRows = [...writes.keys()].filter(file => !file.includes(`${path.sep}.agents${path.sep}`)
          && (file.endsWith('/AGENTS.md') || file.includes(`${path.sep}.qoder${path.sep}rules${path.sep}`))
          && (matched || options.prematureRule || !file.includes('-conditional.'))
          && (!projectOnly || file.startsWith(work + path.sep))).map(file => ({ hook_event_name: 'InstructionsLoaded', file_path: file,
            load_reason: file.includes('-conditional.') ? 'nested_traversal' : 'session_start',
            ...(file.includes('-conditional.') ? { trigger_file_path: path.join(work, 'ap-probe-match', 'input.txt') } : {}) }));
        const hookFile = responseFile.replace('-responses.jsonl', '-hooks.jsonl');
        await fs.writeFile(hookFile, hookRows.map(row => JSON.stringify(row)).join('\n'));
        return success(rows.map(row => JSON.stringify(row)).join('\n'));
      }
      expect(args).toContain('--strict-mcp-config');
      expect(args[args.indexOf('--mcp-config') + 1]).toBe('{"mcpServers":{}}');
      expect(args).toContain('--no-session-persistence');
      const request = JSON.parse(runOptions?.stdin ?? 'null');
      expect(request.type).toBe('control_request');
      expect(request.request.subtype).toBe('initialize');
      expect(runOptions?.stdin?.split('\n').filter(Boolean)).toHaveLength(1);
      const projectOnly = args[args.indexOf('--setting-sources') + 1] === 'project,local';
      const scope = projectOnly ? 'project' : 'user';
      const events = options.silentHooks ? [] : [
        { hook_event_name: 'SessionStart' },
        ...[...writes.keys()].filter(file => !file.includes(`${path.sep}.agents${path.sep}`)
          && (file.endsWith('/AGENTS.md') || file.includes(`${path.sep}.qoder${path.sep}rules${path.sep}`))
          && !file.includes('-conditional.') && (!projectOnly || file.startsWith(work + path.sep)))
          .map(file => ({ hook_event_name: 'InstructionsLoaded', file_path: file,
            memory_type: file.startsWith(home) ? 'User' : 'Project', load_reason: 'session_start' })),
      ];
      await fs.writeFile(path.join(root, `qoder-${scope}-instructions.jsonl`), events.map(event => JSON.stringify(event)).join('\n'));
      return success(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: request.request_id } }));
    },
  };
  return { ctx, calls, writes, tracked, notes };
}

describe('Qoder probe evidence', () => {
  it('recognizes exact catalog names without substring false positives', () => {
    expect(catalogContains('\u001b[32m  ap-skill (user)\u001b[0m', 'ap-skill')).toBe(true);
    expect(catalogContains('ap-skill-extra\nap-skill2', 'ap-skill')).toBe(false);
    expect(catalogContains('  ap.skill+test ', 'ap.skill+test')).toBe(true);
  });

  it('requires the InstructionsLoaded event and exact file identity', () => {
    const events = parseHookEvents('invalid\n[]\nnull\n' + JSON.stringify({ hook_event_name: 'InstructionsLoaded', file_path: '/tmp/rule.md', load_reason: 'session_start' }));
    expect(events).toHaveLength(1);
    expect(instructionEvent(events, '/tmp/rule.md')?.load_reason).toBe('session_start');
    expect(instructionEvent(events, '/tmp/other.md')).toBeUndefined();
    expect(instructionEvent([{ hook_event_name: 'PostToolUse', file_path: '/tmp/rule.md' }], '/tmp/rule.md')).toBeUndefined();
  });

  it('initializes without a user prompt and matches response request IDs', () => {
    expect(JSON.parse(initializationInput('test'))).toEqual({ type: 'control_request', request_id: 'test', request: { subtype: 'initialize' } });
    const stdout = JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'test' } });
    expect(initializationSucceeded(stdout, 'test')).toBe(true);
    expect(initializationSucceeded(stdout, 'different')).toBe(false);
  });

  it('matches filesystem aliases by identity without folding arbitrary path case', async () => {
    const { ctx } = await context();
    const original = path.join(ctx.work, 'Original.md');
    const alias = path.join(ctx.work, 'alias.md');
    const other = path.join(ctx.work, 'other.md');
    await fs.writeFile(original, 'one');
    await fs.symlink(original, alias);
    await fs.writeFile(other, 'one');
    expect(sameQoderFile(original, alias)).toBe(true);
    expect(sameQoderFile(original, other)).toBe(false);
    expect(sameQoderFile('/missing/Upper', '/missing/upper')).toBe(false);
  });

  it('rejects ambient execution-bearing settings without exposing their contents', () => {
    expect(startupSettingsRisk('{ // okay\n "hooks": {}, "enabledPlugins": {"x": false}, }')).toBeUndefined();
    expect(startupSettingsRisk('{"hooks":{"SessionStart":[{"command":"secret"}]}}')).not.toContain('secret');
    expect(startupSettingsRisk('{"enabledPlugins":{"x":true}}')).toContain('plugin');
    expect(startupSettingsRisk('{bad')).toContain('parsed');
  });

  it('uses native controls before reporting shared absence and keeps use separate', async () => {
    const { ctx, calls } = await context();
    const checks = await qoderDriver.run(ctx);
    for (const family of ['memory', 'rules', 'skills', 'mcp']) for (const scope of ['user', 'project']) {
      const cases = checks.filter(check => check.family === family && check.scope === scope && check.scenario !== 'path-conditioned rule');
      expect(cases.some(check => check.source === 'native' && check.outcome === 'observed')).toBe(true);
      expect(cases.some(check => check.source === 'shared' && check.outcome === 'not-observed')).toBe(true);
    }
    expect(checks.filter(check => check.stage === 'execution' || check.stage === 'activation').every(check => check.outcome === 'blocked')).toBe(true);
    expect(checks.some(check => check.failure)).toBe(false);
    expect(calls.filter(call => call.args.includes('--print'))).toHaveLength(2);
    expect(calls.every(call => !call.options?.env?.HOME && !call.options?.env?.CODEX_HOME)).toBe(true);
  });

  it('still tests project instructions when pre-existing user hooks block user startup', async () => {
    const { ctx, calls } = await context({ userHooks: true });
    const checks = await qoderDriver.run(ctx);
    expect(checks.filter(check => check.scope === 'user' && check.stage === 'context').every(check => check.outcome === 'blocked')).toBe(true);
    expect(checks.some(check => check.scope === 'project' && check.family === 'rules' && check.outcome === 'observed')).toBe(true);
    const launches = calls.filter(call => call.args.includes('--print'));
    expect(launches).toHaveLength(1);
    expect(launches[0].args[launches[0].args.indexOf('--setting-sources') + 1]).toBe('project,local');
  });

  it('explicitly blocks both skill activation and body evidence when user startup is blocked', async () => {
    const { ctx, calls } = await context({ userHooks: true, fake: true });
    const checks = await qoderDriver.run(ctx);
    for (const source of ['native', 'shared']) for (const stage of ['activation', 'context']) {
      const selected = checks.filter(c => c.scope === 'user' && c.family === 'skills' && c.source === source && c.stage === stage);
      expect(selected).toHaveLength(1);
      expect(selected[0].outcome).toBe('blocked');
      expect(selected[0].reason).toContain('existing hooks');
    }
    const launches = calls.filter(call => call.args.includes('--fake-responses'));
    expect(launches.length).toBeGreaterThan(0);
    expect(launches.every(call => call.args[call.args.indexOf('--setting-sources') + 1] === 'project,local')).toBe(true);
  });

  it('explicitly blocks body evidence when the installed fake-response adapter is unavailable', async () => {
    const { ctx, calls } = await context();
    const checks = await qoderDriver.run(ctx);
    const bodies = checks.filter(c => c.family === 'skills' && c.stage === 'context');
    expect(bodies).toHaveLength(4);
    expect(bodies.every(c => c.outcome === 'blocked')).toBe(true);
    expect(calls.some(call => call.args.includes('--fake-responses'))).toBe(false);
  });

  it('does not turn missing hook events or failed catalog output into negative evidence', async () => {
    const { ctx } = await context({ silentHooks: true, badCatalog: true });
    const checks = await qoderDriver.run(ctx);
    expect(checks.filter(check => check.stage === 'context' && check.scenario !== 'path-conditioned rule')
      .every(check => check.outcome === 'blocked')).toBe(true);
    expect(checks.filter(check => check.family === 'skills' && check.stage === 'discovery').every(check => check.outcome === 'blocked')).toBe(true);
  });

  it('does not report desktop results from a CLI driver', () => {
    expect(qoderDesktopCapabilities.qoder.automated).toBe(false);
    expect(qoderDesktopCapabilities.qoderwork.automated).toBe(false);
    expect(qoderDesktopCapabilities.qoder.boundary).toContain('CLI');
  });

  it('restricts generated-artifact cleanup to exact workspace keys containing the run ID', () => {
    expect(qoderWorkspaceKey('/private/tmp/ap-probe-abc/work')).toBe('-private-tmp-ap-probe-abc-work');
    const candidates = qoderOwnedArtifactCandidates('/home/test', '/private/tmp/ap-probe-abc/work', 'probe-abc');
    expect(candidates).toEqual(['tmp', 'logs', 'projects'].map(dir => `/home/test/.qoder/${dir}/-private-tmp-ap-probe-abc-work`));
    expect(qoderOwnedArtifactCandidates('/home/test', '/private/tmp/other', 'probe-abc')).toEqual([]);
    expect(qoderOwnedArtifactCandidates('/home/test', '/private/' + 'a'.repeat(210) + '/probe-abc', 'probe-abc')).toEqual([]);
    expect(qoderOwnedArtifactCandidates('/home/test', 'relative/probe-abc', 'probe-abc')).toEqual([]);
  });

  it('tracks new workspace artifacts but preserves existing directories and shared logs', async () => {
    const { ctx, tracked, notes } = await context();
    ctx.runId = path.basename(ctx.root);
    ctx.families = ['skills'];
    const [generated, existing] = qoderOwnedArtifactCandidates(ctx.home, ctx.work, ctx.runId);
    await fs.mkdir(existing, { recursive: true });
    const run = ctx.run;
    ctx.run = async (...args) => {
      expect(tracked).toContain(generated);
      await fs.mkdir(generated, { recursive: true });
      await fs.mkdir(path.join(ctx.home, '.qoder', 'logs', 'runs', 'unowned-run'), { recursive: true });
      await fs.writeFile(path.join(ctx.home, '.qoder', 'logs', 'qodercli.log'), 'shared append');
      return run(...args);
    };
    await qoderDriver.run(ctx);
    expect(tracked).toContain(generated);
    expect(tracked).not.toContain(existing);
    expect(tracked.some(file => file.includes('unowned-run') || file.endsWith('qodercli.log'))).toBe(false);
    expect(notes.some(note => note.includes('shared log grew'))).toBe(true);
    expect(notes.some(note => note.includes('diagnostic run-log'))).toBe(true);
  });

  it('uses Qoder glob-trigger frontmatter rather than manual-rule syntax', async () => {
    const { ctx, writes } = await context();
    ctx.families = ['rules'];
    await qoderDriver.run(ctx);
    const conditional = [...writes].filter(([file]) => file.includes('-conditional.md'));
    expect(conditional).toHaveLength(4);
    for (const [, contents] of conditional) {
      expect(contents).toContain('trigger: glob\nglob: "ap-probe-match/**"');
      expect(contents).not.toContain('alwaysApply: false');
    }
  });

  it('cleans only new run logs with exact manifest workspace provenance', async () => {
    const { ctx } = await context();
    ctx.runId = path.basename(ctx.root);
    ctx.families = ['skills'];
    const logRoot = path.join(ctx.home, '.qoder', 'logs', 'runs');
    const owned = path.join(logRoot, 'owned');
    const existing = path.join(logRoot, 'existing');
    const foreign = path.join(logRoot, 'foreign');
    const manifest = (name: string, cwd = ctx.work) => ({ run_id: name, cwd, project_id: qoderWorkspaceKey(cwd), pid: 42, process_role: 'main' });
    await fs.mkdir(existing, { recursive: true });
    await fs.writeFile(path.join(existing, 'manifest.json'), JSON.stringify(manifest('existing')));
    const run = ctx.run;
    ctx.run = async (...args) => {
      for (const [dir, data] of [[owned, manifest('owned')], [foreign, manifest('foreign', '/different')]] as const) {
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(data));
      }
      return run(...args);
    };
    await qoderDriver.run(ctx);
    expect(await fs.stat(owned).catch(() => null)).toBeNull();
    expect((await fs.stat(existing)).isDirectory()).toBe(true);
    expect((await fs.stat(foreign)).isDirectory()).toBe(true);
    expect(qoderRunLogOwned(manifest('owned'), 'other', ctx.work, ctx.runId)).toBe(false);
    expect(qoderRunLogOwned({ ...manifest('owned'), project_id: 'different' }, 'owned', ctx.work, ctx.runId)).toBe(false);
  });

  it('requires the inspected version and pre-network fake-response fingerprints', () => {
    const binary = Buffer.from(QODER_FAKE_FINGERPRINTS.join('\n'));
    expect(qoderFakeCapability('1.1.81', binary)).toBeUndefined();
    expect(qoderFakeCapability('1.1.82', binary)).toContain('1.1.81');
    expect(qoderFakeCapability('1.1.81', Buffer.from('--fake-responses <path>'))).toContain('does not match');
  });

  it('reads the actual mcp get server-name envelope and rejects the wrong name', () => {
    const config = { command: '/probe', args: ['local'] };
    expect(qoderMcpConfigMatches(JSON.stringify({ fixture: config }), 'fixture', config)).toBe(true);
    expect(qoderMcpConfigMatches(JSON.stringify({ other: config }), 'fixture', config)).toBe(false);
    expect(qoderMcpConfigMatches(JSON.stringify(config), 'fixture', config)).toBe(false);
  });

  it('never generates empty or malformed fake arrays that could fall through to real inference', () => {
    const text = qoderFakeResponses([{ name: 'Read', args: { file_path: '/owned/input.txt' } }]);
    expect(() => validateQoderFakeResponses(text)).not.toThrow();
    expect(() => validateQoderFakeResponses('{"method":"generateContentStream","response":[]}')).toThrow();
    expect(() => validateQoderFakeResponses('{"method":"generateContentStream","response":"text"}')).toThrow();
    expect(() => validateQoderFakeResponses('{"method":"generateContentStream","response":[{}]}')).toThrow();
    expect(text).toContain('utilityGenerateContent');
  });

  it('requires paired successful tool results rather than assistant claims', () => {
    const stdout = [
      { type: 'assistant', message: { content: [{ type: 'text', text: 'I loaded skill body MARKER' }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'unknown', content: 'MARKER' }] } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'known', name: 'Skill', input: { skill: 'probe' } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'known', content: 'not found', is_error: true }] } },
    ].map(row => JSON.stringify(row)).join('\n');
    expect(qoderToolObservations(stdout)).toEqual([{ id: 'known', name: 'Skill', input: { skill: 'probe' }, successful: false, content: 'not found' }]);
  });

  it('observes conditional rules, skill-body expansion, and MCP calls through deterministic fixtures', async () => {
    const { ctx, calls } = await context({ fake: true });
    const checks = await qoderDriver.run(ctx);
    for (const scope of ['user', 'project']) {
      expect(checks.some(check => check.scope === scope && check.source === 'native' && check.family === 'rules'
        && check.stage === 'activation' && check.outcome === 'observed')).toBe(true);
      expect(checks.some(check => check.scope === scope && check.source === 'native' && check.family === 'skills'
        && check.stage === 'context' && check.outcome === 'observed')).toBe(true);
      expect(checks.some(check => check.scope === scope && check.source === 'native' && check.family === 'mcp'
        && check.stage === 'execution' && check.outcome === 'observed')).toBe(true);
    }
    expect(checks.filter(check => check.family === 'mcp' && check.source === 'shared' && check.stage === 'execution')
      .every(check => check.outcome === 'not-applicable')).toBe(true);
    expect(checks.filter(check => check.outcome === 'not-applicable').every(check => !!check.reason)).toBe(true);
    expect(checks.filter(check => check.family === 'mcp' && check.outcome === 'not-applicable')
      .every(check => check.evidence[0].data?.discoveryOutcome === 'not-observed' && check.evidence[0].data?.nativePositiveControl === true)).toBe(true);
    expect(calls.filter(call => call.args.includes('--fake-responses'))).toHaveLength(4);
  });

  it('never treats unresolved or uncontrolled MCP absence as not-applicable execution', async () => {
    for (const options of [{ badMcp: true }, { missingNativeMcp: true }]) {
      const { ctx } = await context({ fake: true, ...options }); ctx.families = ['mcp'];
      const checks = await qoderDriver.run(ctx);
      const execution = checks.filter(c => c.family === 'mcp' && c.stage === 'execution');
      expect(execution.length).toBeGreaterThan(0);
      expect(execution.every(c => c.outcome === 'inconclusive')).toBe(true);
      expect(execution.every(c => c.evidence[0].data?.nativePositiveControl === false)).toBe(true);
    }
  });

  it('does not claim conditional activation when the rule also loads on nonmatching reads', async () => {
    const { ctx } = await context({ fake: true, prematureRule: true });
    const checks = await qoderDriver.run(ctx);
    expect(checks.filter(check => check.family === 'rules' && check.source === 'native' && check.stage === 'activation')
      .every(check => check.outcome === 'inconclusive')).toBe(true);
  });
});
