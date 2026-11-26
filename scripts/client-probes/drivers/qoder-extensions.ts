import fs from 'node:fs/promises';
import path from 'node:path';
import { withClientUsageCleanup } from '../usage.js';
import type { ProbeCaseDefinition } from '../contracts.js';
import type { Family, McpProbe, ProbeCheck, ProbeContext, Scope, Source, Stage } from '../types.js';
import { artifactCleanupTracker, catalogContains, userStartupRisk } from './qoder.js';
import { qoderFakeCapability, qoderFakeResponses, qoderToolObservations, validateQoderFakeResponses, type QoderToolObservation, type QoderToolStep } from './qoder-fake.js';
import { prepareQoderTranscript, readQoderTranscript } from './qoder-transcript.js';

type Row = Record<string, any>;
const quote = (s: string) => `'${s.replace(/'/g, `'"'"'`)}'`;
const EXTENSIONS: Family[] = ['commands', 'agents', 'hooks', 'plugins', 'settings'];
const definitions: Record<string, { stage: Stage; observer: string }> = {
  'commands.catalog': { stage: 'discovery', observer: 'system/init.slash_commands exact name' },
  'commands.arguments': { stage: 'context', observer: 'owned command preprocessing recorder with body nonce and substituted arguments' },
  'commands.refresh': { stage: 'refresh', observer: 'new-process preprocessing records changed body nonce' },
  'commands.collision': { stage: 'activation', observer: 'same-name native/shared commands record only the selected body nonce' },
  'agents.catalog': { stage: 'discovery', observer: 'agents list exact name' },
  'agents.selection': { stage: 'activation', observer: '--agent selected capability profile versus baseline system/init.tools' },
  'agents.child': { stage: 'execution', observer: 'system/task_started subagent_type and paired Agent tool result' },
  'hooks.matcher': { stage: 'activation', observer: 'owned matching hook records; nonmatching matcher emits no records' },
  'hooks.effect': { stage: 'execution', observer: 'PreToolUse denies one Read with an error and no secret nonce; an allowed Read returns its distinct file nonce, both paired by tool-use ID' },
  'plugins.enable': { stage: 'discovery', observer: '--plugin-dir system/init plugin identity and namespaced command catalog' },
  'plugins.disable': { stage: 'refresh', observer: 'new session omits --plugin-dir; exact namespaced resource disappears' },
  'settings.precedence': { stage: 'context', observer: 'native agent setting selects an owned Read-only tool profile; project-local agent setting overrides it with an owned Read+Write profile' },
};

export function describeQoderExtensions(scopes: Scope[]): ProbeCaseDefinition[] {
  return scopes.flatMap(scope => Object.entries(definitions).flatMap(([key, spec]) => {
    const [family, scenario] = key.split('.') as [Family, string];
    const sources: Source[] = scenario === 'collision' ? ['combined'] : ['native', 'shared'];
    return sources.map(source => ({ id: `qodercli.${key}.${scope}.${source}`, target: 'qodercli', surface: 'cli' as const,
      layer: 'native' as const, family, scope, source, scenario, stage: spec.stage, origin: 'handwritten-native' as const,
      implementation: 'implemented' as const, observer: spec.observer, expectedEvidence: [spec.observer] }));
  }));
}

function rows(text: string): Row[] { return text.split('\n').flatMap(line => { try { const value = JSON.parse(line); return value && typeof value === 'object' ? [value] : []; } catch { return []; } }); }
async function events(file: string): Promise<Row[]> { return rows(await fs.readFile(file, 'utf8').catch(() => '')); }
function init(stdout: string): Row | undefined { return rows(stdout).find(row => row.type === 'system' && row.subtype === 'init'); }
function contains(values: unknown, name: string): boolean { return Array.isArray(values) && values.some(value => value === name || value?.name === name); }
const base = (ctx: ProbeContext, scope: Scope, source: Source) => path.join(scope === 'user' ? ctx.home : ctx.work, source === 'native' ? '.qoder' : '.agents');

function check(family: Family, scenario: string, scope: Scope, source: Source, observed: boolean, healthy: boolean,
  data: Row, reason?: string): ProbeCheck {
  const definition = describeQoderExtensions([scope]).find(c => c.family === family && c.scenario === scenario && c.source === source)!;
  return { id: definition.id, caseId: definition.id, target: 'qodercli', layer: 'native', origin: 'handwritten-native', family, scope, source,
    scenario, stage: definition.stage, outcome: reason ? 'blocked' : observed ? 'observed' : healthy ? 'not-observed' : 'inconclusive',
    evidence: [{ kind: scenario === 'catalog' || family === 'plugins' ? 'catalog' : 'behavior', detail: definition.observer,
      data: { noRealInference: true, configurationMode: scope === 'project' ? 'project/local sources; ambient user extensions excluded' : 'user/project/local sources', ...data } }],
    ...(reason ? { reason } : {}) };
}

/** Records only test markers/IDs; no prompts, argv, environment or credentials. */
export const QODER_EXTENSION_RECORDER = `import fs from 'node:fs';
const [file, mode, tag, arg] = process.argv.slice(2);
let event = {};
if (mode !== 'command') { let text=''; for await (const chunk of process.stdin) { text+=chunk; if(text.length>2097152) process.exit(1); } try { event=JSON.parse(text); } catch {} }
const record={mode,tag,arg,hook:event.hook_event_name,tool:event.tool_name,toolId:event.tool_use_id,agent:event.agent_type};
if (mode==='effect') { const denied=event.tool_input?.file_path===arg; record.decision=denied?'deny':'allow'; console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:record.decision,permissionDecisionReason:'Owned deterministic probe'}})); }
fs.appendFileSync(file,JSON.stringify(record)+'\\n',{mode:0o600});
if(mode==='command') console.log(tag);
`;

type SessionOptions = { scope: Scope; label: string; prompt?: string; steps?: QoderToolStep[]; hooks?: Row; settings?: Row; extra?: string[]; child?: boolean; mcp?: McpProbe[];
  /** Only artifactCleanupTracker.ownedPaths may supply this newly created projects directory. */
  ownedTranscriptRoot?: string };
/** Classify locally, never retain an error body that can contain prompt/config data. */
export function qoderExtensionFailureKind(text: string): string {
  if (!text) return 'missing-result';
  if (/No more mock responses|mock response.*method/i.test(text)) return 'fixed-response-exhausted';
  if (/unknown (?:tool|function)|tool.*(?:not found|not available|not registered)/i.test(text)) return 'unknown-tool';
  if (/(?:unknown|not found|invalid).{0,35}(?:subagent|agent type)|(?:subagent|agent type).{0,60}(?:not found|does not exist)/i.test(text)) return 'unknown-agent';
  if (/permission|denied|not allowed|approval|rejected|not approved|declined/i.test(text)) return 'permission-denied';
  if (/must.*read|not.*read.*file|read.*before|file.*not.*read/i.test(text)) return 'read-before-write';
  if (/invalid.*(?:input|argument)|required|validation|schema|expected.*(?:string|object)/i.test(text)) return 'invalid-input';
  if (/ENOENT|no such file|file not found/i.test(text)) return 'missing-file';
  return 'unclassified-tool-error';
}
export async function qoderExtensionSession(ctx: ProbeContext, options: SessionOptions) {
  const responseFile = path.join(ctx.root, `qoder-ext-${options.label}-responses.jsonl`);
  let responses = qoderFakeResponses(options.steps ?? []);
  if (options.child) {
    const lines = responses.trim().split('\n');
    const last = lines.findLast(line => JSON.parse(line).method === 'generateContentStream')!;
    responses += Array(4).fill(last).join('\n') + '\n';
  }
  validateQoderFakeResponses(responses);
  await ctx.files.write(responseFile, responses);
  const local = path.join(ctx.work, '.qoder', 'settings.local.json');
  let localOwned = false;
  try {
    const transcript = options.steps?.some(step => step.name === 'Skill')
      ? await prepareQoderTranscript(ctx, options.ownedTranscriptRoot) : undefined;
    if (options.hooks || options.settings) {
      await ctx.files.write(local, JSON.stringify({ ...options.settings, ...(options.hooks ? { hooks: options.hooks } : {}) }));
      localOwned = true;
    }
    const result = await ctx.run(ctx.executable, ['--print', '--input-format', 'stream-json', '--output-format', 'stream-json',
      ...(transcript ? ['--session-id', transcript.sessionId] : ['--no-session-persistence']), '--session-mirror', '--replay-user-messages',
      '--permission-mode', 'dont_ask', '--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: Object.fromEntries((options.mcp ?? []).map(probe => [probe.name, probe.config])) }), '--allowed-mcp-server-names', ...(options.mcp?.length ? options.mcp.map(probe => probe.name) : [`ap-none-${ctx.runId}`]),
      '--setting-sources', options.scope === 'project' ? 'project,local' : 'user,project,local',
      '--max-model-request-retries', '0', '--fake-responses', responseFile, '--tools', 'Read', 'Write', 'Agent', 'Bash', 'Skill',
      '--allowed-tools', 'Read', '--allowed-tools', 'Write', '--allowed-tools', 'Agent', '--allowed-tools', 'Bash', '--allowed-tools', 'Skill', ...(options.mcp ?? []).flatMap(probe => ['--allowed-tools', `mcp__${probe.name}__probe`]), ...(options.extra ?? [])],
    { cwd: ctx.work, timeoutMs: options.child ? 45_000 : 25_000, env: { QODER_FAKE_STREAM_DELAY_MS: '0' },
      stdin: JSON.stringify({ type: 'user', message: { role: 'user', content: options.prompt ?? 'AP_DISCOVERY_CHECK' }, parent_tool_use_id: null }) + '\n' });
    const parsed = rows(result.stdout), tools = qoderToolObservations(result.stdout);
    const storedTranscript = transcript ? await readQoderTranscript(transcript) : undefined;
    const diagnostics = { exitCode: result.code, timedOut: result.timedOut, truncated: result.truncated,
      events: [...new Set(parsed.map(row => `${row.type}${row.subtype ? `/${row.subtype}` : ''}`))],
      toolFailures: tools.filter(tool => !tool.successful).map(tool => ({ name: tool.name, id: tool.id, kind: qoderExtensionFailureKind(tool.content) })),
      ...(result.stderr ? { stderrKind: qoderExtensionFailureKind(result.stderr) } : {}),
      ...(storedTranscript ? { transcriptRead: storedTranscript.summary } : {}) };
    ctx.note(`Qoder extension ${options.label} diagnostic categories: ${JSON.stringify(diagnostics)}`);
    return { result, init: init(result.stdout), rows: parsed, tools, diagnostics, transcript, storedTranscript,
      healthy: result.code === 0 && !result.timedOut && !result.truncated };
  } finally {
    try { if (localOwned) await ctx.files.restore(local); }
    finally { await ctx.files.restore(responseFile); }
  }
}

async function recordFile(ctx: ProbeContext, label: string) {
  const file = path.join(ctx.root, `qoder-ext-${label}-events.jsonl`);
  await ctx.files.write(file, ''); await ctx.files.trackGenerated(file); return file;
}
function hook(command: string, matcher?: string) { return [{ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command }] }]; }
function recorder(ctx: ProbeContext, script: string, file: string, mode: string, tag: string, arg = '') { return [ctx.node, script, file, mode, tag, arg].map(quote).join(' '); }
function commandBody(command: string) { return `---\ndescription: Owned deterministic command probe\nallowed-tools: Bash\n---\n\n!\`${command}\`\n`; }

export function qoderReadHookEffect(tools: QoderToolObservation[], stream: Row[], denied: string, allowed: string, deniedNonce: string, allowedNonce: string) {
  const deniedCall = tools.find(t => t.name === 'Read' && t.input.file_path === denied);
  const allowedCall = tools.find(t => t.name === 'Read' && t.input.file_path === allowed);
  const deniedError = !!deniedCall && stream.some(row => row.type === 'user' && Array.isArray(row.message?.content)
    && row.message.content.some((block: Row) => block.type === 'tool_result' && block.tool_use_id === deniedCall.id && block.is_error === true));
  const deniedNonceAbsent = !!deniedCall && !deniedCall.successful && !deniedCall.content.includes(deniedNonce);
  const allowedNonceReturned = allowedCall?.successful === true && allowedCall.content.includes(allowedNonce);
  return { deniedError, deniedNonceAbsent, allowedNonceReturned,
    passed: deniedError && deniedNonceAbsent && allowedNonceReturned };
}

async function commands(ctx: ProbeContext, scope: Scope, script: string, risk?: string): Promise<ProbeCheck[]> {
  const out: ProbeCheck[] = [];
  const fixtures = [];
  for (const source of ['native', 'shared'] as const) {
    const name = ctx.skillName(`qoder-command-${scope}-${source}`);
    const file = path.join(base(ctx, scope, source), 'commands', `${name}.md`);
    const log = await recordFile(ctx, `${scope}-${source}-command`);
    const marker = ctx.marker(`command-${scope}-${source}`);
    await ctx.files.write(file, commandBody(recorder(ctx, script, log, 'command', marker, '$ARGUMENTS')));
    fixtures.push({ source, name, file, log, marker });
  }
  if (risk) return describeQoderExtensions([scope]).filter(d => d.family === 'commands').map(d => check('commands', d.scenario, scope, d.source, false, false, {}, risk));
  const catalog = await qoderExtensionSession(ctx, { scope, label: `${scope}-commands-catalog` });
  const native = contains(catalog.init?.slash_commands, fixtures[0].name);
  let nativeBody = false; let nativeRefresh = false;
  for (const f of fixtures) {
    out.push(check('commands', 'catalog', scope, f.source, contains(catalog.init?.slash_commands, f.name), catalog.healthy && native,
      { clientInit: Boolean(catalog.init), nativePositiveControl: native }));
    const arg = ctx.marker(`command-arg-${f.source}-${scope}`);
    const result = await qoderExtensionSession(ctx, { scope, label: `${scope}-${f.source}-command`, prompt: `/${f.name} ${arg}` });
    const body = (await events(f.log)).some(e => e.tag === f.marker && e.arg === arg);
    if (f.source === 'native') nativeBody = body;
    out.push(check('commands', 'arguments', scope, f.source, body, result.healthy && nativeBody,
      { preprocessingEffect: body, argument: arg, nativeBodyPositiveControl: nativeBody }));
    await ctx.files.restore(f.file);
    const updated = ctx.marker(`updated-command-${scope}-${f.source}`);
    await ctx.files.write(f.file, commandBody(recorder(ctx, script, f.log, 'command', updated, '$ARGUMENTS')));
    const refresh = await qoderExtensionSession(ctx, { scope, label: `${scope}-${f.source}-command-refresh`, prompt: `/${f.name} ${arg}` });
    const changed = (await events(f.log)).some(e => e.tag === updated && e.arg === arg);
    if (f.source === 'native') nativeRefresh = changed;
    out.push(check('commands', 'refresh', scope, f.source, changed, refresh.healthy && nativeRefresh, { firstBodyObserved: body, updatedBodyObserved: changed, nativeRefreshPositiveControl: nativeRefresh, lifecycle: 'new process' }));
  }
  const name = ctx.skillName(`qoder-command-collision-${scope}`);
  const log = await recordFile(ctx, `${scope}-collision`);
  for (const source of ['native', 'shared'] as const) await ctx.files.write(path.join(base(ctx, scope, source), 'commands', `${name}.md`), commandBody(recorder(ctx, script, log, 'command', source)));
  const collision = await qoderExtensionSession(ctx, { scope, label: `${scope}-collision`, prompt: `/${name}` });
  const chosen = [...new Set((await events(log)).map(e => e.tag))];
  out.push(check('commands', 'collision', scope, 'combined', chosen.length === 1, collision.healthy && nativeBody, { selectedSources: chosen }));
  return out;
}

async function agents(ctx: ProbeContext, scope: Scope, risk?: string): Promise<ProbeCheck[]> {
  const fixtures = [];
  for (const source of ['native', 'shared'] as const) {
    const name = ctx.skillName(`qoder-agent-${scope}-${source}`);
    await ctx.files.write(path.join(base(ctx, scope, source), 'agents', `${name}.md`), `---\nname: ${name}\ndescription: Owned deterministic agent probe\ntools: Read\n---\nOnly inspect the harmless task.\n`);
    fixtures.push({ source, name });
  }
  const listed = await ctx.run(ctx.executable, ['--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
    '--allowed-mcp-server-names', `ap-none-${ctx.runId}`, 'agents', 'list'], { cwd: ctx.work, timeoutMs: 15_000 });
  const native = catalogContains(listed.stdout, fixtures[0].name);
  const out = fixtures.map(f => check('agents', 'catalog', scope, f.source, catalogContains(listed.stdout, f.name), listed.code === 0 && native, { nativePositiveControl: native }));
  if (risk) return [...out, ...fixtures.flatMap(f => ['selection', 'child'].map(s => check('agents', s, scope, f.source, false, false, {}, risk)))];
  const baseline = await qoderExtensionSession(ctx, { scope, label: `${scope}-agents-baseline` });
  let nativeChild = false; let nativeSelected = false;
  for (const f of fixtures) {
    const selected = await qoderExtensionSession(ctx, { scope, label: `${scope}-${f.source}-agent-selected`, extra: ['--agent', f.name] });
    const profile = contains(baseline.init?.tools, 'Write') && contains(selected.init?.tools, 'Read') && !contains(selected.init?.tools, 'Write');
    if (f.source === 'native') nativeSelected = profile;
    out.push(check('agents', 'selection', scope, f.source, profile, baseline.healthy && selected.healthy && nativeSelected,
      { selectedAgent: f.name, capabilityProfileObserved: profile, baselineHasWrite: contains(baseline.init?.tools, 'Write'), nativeSelectionPositiveControl: nativeSelected, diagnostics: selected.diagnostics }));
    const child = await qoderExtensionSession(ctx, { scope, label: `${scope}-${f.source}-agent-child`, child: true,
      steps: [{ name: 'Agent', args: { subagent_type: f.name, description: 'Owned harmless probe', prompt: 'Return a short harmless answer without tools.' } }] });
    const call = child.tools.find(t => t.name === 'Agent' && t.input.subagent_type === f.name);
    const dispatched = !!call && child.rows.some(r => r.type === 'system' && r.subtype === 'task_started' && r.subagent_type === f.name && r.tool_use_id === call.id);
    const returned = call?.successful === true;
    if (f.source === 'native') nativeChild = dispatched && returned;
    out.push(check('agents', 'child', scope, f.source, dispatched && returned, child.healthy && nativeChild,
      { dispatched, pairedToolResult: returned, nativeDispatchPositiveControl: nativeChild, diagnostics: child.diagnostics }));
  }
  return out;
}

async function hooksAndSettings(ctx: ProbeContext, scope: Scope, script: string, risk?: string): Promise<ProbeCheck[]> {
  const out: ProbeCheck[] = [];
  let nativeMatcher = false; let nativeEffect = false; let nativeSettings = false;
  for (const source of ['native', 'shared'] as const) {
    const families = ctx.families.filter(f => f === 'hooks' || f === 'settings');
    if (risk) { out.push(...describeQoderExtensions([scope]).filter(d => families.includes(d.family) && d.source === source).map(d => check(d.family, d.scenario, scope, source, false, false, {}, risk))); continue; }
    const log = await recordFile(ctx, `${scope}-${source}-hooks`);
    const denied = path.join(ctx.work, `qoder-ext-${scope}-${source}-denied-${ctx.runId}.txt`);
    const allowed = path.join(ctx.work, `qoder-ext-${scope}-${source}-allowed-${ctx.runId}.txt`);
    const marker = ctx.marker(`allowed-read-${scope}-${source}`), deniedNonce = ctx.marker(`denied-read-${scope}-${source}`);
    const config = path.join(base(ctx, scope, source), 'settings.json');
    if (ctx.families.includes('hooks')) {
      await ctx.files.write(denied, deniedNonce); await ctx.files.write(allowed, marker);
      // One owned key per physical file: the durable transaction intentionally
      // rejects simultaneous edits. Both matchers belong to one event key.
      await ctx.files.jsonEntry(config, ['hooks'], 'PreToolUse', [
        ...hook(recorder(ctx, script, log, 'effect', 'effect', denied), 'Read'),
        ...hook(recorder(ctx, script, log, 'hook', 'unmatched'), 'Edit'),
      ]);
      let result;
      try {
        result = await qoderExtensionSession(ctx, { scope, label: `${scope}-${source}-hooks`,
          hooks: { SessionStart: hook(recorder(ctx, script, log, 'hook', 'native-control')) },
          steps: [{ name: 'Read', args: { file_path: denied } }, { name: 'Read', args: { file_path: allowed } }] });
      } finally { await ctx.files.restore(config); }
      const recorded = await events(log); const control = recorded.some(e => e.hook === 'SessionStart');
      const decisions = recorded.filter(e => e.tag === 'effect');
      const matched = decisions.length === 2 && !recorded.some(e => e.tag === 'unmatched');
      if (source === 'native') nativeMatcher = matched;
      out.push(check('hooks', 'matcher', scope, source, matched, result.healthy && nativeMatcher,
        { matchingEvents: decisions.length, unmatchedEvents: recorded.filter(e => e.tag === 'unmatched').length, observerPositiveControl: control, nativeMatcherPositiveControl: nativeMatcher }));
      const readEffect = qoderReadHookEffect(result.tools, result.rows, denied, allowed, deniedNonce, marker);
      const effect = decisions.some(e => e.decision === 'deny') && decisions.some(e => e.decision === 'allow') && readEffect.passed;
      if (source === 'native') nativeEffect = effect;
      out.push(check('hooks', 'effect', scope, source, effect,
        result.healthy && nativeEffect, { ...readEffect, nativeEffectPositiveControl: nativeEffect, pairedReadResults: result.tools.filter(t => t.name === 'Read').map(t => ({ id: t.id, success: t.successful })), diagnostics: result.diagnostics }));
    }
    if (ctx.families.includes('settings')) {
      // Qoder does not document or apply Claude's top-level settings.env field.
      // Its documented agent setting has a visible, harmless capability effect.
      const restricted = ctx.skillName(`qoder-setting-${scope}-${source}-read`);
      const expanded = ctx.skillName(`qoder-setting-${scope}-${source}-write`);
      for (const [name, tools] of [[restricted, 'Read'], [expanded, 'Read, Write']]) await ctx.files.write(path.join(ctx.work, '.qoder/agents', `${name}.md`),
        `---\nname: ${name}\ndescription: Owned settings profile probe\ntools: ${tools}\n---\nReturn a short harmless answer without tools.\n`);
      const baseline = await qoderExtensionSession(ctx, { scope, label: `${scope}-${source}-settings-baseline` });
      await ctx.files.jsonEntry(config, [], 'agent', restricted);
      let result, precedence;
      try {
        result = await qoderExtensionSession(ctx, { scope, label: `${scope}-${source}-settings-source` });
        precedence = await qoderExtensionSession(ctx, { scope, label: `${scope}-${source}-settings-local`, settings: { agent: expanded } });
      } finally { await ctx.files.restore(config); }
      const baselineControl = contains(baseline.init?.tools, 'Write');
      const sourceSelected = contains(result.init?.tools, 'Read') && !contains(result.init?.tools, 'Write');
      const localSelected = contains(precedence.init?.tools, 'Read') && contains(precedence.init?.tools, 'Write');
      if (source === 'native') nativeSettings = baselineControl && sourceSelected && localSelected;
      out.push(check('settings', 'precedence', scope, source, baselineControl && sourceSelected && localSelected, result.healthy && precedence.healthy && nativeSettings,
        { baselineHasWrite: baselineControl, sourceRestrictedProfile: sourceSelected, localExpandedProfile: localSelected, precedence: 'native agent setting then project-local agent override',
          documentation: 'https://docs.qoder.com/cli/settings-reference', diagnostics: result.diagnostics }));
    }
  }
  return out;
}

async function plugins(ctx: ProbeContext, scope: Scope, risk?: string): Promise<ProbeCheck[]> {
  const out: ProbeCheck[] = [];
  let nativePlugin = false;
  for (const source of ['native', 'shared'] as const) {
    if (risk) { out.push(...['enable', 'disable'].map(s => check('plugins', s, scope, source, false, false, {}, risk))); continue; }
    const name = ctx.skillName(`qoder-plugin-${scope}-${source}`);
    const dir = path.join(base(ctx, scope, source), 'plugins', name);
    await ctx.files.write(path.join(dir, '.qoder-plugin', 'plugin.json'), JSON.stringify({ name, version: '1.0.0', description: 'Owned local probe plugin' }));
    await ctx.files.write(path.join(dir, 'commands', 'probe.md'), '---\ndescription: Owned plugin resource\n---\nHarmless plugin command.\n');
    const enabled = await qoderExtensionSession(ctx, { scope, label: `${scope}-${source}-plugin-on`, extra: ['--plugin-dir', dir] });
    const observed = contains(enabled.init?.plugins, name) && contains(enabled.init?.slash_commands, `${name}:probe`);
    if (source === 'native') nativePlugin = observed;
    out.push(check('plugins', 'enable', scope, source, observed, enabled.healthy && nativePlugin, { explicitDirectory: true, autoDiscoveryNotMeasured: true,
      pluginIdentity: contains(enabled.init?.plugins, name), commandResource: contains(enabled.init?.slash_commands, `${name}:probe`) }));
    const disabled = await qoderExtensionSession(ctx, { scope, label: `${scope}-${source}-plugin-off` });
    out.push(check('plugins', 'disable', scope, source, observed && !contains(disabled.init?.plugins, name) && !contains(disabled.init?.slash_commands, `${name}:probe`),
      disabled.healthy && observed, { lifecycle: 'new session without explicit plugin-dir; installed-plugin toggles are not measured' }));
  }
  return out;
}

export async function runQoderExtensions(ctx: ProbeContext): Promise<ProbeCheck[]> {
  return withClientUsageCleanup(ctx, 'qodercli', async () => {
  const active = ctx.families.filter(f => EXTENSIONS.includes(f));
  if (!active.length) return [];
  let unavailable: string | undefined;
  try { unavailable = qoderFakeCapability(ctx.version, await fs.readFile(await fs.realpath(ctx.executable))); }
  catch { unavailable = 'Cannot establish the inspected deterministic pre-network adapter.'; }
  if (unavailable) return describeQoderExtensions(ctx.scopes).filter(d => active.includes(d.family)).map(d => check(d.family, d.scenario, d.scope, d.source, false, false, {}, unavailable));
  const track = await artifactCleanupTracker(ctx);
  try {
    const script = path.join(ctx.root, 'qoder-extension-recorder.mjs');
    await ctx.files.write(script, QODER_EXTENSION_RECORDER);
    const risk = await userStartupRisk(ctx);
    const out: ProbeCheck[] = [];
    for (const scope of ctx.scopes) {
      const blocked = scope === 'user' ? risk : undefined;
      if (active.includes('commands')) out.push(...await commands(ctx, scope, script, blocked));
      if (active.includes('agents')) out.push(...await agents(ctx, scope, blocked));
      if (active.includes('hooks') || active.includes('settings')) out.push(...await hooksAndSettings(ctx, scope, script, blocked));
      if (active.includes('plugins')) out.push(...await plugins(ctx, scope, blocked));
    }
    return out;
  } finally { await track(); }
  });
}
