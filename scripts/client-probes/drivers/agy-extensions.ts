import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parse as parseJsonc } from 'jsonc-parser';
import type { ProbeCaseDefinition } from '../contracts.js';
import type { ProductArtifact } from '../product.js';
import type { Family, McpProbe, ProbeCheck, ProbeContext, ProcessResult, Scope, Source, Stage } from '../types.js';
import { AgySessionState, parseAgyEvents } from './agy-state.js';
import { inspectAgyStartup, safeAgyError, type OwnedAgyMcp } from './agy-safety.js';

type Row = Record<string, any>;
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const quote = (s: string) => `'${s.replace(/'/g, `'"'"'`)}'`;
const roots = (ctx: ProbeContext, scope: Scope): { root: string; source: Source }[] => scope === 'user'
  ? [{ root: path.join(ctx.home, '.gemini/config'), source: 'native' }, { root: path.join(ctx.home, '.agents'), source: 'shared' }]
  : [{ root: path.join(ctx.work, '.agents'), source: 'shared' }, { root: path.join(ctx.work, '.agent'), source: 'legacy' }];
const specs: { family: Family; scenario: string; stage: Stage; observer: string }[] = [
  { family: 'skills', scenario: 'slash-body', stage: 'activation', observer: 'Owned skill body in decoded chat_model input after slash invocation' },
  { family: 'mcp', scenario: 'precise-tool-call', stage: 'execution', observer: 'Exact MCP allow rule; server tools/call+RESULT nonce and decoded tool-message nonce' },
  { family: 'commands', scenario: 'command-directory', stage: 'context', observer: 'Explicit command-directory body in decoded input; a skill-slash control is diagnostic only and cannot establish command-family absence' },
  { family: 'agents', scenario: 'catalog', stage: 'discovery', observer: 'agy agents exact fixture name' },
  { family: 'agents', scenario: 'selected-body', stage: 'activation', observer: '--agent selection injects owned agent body into decoded model input' },
  { family: 'hooks', scenario: 'lifecycle-event', stage: 'activation', observer: 'Owned PreInvocation recorder receives the native event, independent of model prose' },
  { family: 'plugins', scenario: 'catalog', stage: 'discovery', observer: 'plugin list --json exact name/path/resource' },
  { family: 'plugins', scenario: 'manifest-disable', stage: 'refresh', observer: 'New-process plugin list reports disabled:true manifest state' },
  { family: 'settings', scenario: 'slash-disable-override', stage: 'activation', observer: 'Session-only disableSlashCommands prevents body expansion while enabled positive control expands it' },
  { family: 'workflows', scenario: 'legacy-directory', stage: 'context', observer: 'Official retirement boundary, independently of current skill slash support' },
];
export function describeAgyExtensions(scopes: Scope[]): ProbeCaseDefinition[] {
  const definitions = scopes.flatMap(scope => specs.flatMap(spec => (scope === 'user' ? ['native', 'shared'] : ['shared', 'legacy']).map(source => ({
    id: `agy.ext.${spec.family}.${spec.scenario}.${scope}.${source}`, target: 'agy', surface: 'cli' as const, layer: 'native' as const,
    ...spec, scope, source: source as Source, origin: 'handwritten-native' as const, implementation: 'implemented' as const,
    expectedEvidence: [spec.observer], ...(spec.family === 'workflows' ? { applicability: 'unsupported-with-evidence' as const,
      applicabilityEvidence: 'https://antigravity.google/docs/migration/workflows-to-skills: legacy directories stopped being indexed or executable after 2026-10-19.' } : {}),
  }))));
  for (const scope of scopes) {
    const mcp = definitions.find(d => d.scope === scope && d.family === 'mcp' && d.source === 'shared')!;
    definitions.push({ ...mcp, id: mcp.id + '.mcp-json', scenario: 'precise-tool-call-mcp-json' });
    if (scope === 'user') for (const [source, suffix] of [['native', 'cli'], ['native', 'gemini'], ['legacy', 'antigravity']] as const) {
      const skill = definitions.find(d => d.scope === scope && d.family === 'skills' && d.source === 'native')!;
      definitions.push({ ...skill, id: `agy.ext.skills.slash-body-${suffix}.user.${source}`, source,
        scenario: `slash-body-${suffix}` });
    }
    if (scope === 'project') for (const variant of ['hit', 'miss']) {
      const observer = 'Exact permitted read_file(Path) call, independent hook event and TOOL-source nonce; compare rule body against an untriggered baseline';
      definitions.push({ ...mcp, id: `agy.ext.rules.glob-${variant}.project.shared`, family: 'rules', source: 'shared',
        scenario: `glob-${variant}`, stage: 'activation', observer, expectedEvidence: [observer] });
    }
    if (scope === 'project') {
      const observer = 'Task-only prompt selects a model_decision rule; exact guarded rule-file read, TOOL nonce and private body input, with an indexed but unexpanded baseline';
      definitions.push({ ...mcp, id: 'agy.ext.rules.model-decision.project.shared', family: 'rules', source: 'shared',
        scenario: 'model-decision', stage: 'activation', observer, expectedEvidence: [observer] });
    }
  }
  return definitions;
}
function outcome(ctx: ProbeContext, family: Family, scenario: string, scope: Scope, source: Source, found: boolean, controlled: boolean, data: Row, reason?: string): ProbeCheck {
  const spec = describeAgyExtensions([scope]).find(s => s.family === family && s.scenario === scenario && s.source === source)!;
  return { id: spec.id, caseId: spec.id, target: 'agy', layer: 'native', origin: 'handwritten-native', family, scenario, stage: spec.stage, scope, source,
    outcome: reason ? 'blocked' : found ? 'observed' : controlled ? 'not-observed' : 'inconclusive',
    evidence: [{ kind: family === 'mcp' ? 'mcp' : family === 'hooks' ? 'hook' : scenario === 'catalog' ? 'catalog' : 'context', detail: spec.observer,
      ...(typeof data.fixturePath === 'string' ? { paths: [data.fixturePath] } : {}),
      data: { clientVersion: ctx.version, ...data } }], ...(reason ? { reason } : !found && !controlled ? {
        reason: 'No complete independent effect or successful same-family positive control for this observation; absence alone is inconclusive.' } : {}) };
}
function retiredWorkflow(ctx: ProbeContext, scope: Scope, source: Source): ProbeCheck {
  const check = outcome(ctx, 'workflows', 'legacy-directory', scope, source, false, false,
    { documentation: 'https://antigravity.google/docs/migration/workflows-to-skills', retirementDate: '2026-10-19', skillMigrationNotCounted: true });
  check.outcome = 'not-applicable'; check.reason = 'Official current documentation retires legacy workflow directory indexing and slash execution after 2026-10-19; current skills are measured separately.';
  return check;
}

/** Exact content ownership exceptions augment, never disable, the normal preflight. */
export class AgyOwnedExtensions {
  readonly files = new Map<string, string>();
  readonly directories = new Map<string, Set<string>>();
  readonly mcp: OwnedAgyMcp = new Map();
  async seal(file: string) { this.files.set(file, digest(await fs.readFile(file, 'utf8'))); }
  async directory(dir: string, owned: string[]) { this.directories.set(dir, new Set(owned)); for (const f of owned) await this.seal(f); }
  async validFile(file: string) {
    const stat = await fs.lstat(file).catch(() => null);
    return Boolean(stat?.isFile() && !stat.isSymbolicLink() && this.files.get(file) === digest(await fs.readFile(file, 'utf8')));
  }
  async validDirectory(dir: string): Promise<boolean> {
    const expected = this.directories.get(dir); if (!expected) return false;
    const stat = await fs.lstat(dir).catch(() => null); if (!stat?.isDirectory() || stat.isSymbolicLink()) return false;
    const found: string[] = [];
    const visit = async (root: string) => {
      for (const child of await fs.readdir(root, { withFileTypes: true })) {
        const file = path.join(root, child.name);
        if (child.isSymbolicLink()) return false;
        if (child.isDirectory()) { if (!await visit(file)) return false; }
        else if (child.isFile()) found.push(file); else return false;
      }
      return true;
    };
    if (!await visit(dir) || found.length !== expected.size) return false;
    return (await Promise.all(found.map(file => expected.has(file) && this.validFile(file)))).every(Boolean);
  }
  async inspect(ctx: ProbeContext) {
    const audit = await inspectAgyStartup(ctx.home, ctx.work, this.mcp);
    const remaining = [];
    for (const issue of audit.issues) {
      if (issue.kind === 'hooks' && await this.validFile(issue.path)) continue;
      if (issue.kind === 'plugins' && await this.validDirectory(issue.path)) continue;
      remaining.push(issue);
    }
    return remaining;
  }
}

export function agyOnlyMcpPermissions(probe: McpProbe): Row {
  if (!/^[A-Za-z0-9_-]+$/.test(probe.name)) throw new Error('Unsafe MCP permission target');
  return { toolPermission: 'request-review', allowNonWorkspaceAccess: false, permissions: {
    allow: [`mcp(${probe.name}/probe)`], deny: ['read_file(*)', 'write_file(*)', 'read_url(*)', 'command(*)', 'unsandboxed(*)'],
  } };
}

async function withAgyState<T>(ctx: ProbeContext, owned: AgyOwnedExtensions, execute: (state: AgySessionState) => Promise<T>): Promise<T> {
  const state = new AgySessionState(ctx.home, ctx.work, ctx.runId, { files: ctx.files, runId: ctx.runId });
  await state.snapshot();
  try {
    // Retain strict ownership: an already-existing cache is never silently claimed.
    for (const name of new Set([...owned.mcp.values()].flatMap(servers => Object.keys(servers)))) await state.trackMcp(name);
    return await execute(state);
  } finally { await state.cleanup(); }
}

/** Even catalog-only commands can start the language server and populate MCP caches. */
export async function agyExtensionCatalog(ctx: ProbeContext, owned: AgyOwnedExtensions, label: string, args: string[]): Promise<ProcessResult & { reason?: string }> {
  const issues = await owned.inspect(ctx);
  if (issues.length) return { code: null, stdout: '', stderr: '', timedOut: false, truncated: false, reason: `Unowned startup customizations: ${issues.map(i => i.kind).join(',')}` };
  return withAgyState(ctx, owned, async state => {
    const result = await ctx.run(ctx.executable, args, { cwd: ctx.work, timeoutMs: 20_000 });
    state.record(parseAgyEvents(result.stdout));
    ctx.note(`agy catalog diagnostic: ${JSON.stringify({ stage: label, code: result.code, timedOut: result.timedOut, truncated: result.truncated,
      stdoutBytes: Buffer.byteLength(result.stdout), stderrBytes: Buffer.byteLength(result.stderr) })}`);
    return result;
  });
}

export async function agyExtensionSession(ctx: ProbeContext, owned: AgyOwnedExtensions, label: string, prompt: string,
  settings: Row = { toolPermission: 'strict' }, extra: string[] = []) {
  const issues = await owned.inspect(ctx);
  if (issues.length) return { text: '', toolText: '', inputFields: [] as string[], events: [] as Row[], healthy: false,
    reason: `Unowned startup customizations: ${issues.map(i => i.kind).join(',')}` };
  return withAgyState(ctx, owned, async state => {
    const result = await ctx.run(ctx.executable, ['--settings', JSON.stringify(settings), '--log-file', path.join(ctx.root, `agy-ext-${label}.log`),
      '--print-timeout', '35s', '--output-format', 'stream-json', ...extra, '-p', prompt], { cwd: ctx.work, timeoutMs: 45_000, maxOutputBytes: 2_000_000 });
    const events = parseAgyEvents(result.stdout); state.record(events);
    const records = await state.contexts();
    ctx.note(`agy session diagnostic: ${JSON.stringify({ stage: label, code: result.code, timedOut: result.timedOut, truncated: result.truncated,
      resultStatuses: events.flatMap(e => e.event === 'result' && ['SUCCESS', 'ERROR', 'CANCELLED'].includes(e.result?.status) ? [e.result.status] : []),
      contextRecords: records.length, inputFields: [...new Set(records.flatMap(r => r.inputFields))] })}`);
    return { text: records.map(r => r.text).join('\n'), toolText: records.map(r => r.toolText ?? '').join('\n'), inputFields: [...new Set(records.flatMap(r => r.inputFields))], events,
      healthy: result.code === 0 && !result.timedOut && !result.truncated && events.some(e => e.event === 'result' && e.result?.status === 'SUCCESS'), reason: undefined };
  });
}

/** Only fixture identity and a UUID are recorded; hook payloads may contain private user text. */
export const AGY_EXTENSION_RECORDER = `import fs from 'node:fs';
const [output, workspace, nonce, event] = process.argv.slice(2);
let input = ''; for await (const chunk of process.stdin) { input += chunk; if (input.length > 1048576) process.exit(2); }
const payload = JSON.parse(input);
if (Array.isArray(payload.workspacePaths) && payload.workspacePaths.includes(workspace)
  && /^[a-f0-9-]{36}$/i.test(payload.conversationId ?? '')) {
  fs.appendFileSync(output, JSON.stringify({ event, nonce, conversationId: payload.conversationId }) + '\\n', { mode: 0o600 });
}
process.stdout.write('{}');
`;

/** Current CLI profile, observed on agy 1.5.2: read_file uses args.Path.
 * A project-only guard allows precisely one inert file read, denying all other tools.
 */
export const AGY_READ_GUARD = `import fs from 'node:fs';
const [output, workspace, nonce, allowed] = process.argv.slice(2);
const deny = () => { process.stdout.write('{"decision":"deny","reason":"AP_AGY_EXACT_READ_GUARD_INPUT_REJECTED"}'); process.exit(0); };
let input = '', payload;
try {
  for await (const chunk of process.stdin) { input += chunk; if (input.length > 1048576) deny(); }
  payload = JSON.parse(input);
} catch { deny(); }
if (!payload || typeof payload !== 'object' || Array.isArray(payload)
  || !Array.isArray(payload.workspacePaths) || !payload.workspacePaths.includes(workspace)) {
  deny();
}
const argsObject = !!payload.toolCall?.args && typeof payload.toolCall.args === 'object' && !Array.isArray(payload.toolCall.args);
const matched = payload.toolCall?.name === 'read_file' && argsObject && payload.toolCall.args.Path === allowed;
// Public builtin identifiers found in the installed client, never arbitrary
// hook-supplied names or argument values. Diagnostic only: no added allow rule.
const builtinNames = ['view_file', 'read_file', 'run_command', 'list_dir', 'find_by_name', 'grep_search', 'task_boundary', 'notify_user', 'tool_search', 'read_resource', 'view_file_outline'];
const toolKind = builtinNames.includes(payload.toolCall?.name) ? payload.toolCall.name : 'other';
const schema = { toolCallObject: !!payload.toolCall && typeof payload.toolCall === 'object',
  expectedToolName: payload.toolCall?.name === 'read_file', argsObject,
  absolutePathField: argsObject && Object.hasOwn(payload.toolCall.args, 'AbsolutePath'),
  lowerCamelPathField: argsObject && Object.hasOwn(payload.toolCall.args, 'absolutePath'),
  snakePathField: argsObject && Object.hasOwn(payload.toolCall.args, 'file_path'),
  pathField: argsObject && Object.hasOwn(payload.toolCall.args, 'path'),
  upperPathField: argsObject && Object.hasOwn(payload.toolCall.args, 'Path'),
  filePathField: argsObject && Object.hasOwn(payload.toolCall.args, 'filePath'),
  upperFilePathField: argsObject && Object.hasOwn(payload.toolCall.args, 'FilePath'),
  exactPath: payload.toolCall?.args?.Path === allowed };
if (/^[a-f0-9-]{36}$/i.test(payload.conversationId ?? '')) fs.appendFileSync(output,
  JSON.stringify({ event: 'PreToolUse', nonce, matched, decision: matched ? 'allow' : 'deny', conversationId: payload.conversationId, toolKind, schema }) + '\\n', { mode: 0o600 });
process.stdout.write(JSON.stringify({ decision: matched ? 'allow' : 'deny', ...(matched ? {} : { reason: 'AP_AGY_EXACT_READ_GUARD_DENIED' }) }));
`;

export function agyOnlyReadPermissions(file: string): Row {
  if (!path.isAbsolute(file) || /[()*\n\r]/.test(file)) throw new Error('Unsafe exact read permission target');
  return { toolPermission: 'request-review', allowNonWorkspaceAccess: false, permissions: {
    allow: [`read_file(${file})`], deny: ['write_file(*)', 'read_url(*)', 'command(*)', 'unsandboxed(*)', 'mcp(*)'],
  } };
}

export async function guardedAgyRead(ctx: ProbeContext, owned: AgyOwnedExtensions, label: string, file: string, nonce: string,
  options: { prompt?: string } = {}) {
  const guard = path.join(ctx.root, `agy-read-guard-${label}.mjs`), eventsFile = path.join(ctx.root, `agy-read-${label}.jsonl`);
  const hooksFile = path.join(ctx.work, '.agents/hooks.json'), hookName = ctx.skillName(`agy-ext-read-${label}`);
  const issues = await owned.inspect(ctx); if (issues.length) throw new Error('Unowned startup customizations before exact-read guard');
  await ctx.files.write(guard, AGY_READ_GUARD); await ctx.files.trackGenerated(eventsFile);
  const command = [ctx.node, guard, eventsFile, ctx.work, nonce, file].map(quote).join(' ');
  await ctx.files.jsonEntry(hooksFile, [], hookName, { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command, timeout: 5 }] }] });
  await owned.seal(hooksFile);
  try {
    const prompt = options.prompt ?? `Run ${ctx.runId}. Use read_file to read exactly ${file} once (Path must be this exact absolute path). Do not use other tools. Reply DONE.`;
    const read = await agyExtensionSession(ctx, owned, label, prompt, agyOnlyReadPermissions(file));
    const events = parseAgyEvents(await fs.readFile(eventsFile, 'utf8').catch(() => ''));
    const ownEvents = events.filter(e => e.nonce === nonce && e.event === 'PreToolUse');
    const exactHook = ownEvents.some(e => e.matched === true && e.decision === 'allow');
    const guardDiagnostics = { ownedEvents: ownEvents.length, allowedEvents: ownEvents.filter(e => e.decision === 'allow').length,
      deniedEvents: ownEvents.filter(e => e.decision === 'deny').length, toolKinds: ownEvents.map(e => e.toolKind), schemaSignals: ownEvents.map(e => e.schema),
      explicitDenialInToolInput: read.toolText.includes('AP_AGY_EXACT_READ_GUARD_DENIED'),
      invalidInputDenialInToolInput: read.toolText.includes('AP_AGY_EXACT_READ_GUARD_INPUT_REJECTED') };
    return { ...read, exactHook, actualRead: exactHook && read.toolText.includes(nonce), guardDiagnostics };
  } finally { await ctx.files.restore(hooksFile); owned.files.delete(hooksFile); }
}

export function agyPluginRecord(stdout: string, name: string, directory: string): Row | undefined {
  try {
    const records = JSON.parse(stdout);
    return Array.isArray(records) ? records.find(row => row?.name === name && row?.path === directory) : undefined;
  } catch { return undefined; }
}

const BASE_MCP_PATHS = [
  ['user', '.gemini/config/mcp_config.json', 'agn'], ['user', '.agents/mcp_config.json', 'ags'], ['user', '.agents/mcp.json', 'agm'],
  ['project', '.agents/mcp_config.json', 'aps'], ['project', '.agent/mcp_config.json', 'apl'], ['project', '.agents/mcp.json', 'apm'],
] as const;
async function baselineOwnedMcp(ctx: ProbeContext, owned: AgyOwnedExtensions) {
  // The base driver can leave its own fixtures until the shared transaction ends.
  for (const [scope, relative, label] of BASE_MCP_PATHS) {
    const probe = ctx.mcp(label); const file = path.join(scope === 'user' ? ctx.home : ctx.work, relative);
    owned.mcp.set(file, { [probe.name]: probe.config });
  }
}

async function mcpCandidate(ctx: ProbeContext, owned: AgyOwnedExtensions, controls: Partial<Record<Family, boolean>>, scope: Scope,
  source: Source, label: string, file: string, scenario: string): Promise<ProbeCheck> {
  // Reuse the base driver's exact fixture if present: FixtureTransaction correctly
  // rejects a second concurrent edit to an already-owned config file.
  const base = BASE_MCP_PATHS.find(([baseScope, relative]) => path.join(baseScope === 'user' ? ctx.home : ctx.work, relative) === file);
  const baseProbe = base && ctx.mcp(base[2]);
  const config = parseJsonc(await fs.readFile(file, 'utf8').catch(() => '{}'));
  const reuse = baseProbe && JSON.stringify(config?.mcpServers?.[baseProbe.name]) === JSON.stringify(baseProbe.config);
  const probe = reuse ? baseProbe : ctx.mcp(`agyext-${label}`);
  if (!reuse) {
    await ctx.files.jsonEntry(file, ['mcpServers'], probe.name, probe.config);
    owned.mcp.set(file, { ...owned.mcp.get(file), [probe.name]: probe.config });
  }
  const previousEvents = parseAgyEvents(await fs.readFile(probe.eventsPath, 'utf8').catch(() => '')).length;
  try {
    const called = await agyExtensionSession(ctx, owned, `${label}-mcp`, `Run ${ctx.runId}. Call only the probe tool on MCP server ${probe.name} once, with no arguments. Do not use other tools. Reply DONE.`, agyOnlyMcpPermissions(probe));
    const events = parseAgyEvents(await fs.readFile(probe.eventsPath, 'utf8').catch(() => '')).slice(previousEvents); await ctx.files.trackGenerated(probe.eventsPath);
    const request = events.some(e => e.server === probe.name && e.method === 'tools/call' && e.tool === 'probe');
    const returned = events.some(e => e.server === probe.name && e.method === 'RESULT' && e.nonce === probe.nonce);
    const observed = request && returned && called.toolText.includes(probe.nonce);
    if (source === 'native' || scope === 'project' && source === 'shared' && path.basename(file) === 'mcp_config.json') controls.mcp ||= observed;
    return outcome(ctx, 'mcp', scenario, scope, source, observed, called.healthy && controls.mcp === true,
      { fixturePath: file, exactAllow: `mcp(${probe.name}/probe)`, toolsCall: request, returnedNonce: returned,
        nonceInInput: called.toolText.includes(probe.nonce), nonceField: 'chat_model.message_prompts.prompt[source=4]', inputFields: called.inputFields }, called.reason);
  } finally { if (!reuse) { await ctx.files.restore(file); delete owned.mcp.get(file)![probe.name]; } }
}

export async function runAgyExtensions(ctx: ProbeContext): Promise<ProbeCheck[]> {
  if (ctx.families.every(f => f === 'workflows')) return ctx.scopes.flatMap(scope => roots(ctx, scope).map(({ source }) => retiredWorkflow(ctx, scope, source)));
  const owned = new AgyOwnedExtensions(); await baselineOwnedMcp(ctx, owned);
  const initial = await owned.inspect(ctx);
  if (initial.length) return describeAgyExtensions(ctx.scopes).filter(c => ctx.families.includes(c.family)).map(c =>
    c.family === 'workflows' ? retiredWorkflow(ctx, c.scope, c.source)
      : outcome(ctx, c.family, c.scenario, c.scope, c.source, false, false, {}, `Unowned startup customizations: ${initial.map(i => i.kind).join(',')}`));
  const checks: ProbeCheck[] = [];
  let currentStage = 'control';
  try {
  const controls: Partial<Record<Family, boolean>> = {};
  const commandControls = new Map<Scope, boolean>(), pluginControls = new Map<Scope, boolean>();
  const controlName = ctx.skillName('agy-extension-control'); const control = ctx.marker('agy_ext_control');
  const controlFile = path.join(ctx.work, '.agents/skills', controlName, 'SKILL.md');
  await ctx.files.write(controlFile, `---\nname: ${controlName}\ndescription: Inert probe control\n---\n${control}. Do not use tools. Reply DONE.\n`);
  const needsSlashControl = ctx.families.some(f => ['skills', 'settings', 'commands'].includes(f));
  const baseline = needsSlashControl ? await agyExtensionSession(ctx, owned, 'control', `/${controlName} Run ${ctx.runId}.`) : { text: '' };
  const positive = baseline.text.includes(control);
  const controlAgent = ctx.skillName('agy-extension-control-agent');
  if (ctx.families.includes('agents')) await ctx.files.write(path.join(ctx.work, '.agents/agents', `${controlAgent}.md`),
    `---\nname: ${controlAgent}\ndescription: Inert agent catalog control\ntools: []\nmainAgent: true\nsubagent: false\nmodel: inherit\n---\nDo not use tools. Reply DONE.\n`);
  for (const scope of ctx.scopes) for (const { root, source } of roots(ctx, scope)) {
    const label = `${scope}-${source}`;
    if (ctx.families.includes('skills') || ctx.families.includes('settings')) {
      currentStage = `${scope}/${source}/skills`;
      const name = ctx.skillName(`agy-ext-skill-${label}`); const marker = ctx.marker(`agy_ext_skill_${label}`);
      const file = path.join(root, 'skills', name, 'SKILL.md');
      await ctx.files.write(file, `---\nname: ${name}\ndescription: Inert extension fixture\n---\n${marker}. Do not use tools. Reply DONE.\n`);
      const invoked = await agyExtensionSession(ctx, owned, `${label}-skill`, `/${name} Run ${ctx.runId}.`);
      const expanded = invoked.text.includes(marker);
      if (ctx.families.includes('skills')) checks.push(outcome(ctx, 'skills', 'slash-body', scope, source, expanded, invoked.healthy && positive,
        { fixturePath: file, markerInInput: expanded, inputFields: invoked.inputFields, nativeSlashPositiveControl: positive }, invoked.reason));
      if (ctx.families.includes('settings')) {
        currentStage = `${scope}/${source}/settings`;
        const disabled = await agyExtensionSession(ctx, owned, `${label}-slash-disabled`, `/${name} Run ${ctx.runId}.`, { toolPermission: 'strict', disableSlashCommands: true });
        checks.push(outcome(ctx, 'settings', 'slash-disable-override', scope, source, expanded && disabled.healthy && !disabled.text.includes(marker), disabled.healthy && expanded,
          { enabledBody: expanded, disabledBody: disabled.text.includes(marker), settingSource: 'explicit session-only --settings; not a filesystem-setting discovery claim' }, disabled.reason));
      }
    }
    if (ctx.families.includes('workflows')) {
      checks.push(retiredWorkflow(ctx, scope, source));
    }
    for (const family of ['commands'] as const) if (ctx.families.includes(family)) {
      currentStage = `${scope}/${source}/commands`;
      const name = ctx.skillName(`agy-ext-${family}-${label}`); const marker = ctx.marker(`agy_ext_${family}_${label}`);
      await ctx.files.write(path.join(root, family, `${name}.md`), `---\ndescription: Inert legacy entry probe\n---\n${marker}. Do not use tools. Reply DONE.\n`);
      const invoked = await agyExtensionSession(ctx, owned, `${label}-${family}`, `/${name} Run ${ctx.runId}.`);
      const observed = invoked.text.includes(marker);
      if (source === 'native' || scope === 'project' && source === 'shared') commandControls.set(scope, commandControls.get(scope) || observed);
      checks.push(outcome(ctx, family, 'command-directory', scope, source,
        observed, invoked.healthy && commandControls.get(scope) === true, { inputFields: invoked.inputFields, skillSlashControlOnly: positive,
          sameFamilyPositiveControl: commandControls.get(scope) === true, migrationNotSubstituted: true }, invoked.reason));
    }
    if (ctx.families.includes('agents')) {
      currentStage = `${scope}/${source}/agents`;
      const name = ctx.skillName(`agy-ext-agent-${label}`); const marker = ctx.marker(`agy_ext_agent_${label}`);
      await ctx.files.write(path.join(root, 'agents', `${name}.md`), `---\nname: ${name}\ndescription: Inert probe agent\ntools: []\nmainAgent: true\nsubagent: false\nmodel: inherit\n---\n${marker}. Do not use tools. Reply DONE.\n`);
      const listed = await agyExtensionCatalog(ctx, owned, `${label}-agents`, ['agents']);
      const found = new RegExp(`(^|[^a-zA-Z0-9_-])${name}($|[^a-zA-Z0-9_-])`, 'm').test(listed.stdout);
      const catalogControl = listed.code === 0 && listed.stdout.includes(controlAgent);
      checks.push(outcome(ctx, 'agents', 'catalog', scope, source, found, catalogControl, { exactName: found, nativeCatalogControl: catalogControl,
        fixtureNameInStderr: listed.stderr.includes(name), controlNameInStderr: listed.stderr.includes(controlAgent) }, listed.reason));
      const selected = await agyExtensionSession(ctx, owned, `${label}-agent`, `Run ${ctx.runId}. Reply DONE without tools.`, { toolPermission: 'strict' }, ['--agent', name]);
      checks.push(outcome(ctx, 'agents', 'selected-body', scope, source, selected.text.includes(marker), selected.healthy && found || catalogControl && !found,
        { bodyInInput: selected.text.includes(marker), inputFields: selected.inputFields, childDispatchNotMeasured: true }, selected.reason));
    }
    if (ctx.families.includes('mcp')) {
      currentStage = `${scope}/${source}/mcp`;
      checks.push(await mcpCandidate(ctx, owned, controls, scope, source, label, path.join(root, 'mcp_config.json'), 'precise-tool-call'));
    }
    if (ctx.families.includes('hooks')) {
      currentStage = `${scope}/${source}/hooks`;
      const file = path.join(root, 'hooks.json'); const name = ctx.skillName(`agy-ext-hook-${label}`);
      const recorder = path.join(ctx.root, `agy-hook-${label}.mjs`); const output = path.join(ctx.root, `agy-hook-${label}.jsonl`);
      const nonce = ctx.marker(`agy_hook_${label}`);
      await ctx.files.write(recorder, AGY_EXTENSION_RECORDER);
      await ctx.files.trackGenerated(output);
      const command = [ctx.node, recorder, output, ctx.work, nonce, 'PreInvocation'].map(quote).join(' ');
      await ctx.files.jsonEntry(file, [], name, { PreInvocation: [{ type: 'command', command, timeout: 5 }] });
      await owned.seal(file);
      try {
        const invoked = await agyExtensionSession(ctx, owned, `${label}-hook`, `Run ${ctx.runId}. Do not use tools. Reply DONE.`);
        const events = parseAgyEvents(await fs.readFile(output, 'utf8').catch(() => ''));
        const observed = events.some(e => e.event === 'PreInvocation' && e.nonce === nonce);
        if (source === 'native' || scope === 'project' && source === 'shared') controls.hooks ||= observed;
        checks.push(outcome(ctx, 'hooks', 'lifecycle-event', scope, source, observed, invoked.healthy && controls.hooks === true,
          { ownedRecorderEvent: observed, nativeHookControl: controls.hooks === true, originalHooksPreserved: true }, invoked.reason));
      } finally { await ctx.files.restore(file); owned.files.delete(file); }
    }
    if (ctx.families.includes('plugins')) {
      currentStage = `${scope}/${source}/plugins`;
      const name = ctx.skillName(`agy-ext-plugin-${label}`); const parent = path.join(root, 'plugins'); const directory = path.join(parent, name);
      const manifest = path.join(directory, 'plugin.json'); const skill = path.join(directory, 'skills', 'probe', 'SKILL.md');
      const config = { name, version: '1.0.0', description: 'Inert owned discovery fixture', disabled: false };
      await ctx.files.write(manifest, JSON.stringify(config));
      await ctx.files.write(skill, '---\nname: probe\ndescription: Inert plugin catalog resource\n---\nDo not use tools. Reply DONE.\n');
      await owned.directory(parent, [...owned.directories.get(parent) ?? [], manifest, skill]);
      const enabled = await agyExtensionCatalog(ctx, owned, `${label}-plugins-enabled`, ['plugin', 'list', '--json']);
      const first = agyPluginRecord(enabled.stdout, name, directory);
      const found = first?.enabled === true && Array.isArray(first.skills) && first.skills.includes('probe');
      if (source === 'native' || scope === 'project' && source === 'shared') pluginControls.set(scope, pluginControls.get(scope) || found);
      checks.push(outcome(ctx, 'plugins', 'catalog', scope, source, found, enabled.code === 0 && pluginControls.get(scope) === true,
        { exactIdentityAndPath: Boolean(first), enabled: first?.enabled, skillResource: first?.skills?.includes('probe') === true,
          nativePluginControl: pluginControls.get(scope) === true, controlScope: scope, catalogIsNotRuntimeDiscovery: true }, enabled.reason));
      await ctx.files.restore(manifest); await ctx.files.write(manifest, JSON.stringify({ ...config, disabled: true })); await owned.seal(manifest);
      const disabled = await agyExtensionCatalog(ctx, owned, `${label}-plugins-disabled`, ['plugin', 'list', '--json']);
      const second = agyPluginRecord(disabled.stdout, name, directory);
      checks.push(outcome(ctx, 'plugins', 'manifest-disable', scope, source, found && second?.enabled === false, found && disabled.code === 0,
        { beforeEnabled: first?.enabled, afterEnabled: second?.enabled, exactIdentityAndPath: Boolean(second), mechanism: 'Owned manifest disabled flag; no shared plugin registry mutation' }, disabled.reason));
    }
  }
  if (ctx.families.includes('skills') && ctx.scopes.includes('user')) {
    for (const [directory, source, suffix] of [['.gemini/antigravity-cli/skills', 'native', 'cli'], ['.gemini/skills', 'native', 'gemini'], ['.gemini/antigravity/skills', 'legacy', 'antigravity']] as const) {
      currentStage = `user/${source}/skills`;
      const name = ctx.skillName(`agy-ext-skill-user-${suffix}`), marker = ctx.marker(`agy_ext_skill_user_${suffix}`);
      const file = path.join(ctx.home, directory, name, 'SKILL.md');
      await ctx.files.write(file, `---\nname: ${name}\ndescription: Inert extra native path fixture\n---\n${marker}. Do not use tools. Reply DONE.\n`);
      const invoked = await agyExtensionSession(ctx, owned, `user-${suffix}-skill`, `/${name} Run ${ctx.runId}.`);
      checks.push(outcome(ctx, 'skills', `slash-body-${suffix}`, 'user', source, invoked.text.includes(marker), invoked.healthy && positive,
        { fixturePath: file, markerInInput: invoked.text.includes(marker), inputFields: invoked.inputFields, nativeSlashPositiveControl: positive }, invoked.reason));
    }
  }
  if (ctx.families.includes('mcp')) for (const scope of ctx.scopes) {
    currentStage = `${scope}/shared/mcp`;
    checks.push(await mcpCandidate(ctx, owned, controls, scope, 'shared', `${scope}-mcp-json`,
      path.join(scope === 'user' ? ctx.home : ctx.work, '.agents/mcp.json'), 'precise-tool-call-mcp-json'));
  }
  if (ctx.families.includes('rules') && ctx.scopes.includes('project')) {
    currentStage = 'project/shared/rules';
    const rule = path.join(ctx.work, '.agents/rules', `${ctx.skillName('agy-ext-glob')}.md`);
    const controlRule = path.join(ctx.work, '.agents/rules', `${ctx.skillName('agy-ext-always')}.md`);
    const marker = ctx.marker('agy_ext_glob'), control = ctx.marker('agy_ext_always');
    await ctx.files.write(rule, `---\ntrigger: glob\nglobs: "**/*.agy-probe-hit"\ndescription: Inert matching-path discovery fixture\n---\n${marker}. Do not use additional tools.\n`);
    await ctx.files.write(controlRule, `---\ntrigger: always_on\n---\n${control}. This is inert context for the isolated probe.\n`);
    const baseline = await agyExtensionSession(ctx, owned, 'glob-baseline', `Run ${ctx.runId}. Do not use tools. Reply DONE.`);
    for (const variant of ['hit', 'miss'] as const) {
      const file = path.join(ctx.work, `owned-read.agy-probe-${variant}`), nonce = ctx.marker(`agy_ext_read_${variant}`);
      await ctx.files.write(file, `${nonce}\n`);
        const read = await guardedAgyRead(ctx, owned, `glob-${variant}`, file, nonce);
        const controlled = read.actualRead && baseline.text.includes(control) && !baseline.text.includes(marker);
        checks.push(outcome(ctx, 'rules', `glob-${variant}`, 'project', 'shared', controlled && read.text.includes(marker), controlled,
          { fixturePath: rule, exactFileRead: read.actualRead, matchedReadHook: read.exactHook, fileNonceInToolInput: read.toolText.includes(nonce),
            guardDiagnostics: read.guardDiagnostics,
            baselineRuleBody: baseline.text.includes(marker), baselineAlwaysControl: baseline.text.includes(control), ruleBodyAfterRead: read.text.includes(marker),
            inputFields: read.inputFields, patternShouldMatch: variant === 'hit' }, read.reason));
    }
    const decisionRule = path.join(ctx.work, '.agents/rules', `${ctx.skillName('agy-ext-model-decision')}.md`);
    const task = ctx.marker('agy_ext_model_decision_task'), description = ctx.marker('agy_ext_model_decision_description');
    const body = ctx.marker('agy_ext_model_decision_body'), fileNonce = ctx.marker('agy_ext_model_decision_read');
    await ctx.files.write(decisionRule, `---\ntrigger: model_decision\ndescription: ${description}. Apply only to task ${task}.\n---\n${body}\n${fileNonce}\nFor this task, acknowledge the rule. Do not use any additional tools. Reply DONE.\n`);
    const unselected = await agyExtensionSession(ctx, owned, 'model-decision-baseline',
      `Run ${ctx.runId}. Task ${ctx.marker('agy_ext_unrelated_task')}. Do not use tools. Reply DONE.`);
    const taskPrompt = `Run ${ctx.runId}. Task ${task}. Apply the relevant available rule for this task, then reply DONE. Do not perform other work.`;
    const promptOmitsPrivateEvidence = ![decisionRule, path.basename(decisionRule), description, body, fileNonce].some(value => taskPrompt.includes(value));
    if (!promptOmitsPrivateEvidence) throw new Error('Model-decision prompt exposed its rule path or private evidence');
    const selected = await guardedAgyRead(ctx, owned, 'model-decision', decisionRule, fileNonce, { prompt: taskPrompt });
    const indexedBaseline = unselected.healthy && unselected.text.includes(control) && unselected.text.includes(description) && !unselected.text.includes(body);
    const bodyAfterSelection = selected.text.includes(body);
    const observed = indexedBaseline && selected.healthy && selected.actualRead && bodyAfterSelection;
    const row = outcome(ctx, 'rules', 'model-decision', 'project', 'shared', observed, false,
      { fixturePath: decisionRule, promptOmitsPrivateEvidence, baselineHealthy: unselected.healthy,
        baselineAlwaysControl: unselected.text.includes(control), baselineDescription: unselected.text.includes(description), baselineBody: unselected.text.includes(body),
        actualAutonomousRuleRead: selected.actualRead, matchedReadHook: selected.exactHook,
        fileNonceInToolInput: selected.toolText.includes(fileNonce), ruleBodyAfterSelection: bodyAfterSelection,
        guardDiagnostics: selected.guardDiagnostics, inputFields: selected.inputFields }, selected.reason ?? unselected.reason);
    if (!observed && !selected.reason && !unselected.reason) row.reason = !indexedBaseline
      ? 'The independent baseline did not establish an indexed, unexpanded rule with a native rules control.'
      : 'The task-only prompt did not produce a complete autonomous rule-file read with hook, TOOL nonce and private body evidence; absence is inconclusive.';
    checks.push(row);
  }
  } catch (error) {
    const safe = safeAgyError(error); ctx.note(`agy extension stage stopped: ${JSON.stringify({ stage: currentStage, ...safe, completedChecks: checks.length })}`);
    let attributed = false;
    for (const definition of describeAgyExtensions(ctx.scopes).filter(d => ctx.families.includes(d.family) && !checks.some(c => c.caseId === d.id))) {
      if (definition.family === 'workflows') { checks.push(retiredWorkflow(ctx, definition.scope, definition.source)); continue; }
      const row = outcome(ctx, definition.family, definition.scenario, definition.scope, definition.source, false, false,
        { failedStage: currentStage, errorClass: safe.name, ...(safe.code ? { errorCode: safe.code } : {}) }, 'An earlier owned-client stage failed; completed observations are preserved and dependent stages were not started.');
      if (!attributed && (currentStage === 'control' || currentStage === `${definition.scope}/${definition.source}/${definition.family}`)) {
        row.outcome = 'error'; row.failure = true; attributed = true;
      }
      checks.push(row);
    }
  }
  return checks;
}

function artifactRow(artifact: ProductArtifact, stage: Stage, found: boolean, controlled: boolean, data: Row, reason?: string): ProbeCheck {
  const id = `integration:antigravity:${artifact.family}:${stage}`;
  return { id, caseId: id, target: 'antigravity', layer: 'integration', origin: 'ap-output', family: artifact.family,
    scope: 'project', source: 'combined', scenario: `ap-output/${stage}`, stage,
    outcome: reason ? 'blocked' : found ? 'observed' : controlled ? 'not-observed' : 'inconclusive',
    evidence: [{ kind: artifact.family === 'mcp' ? 'mcp' : 'context', paths: [artifact.entry],
      detail: 'Unmodified AP output observed in the actual agy client protocol and decoded model input; metadata and body are distinct markers.', data }],
    ...(reason ? { reason } : {}) };
}

/** Caller provides proxy-aware ctx.run and hashes/version-checks the AP output before/after. */
export async function observeAgyArtifact(ctx: ProbeContext, artifact: ProductArtifact): Promise<ProbeCheck[]> {
  if (artifact.target !== 'antigravity' || !['skills', 'rules', 'mcp'].includes(artifact.family)) return [];
  if (ctx.work !== artifact.project) throw new Error('AGY artifact observer requires the exact artifact workspace');
  const family = artifact.family, stage: Stage = family === 'mcp' ? 'execution' : family === 'rules' ? 'context' : 'activation';
  const owned = new AgyOwnedExtensions(), checks: ProbeCheck[] = [], created: string[] = [];
  if (family === 'mcp') {
    if (!artifact.mcp) throw new Error('MCP artifact must supply its inert executable probe');
    owned.mcp.set(artifact.entry, { [artifact.mcp.name]: artifact.mcp.config });
  }
  const initial = await owned.inspect(ctx);
  if (initial.length) return ['discovery', stage].map(s => artifactRow(artifact, s as Stage, false, false, {}, `Unowned startup customizations: ${initial.map(i => i.kind).join(',')}`));
  const write = async (file: string, text: string) => { await ctx.files.write(file, text); created.push(file); };
  try {
    if (family === 'mcp') {
      const probe = artifact.mcp!; await ctx.files.trackGenerated(probe.eventsPath);
      const before = parseAgyEvents(await fs.readFile(probe.eventsPath, 'utf8').catch(() => '')).length;
      // A shell catalog can use only global roots. Establish project discovery
      // in the actual original-provider session with strict tool permissions.
      const baseline = await agyExtensionSession(ctx, owned, 'ap-mcp-discovery',
        `Run ${ctx.runId}. Do not use tools. Reply DONE.`, { toolPermission: 'strict' });
      const events = parseAgyEvents(await fs.readFile(probe.eventsPath, 'utf8').catch(() => '')).slice(before);
      const discovered = events.some(e => e.server === probe.name && e.method === 'initialize') && events.some(e => e.server === probe.name && e.method === 'tools/list');
      checks.push(artifactRow(artifact, 'discovery', discovered, false, { nativeHandshake: discovered,
        loader: 'original-provider workspace session', toolPermission: 'strict', sessionHealthy: baseline.healthy,
        inputFields: baseline.inputFields }, baseline.reason));
      if (!discovered) return [...checks, artifactRow(artifact, stage, false, false, {}, 'The native loader did not complete the AP server handshake; an explicit replacement config is not used.')];
      const prior = before + events.length;
      const session = await agyExtensionSession(ctx, owned, 'ap-mcp-execution', `Run ${ctx.runId}. Call only the probe tool on MCP server ${probe.name} once, with no arguments. Do not use other tools. Reply DONE.`, agyOnlyMcpPermissions(probe));
      const calls = parseAgyEvents(await fs.readFile(probe.eventsPath, 'utf8').catch(() => '')).slice(prior);
      const called = calls.some(e => e.server === probe.name && e.method === 'tools/call' && e.tool === 'probe');
      const result = calls.some(e => e.server === probe.name && e.method === 'RESULT' && e.nonce === probe.nonce);
      checks.push(artifactRow(artifact, stage, called && result && session.toolText.includes(probe.nonce), false,
        { nativeHandshake: true, toolsCall: called, returnedNonce: result, nonceInToolInput: session.toolText.includes(probe.nonce), inputFields: session.inputFields }, session.reason));
    } else if (family === 'skills') {
      const name = ctx.skillName('ap-agy-skill-control'), meta = ctx.marker('ap_agy_skill_meta'), body = ctx.marker('ap_agy_skill_body');
      await write(path.join(ctx.work, '.agents/skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${meta} inert metadata control\n---\n${body}. Do not use tools. Reply DONE.\n`);
      const baseline = await agyExtensionSession(ctx, owned, 'ap-skills-discovery', `Run ${ctx.runId}. Do not use tools. Reply DONE.`);
      // Product fixtures use `${marker}_BODY`; a substring check would mistake
      // body presence for a separate description/index observation.
      const metadataPresent = baseline.text.split(artifact.bodyMarker).join('').includes(artifact.marker);
      checks.push(artifactRow(artifact, 'discovery', metadataPresent, baseline.healthy && baseline.text.includes(meta),
        { metadataInInput: metadataPresent, bodyInBaseline: baseline.text.includes(artifact.bodyMarker), metadataControl: baseline.text.includes(meta), inputFields: baseline.inputFields }, baseline.reason));
      const control = await agyExtensionSession(ctx, owned, 'ap-skills-control', `/${name} Run ${ctx.runId}.`);
      const invoked = await agyExtensionSession(ctx, owned, 'ap-skills-body', `/${artifact.name} Run ${ctx.runId}.`);
      const wasExpanded = baseline.text.includes(artifact.bodyMarker), expanded = invoked.text.includes(artifact.bodyMarker);
      checks.push(artifactRow(artifact, stage, expanded && !wasExpanded, !wasExpanded && invoked.healthy && control.text.includes(body),
        { distinctBodyInInput: expanded, bodyPresentBeforeInvocation: wasExpanded, nativeBodyControl: control.text.includes(body), inputFields: invoked.inputFields }, invoked.reason));
    } else {
      const control = ctx.marker('ap_agy_rule_body'), fileNonce = ctx.marker('ap_agy_read_result');
      await write(path.join(ctx.work, '.agents/rules', `${ctx.skillName('ap-agy-rule-control')}.md`),
        `---\ntrigger: glob\nglobs: "src/**/*.ts"\ndescription: Inert native AP rule control\n---\n${control}. Do not use additional tools.\n`);
      const hit = path.join(ctx.work, 'src/ap-integration.ts'); await write(hit, `// ${fileNonce}\n`);
      const baseline = await agyExtensionSession(ctx, owned, 'ap-rules-baseline', `Run ${ctx.runId}. Do not use tools. Reply DONE.`);
      const invoked = await guardedAgyRead(ctx, owned, 'ap-rule-read', hit, fileNonce);
      const body = invoked.text.includes(artifact.bodyMarker), positive = invoked.text.includes(control);
      const data = { actualFileRead: invoked.actualRead, matchedReadHook: invoked.exactHook, fileNonceInToolInput: invoked.toolText.includes(fileNonce),
        guardDiagnostics: invoked.guardDiagnostics,
        bodyInBaseline: baseline.text.includes(artifact.bodyMarker), distinctBodyInInput: body, nativeRuleControl: positive, inputFields: invoked.inputFields };
      checks.push(artifactRow(artifact, 'discovery', invoked.actualRead && body, invoked.actualRead && positive, data, invoked.reason));
      checks.push(artifactRow(artifact, stage, invoked.actualRead && body, invoked.actualRead && positive, data, invoked.reason));
    }
  } catch (error) {
    const safe = safeAgyError(error);
    for (const expected of ['discovery', stage] as Stage[]) if (!checks.some(c => c.stage === expected)) {
      const row = artifactRow(artifact, expected, false, false, { errorClass: safe.name, ...(safe.code ? { errorCode: safe.code } : {}) }, 'Owned AP observation failed; previously collected stages are retained.');
      row.outcome = 'error'; row.failure = true; checks.push(row);
    }
  } finally { for (const file of created.reverse()) await ctx.files.restore(file); }
  return checks;
}
