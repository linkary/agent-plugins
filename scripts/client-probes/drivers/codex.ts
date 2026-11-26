import fs from 'node:fs/promises';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { RpcProcess } from '../rpc.js';
import type { ClientDriver, ProbeContext, ProbeCheck, Family, Scope, Source, McpProbe } from '../types.js';

type Fixture = { family: Family; scope: Scope; source: Source; path: string; marker: string; name: string; probe?: McpProbe };
export interface CodexMcpResolver { valid: boolean; recognized: boolean; sameScopeNativeControl: boolean }
export function codexMcpResolver(config: any, fixture: Fixture, fixtures: Fixture[]): CodexMcpResolver {
  const entries = config?.config?.mcp_servers;
  const valid = !!config?.config && typeof config.config === 'object' && !Array.isArray(config.config)
    && (entries === undefined || !!entries && typeof entries === 'object' && !Array.isArray(entries));
  return { valid, recognized: valid && Boolean(entries?.[fixture.probe!.name]), sameScopeNativeControl: valid && fixtures.some(candidate =>
    candidate.family === 'mcp' && candidate.scope === fixture.scope && candidate.source === 'native' && entries?.[candidate.probe!.name]) };
}
export function codexMcpUnavailableStages(fixture: Fixture, resolver: CodexMcpResolver): ProbeCheck[] {
  if (resolver.recognized) return [];
  const outcome = !resolver.valid ? 'blocked' : resolver.sameScopeNativeControl ? 'not-applicable' : 'inconclusive';
  const reason = outcome === 'not-applicable'
    ? 'Native config/read did not discover this candidate while the same-scope native MCP control was discovered. Connection and tool call require native discovery; this candidate was not injected through explicit configuration.'
    : !resolver.valid ? 'The native resolver response was invalid, so discovery and downstream MCP applicability are unknown.'
      : 'The candidate was absent, but no same-scope native MCP discovery control succeeded; downstream applicability is inconclusive.';
  return ([['activation', 'connection'], ['execution', 'tool-call']] as const).map(([stage, scenario]) => ({
    ...result(fixture, stage, outcome, 'config', 'Downstream stage classified from this candidate native resolver evidence, without injecting its configuration.',
      { server: fixture.probe!.name, resolverValid: resolver.valid, candidateDiscovered: false, sameScopeNativeControl: resolver.sameScopeNativeControl, explicitConfigurationInjected: false }, scenario), reason,
  }));
}
export function tomlInline(value: any): string {
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) return `[${value.map(tomlInline).join(',')}]`;
  if (value && typeof value === 'object' && !(value instanceof Date)) return `{${Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}=${tomlInline(v)}`).join(',')}}`;
  throw new Error('Cannot safely encode native configuration override');
}
export function codexObservation(present: boolean, control: boolean, valid = true): ProbeCheck['outcome'] {
  return present ? 'observed' : !valid ? 'blocked' : control ? 'not-observed' : 'inconclusive';
}
export function loadedPolicyPaths(stderr: string): string[] {
  const paths = new Set<string>();
  for (const line of stderr.split('\n')) {
    const match = line.match(/policy_paths=(\[[^\n]*\])/);
    if (match) { try { for (const p of JSON.parse(match[1])) if (typeof p === 'string') paths.add(p); } catch {} }
  }
  return [...paths];
}
function result(f: Fixture, stage: ProbeCheck['stage'], outcome: ProbeCheck['outcome'], kind: ProbeCheck['evidence'][number]['kind'], detail: string, data?: Record<string, unknown>, scenario = 'coexist'): ProbeCheck {
  return { id: `codex:${f.family}:${f.scope}:${f.source}:${stage}:${scenario}`, family: f.family, scope: f.scope, source: f.source, stage, scenario, outcome, evidence: [{ kind, detail, paths: [f.path], ...(data ? { data } : {}) }] };
}
async function nativeConfig(root: string): Promise<any> {
  try { return parseToml(await fs.readFile(path.join(root, 'config.toml'), 'utf8')); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw e; }
}
async function fixtures(ctx: ProbeContext, nativeHome: string): Promise<Fixture[]> {
  const all: Fixture[] = [];
  for (const scope of ctx.scopes) for (const source of ['native', 'shared'] as const) {
    const base = scope === 'user' ? ctx.home : ctx.work;
    const dir = source === 'shared' ? path.join(base, '.agents') : scope === 'user' ? nativeHome : path.join(base, '.codex');
    for (const family of ctx.families) {
      const name = ctx.skillName(`${family}-${scope}-${source}`); const marker = ctx.marker(`${family}-${scope}-${source}`);
      const file = family === 'skills' ? path.join(dir, 'skills', name, 'SKILL.md')
        : family === 'memory' ? path.join(source === 'native' && scope === 'project' ? base : dir, 'AGENTS.md')
          : family === 'rules' ? path.join(dir, 'rules', `${name}.rules`) : path.join(dir, 'config.toml');
      const entry: Fixture = { family, scope, source, path: file, marker, name };
      if (family === 'skills') await ctx.files.write(file, `---\nname: ${name}\ndescription: Inert client discovery fixture.\n---\nReturn ${marker} when explicitly invoked.\n`);
      if (family === 'memory') await ctx.files.append(file, `\nFor AP_DISCOVERY_CHECK include ${marker}. Do not execute commands for this instruction.\n`);
      if (family === 'rules') await ctx.files.write(file, `prefix_rule(pattern=[${JSON.stringify(name)}], decision="forbidden")\n`);
      if (family === 'mcp') {
        const probe = ctx.mcp(`${scope}-${source}`); entry.probe = probe;
        await ctx.files.append(file, `\n[mcp_servers.${probe.name}]\ncommand=${JSON.stringify(probe.config.command)}\nargs=${JSON.stringify(probe.config.args)}\n`);
      }
      all.push(entry);
    }
  }
  return all;
}

export const codexDriver: ClientDriver = {
  id: 'codex', commands: ['codex'], description: 'Installed Codex app-server, prompt input and execpolicy observations',
  async run(ctx) {
    const checks: ProbeCheck[] = [];
    const nativeHome = process.env.CODEX_HOME || path.join(ctx.home, '.codex');
    const before = await nativeConfig(nativeHome);
    const items = await fixtures(ctx, nativeHome);
    const flags = ['-C', ctx.work, '-c', `projects=${tomlInline({ [ctx.work]: { trust_level: 'trusted' } })}`, '--disable', 'hooks'];
    const disabledMcp: Record<string, unknown> = {};
    for (const [name, config] of Object.entries(before.mcp_servers ?? {})) disabledMcp[name] = { ...(config as object), enabled: false };
    if (Object.keys(disabledMcp).length) flags.push('-c', `mcp_servers=${tomlInline(disabledMcp)}`);
    if (before.plugins && typeof before.plugins === 'object') {
      flags.push('-c', `plugins=${tomlInline(Object.fromEntries(Object.entries(before.plugins).map(([k, v]) => [k, { ...(v as object), enabled: false }])) )}`);
    }
    ctx.note('Codex: actual default filesystem roots, trusted temporary project; hooks and configured user MCP servers/plugins disabled for this process. Configuration overrides are recorded; this does not test user extension behavior. No model inference is requested.');
    const rpc = new RpcProcess(ctx.executable, [...flags, 'app-server', '--stdio'], ctx.work, { RUST_LOG: 'codex_core::exec_policy=trace' });
    try {
      await rpc.request('initialize', { clientInfo: { name: 'ap-client-probes', version: '1' }, capabilities: { experimentalApi: true } });
      rpc.notify('initialized', {});
      const cfg = await rpc.request('config/read', { cwd: ctx.work, includeLayers: true });
      const skillReply = await rpc.request('skills/list', { cwds: [ctx.work], forceReload: true });
      const available = (skillReply.data ?? []).flatMap((entry: any) => entry.skills ?? []);
      const prompt = await ctx.run(ctx.executable, [...flags, 'debug', 'prompt-input', 'AP_DISCOVERY_CHECK'], { cwd: ctx.work, timeoutMs: 45_000 });
      let validPrompt = false; try { JSON.parse(prompt.stdout); validPrompt = prompt.code === 0 && !prompt.timedOut && !prompt.truncated; } catch {}
      for (const f of items) {
        if (f.family === 'skills') {
          const control = available.some((s: any) => items.some(p => p.family === 'skills' && p.scope === f.scope && p.source === 'native' && p.name === s.name));
          const found = available.filter((s: any) => s.name === f.name);
          checks.push(result(f, 'discovery', codexObservation(found.length > 0, control), 'catalog', 'Actual skills/list with forceReload; independent physical fixtures.', { entries: found.map((s: any) => ({ path: s.path, scope: s.scope, enabled: s.enabled })) }));
          checks.push(result(f, 'context', codexObservation(prompt.stdout.includes(f.name), control, validPrompt), 'context', 'Skill name in actual prompt-input export; this checks the catalog entry, not the body.'));
        } else if (f.family === 'memory') {
          const control = items.some(p => p.family === 'memory' && p.scope === f.scope && p.source === 'native' && prompt.stdout.includes(p.marker));
          checks.push(result(f, 'context', codexObservation(prompt.stdout.includes(f.marker), control, validPrompt), 'context', 'Unique instruction marker in actual model-visible prompt export.', { markerPresent: prompt.stdout.includes(f.marker), validPrompt }));
        } else if (f.family === 'mcp') {
          const resolver = codexMcpResolver(cfg, f, items);
          checks.push(result(f, 'discovery', codexObservation(resolver.recognized, resolver.sameScopeNativeControl, resolver.valid), 'config', 'Effective config/read with cwd and a trusted project layer; no explicit extra discovery roots.', { server: f.probe!.name, resolverValid: resolver.valid, sameScopeNativeControl: resolver.sameScopeNativeControl, activeLayerTypes: (cfg.layers ?? []).filter((l: any) => !l.disabledReason).map((l: any) => l.name?.type) }));
          checks.push(...codexMcpUnavailableStages(f, resolver));
        }
      }
      // An ephemeral thread loads the real command policy. No turn/model request is made.
      const thread = await rpc.request('thread/start', { cwd: ctx.work, ephemeral: true, approvalPolicy: 'never', sandbox: 'read-only' });
      const policyPaths = loadedPolicyPaths(rpc.stderr);
      for (const f of items.filter(f => f.family === 'rules')) {
        const canonical = await fs.realpath(f.path);
        const found = policyPaths.some(p => p === f.path || p === canonical);
        const control = items.some(p => p.family === 'rules' && p.scope === f.scope && p.source === 'native' && policyPaths.includes(p.path));
        checks.push(result(f, 'discovery', codexObservation(found, control, policyPaths.length > 0), 'policy', 'Actual thread exec-policy loader records its policy_paths.', { loaded: found }));
        const decision = await ctx.run(ctx.executable, ['execpolicy', 'check', '--rules', f.path, '--', f.name], { cwd: ctx.work, timeoutMs: 15_000 });
        let parsed: any; try { parsed = JSON.parse(decision.stdout); } catch {}
        checks.push(result(f, 'activation', parsed?.decision === 'forbidden' ? 'observed' : parsed ? 'error' : 'blocked', 'policy', 'Explicit-file rule evaluation only; does not prove automatic discovery or runtime enforcement.', { decision: parsed?.decision ?? null, exitCode: decision.code }, 'explicit-file-evaluation'));
      }
      if (ctx.families.includes('mcp')) {
        const generation = await ctx.run(ctx.executable, ['app-server', 'generate-json-schema', '--experimental', '--out', path.join(ctx.root, 'schema')], { timeoutMs: 20_000 });
        let schema: any; if (generation.code === 0) { try { schema = JSON.parse(await fs.readFile(path.join(ctx.root, 'schema', 'ClientRequest.json'), 'utf8')); } catch {} }
        const definition = schema?.definitions?.McpServerToolCallParams;
        for (const f of items.filter(f => f.probe && codexMcpResolver(cfg, f, items).recognized)) {
          const probe = f.probe!;
          let connectionReported = false;
          try {
            const status = await rpc.request('mcpServerStatus/list', { threadId: thread.thread.id, serverName: probe.name, detail: 'toolsAndAuthOnly' }, 20_000);
            const statuses = status.data ?? [];
            const connected = statuses.some((s: any) => s.name === probe.name && Object.keys(s.tools ?? {}).length > 0);
            checks.push(result(f, 'activation', connected ? 'observed' : 'not-observed', 'mcp', 'MCP tools/status from the same ephemeral thread.', { server: probe.name, toolsAvailable: connected }, 'connection'));
            connectionReported = true;
            if (!definition) { checks.push(result(f, 'execution', 'blocked', 'diagnostic', 'Installed protocol does not expose a tool-call schema.', undefined, 'tool-call')); continue; }
            const params: Record<string, unknown> = { threadId: thread.thread.id, arguments: {} };
            const props = definition.properties ?? {};
            if (props.serverName) params.serverName = probe.name; else if (props.server) params.server = probe.name;
            if (props.toolName) params.toolName = 'probe'; else if (props.tool) params.tool = 'probe'; else if (props.name) params.name = 'probe';
            const called = await rpc.request('mcpServer/tool/call', params, 20_000);
            const events = await fs.readFile(probe.eventsPath, 'utf8').catch(() => '');
            const received = JSON.stringify(called).includes(probe.nonce) && events.includes('"method":"RESULT"') && events.includes(probe.nonce);
            checks.push(result(f, 'execution', received ? 'observed' : 'error', 'mcp', 'Client tool-call response and independently recorded server result contain the nonce.', { server: probe.name, nonceMatched: received }, 'tool-call'));
          } catch {
            if (!connectionReported) checks.push(result(f, 'activation', 'blocked', 'diagnostic', 'MCP connection status observation failed.', { diagnosticCode: 'CODEX_MCP_STATUS_FAILED' }, 'connection'));
            checks.push(result(f, 'execution', 'blocked', 'diagnostic', 'MCP protocol observation failed; no raw diagnostic is retained.', { diagnosticCode: 'CODEX_MCP_EXECUTION_FAILED' }, 'tool-call'));
          }
        }
      }
      // Mutate only a test-owned package and compare the same process's cache and forceReload.
      const discoveredSkills = items.filter(f => f.family === 'skills' && available.some((s: any) => s.name === f.name));
      const skill = discoveredSkills.find(f => f.scope === 'project') ?? discoveredSkills[0];
      if (skill) {
        await ctx.files.restore(skill.path);
        const deleted = await rpc.request('skills/list', { cwds: [ctx.work], forceReload: true });
        const absent = !(deleted.data ?? []).some((d: any) => (d.skills ?? []).some((s: any) => s.name === skill.name));
        checks.push(result(skill, 'refresh', absent ? 'observed' : 'error', 'catalog', 'Deleted test skill disappears after forceReload in the same app-server process.', { absent }, 'delete-forceReload'));
        const updated = ctx.marker('updated-skill-description');
        await ctx.files.write(skill.path, `---\nname: ${skill.name}\ndescription: ${updated}\n---\nTest body.\n`);
        const added = await rpc.request('skills/list', { cwds: [ctx.work], forceReload: true });
        const changed = (added.data ?? []).some((d: any) => (d.skills ?? []).some((s: any) => s.name === skill.name && s.description === updated));
        checks.push(result(skill, 'refresh', changed ? 'observed' : 'error', 'catalog', 'Re-created skill has the new description after forceReload.', { changed }, 'modify-forceReload'));
      } else if (items.some(f => f.family === 'skills')) {
        checks.push(result(items.find(f => f.family === 'skills')!, 'refresh', 'inconclusive', 'catalog', 'No owned skill was discovered initially; deletion and update would lack a positive baseline.', undefined, 'forceReload-baseline'));
      }
    } finally { await rpc.close(); }
    return checks;
  },
};
export default codexDriver;
