import { createServer, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseJsonc, type ParseError } from 'jsonc-parser';
import type { ClientDriver, Evidence, McpProbe, ProbeCheck, ProbeContext, Scope, Source } from '../types.ts';
import { withClientUsageCleanup } from '../usage.js';

type Json = Record<string, any>;
type SourceFixture = {
  scope: Scope;
  source: Source;
  memory?: { path: string; marker: string };
  rule?: { path: string; marker: string; conditionalPath: string; conditional: string; neverPath: string; never: string };
  skill?: { path: string; name: string; body: string; collisionPath: string; collisionName: string; collision: string };
};
export type ClaudeSnapshot = { markers: string[]; skillNames: string[]; toolNames: string[] };
type Snapshot = ClaudeSnapshot;
export type ClaudeToolAction = { name: string; input: Json };
type ToolAction = ClaudeToolAction;
export type ClaudeRequestRecord = {
  index: number; route: string; systemMarkers: string[];
  results: Array<{ id: string; error: boolean; markers: string[] }>;
};
export type ClaudeSessionResult = {
  snapshots: Snapshot[]; catalog: string[]; code: number | null; timedOut: boolean; truncated: boolean; completed: boolean; hookEvents: Json[];
  requests: ClaudeRequestRecord[];
  issued: Array<{ id: string; route: string; name: string }>;
  linkedEvents: Array<{ type: string; parentId: string; toolIds: string[] }>;
  isolationReason?: string;
};
type SessionResult = ClaudeSessionResult;
export type ClaudeSessionOptions = {
  markers: string[];
  skills: string[];
  actions: (first: Snapshot) => ToolAction[];
  mcp?: McpProbe[];
  label: string;
  prompt?: string;
  agent?: string;
  pluginDirs?: string[];
  allowedTools?: string[];
  settingSources?: Array<'user' | 'project' | 'local'>;
  settingsEnv?: Record<string, string>;
  /** Explicit, owned hook settings. Native hook probes instead use nativeHooks. */
  hooks?: Json;
  /** Callers must first check that all active native hooks are owned fixtures. */
  nativeHooks?: boolean;
  disableHooks?: boolean;
  disableSlashCommands?: boolean;
  forwardSubagentText?: boolean;
  routes?: Array<{ id: string; systemMarker: string; actions: (first: Snapshot) => ToolAction[] }>;
};

export async function readClaudeJson(file: string): Promise<Json> {
  try {
    const errors: ParseError[] = [];
    const value = parseJsonc(await readFile(file, 'utf8'), errors, { allowTrailingComma: true });
    if (errors.length || !value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Cannot safely inspect Claude configuration: ${file}`);
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
}
const readJson = readClaudeJson;

export async function readClaudeEvents(file: string): Promise<Json[]> {
  try {
    return (await readFile(file, 'utf8')).split('\n').filter(Boolean).flatMap((line) => {
      try { return [JSON.parse(line)]; } catch { return []; }
    });
  } catch { return []; }
}
const readEvents = readClaudeEvents;

/** Only retain our fixture markers, never the complete request or the user's instructions. */
export function summarizeClaudeRequest(body: unknown, markers: string[], skills: string[]): Snapshot {
  const encoded = JSON.stringify(body);
  const tools = (body as Json)?.tools;
  return {
    markers: markers.filter((marker) => encoded.includes(marker)),
    skillNames: skills.filter((name) => encoded.includes(name)),
    toolNames: Array.isArray(tools) ? tools.flatMap((tool: Json) => typeof tool.name === 'string' ? [tool.name] : []) : [],
  };
}

export function parseClaudeCatalog(output: string, names: string[]): string[] {
  const found = new Set<string>();
  for (const line of output.split('\n')) {
    try {
      const event = JSON.parse(line);
      if (event.type !== 'system' || !['init', 'commands_changed'].includes(event.subtype)) continue;
      for (const entry of [...(event.slash_commands || []), ...(event.commands || [])]) {
        const name = typeof entry === 'string' ? entry : entry?.name;
        if (names.includes(name)) found.add(name);
      }
    } catch { /* A non-JSON diagnostic is not a discovery result. */ }
  }
  return [...found];
}

export function claudeObservation(seen: boolean, positiveControl: boolean, successfulSession: boolean): ProbeCheck['outcome'] {
  if (seen) return 'observed';
  if (!successfulSession) return 'blocked';
  return positiveControl ? 'not-observed' : 'inconclusive';
}

/** A deterministic local response, including real tool_use protocol messages. */
export function claudeResponseEvents(action?: ToolAction): Array<[string, Json]> {
  const content = action
    ? { type: 'tool_use', id: 'ap_probe_tool', name: action.name, input: {} }
    : { type: 'text', text: '' };
  return [
    ['message_start', { type: 'message_start', message: { id: 'msg_ap_probe', type: 'message', role: 'assistant', model: 'claude-sonnet-4-6', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 0 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: content }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: action ? { type: 'input_json_delta', partial_json: JSON.stringify(action.input) } : { type: 'text_delta', text: 'AP_PROBE_LOCAL_DONE' } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: action ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 10 } }],
    ['message_stop', { type: 'message_stop' }],
  ];
}

function sendResponse(res: ServerResponse, body: Json, action?: ToolAction, sequence = 0): void {
  const events = claudeResponseEvents(action);
  events[0][1].message.id = `msg_ap_probe_${sequence}`;
  if (action) events[1][1].content_block.id = `ap_probe_tool_${sequence}`;
  res.writeHead(200, { 'Content-Type': body.stream ? 'text/event-stream' : 'application/json' });
  if (body.stream) {
    for (const [event, data] of events) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    res.end();
  } else {
    res.end(JSON.stringify({ ...events[0][1].message, content: [action ? { ...events[1][1].content_block, input: action.input } : { type: 'text', text: 'AP_PROBE_LOCAL_DONE' }], stop_reason: action ? 'tool_use' : 'end_turn', usage: { input_tokens: 1000, output_tokens: 10 } }));
  }
}

export function claudeShellQuote(value: string): string { return `'${value.replaceAll("'", "'\\''")}'`; }
const shellQuote = claudeShellQuote;

/** Extract only owned tool-result markers; a marker elsewhere cannot prove execution. */
export function summarizeClaudeToolResults(body: Json, markers: string[]): ClaudeRequestRecord['results'] {
  return (Array.isArray(body.messages) ? body.messages : []).flatMap((message: Json) =>
    (Array.isArray(message.content) ? message.content : []).flatMap((part: Json) =>
      part.type === 'tool_result' && typeof part.tool_use_id === 'string' && part.tool_use_id.startsWith('ap_probe_tool_')
        ? [{ id: part.tool_use_id, error: part.is_error === true, markers: markers.filter(marker => JSON.stringify(part.content).includes(marker)) }]
        : []));
}

export function parseClaudeLinkedEvents(output: string, issuedIds: string[]): ClaudeSessionResult['linkedEvents'] {
  const owned = new Set(issuedIds);
  return output.split('\n').flatMap(line => {
    try {
      const event = JSON.parse(line);
      if (!['assistant', 'user'].includes(event.type) || !owned.has(event.parent_tool_use_id)) return [];
      const content = event.message?.content;
      const toolIds = Array.isArray(content) ? content.flatMap((part: Json) => {
        const id = part.type === 'tool_use' ? part.id : part.type === 'tool_result' ? part.tool_use_id : undefined;
        return owned.has(id) ? [id] : [];
      }) : [];
      return [{ type: event.type, parentId: event.parent_tool_use_id, toolIds }];
    } catch { return []; }
  });
}

export async function runClaudeSession(ctx: ProbeContext, options: ClaudeSessionOptions): Promise<SessionResult> {
  const snapshots: Snapshot[] = [];
  const requests: ClaudeRequestRecord[] = [];
  const issued: SessionResult['issued'] = [];
  const queues = new Map<string, ToolAction[]>();
  let completed = false;
  let requestError = false;
  const userSettings = await readJson(path.join(ctx.home, '.claude/settings.json'));
  const managedSettings = await readJson(process.platform === 'darwin'
    ? '/Library/Application Support/ClaudeCode/managed-settings.json' : '/etc/claude-code/managed-settings.json');
  const nativeHooksRequested = options.nativeHooks || options.hooks !== undefined;
  const managedHasHooks = Object.keys(managedSettings.hooks || {}).length > 0 || !!managedSettings.disableAllHooks
    || Object.values(managedSettings.enabledPlugins || {}).some(Boolean);
  // Explicit hook tests must never merge with arbitrary user hooks. Native hook
  // fixtures opt in only after their caller has checked all active source files.
  const hooksIsolated = options.nativeHooks || (options.hooks !== undefined && options.settingSources?.length === 0);
  if (nativeHooksRequested && (!hooksIsolated || managedHasHooks)) {
    return { snapshots, requests, issued, linkedEvents: [], catalog: [], hookEvents: [], code: null,
      timedOut: false, truncated: false, completed: false,
      isolationReason: managedHasHooks ? 'Managed hooks prevent isolated hook execution.' : 'Explicit probe hooks require empty setting sources.' };
  }
  const hasHooks = [userSettings, managedSettings].some((settings) => Object.keys(settings.hooks || {}).length > 0 || settings.disableAllHooks);
  // AP may observe native and shared artifacts with the same label in one
  // transaction. Each actual session must retain an independent recorder.
  const hookPath = path.join(ctx.root, `claude-${options.label}-${randomBytes(8).toString('hex')}-instructions.jsonl`);
  // An empty owned file lets the shared transaction clean up appended recorder output.
  await ctx.files.write(hookPath, '');
  await ctx.files.trackGenerated(hookPath);
  const server = createServer(async (req, res) => {
    try {
      let data = '';
      for await (const chunk of req) {
        data += chunk;
        if (data.length > 32 * 1024 * 1024) throw new Error('Probe request exceeds capture limit');
      }
      if (req.url?.includes('count_tokens')) {
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"input_tokens":1000}'); return;
      }
      if (req.method !== 'POST' || !req.url?.startsWith('/v1/messages')) {
        res.writeHead(404); res.end(); return;
      }
      const body = JSON.parse(data);
      const snapshot = summarizeClaudeRequest(body, options.markers, options.skills);
      snapshots.push(snapshot);
      const system = JSON.stringify(body.system ?? '');
      const route = options.routes?.find(candidate => system.includes(candidate.systemMarker));
      const routeId = route?.id ?? 'main';
      requests.push({ index: snapshots.length - 1, route: routeId,
        systemMarkers: options.markers.filter(marker => system.includes(marker)),
        results: summarizeClaudeToolResults(body, options.markers) });
      if (!queues.has(routeId)) queues.set(routeId, (route?.actions ?? options.actions)(snapshot));
      const action = queues.get(routeId)!.shift();
      if (!action && routeId === 'main') completed = true;
      if (action) issued.push({ id: `ap_probe_tool_${snapshots.length}`, route: routeId, name: action.name });
      sendResponse(res, body, action, snapshots.length);
    } catch {
      requestError = true;
      res.writeHead(500); res.end('{"error":{"type":"api_error","message":"local probe capture failed"}}');
    }
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Local probe server did not bind');
  const env = {
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${address.port}`,
    ANTHROPIC_API_KEY: 'ap-local-probe-dummy', ANTHROPIC_AUTH_TOKEN: 'ap-local-probe-dummy',
    CLAUDE_CODE_USE_BEDROCK: '0', CLAUDE_CODE_USE_VERTEX: '0', CLAUDE_CODE_USE_FOUNDRY: '0',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', ENABLE_TOOL_SEARCH: 'false',
  };
  const settings: Json = {
    env: { ...env, ...options.settingsEnv },
    enabledPlugins: Object.fromEntries(Object.keys(userSettings.enabledPlugins || {}).map((key) => [key, false])),
    disableAllHooks: options.disableHooks ?? (nativeHooksRequested ? false : hasHooks),
    ...(options.hooks !== undefined ? { hooks: options.hooks } : options.nativeHooks || hasHooks ? {} : { hooks: { InstructionsLoaded: [{ hooks: [{ type: 'command', command: [ctx.node, ctx.hookRecorder, hookPath].map(shellQuote).join(' ') }] }] } }),
  };
  ctx.note(`Claude ${options.label}: local API stub; recognized model ID; normal filesystem discovery; user plugins disabled; strict MCP contains only test services; ${hasHooks ? 'all hooks disabled because existing hooks/disableAllHooks were found; context capture is the evidence fallback' : 'only the probe InstructionsLoaded hook is added; no existing configured hooks were found'}. This is an isolated native-discovery test, not an unchanged default session.`);
  const configs = Object.fromEntries((options.mcp || []).map((probe) => [probe.name, probe.config]));
  try {
    const run = await ctx.run(ctx.executable, ['-p', options.prompt ?? 'AP_DISCOVERY_CHECK', '--model', 'claude-sonnet-4-6', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--permission-mode', 'dontAsk', '--allowedTools', ...(options.allowedTools ?? ['Read', 'Skill']), ...Object.keys(configs).map((name) => `mcp__${name}__probe`), '--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: configs }), '--settings', JSON.stringify(settings),
      ...(options.agent ? ['--agent', options.agent] : []),
      ...(options.pluginDirs ?? []).flatMap(directory => ['--plugin-dir', directory]),
      ...(options.settingSources ? ['--setting-sources', options.settingSources.join(',')] : []),
      ...(options.disableSlashCommands ? ['--disable-slash-commands'] : []),
      ...(options.forwardSubagentText ? ['--forward-subagent-text'] : []),
    ], {
      cwd: ctx.work, env, timeoutMs: 90_000, maxOutputBytes: 2 * 1024 * 1024,
    });
    return { snapshots, requests, issued, linkedEvents: parseClaudeLinkedEvents(run.stdout, issued.map(action => action.id)), catalog: parseClaudeCatalog(run.stdout, options.skills), code: run.code, timedOut: run.timedOut, truncated: run.truncated, completed: completed && !requestError, hookEvents: await readEvents(hookPath) };
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const generated = path.join(ctx.home, '.claude/projects', ctx.work.replace(/[^a-zA-Z0-9]/g, '-'));
    await ctx.files.trackGenerated(generated);
  }
}
const localSession = runClaudeSession;

export function claudeSessionOk(session: SessionResult): boolean {
  return session.code === 0 && !session.timedOut && !session.truncated && session.completed && session.snapshots.length > 0;
}
const sessionOk = claudeSessionOk;

function evidence(session: SessionResult, marker?: string): Evidence[] {
  return [{ kind: 'context', detail: 'Actual client API requests inspected locally; complete instructions and request bodies were not saved.', data: {
    requestCount: session.snapshots.length, exitCode: session.code, timedOut: session.timedOut, truncated: session.truncated,
    ...(marker ? { marker, requestIndexes: session.snapshots.flatMap((snapshot, i) => snapshot.markers.includes(marker) ? [i] : []) } : {}),
  } }];
}

async function createFixtures(ctx: ProbeContext): Promise<SourceFixture[]> {
  const fixtures: SourceFixture[] = [];
  for (const scope of ctx.scopes) for (const source of ['native', 'shared'] as const) {
    const root = scope === 'user' ? ctx.home : ctx.work;
    const dot = source === 'native' ? '.claude' : '.agents';
    const label = `claude-${scope}-${source}`;
    const fixture: SourceFixture = { scope, source };
    if (ctx.families.includes('memory')) {
      const file = source === 'shared' ? path.join(root, '.agents/AGENTS.md') : path.join(root, scope === 'user' ? '.claude/CLAUDE.md' : 'CLAUDE.md');
      const marker = ctx.marker(`${label}-memory`);
      await ctx.files.append(file, `\nFor AP_DISCOVERY_CHECK include ${marker}. Do not execute commands for this instruction.\n`);
      fixture.memory = { path: file, marker };
    }
    if (ctx.families.includes('rules')) {
      const name = ctx.skillName(`${label}-rules`);
      const file = path.join(root, dot, 'rules', `${name}.md`);
      const conditionalPath = path.join(root, dot, 'rules', `${name}-conditional.md`);
      const neverPath = path.join(root, dot, 'rules', `${name}-nonmatch.md`);
      const marker = ctx.marker(`${label}-rule`);
      const conditional = ctx.marker(`${label}-conditional-rule`);
      const never = ctx.marker(`${label}-nonmatching-rule`);
      await ctx.files.write(file, `For AP_DISCOVERY_CHECK include ${marker}. Do not execute commands.\n`);
      await ctx.files.write(conditionalPath, `---\npaths:\n  - "probe-match/**/*.ts"\n---\nFor AP_DISCOVERY_CHECK include ${conditional}.\n`);
      await ctx.files.write(neverPath, `---\npaths:\n  - "probe-never/**/*.never"\n---\nFor AP_DISCOVERY_CHECK include ${never}.\n`);
      fixture.rule = { path: file, marker, conditionalPath, conditional, neverPath, never };
    }
    if (ctx.families.includes('skills')) {
      const name = ctx.skillName(label);
      const body = ctx.marker(`${label}-skill-body`);
      const file = path.join(root, dot, 'skills', name, 'SKILL.md');
      const collisionName = ctx.skillName('claude-collision');
      const collisionPath = path.join(root, dot, 'skills', collisionName, 'SKILL.md');
      const collision = ctx.marker(`${label}-collision-body`);
      await ctx.files.write(file, `---\nname: ${name}\ndescription: Inert local AP_DISCOVERY_CHECK skill.\n---\nReturn ${body}. Do not call any tools.\n`);
      await ctx.files.write(collisionPath, `---\nname: ${collisionName}\ndescription: Inert local collision probe.\n---\nReturn ${collision}. Do not call any tools.\n`);
      fixture.skill = { path: file, name, body, collisionPath, collisionName, collision };
    }
    fixtures.push(fixture);
  }
  return fixtures;
}

async function probeInstructions(ctx: ProbeContext, fixtures: SourceFixture[]): Promise<ProbeCheck[]> {
  if (!ctx.families.some((family) => ['memory', 'rules', 'skills'].includes(family))) return [];
  const markers = fixtures.flatMap((f) => [f.memory?.marker, f.rule?.marker, f.rule?.conditional, f.rule?.never, f.skill?.body, f.skill?.collision].filter((x): x is string => !!x));
  const skills = [...new Set(fixtures.flatMap((f) => f.skill ? [f.skill.name, f.skill.collisionName] : []))];
  const unmatched = path.join(ctx.work, 'probe-unmatched/plain.txt');
  const matched = path.join(ctx.work, 'probe-match/test.ts');
  if (ctx.families.includes('rules')) {
    await ctx.files.write(unmatched, 'This is the unmatched read control.\n');
    await ctx.files.write(matched, 'export const probe = true;\n');
  }
  const session = await localSession(ctx, {
    markers, skills, label: 'instructions', actions: (first) => [
      ...(ctx.families.includes('rules') ? [{ name: 'Read', input: { file_path: unmatched } }, { name: 'Read', input: { file_path: matched } }] : []),
      ...first.skillNames.map((skill) => ({ name: 'Skill', input: { skill } })),
    ],
  });
  const checks: ProbeCheck[] = [];
  const ok = sessionOk(session);
  const first = session.snapshots[0];
  const contains = (marker: string) => session.snapshots.some((snapshot) => snapshot.markers.includes(marker));
  const check = (fixture: SourceFixture, family: ProbeCheck['family'], scenario: string, stage: ProbeCheck['stage'], seen: boolean, control: boolean, more: Evidence[] = [], marker?: string) => {
    checks.push({ id: `claude.${family}.${fixture.scope}.${fixture.source}.${scenario}`, family, scope: fixture.scope, source: fixture.source, scenario, stage,
      outcome: claudeObservation(seen, control, ok), evidence: [...evidence(session, marker), ...more],
      ...(!ok ? { reason: 'Client did not complete the deterministic local session; absence cannot establish unsupported discovery.' } : {}),
    });
  };
  for (const fixture of fixtures) {
    const native = fixtures.find((f) => f.scope === fixture.scope && f.source === 'native')!;
    if (fixture.memory) {
      const marker = fixture.memory.marker;
      check(fixture, 'memory', 'initial-context', 'context', first?.markers.includes(marker) || false, !!native.memory && !!first?.markers.includes(native.memory.marker), [], marker);
    }
    if (fixture.rule) {
      const rule = fixture.rule;
      const hooks = session.hookEvents.filter((event) => event.file_path === rule.path || event.file_path === rule.conditionalPath);
      const hookEvidence: Evidence[] = hooks.length ? [{ kind: 'hook', detail: 'Official InstructionsLoaded observations for owned fixture paths.', paths: [rule.path, rule.conditionalPath], data: { events: hooks } }] : [];
      check(fixture, 'rules', 'unconditional-initial-context', 'context', !!first?.markers.includes(rule.marker), !!native.rule && !!first?.markers.includes(native.rule.marker), hookEvidence, rule.marker);
      const afterUnmatched = session.snapshots[1];
      const afterMatched = session.snapshots[2];
      const nativeActivated = !!native.rule && !!afterMatched?.markers.includes(native.rule.conditional);
      check(fixture, 'rules', 'matching-read-activates', 'activation', !!afterMatched?.markers.includes(rule.conditional), nativeActivated, hookEvidence, rule.conditional);
      const premature = !!first?.markers.includes(rule.conditional) || !!afterUnmatched?.markers.includes(rule.conditional);
      const neverSeen = contains(rule.never);
      checks.push({ id: `claude.rules.${fixture.scope}.${fixture.source}.unmatched-read-control`, family: 'rules', scope: fixture.scope, source: fixture.source,
        scenario: 'conditional rule absent before matching Read; nonmatching rule remains absent', stage: 'activation',
        outcome: !ok ? 'blocked' : !afterMatched ? 'inconclusive' : premature || neverSeen ? 'error' : nativeActivated ? 'observed' : 'inconclusive',
        failure: ok && (premature || neverSeen), evidence: [{ kind: 'context', detail: 'Negative control validated against actual requests before and after file reads.', data: { conditionalPresentBeforeMatch: premature, nonmatchingRulePresent: neverSeen, matchingNativeRuleActivated: nativeActivated, requestCount: session.snapshots.length } }],
      });
    }
    if (fixture.skill) {
      const skill = fixture.skill;
      const listed = session.catalog.includes(skill.name) || !!first?.skillNames.includes(skill.name);
      const nativeListed = !!native.skill && (session.catalog.includes(native.skill.name) || !!first?.skillNames.includes(native.skill.name));
      check(fixture, 'skills', 'catalog', 'discovery', listed, nativeListed, [{ kind: 'catalog', detail: 'Init slash_commands and actual request skill metadata; only owned names retained.', paths: [skill.path], data: { name: skill.name, inInit: session.catalog.includes(skill.name), inRequest: !!first?.skillNames.includes(skill.name) } }]);
      if (first?.skillNames.includes(skill.name)) {
        check(fixture, 'skills', 'explicit-body-expansion', 'activation', contains(skill.body), !!native.skill && contains(native.skill.body), [], skill.body);
      } else {
        checks.push({ id: `claude.skills.${fixture.scope}.${fixture.source}.explicit-body-expansion`, family: 'skills', scope: fixture.scope, source: fixture.source,
          scenario: 'explicit-body-expansion', stage: 'activation', outcome: 'not-applicable',
          reason: 'Skill was absent from the initial request catalog, so the local responder did not invoke it.', evidence: [] });
      }
      check(fixture, 'skills', 'same-name-selected-body', 'activation', contains(skill.collision), fixtures.some((f) => !!f.skill && contains(f.skill.collision)), [{ kind: 'context', detail: 'Distinct bodies share one skill name; absence here means this candidate was not selected, not that the root is unsupported.', paths: [skill.collisionPath] }], skill.collision);
    }
  }
  // A fresh-process refresh is intentionally distinct from an untested same-session watcher.
  const refresh = fixtures.find((f) => f.source === 'native' && f.skill)?.skill;
  if (refresh && ok && contains(refresh.body)) {
    const updated = ctx.marker('claude-skill-updated-body');
    await ctx.files.restore(refresh.path);
    await ctx.files.write(refresh.path, `---\nname: ${refresh.name}\ndescription: Inert refreshed AP_DISCOVERY_CHECK skill.\n---\nReturn ${updated}. Do not call any tools.\n`);
    const next = await localSession(ctx, { markers: [refresh.body, updated], skills: [refresh.name], label: 'skill-refresh', actions: () => [{ name: 'Skill', input: { skill: refresh.name } }] });
    const updatedSeen = next.snapshots.some((snapshot) => snapshot.markers.includes(updated));
    const oldSeen = next.snapshots.some((snapshot) => snapshot.markers.includes(refresh.body));
    const fixture = fixtures.find((f) => f.skill === refresh)!;
    checks.push({ id: `claude.skills.${fixture.scope}.native.fresh-session-refresh`, family: 'skills', scope: fixture.scope, source: 'native', scenario: 'skill body update observed after new process; same-session watcher not asserted', stage: 'refresh',
      outcome: !sessionOk(next) ? 'blocked' : updatedSeen && !oldSeen ? 'observed' : 'error', failure: sessionOk(next) && (!updatedSeen || oldSeen), evidence: evidence(next, updated) });
  }
  return checks;
}

async function probeMcp(ctx: ProbeContext): Promise<ProbeCheck[]> {
  if (!ctx.families.includes('mcp')) return [];
  const checks: ProbeCheck[] = [];
  type Resolver = { valid: boolean; recognized: boolean; missing: boolean; exitCode: number | null; timedOut: boolean; truncated: boolean; pendingApproval: boolean; connected: boolean; diagnosticCode?: string };
  const fixtures: Array<{ scope: Scope; source: Source; file: string; probe: McpProbe; resolver?: Resolver }> = [];
  for (const scope of ctx.scopes) {
    const root = scope === 'user' ? ctx.home : ctx.work;
    const native = ctx.mcp(`claude-${scope}-native`);
    const file = scope === 'user' ? path.join(ctx.home, '.claude.json') : path.join(ctx.work, '.mcp.json');
    await ctx.files.jsonEntry(file, ['mcpServers'], native.name, native.config);
    fixtures.push({ scope, source: 'native', file, probe: native });
    for (const name of ['mcp.json', 'mcp_config.json', '.mcp.json']) {
      const shared = ctx.mcp(`claude-${scope}-shared-${name.replaceAll('.', '_')}`);
      const sharedFile = path.join(root, '.agents', name);
      await ctx.files.jsonEntry(sharedFile, ['mcpServers'], shared.name, shared.config);
      fixtures.push({ scope, source: 'shared', file: sharedFile, probe: shared });
    }
    const toml = ctx.mcp(`claude-${scope}-shared-toml`);
    const tomlFile = path.join(root, '.agents/config.toml');
    await ctx.files.append(tomlFile, `\n[mcp_servers.${toml.name}]\ncommand = ${JSON.stringify(toml.config.command)}\nargs = ${JSON.stringify(toml.config.args)}\n`);
    fixtures.push({ scope, source: 'shared', file: tomlFile, probe: toml });
  }
  for (const fixture of fixtures) {
    // get health-checks only the named service, not unrelated configured services.
    try {
      const run = await ctx.run(ctx.executable, ['mcp', 'get', fixture.probe.name], { cwd: ctx.work, timeoutMs: 25_000, maxOutputBytes: 64_000 });
      const text = run.stdout + run.stderr;
      const complete = !run.timedOut && !run.truncated;
      const missing = complete && run.code === 1 && /No MCP server (?:named|found)/i.test(text) && text.includes(fixture.probe.name);
      const recognized = complete && run.code === 0 && text.includes(fixture.probe.name) && !/No MCP server (?:named|found)/i.test(text);
      fixture.resolver = { valid: recognized || missing, recognized, missing, exitCode: run.code, timedOut: run.timedOut, truncated: run.truncated, pendingApproval: /Pending approval/i.test(text), connected: /Connected/.test(text) };
    } catch {
      fixture.resolver = { valid: false, recognized: false, missing: false, exitCode: null, timedOut: false, truncated: false, pendingApproval: false, connected: false, diagnosticCode: 'CLAUDE_MCP_RESOLVER_FAILED' };
    }
  }
  for (const fixture of fixtures) {
    const resolver = fixture.resolver!;
    const native = fixtures.find((f) => f.scope === fixture.scope && f.source === 'native');
    const sameScopeNativeControl = native?.resolver?.recognized === true;
    const resolverEvidence: Evidence = { kind: 'config', detail: 'claude mcp get queried only the unique local test service. Downstream eligibility uses this lookup and the same-scope native control.', paths: [fixture.file], data: { name: fixture.probe.name, exitCode: resolver.exitCode, timedOut: resolver.timedOut, truncated: resolver.truncated, recognized: resolver.recognized, resolverValid: resolver.valid, pendingApproval: resolver.pendingApproval, connected: resolver.connected, explicitNotFound: resolver.missing,
      sameScopeNativeControl, nativeControlPath: native?.file, nativeControlName: native?.probe.name, nativeControlResolverValid: native?.resolver?.valid ?? false, ...(resolver.diagnosticCode ? { diagnosticCode: resolver.diagnosticCode } : {}) } };
    checks.push({ id: `claude.mcp.${fixture.scope}.${fixture.source}.${path.basename(fixture.file)}`, family: 'mcp', scope: fixture.scope, source: fixture.source, scenario: 'native resolver lookup', stage: 'discovery',
      outcome: resolver.recognized ? 'observed' : !resolver.valid ? 'blocked' : sameScopeNativeControl ? 'not-observed' : 'inconclusive', evidence: [resolverEvidence],
    });
    if (!resolver.recognized) {
      const outcome = !resolver.valid || !native?.resolver?.valid ? 'blocked' : sameScopeNativeControl ? 'not-applicable' : 'inconclusive';
      checks.push({ id: `claude.mcp.${fixture.scope}.${fixture.source}.${path.basename(fixture.file)}.call`, family: 'mcp', scope: fixture.scope, source: fixture.source, scenario: 'isolated connection and tools/call after native discovery; approval is not bypassed in the discovery claim', stage: 'execution', outcome,
        reason: outcome === 'not-applicable'
          ? 'Native mcp get explicitly did not find this candidate while the same-scope native MCP control resolved. Connection and tools/call require discovery; this candidate was not injected through explicit configuration.'
          : outcome === 'blocked' ? 'Candidate or same-scope native resolver preflight failed; downstream MCP applicability is unknown.'
            : 'The candidate was explicitly absent, but no same-scope native discovery control succeeded; downstream applicability is inconclusive.',
        evidence: [resolverEvidence, { kind: 'config', detail: 'Undiscovered candidate excluded from isolated MCP execution.', paths: [fixture.file], data: { explicitConfigurationInjected: false } }],
      });
    }
  }
  const recognized = fixtures.filter((f) => f.resolver?.recognized);
  if (recognized.length) {
    const session = await localSession(ctx, { markers: recognized.map((f) => f.probe.nonce), skills: [], label: 'mcp-execution', mcp: recognized.map((f) => f.probe), actions: (first) => recognized.flatMap((f) => {
      const name = `mcp__${f.probe.name}__probe`;
      return first.toolNames.includes(name) ? [{ name, input: {} }] : [];
    }) });
    for (const fixture of recognized) {
      const events = await readEvents(fixture.probe.eventsPath);
      const called = events.some((event) => event.method === 'tools/call' && event.tool === 'probe')
        && events.some((event) => event.method === 'RESULT' && event.tool === 'probe' && event.nonce === fixture.probe.nonce);
      const returned = session.snapshots.some((snapshot) => snapshot.markers.includes(fixture.probe.nonce));
      checks.push({ id: `claude.mcp.${fixture.scope}.${fixture.source}.${path.basename(fixture.file)}.call`, family: 'mcp', scope: fixture.scope, source: fixture.source, scenario: 'isolated connection and tools/call after native discovery; approval is not bypassed in the discovery claim', stage: 'execution',
        outcome: called && returned ? 'observed' : !sessionOk(session) ? 'blocked' : 'inconclusive',
        evidence: [{ kind: 'mcp', detail: 'Only discovered probe services supplied through strict MCP configuration; deterministic local response called the no-argument probe tool.', data: { name: fixture.probe.name, toolsCallRecorded: called, nonceInNextRequest: returned, methods: [...new Set(events.map((event) => event.method).filter(Boolean))] } }],
      });
    }
  }
  return checks;
}

export const claudeDriver: ClientDriver = {
  id: 'claude', commands: ['claude'], description: 'Claude native discovery, local context capture, conditional rules, skill expansion, MCP execution.',
  async run(ctx) {
    return withClientUsageCleanup(ctx, 'claude', async () => {
    const help = await ctx.run(ctx.executable, ['--help'], { timeoutMs: 15_000, maxOutputBytes: 128_000 });
    const flags = ['--settings', '--strict-mcp-config', '--no-session-persistence', '--output-format', '--permission-mode'];
    const missing = flags.filter((flag) => !help.stdout.includes(flag));
    if (help.code !== 0 || help.timedOut || missing.length) {
      return ctx.families.flatMap((family) => ctx.scopes.map((scope): ProbeCheck => ({ id: `claude.${family}.${scope}.capabilities`, family, scope, source: 'combined', scenario: 'required installed CLI capabilities', stage: 'discovery', outcome: 'blocked', reason: 'Installed CLI does not expose the required isolated-probe flags.', evidence: [{ kind: 'diagnostic', detail: 'Read installed help; no package upgrade or fallback client was used.', data: { version: ctx.version, missingFlags: missing, exitCode: help.code } }] })));
    }
    const fixtures = await createFixtures(ctx);
    return [...await probeInstructions(ctx, fixtures), ...await probeMcp(ctx)];
    });
  },
};

export default claudeDriver;
