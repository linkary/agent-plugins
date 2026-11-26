import { afterEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { AgyOwnedExtensions, AGY_EXTENSION_RECORDER, AGY_READ_GUARD, agyExtensionCatalog, agyOnlyMcpPermissions, agyOnlyReadPermissions, agyPluginRecord, describeAgyExtensions, observeAgyArtifact, runAgyExtensions } from '../scripts/client-probes/drivers/agy-extensions.js';
import { FixtureTransaction } from '../scripts/client-probes/files.js';
import { runProcess } from '../scripts/client-probes/process.js';
import type { McpProbe, ProbeContext, ProcessResult } from '../scripts/client-probes/types.js';
import type { ProductArtifact } from '../scripts/client-probes/product.js';

const temporary: string[] = [];
afterEach(async () => { for (const root of temporary.splice(0)) await fs.rm(root, { recursive: true, force: true }); });
const ok = (stdout = ''): ProcessResult => ({ stdout, stderr: '', code: 0, truncated: false, timedOut: false });
const varint = (value: number) => { const bytes = []; do { const byte = value & 127; value = Math.floor(value / 128); bytes.push(byte | (value ? 128 : 0)); } while (value); return Buffer.from(bytes); };
const field = (number: number, value: string | Buffer) => { const bytes = Buffer.from(value); return Buffer.concat([varint(number * 8 + 2), varint(bytes.length), bytes]); };
async function put(file: string, text: string | Buffer) { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, text); }
async function optional(file: string) { return fs.readFile(file, 'utf8').catch(() => ''); }
async function context(options: { modelDecision?: 'select' | 'no-read' | 'preloaded-body' } = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ap-agy-extension-unit-'))); temporary.push(root);
  const home = path.join(root, 'home'), work = path.join(root, 'work'); await fs.mkdir(home); await fs.mkdir(work);
  const tx = new FixtureTransaction(path.join(root, 'journal'), path.basename(root));
  const calls: string[][] = [], probes = new Map<string, McpProbe>();
  const ctx: ProbeContext = { target: 'agy', executable: '/inert-agy-stub', root, home, work, runId: path.basename(root), version: '1.5.2',
    scopes: ['project'], families: ['rules', 'skills', 'mcp', 'commands', 'agents', 'hooks', 'plugins', 'settings', 'workflows'], files: tx,
    node: process.execPath, hookRecorder: '', note() {}, marker: label => `NONCE_${label}`, skillName: label => `ap-unit-${label}`,
    mcp(label) { let probe = probes.get(label); if (!probe) { probe = { name: `ap-${label}`, nonce: `SERVER_NONCE_${label}`,
      config: { command: process.execPath, args: ['own-server'] }, eventsPath: path.join(root, `mcp-${label}.jsonl`) }; probes.set(label, probe); } return probe; },
    async run(_exe, args) {
      calls.push(args);
      const native = [path.join(home, '.gemini/config'), path.join(work, '.agents')];
      for (const base of native) {
        const config = JSON.parse(await optional(path.join(base, 'mcp_config.json')) || '{}');
        for (const probe of probes.values()) if (config.mcpServers?.[probe.name]) {
          await put(probe.eventsPath, await optional(probe.eventsPath) + JSON.stringify({ server: probe.name, method: 'initialize' }) + '\n' + JSON.stringify({ server: probe.name, method: 'tools/list' }) + '\n');
        }
      }
      if (args[0] === 'plugin') {
        const entries = [];
        for (const base of native) for (const name of await fs.readdir(path.join(base, 'plugins')).catch(() => [])) {
          const dir = path.join(base, 'plugins', name); const raw = await optional(path.join(dir, 'plugin.json')); if (!raw) continue;
          const json = JSON.parse(raw); entries.push({ name: json.name, enabled: !json.disabled, path: dir, skills: ['probe'] });
        }
        return ok(JSON.stringify(entries));
      }
      if (args[0] === 'agents') return ok((await Promise.all(native.map(base => fs.readdir(path.join(base, 'agents')).catch(() => [])))).flat().map(n => n.replace(/\.md$/, '')).join('\n'));
      const prompt = args[args.indexOf('-p') + 1]; const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
      let input = '', toolInput = ''; const name = prompt.match(/^\/([^ ]+)/)?.[1];
      let requestedRead = prompt.match(/read exactly (.*?) once/)?.[1];
      for (const base of native) {
        for (const skill of await fs.readdir(path.join(base, 'skills')).catch(() => [])) {
          const content = await optional(path.join(base, 'skills', skill, 'SKILL.md'));
          input += content.match(/^description: (.*)$/m)?.[1] ?? '';
        }
        if (name && !settings.disableSlashCommands) input += await optional(path.join(base, 'skills', name, 'SKILL.md'));
        if (args.includes('--agent')) input += await optional(path.join(base, 'agents', args[args.indexOf('--agent') + 1] + '.md'));
        for (const name of await fs.readdir(path.join(base, 'rules')).catch(() => [])) {
          const rule = await optional(path.join(base, 'rules', name));
          if (rule.includes('trigger: always_on') || rule.includes('trigger: glob') && (requestedRead?.endsWith('.agy-probe-hit') || rule.includes('src/**/*.ts') && /\/src\/.*\.ts$/.test(requestedRead ?? ''))) input += rule;
          if (rule.includes('trigger: model_decision')) {
            input += rule.match(/^description: (.*)$/m)?.[1] ?? '';
            const task = rule.match(/Apply only to task ([A-Za-z0-9_]+)\./)?.[1];
            if (task && prompt.includes(task) && options.modelDecision !== 'no-read') requestedRead = path.join(base, 'rules', name);
            if (options.modelDecision === 'preloaded-body') input += rule;
          }
        }
        const config = JSON.parse(await optional(path.join(base, 'mcp_config.json')) || '{}');
        for (const probe of probes.values()) if (prompt.includes(`server ${probe.name} once`) && config.mcpServers?.[probe.name]) {
          expect(settings).toEqual(agyOnlyMcpPermissions(probe));
          await put(probe.eventsPath, await optional(probe.eventsPath) + JSON.stringify({ server: probe.name, method: 'tools/call', tool: 'probe' }) + '\n'
            + JSON.stringify({ server: probe.name, method: 'RESULT', nonce: probe.nonce }) + '\n'); toolInput += probe.nonce;
        }
        const hooks = JSON.parse(await optional(path.join(base, 'hooks.json')) || '{}');
        for (const hook of Object.values(hooks) as any[]) for (const handler of hook.PreInvocation ?? []) {
          // The generated command is shell-quoted; exercising it here runs only the owned recorder.
          const result = await runProcess('/bin/sh', ['-c', handler.command], { stdin: JSON.stringify({ workspacePaths: [work], conversationId: randomUUID(), lastUserInput: 'PRIVATE_SENTINEL' }), timeoutMs: 5_000 });
          expect(result.code).toBe(0);
        }
        if (requestedRead) {
          expect(settings).toEqual(agyOnlyReadPermissions(requestedRead));
          for (const hook of Object.values(hooks) as any[]) for (const match of hook.PreToolUse ?? []) for (const handler of match.hooks ?? []) {
            const result = await runProcess('/bin/sh', ['-c', handler.command], { stdin: JSON.stringify({ workspacePaths: [work], conversationId: randomUUID(),
              toolCall: { name: 'read_file', args: { Path: requestedRead } }, lastUserInput: 'PRIVATE_SENTINEL' }), timeoutMs: 5_000 });
            if (JSON.parse(result.stdout).decision === 'allow') toolInput += await optional(requestedRead);
          }
        }
      }
      const id = randomUUID(); const file = path.join(home, '.gemini/antigravity-cli/conversations', `${id}.db`); await fs.mkdir(path.dirname(file), { recursive: true });
      const db = new Database(file); db.run('CREATE TABLE gen_metadata(idx INTEGER, data BLOB)');
      db.query('INSERT INTO gen_metadata VALUES (?, ?)').run(1, field(1, Buffer.concat([field(1, input || 'INERT_INPUT'),
        field(2, Buffer.concat([varint(16), varint(4), field(3, toolInput)]))]))); db.close();
      return ok(JSON.stringify({ event: 'init', conversation_id: id, init: { cwd: work } }) + '\n' + JSON.stringify({ event: 'result', result: { status: 'SUCCESS' } }));
    } };
  return { ctx, tx, calls };
}

describe('agy extension evidence and safety', () => {
  it('declares the complete native/shared matrix and an evidenced retired workflow boundary', () => {
    const defs = describeAgyExtensions(['user', 'project']);
    expect(defs).toHaveLength(48); expect(new Set(defs.map(d => d.id)).size).toBe(48);
    expect(defs.every(d => d.implementation === 'implemented' && d.expectedEvidence.length)).toBe(true);
    expect(defs.filter(d => d.family === 'workflows').every(d => d.applicability === 'unsupported-with-evidence' && d.applicabilityEvidence?.includes('2026-10-19'))).toBe(true);
  });

  it('permits only an exact probe server/tool while denying writes, commands, and external reads', () => {
    const settings = agyOnlyMcpPermissions({ name: 'own-server', nonce: '', config: { command: '', args: [] }, eventsPath: '' });
    expect(settings.toolPermission).toBe('request-review'); expect(settings.permissions.allow).toEqual(['mcp(own-server/probe)']);
    expect(settings.permissions.deny).toContain('command(*)'); expect(settings.permissions.deny).toContain('read_file(*)');
    expect(() => agyOnlyMcpPermissions({ name: 'x)/mcp(*)', nonce: '', config: { command: '', args: [] }, eventsPath: '' })).toThrow();
  });

  it('matches plugin name, exact path and structured JSON, never prose or a similarly named plugin', () => {
    expect(agyPluginRecord('[{"name":"a","path":"/own","enabled":true}]', 'a', '/own')?.enabled).toBe(true);
    expect(agyPluginRecord('[{"name":"a","path":"/other"}]', 'a', '/own')).toBeUndefined();
    expect(agyPluginRecord('assistant: a /own enabled', 'a', '/own')).toBeUndefined();
  });

  it('checks exact owned hook bytes and plugin descendants instead of disabling the preflight', async () => {
    const { ctx, tx } = await context(); const owned = new AgyOwnedExtensions();
    const hook = path.join(ctx.work, '.agents/hooks.json'); await put(hook, '{"owned":{"PreInvocation":[{"command":"inert"}]}}');
    await owned.seal(hook); expect(await owned.inspect(ctx)).toEqual([]);
    await fs.appendFile(hook, ' '); expect((await owned.inspect(ctx)).some(i => i.kind === 'hooks')).toBe(true);
    await fs.rm(hook);
    const parent = path.join(ctx.work, '.agents/plugins'); const manifest = path.join(parent, 'own/plugin.json'); await put(manifest, '{}');
    await owned.directory(parent, [manifest]); expect(await owned.inspect(ctx)).toEqual([]);
    await put(path.join(parent, 'other/private.txt'), 'PRIVATE_SENTINEL'); expect((await owned.inspect(ctx)).some(i => i.kind === 'plugins')).toBe(true);
    expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('records only own workspace identity and no user input from lifecycle payloads', async () => {
    const { ctx, tx } = await context(); const script = path.join(ctx.root, 'record.mjs'), output = path.join(ctx.root, 'events.jsonl');
    await put(script, AGY_EXTENSION_RECORDER);
    const result = await runProcess(process.execPath, [script, output, ctx.work, 'NONCE', 'PreInvocation'], {
      stdin: JSON.stringify({ conversationId: randomUUID(), workspacePaths: [ctx.work], lastUserInput: 'PRIVATE_SENTINEL', token: 'SECRET' }), timeoutMs: 5_000 });
    expect(result.code).toBe(0); expect(result.stdout).toBe('{}'); const event = await optional(output);
    expect(event).toContain('NONCE'); expect(event).not.toMatch(/PRIVATE|SECRET|lastUserInput/);
    const before = event;
    await runProcess(process.execPath, [script, output, ctx.work, 'NONCE', 'PreInvocation'], { stdin: JSON.stringify({ conversationId: randomUUID(), workspacePaths: ['/someone/else'] }), timeoutMs: 5_000 });
    expect(await optional(output)).toBe(before); expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('blocks real unowned startup hooks without altering their settings or invoking a client', async () => {
    const { ctx, tx, calls } = await context(); const hook = path.join(ctx.home, '.gemini/config/hooks.json');
    await put(hook, '{"actual":{"PreInvocation":[{"command":"DO_NOT_RUN"}]}}'); const before = await optional(hook);
    const checks = await runAgyExtensions(ctx); expect(calls).toHaveLength(0); expect(checks.filter(c => c.family !== 'workflows').every(c => c.outcome === 'blocked')).toBe(true);
    expect(checks.filter(c => c.family === 'workflows').every(c => c.outcome === 'not-applicable')).toBe(true);
    expect(await optional(hook)).toBe(before); expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('fails closed for malformed, missing-workspace, wrong-workspace, wrong-tool and wrong-file guard inputs', async () => {
    const { ctx, tx } = await context(); const script = path.join(ctx.root, 'guard.mjs'), output = path.join(ctx.root, 'guard.jsonl');
    const allowed = path.join(ctx.work, 'own.txt'); await put(script, AGY_READ_GUARD);
    const invokeRaw = (stdin: string) => runProcess(process.execPath, [script, output, ctx.work, 'OWNED', allowed], { stdin, timeoutMs: 5_000 });
    const invoke = (workspace: string, tool: string, target: string) => invokeRaw(
      JSON.stringify({ workspacePaths: [workspace], conversationId: randomUUID(), toolCall: { name: tool, args: { Path: target } } }));
    expect(JSON.parse((await invoke(ctx.work, 'read_file', allowed)).stdout).decision).toBe('allow');
    expect(JSON.parse((await invoke(ctx.work, 'read_file', '/private/other')).stdout).decision).toBe('deny');
    expect(JSON.parse((await invoke(ctx.work, 'run_command', allowed)).stdout).decision).toBe('deny');
    expect(JSON.parse((await invokeRaw(JSON.stringify({ workspacePaths: [ctx.work], conversationId: randomUUID(),
      toolCall: { name: 'read_file', args: { path: allowed, privateKey: 'PRIVATE_SENTINEL' } } }))).stdout).decision).toBe('deny');
    expect(JSON.parse((await invoke(ctx.work, 'PRIVATE_TOOL_NAME', allowed)).stdout).decision).toBe('deny');
    expect(JSON.parse((await invokeRaw(JSON.stringify({ workspacePaths: [ctx.work], conversationId: randomUUID(),
      toolCall: { name: 'view_file', args: { AbsolutePath: allowed } } }))).stdout).decision).toBe('deny');
    for (const args of [{ Path: [allowed] }, { Path: null }, { path: allowed }, { AbsolutePath: allowed }, [], null]) {
      expect(JSON.parse((await invokeRaw(JSON.stringify({ workspacePaths: [ctx.work], conversationId: randomUUID(),
        toolCall: { name: 'read_file', args } }))).stdout).decision).toBe('deny');
    }
    const before = await optional(output);
    expect(JSON.parse((await invoke('/other/workspace', 'read_file', allowed)).stdout).decision).toBe('deny');
    for (const input of ['{malformed PRIVATE_SENTINEL', 'null', '[]', '{}', JSON.stringify({
      conversationId: randomUUID(), toolCall: { name: 'read_file', args: { Path: allowed } }, secret: 'PRIVATE_SENTINEL' }), JSON.stringify({
      workspacePaths: ctx.work, toolCall: { name: 'read_file', args: { Path: allowed } } })]) {
      const result = await invokeRaw(input); expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout).decision).toBe('deny'); expect(result.stderr).toBe('');
    }
    expect(await optional(output)).toBe(before); expect(before).not.toContain('/private/other');
    expect(before).not.toContain('PRIVATE_SENTINEL');
    expect(before).not.toContain('PRIVATE_TOOL_NAME'); expect(before).not.toContain('privateKey');
    const schemaRows = before.trim().split('\n').map(line => JSON.parse(line));
    expect(schemaRows.every(row => Object.values(row.schema).every(value => typeof value === 'boolean'))).toBe(true);
    expect(schemaRows.slice(0, 6).map(row => row.toolKind)).toEqual(['read_file', 'read_file', 'run_command', 'read_file', 'other', 'view_file']);
    expect(schemaRows[3].schema.pathField).toBe(true); expect(schemaRows[3].decision).toBe('deny');
    expect(schemaRows[0].schema.upperPathField).toBe(true); expect(schemaRows[0].schema.exactPath).toBe(true);
    expect(() => agyOnlyReadPermissions('/own/*')).toThrow(); expect((await tx.cleanup()).conflicts).toEqual([]);
  }, 15_000);

  it('produces declared native positive and shared negative observations with exact cleanup', async () => {
    const { ctx, tx } = await context(); const checks = await runAgyExtensions(ctx);
    const defs = describeAgyExtensions(ctx.scopes); expect(checks).toHaveLength(defs.length);
    expect(checks.every(c => defs.some(d => d.id === c.caseId))).toBe(true);
    for (const family of ['skills', 'mcp', 'agents', 'hooks', 'plugins', 'settings']) expect(checks.some(c => c.family === family && c.source === 'shared' && c.outcome === 'observed')).toBe(true);
    expect(checks.filter(c => c.family === 'workflows').every(c => c.outcome === 'not-applicable')).toBe(true);
    expect(checks.find(c => c.family === 'commands' && c.source === 'shared')?.outcome).toBe('inconclusive');
    expect(checks.find(c => c.family === 'commands' && c.source === 'shared')?.evidence[0].data?.sameFamilyPositiveControl).toBe(false);
    expect(checks.find(c => c.family === 'skills' && c.source === 'legacy')?.outcome).toBe('not-observed');
    expect(checks.find(c => c.family === 'mcp' && c.source === 'legacy')?.outcome).toBe('not-observed');
    expect(checks.find(c => c.family === 'rules' && c.scenario === 'glob-hit')?.outcome).toBe('observed');
    expect(checks.find(c => c.family === 'rules' && c.scenario === 'glob-miss')?.outcome).toBe('not-observed');
    expect(await fs.readdir(path.join(ctx.home, '.gemini/antigravity-cli/conversations'))).toEqual([]);
    expect(JSON.stringify(checks)).not.toContain('PRIVATE_SENTINEL'); expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('does not promote assistant marker echoes to model-input or successful tool execution evidence', async () => {
    const { ctx, tx } = await context(); ctx.families = ['skills', 'mcp'];
    ctx.run = async (_exe, args) => ok(JSON.stringify({ event: 'assistant', text: args.join(' ') + ' NONCE_agy_ext_skill_project-shared SERVER_NONCE_agyext-project-shared' }));
    const checks = await runAgyExtensions(ctx); expect(checks.some(c => c.outcome === 'observed')).toBe(false);
    expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('observes model-decision activation only after a task-only prompt autonomously reads the indexed rule', async () => {
    const { ctx, tx, calls } = await context(); ctx.families = ['rules'];
    const checks = await runAgyExtensions(ctx);
    const row = checks.find(check => check.caseId === 'agy.ext.rules.model-decision.project.shared')!;
    expect(row.outcome).toBe('observed');
    expect(row.evidence[0].data).toMatchObject({ promptOmitsPrivateEvidence: true, baselineDescription: true, baselineBody: false,
      actualAutonomousRuleRead: true, matchedReadHook: true, fileNonceInToolInput: true, ruleBodyAfterSelection: true });
    const task = ctx.marker('agy_ext_model_decision_task');
    const prompt = calls.map(args => args[args.indexOf('-p') + 1]).find(value => value?.includes(task))!;
    expect(prompt).toContain(task); expect(prompt).not.toMatch(/read_file|read exactly|\.md/);
    const fixture = row.evidence[0].data!.fixturePath as string;
    for (const secret of [fixture, path.basename(fixture), ctx.marker('agy_ext_model_decision_description'),
      ctx.marker('agy_ext_model_decision_body'), ctx.marker('agy_ext_model_decision_read')]) expect(prompt).not.toContain(secret);
    expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('keeps model-decision absence inconclusive when no autonomous read occurs, including assistant echoes', async () => {
    const { ctx, tx } = await context({ modelDecision: 'no-read' }); ctx.families = ['rules'];
    const run = ctx.run;
    ctx.run = async (...args) => {
      const result = await run(...args);
      return { ...result, stdout: result.stdout + '\n' + JSON.stringify({ event: 'assistant',
        text: ctx.marker('agy_ext_model_decision_body') + ' ' + ctx.marker('agy_ext_model_decision_read') }) };
    };
    const row = (await runAgyExtensions(ctx)).find(check => check.caseId === 'agy.ext.rules.model-decision.project.shared')!;
    expect(row.outcome).toBe('inconclusive');
    expect(row.evidence[0].data).toMatchObject({ baselineDescription: true, baselineBody: false, actualAutonomousRuleRead: false,
      matchedReadHook: false, fileNonceInToolInput: false, ruleBodyAfterSelection: false });
    expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('rejects model-decision activation when its body was already present in the unrelated baseline', async () => {
    const { ctx, tx } = await context({ modelDecision: 'preloaded-body' }); ctx.families = ['rules'];
    const row = (await runAgyExtensions(ctx)).find(check => check.caseId === 'agy.ext.rules.model-decision.project.shared')!;
    expect(row.outcome).toBe('inconclusive');
    expect(row.evidence[0].data).toMatchObject({ baselineDescription: true, baselineBody: true,
      actualAutonomousRuleRead: true, fileNonceInToolInput: true, ruleBodyAfterSelection: true });
    expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('reuses the exact base MCP fixture without attempting a second transaction edit', async () => {
    const { ctx, tx } = await context(); ctx.families = ['mcp']; const probe = ctx.mcp('aps');
    const file = path.join(ctx.work, '.agents/mcp_config.json'); await tx.jsonEntry(file, ['mcpServers'], probe.name, probe.config);
    const before = await optional(file); const checks = await runAgyExtensions(ctx);
    expect(checks.find(c => c.scenario === 'precise-tool-call' && c.source === 'shared')?.outcome).toBe('observed');
    expect(await optional(file)).toBe(before); expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('tracks and removes MCP caches created by a catalog-only command before the next stage', async () => {
    const { ctx, tx } = await context(); const owned = new AgyOwnedExtensions(), probe = ctx.mcp('catalog');
    owned.mcp.set(path.join(ctx.work, '.agents/mcp_config.json'), { [probe.name]: probe.config });
    const cache = path.join(ctx.home, '.gemini/antigravity-cli/mcp', probe.name, 'probe.json');
    ctx.run = async () => { await put(cache, '{"name":"probe"}'); return ok('agents'); };
    expect((await agyExtensionCatalog(ctx, owned, 'first', ['agents'])).code).toBe(0);
    expect(await fs.stat(cache).catch(() => null)).toBeNull();
    expect((await agyExtensionCatalog(ctx, owned, 'second', ['plugin', 'list', '--json'])).code).toBe(0);
    expect(await fs.stat(cache).catch(() => null)).toBeNull(); expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('preserves unknown preexisting cache and never starts a command by ignoring ownership', async () => {
    const { ctx, tx, calls } = await context(); const owned = new AgyOwnedExtensions(), probe = ctx.mcp('catalog');
    owned.mcp.set('/candidate', { [probe.name]: probe.config });
    const cache = path.join(ctx.home, '.gemini/antigravity-cli/mcp', probe.name, 'probe.json'); await put(cache, 'PREEXISTING');
    await expect(agyExtensionCatalog(ctx, owned, 'catalog', ['agents'])).rejects.toThrow('refusing to claim');
    expect(calls).toHaveLength(0); expect(await optional(cache)).toBe('PREEXISTING'); expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('retains completed catalog rows when a later model stage throws and does not leak error text', async () => {
    const { ctx, tx } = await context(); ctx.families = ['agents', 'mcp']; const run = ctx.run;
    ctx.run = async (executable, args, options) => {
      if (args.includes('--agent')) throw new Error('PRIVATE_ERROR_SENTINEL');
      return run(executable, args, options);
    };
    const checks = await runAgyExtensions(ctx);
    expect(checks.find(c => c.family === 'agents' && c.scenario === 'catalog' && c.source === 'shared')?.outcome).toBe('observed');
    expect(checks.find(c => c.family === 'agents' && c.scenario === 'selected-body' && c.source === 'shared')?.outcome).toBe('error');
    expect(checks.filter(c => c.family === 'mcp').every(c => c.outcome === 'blocked')).toBe(true);
    expect(JSON.stringify(checks)).not.toContain('PRIVATE_ERROR_SENTINEL'); expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  for (const family of ['skills', 'rules', 'mcp'] as const) it(`observes unmodified AP ${family} output and distinguishes discovery from consumption`, async () => {
    const { ctx, tx } = await context(); ctx.families = [family];
    const probe = family === 'mcp' ? ctx.mcp('ap-artifact') : undefined;
    const name = probe?.name ?? `ap-artifact-${family}`, marker = 'ARTIFACT_METADATA', bodyMarker = probe?.nonce ?? marker + '_BODY';
    const entry = path.join(ctx.work, '.agents', family === 'mcp' ? 'mcp_config.json' : family === 'skills' ? `skills/${name}/SKILL.md` : `rules/${name}.md`);
    const text = family === 'mcp' ? JSON.stringify({ ap_product_keep: true, mcpServers: { [name]: probe!.config } })
      : family === 'skills' ? `---\nname: ${name}\ndescription: ${marker}\n---\n${bodyMarker}\n`
      : `---\ntrigger: glob\nglobs: "src/**/*.ts"\ndescription: ${marker}\n---\n${bodyMarker}\n`;
    await put(entry, text);
    const artifact: ProductArtifact = { target: 'antigravity', family, project: ctx.work, central: '', name, entry, marker, bodyMarker, files: {}, ...(probe ? { mcp: probe } : {}) };
    const rows = await observeAgyArtifact(ctx, artifact);
    expect(rows.map(r => r.outcome)).toEqual(['observed', 'observed']);
    expect(rows.map(r => r.stage)).toEqual(['discovery', family === 'mcp' ? 'execution' : family === 'rules' ? 'context' : 'activation']);
    expect(rows.every(r => r.caseId === `integration:antigravity:${family}:${r.stage}` && r.origin === 'ap-output')).toBe(true);
    expect(await optional(entry)).toBe(text); expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('does not count a body token containing the metadata token as a description observation', async () => {
    const { ctx, tx } = await context(); const name = 'ap-prefix-decoy', marker = 'PREFIX_META', bodyMarker = marker + '_BODY';
    const entry = path.join(ctx.work, '.agents/skills', name, 'SKILL.md');
    await put(entry, `---\nname: ${name}\ndescription: ${bodyMarker}\n---\n${bodyMarker}\n`);
    const rows = await observeAgyArtifact(ctx, { target: 'antigravity', family: 'skills', project: ctx.work, central: '', name, entry, marker, bodyMarker, files: {} });
    expect(rows[0].evidence[0].data?.metadataInInput).toBe(false);
    expect(rows[0].outcome).toBe('not-observed'); expect(rows[1].outcome).toBe('inconclusive');
    expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('discovers AP project MCP through a strict native session instead of a global-only shell catalog', async () => {
    const { ctx, tx, calls } = await context(); const probe = ctx.mcp('ap-project-handshake');
    const entry = path.join(ctx.work, '.agents/mcp_config.json');
    const text = JSON.stringify({ unrelated: 'preserved', mcpServers: { [probe.name]: probe.config } }); await put(entry, text);
    const nativeRun = ctx.run;
    ctx.run = (file, args, options) => args[0] === 'agents' ? Promise.resolve(ok('global-only-catalog')) : nativeRun(file, args, options);
    const rows = await observeAgyArtifact(ctx, { target: 'antigravity', family: 'mcp', project: ctx.work, central: '',
      name: probe.name, entry, marker: 'META', bodyMarker: 'BODY', files: {}, mcp: probe });
    expect(rows.map(row => row.outcome)).toEqual(['observed', 'observed']);
    expect(rows[0].evidence[0].data).toMatchObject({ nativeHandshake: true, toolPermission: 'strict', loader: 'original-provider workspace session' });
    expect(calls).toHaveLength(2); expect(calls.every(args => args.includes('-p') && !args.includes('--mcp-config'))).toBe(true);
    expect(JSON.parse(calls[0][calls[0].indexOf('--settings') + 1])).toEqual({ toolPermission: 'strict' });
    expect(calls[0][calls[0].indexOf('-p') + 1]).not.toContain(probe.name);
    expect(JSON.parse(calls[1][calls[1].indexOf('--settings') + 1])).toEqual(agyOnlyMcpPermissions(probe));
    expect(await optional(entry)).toBe(text); expect((await tx.cleanup()).conflicts).toEqual([]);
  });

  it('does not use a global-only plugin catalog control to reject project discovery', async () => {
    const { ctx, tx } = await context(); ctx.families = ['plugins']; ctx.scopes = ['user', 'project'];
    ctx.run = async () => {
      const directory = path.join(ctx.home, '.gemini/config/plugins'); const rows = [];
      for (const name of await fs.readdir(directory).catch(() => [])) {
        const plugin = JSON.parse(await optional(path.join(directory, name, 'plugin.json')));
        rows.push({ name: plugin.name, path: path.join(directory, name), enabled: !plugin.disabled, skills: ['probe'] });
      }
      return ok(JSON.stringify(rows));
    };
    const checks = await runAgyExtensions(ctx);
    expect(checks.find(c => c.scope === 'user' && c.source === 'native' && c.scenario === 'catalog')?.outcome).toBe('observed');
    expect(checks.filter(c => c.scope === 'project' && c.scenario === 'catalog').every(c => c.outcome === 'inconclusive')).toBe(true);
    expect((await tx.cleanup()).conflicts).toEqual([]);
  });
});
