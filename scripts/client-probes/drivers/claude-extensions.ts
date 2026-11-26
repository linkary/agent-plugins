import path from 'node:path';
import { withClientUsageCleanup } from '../usage.js';
import type { ProbeCaseDefinition } from '../contracts.ts';
import type { Evidence, Family, ProbeCheck, ProbeContext, Scope, Source, Stage } from '../types.ts';
import {
  claudeObservation, claudeSessionOk, claudeShellQuote, readClaudeEvents, readClaudeJson, runClaudeSession,
  type ClaudeSessionResult, type ClaudeSessionOptions,
} from './claude.ts';

const EXTENSIONS: Family[] = ['commands', 'agents', 'hooks', 'plugins', 'settings'];
const primaryScope = (scopes: Scope[]): Scope => scopes.includes('project') ? 'project' : 'user';
const key = (family: Family, scope: Scope, source: Source, scenario: string) => `claude.extensions.${family}.${scope}.${source}.${scenario}`;

/** Each result below has a declared denominator, including prerequisite-blocked native hooks. */
export function describeClaudeExtensions(scopes: Scope[]): ProbeCaseDefinition[] {
  const cases: ProbeCaseDefinition[] = [];
  const add = (family: Family, scope: Scope, source: Source, scenario: string, stage: Stage, expectedEvidence: string[]) => {
    cases.push({ id: key(family, scope, source, scenario), target: 'claude', surface: 'cli', layer: 'native', family, scope, source,
      scenario, stage, origin: 'handwritten-native', implementation: 'implemented',
      observer: 'Actual Claude CLI with local deterministic API; owned request markers and correlated tool results', expectedEvidence });
  };
  for (const scope of scopes) {
    for (const source of ['native', 'shared'] as const) {
      add('commands', scope, source, 'catalog', 'discovery', ['Owned command name in client catalog or initial request metadata', 'Native positive control']);
      add('commands', scope, source, 'body-and-arguments', 'context', ['Owned body marker and expanded argument marker in a request after Skill invocation']);
      add('agents', scope, source, 'catalog', 'discovery', ['Owned agent name in initial Agent tool metadata', 'Native positive control']);
      add('agents', scope, source, 'selected-system-prompt', 'context', ['--agent selects the owned body in the actual system prompt']);
      add('settings', scope, source, 'environment-effect', 'execution', ['Owned environment marker returned by an actual allowed Bash tool', 'Native positive control']);
    }
    add('commands', scope, 'native', 'slash-argument-expansion', 'activation', ['Slash input expands body and arguments before the first local API request']);
    for (const [scenario, stage, evidence] of [
      ['matcher-hit', 'execution', 'Native hook recorder event and matching Read result'],
      ['matcher-miss', 'execution', 'Unmatched hook stays absent while matching hook executes'],
      ['deny-effect', 'execution', 'PreToolUse denial yields an error tool result and prevents file nonce return'],
      ['fresh-process-refresh', 'refresh', 'New native hook tag replaces the previous tag'],
      ['disabled', 'execution', 'disableAllHooks prevents the owned native hook while Read still succeeds'],
    ] as const) add('hooks', scope, 'native', scenario, stage, [evidence, 'No unowned active hooks']);
    add('hooks', scope, 'shared', 'matcher-discovery', 'execution', ['Shared hook event presence/absence with an executing native control']);
    add('settings', scope, 'native', 'fresh-process-refresh', 'refresh', ['New environment value reaches a tool result; old value is absent']);
    add('settings', scope, 'native', 'disabled-source', 'execution', ['Empty setting sources removes the fixture environment variable from the actual tool']);
  }
  const scope = primaryScope(scopes);
  for (const family of ['commands', 'agents'] as const) {
    add(family, scope, 'combined', 'same-name-precedence', 'context', ['Exactly one candidate body selected', 'Selected source and scope recorded']);
    add(family, scope, 'native', 'fresh-process-refresh', 'refresh', ['Updated body present and old body absent in a new process']);
  }
  add('commands', scope, 'combined', 'disabled', 'activation', ['--disable-slash-commands removes owned command metadata and body while API control completes']);
  add('agents', scope, 'native', 'subagent-dispatch', 'execution', ['Separate request with owned agent system marker', 'Child Read nonce in correlated tool result', 'Stream parent_tool_use_id links child tool to the parent Agent call']);
  add('agents', scope, 'native', 'removed', 'refresh', ['Removed owned agent absent from fresh request metadata']);
  add('hooks', scope, 'combined', 'explicit-settings-runtime', 'execution', ['Owned hook in explicit settings executes with empty native setting sources', 'This is not native user discovery']);
  for (const [scenario, stage, evidence] of [
    ['manifest-and-namespace', 'discovery', 'A local --plugin-dir package supplies namespaced command and skill catalog entries'],
    ['resource-expansion', 'activation', 'Namespaced command and skill bodies actually enter subsequent client requests'],
    ['disabled', 'activation', 'Omitting --plugin-dir removes namespaced metadata and bodies in a fresh process'],
    ['fresh-process-refresh', 'refresh', 'Local plugin resource update replaces old body after a new process'],
  ] as const) add('plugins', scope, 'combined', scenario, stage, [evidence, 'No global plugin installation']);
  if (scopes.includes('user') && scopes.includes('project')) add('settings', scope, 'combined', 'user-project-precedence', 'execution', ['Project environment value wins over user value in a tool result']);
  if (scopes.includes('project')) add('settings', 'project', 'combined', 'local-precedence', 'execution', ['Project local environment value wins over project/user value']);
  add('settings', scope, 'combined', 'flag-precedence', 'execution', ['Explicit --settings environment value wins over enabled native sources']);
  return cases;
}

function result(ctx: ProbeContext, family: Family, scope: Scope, source: Source, scenario: string,
  outcome: ProbeCheck['outcome'], evidence: Evidence[], reason?: string, failure = false): ProbeCheck {
  const definition = describeClaudeExtensions(ctx.scopes).find(c => c.id === key(family, scope, source, scenario));
  if (!definition) throw new Error(`Undeclared Claude extension observation: ${family}/${scenario}`);
  return { id: definition.id, caseId: definition.id, target: 'claude', layer: 'native', origin: 'handwritten-native',
    family, scope, source, scenario, stage: definition.stage, outcome, evidence, ...(reason ? { reason } : {}), ...(failure ? { failure } : {}) };
}

export function claudeExtensionEvidence(session: ClaudeSessionResult, markers: string[] = []): Evidence[] {
  return [{ kind: 'context', detail: 'Actual requests captured by a local fixed API responder; only owned markers, tool IDs and route names retained. This measures client loading and dispatch, not model obedience.', data: {
    requestCount: session.snapshots.length, exitCode: session.code, timedOut: session.timedOut, truncated: session.truncated,
    markers: Object.fromEntries(markers.map(marker => [marker, session.snapshots.flatMap((snapshot, i) => snapshot.markers.includes(marker) ? [i] : [])])),
    requests: session.requests, issued: session.issued, linkedEvents: session.linkedEvents,
    ...(session.isolationReason ? { isolationReason: session.isolationReason } : {}),
  } }];
}

const contains = (session: ClaudeSessionResult, marker: string) => session.snapshots.some(s => s.markers.includes(marker));
const systemContains = (session: ClaudeSessionResult, marker: string) => session.requests.some(r => r.systemMarkers.includes(marker));
const catalogContains = (session: ClaudeSessionResult, name: string) => session.catalog.includes(name) || !!session.snapshots[0]?.skillNames.includes(name);
export function claudeToolReturned(session: ClaudeSessionResult, marker: string, route = 'main'): boolean {
  const issued = new Set(session.issued.filter(action => action.route === route).map(action => action.id));
  return session.requests.filter(request => request.route === route).some(request => request.results.some(r => issued.has(r.id) && !r.error && r.markers.includes(marker)));
}
function assertion(session: ClaudeSessionResult, passed: boolean): ProbeCheck['outcome'] {
  return !claudeSessionOk(session) ? 'blocked' : passed ? 'observed' : 'error';
}

type Resource = { scope: Scope; source: 'native' | 'shared'; name: string; file: string; marker: string; collisionFile: string; collisionMarker: string };
const sourceRoot = (ctx: ProbeContext, scope: Scope, source: Source) => path.join(scope === 'user' ? ctx.home : ctx.work, source === 'native' ? '.claude' : '.agents');
function commandBody(name: string, marker: string, argumentPrefix: string) {
  return `---\ndescription: Inert owned command ${name}.\n---\n${marker}\n${argumentPrefix}$ARGUMENTS\nDo not call tools.\n`;
}
function agentBody(name: string, marker: string) {
  return `---\nname: ${name}\ndescription: Inert owned agent ${name}; use only when explicitly requested.\ntools: Read\nmodel: inherit\n---\n${marker}\nRead only the exact fixture file requested by the parent.\n`;
}
async function makeResources(ctx: ProbeContext, family: 'commands' | 'agents') {
  const fixtures: Resource[] = [];
  const collisionName = ctx.skillName(`claude-${family}-precedence`);
  for (const scope of ctx.scopes) for (const source of ['native', 'shared'] as const) {
    const label = `claude-${family}-${scope}-${source}`;
    const name = ctx.skillName(label), marker = ctx.marker(`${label}-body`), collisionMarker = ctx.marker(`${label}-collision`);
    const root = path.join(sourceRoot(ctx, scope, source), family);
    const file = path.join(root, `${name}.md`), collisionFile = path.join(root, `${collisionName}.md`);
    await ctx.files.write(file, family === 'commands' ? commandBody(name, marker, `${marker}_ARGS=`) : agentBody(name, marker));
    await ctx.files.write(collisionFile, family === 'commands' ? commandBody(collisionName, collisionMarker, 'COLLISION_ARGS=') : agentBody(collisionName, collisionMarker));
    fixtures.push({ scope, source, name, file, marker, collisionFile, collisionMarker });
  }
  return { fixtures, collisionName };
}

async function commands(ctx: ProbeContext): Promise<ProbeCheck[]> {
  const { fixtures, collisionName } = await makeResources(ctx, 'commands');
  const checks: ProbeCheck[] = [];
  const argument = ctx.marker('claude-command-argument');
  const argumentMarker = (f: Resource) => `${f.marker}_ARGS=${argument}`;
  const names = [...fixtures.map(f => f.name), collisionName];
  const markers = fixtures.flatMap(f => [f.marker, argumentMarker(f), f.collisionMarker]);
  try {
    return await withClientUsageCleanup(ctx, 'claude', async () => {
      const session = await runClaudeSession(ctx, { label: 'extension-commands', markers, skills: names,
        actions: first => first.skillNames.filter(name => names.includes(name)).map(skill => ({ name: 'Skill', input: { skill, args: argument } })) });
      const control = fixtures.some(f => f.source === 'native' && catalogContains(session, f.name));
      for (const f of fixtures) {
        const listed = catalogContains(session, f.name);
        checks.push(result(ctx, 'commands', f.scope, f.source, 'catalog', claudeObservation(listed, control, claudeSessionOk(session)),
          [...claudeExtensionEvidence(session), { kind: 'catalog', detail: 'Owned command catalog entry; listing alone is not body expansion.', paths: [f.file], data: { name: f.name, listed } }]));
        const expanded = contains(session, f.marker) && contains(session, argumentMarker(f));
        checks.push(result(ctx, 'commands', f.scope, f.source, 'body-and-arguments', claudeObservation(expanded, control, claudeSessionOk(session)),
          claudeExtensionEvidence(session, [f.marker, argumentMarker(f)]), listed ? undefined : 'The root did not supply this command to the client; no unadvertised command was forced.'));
        if (f.source === 'native') {
          const direct = await runClaudeSession(ctx, { label: `extension-command-slash-${f.scope}`, prompt: `/${f.name} ${argument}`, markers: [f.marker, argumentMarker(f)], skills: [f.name], actions: () => [] });
          const passed = !!direct.snapshots[0]?.markers.includes(f.marker) && !!direct.snapshots[0]?.markers.includes(argumentMarker(f));
          checks.push(result(ctx, 'commands', f.scope, 'native', 'slash-argument-expansion', assertion(direct, passed), claudeExtensionEvidence(direct, [f.marker, argumentMarker(f)]), undefined, claudeSessionOk(direct) && !passed));
        }
      }
      const scope = primaryScope(ctx.scopes);
      const selected = fixtures.filter(f => contains(session, f.collisionMarker));
      checks.push(result(ctx, 'commands', scope, 'combined', 'same-name-precedence', assertion(session, selected.length === 1),
        [...claudeExtensionEvidence(session, fixtures.map(f => f.collisionMarker)), { kind: 'behavior', detail: 'Same command name at all roots; observed winner recorded without assuming shared-path support.', data: { selected: selected.map(f => ({ scope: f.scope, source: f.source })) } }], undefined, claudeSessionOk(session) && selected.length !== 1));
      const disabled = await runClaudeSession(ctx, { label: 'extension-command-disabled', markers, skills: names, disableSlashCommands: true, actions: () => [] });
      const absent = names.every(name => !catalogContains(disabled, name)) && markers.every(marker => !contains(disabled, marker));
      checks.push(result(ctx, 'commands', scope, 'combined', 'disabled', assertion(disabled, absent), claudeExtensionEvidence(disabled), undefined, claudeSessionOk(disabled) && !absent));
      const refresh = fixtures.find(f => f.scope === scope && f.source === 'native')!;
      const updated = ctx.marker('claude-command-updated');
      await ctx.files.restore(refresh.file);
      await ctx.files.write(refresh.file, commandBody(refresh.name, updated, 'REFRESH_ARGS='));
      const next = await runClaudeSession(ctx, { label: 'extension-command-refresh', prompt: `/${refresh.name}`, markers: [updated, refresh.marker], skills: [refresh.name], actions: () => [] });
      const refreshed = contains(next, updated) && !contains(next, refresh.marker);
      checks.push(result(ctx, 'commands', scope, 'native', 'fresh-process-refresh', assertion(next, refreshed), claudeExtensionEvidence(next, [updated, refresh.marker]), undefined, claudeSessionOk(next) && !refreshed));
      return checks;
    });
  } finally { for (const f of [...fixtures].reverse()) { await ctx.files.restore(f.collisionFile); await ctx.files.restore(f.file); } }
}

async function agents(ctx: ProbeContext): Promise<ProbeCheck[]> {
  const { fixtures, collisionName } = await makeResources(ctx, 'agents');
  const names = [...fixtures.map(f => f.name), collisionName];
  const markers = fixtures.flatMap(f => [f.marker, f.collisionMarker]);
  const checks: ProbeCheck[] = [];
  const scope = primaryScope(ctx.scopes);
  const selected = fixtures.find(f => f.scope === scope && f.source === 'native')!;
  let selectedRemoved = false;
  try {
    const discovery = await runClaudeSession(ctx, { label: 'extension-agent-catalog', markers, skills: names, allowedTools: ['Read', 'Agent'], actions: () => [] });
    const control = fixtures.some(f => f.source === 'native' && catalogContains(discovery, f.name));
    for (const f of fixtures) {
      const listed = catalogContains(discovery, f.name);
      checks.push(result(ctx, 'agents', f.scope, f.source, 'catalog', claudeObservation(listed, control, claudeSessionOk(discovery)),
        [...claudeExtensionEvidence(discovery), { kind: 'catalog', detail: 'Owned custom agent name in actual initial request metadata.', paths: [f.file], data: { name: f.name, listed } }]));
      if (listed) {
        const chosen = await runClaudeSession(ctx, { label: `extension-agent-selected-${f.scope}-${f.source}`, agent: f.name, markers: [f.marker], skills: [], actions: () => [] });
        const present = systemContains(chosen, f.marker);
        checks.push(result(ctx, 'agents', f.scope, f.source, 'selected-system-prompt', assertion(chosen, present), claudeExtensionEvidence(chosen, [f.marker]), undefined, claudeSessionOk(chosen) && !present));
      } else checks.push(result(ctx, 'agents', f.scope, f.source, 'selected-system-prompt', claudeObservation(false, control, claudeSessionOk(discovery)),
        claudeExtensionEvidence(discovery), 'This root did not advertise the custom agent, so --agent was not forced for an unknown name.'));
    }
    const collision = await runClaudeSession(ctx, { label: 'extension-agent-precedence', agent: collisionName, markers: fixtures.map(f => f.collisionMarker), skills: [], actions: () => [] });
    const winners = fixtures.filter(f => systemContains(collision, f.collisionMarker));
    checks.push(result(ctx, 'agents', scope, 'combined', 'same-name-precedence', assertion(collision, winners.length === 1),
      [...claudeExtensionEvidence(collision, fixtures.map(f => f.collisionMarker)), { kind: 'behavior', detail: 'Selected custom-agent system prompt identifies its source and scope.', data: { selected: winners.map(f => ({ scope: f.scope, source: f.source })) } }], undefined, claudeSessionOk(collision) && winners.length !== 1));
    const nonce = ctx.marker('claude-subagent-file-nonce');
    const file = path.join(ctx.work, `${ctx.skillName('claude-subagent-read')}.txt`);
    await ctx.files.write(file, nonce);
    const child = await runClaudeSession(ctx, { label: 'extension-agent-child', markers: [selected.marker, nonce], skills: [selected.name], allowedTools: ['Agent', 'Read'], forwardSubagentText: true,
      actions: first => first.toolNames.includes('Agent') ? [{ name: 'Agent', input: { subagent_type: selected.name, description: 'Read an owned fixture', prompt: `Read exactly ${file} and finish.` } }] : [],
      routes: [{ id: 'child', systemMarker: selected.marker, actions: () => [{ name: 'Read', input: { file_path: file } }] }] });
    const parentCall = child.issued.find(action => action.route === 'main' && action.name === 'Agent');
    const childCall = child.issued.find(action => action.route === 'child' && action.name === 'Read');
    const correlated = !!parentCall && !!childCall && child.linkedEvents.some(event => event.parentId === parentCall.id && event.toolIds.includes(childCall.id));
    const childEvidence = child.requests.some(request => request.route === 'child' && request.systemMarkers.includes(selected.marker));
    const restricted = child.requests.filter(request => request.route === 'child').every(request => !child.snapshots[request.index].toolNames.includes('Bash'));
    const dispatched = childEvidence && correlated && restricted && claudeToolReturned(child, nonce, 'child');
    checks.push(result(ctx, 'agents', scope, 'native', 'subagent-dispatch', assertion(child, dispatched),
      [...claudeExtensionEvidence(child, [selected.marker, nonce]), { kind: 'behavior', detail: 'Selection is distinguished from subagent execution: independent system prompt, child Read return, parent tool linkage, and declared tool restriction.', data: { childRequestObserved: childEvidence, parentChildToolLink: correlated, childToolRestriction: restricted, nonceReturned: claudeToolReturned(child, nonce, 'child') } }], undefined, claudeSessionOk(child) && !dispatched));
    const updated = ctx.marker('claude-agent-updated');
    await ctx.files.restore(selected.file); await ctx.files.write(selected.file, agentBody(selected.name, updated));
    const refreshed = await runClaudeSession(ctx, { label: 'extension-agent-refresh', agent: selected.name, markers: [selected.marker, updated], skills: [], actions: () => [] });
    const changed = systemContains(refreshed, updated) && !systemContains(refreshed, selected.marker);
    checks.push(result(ctx, 'agents', scope, 'native', 'fresh-process-refresh', assertion(refreshed, changed), claudeExtensionEvidence(refreshed, [selected.marker, updated]), undefined, claudeSessionOk(refreshed) && !changed));
    await ctx.files.restore(selected.file); selectedRemoved = true;
    const removed = await runClaudeSession(ctx, { label: 'extension-agent-removed', markers: [updated], skills: [selected.name], actions: () => [] });
    const absent = !catalogContains(removed, selected.name) && !contains(removed, updated);
    checks.push(result(ctx, 'agents', scope, 'native', 'removed', assertion(removed, absent), claudeExtensionEvidence(removed), undefined, claudeSessionOk(removed) && !absent));
    return checks;
  } finally { for (const f of [...fixtures].reverse()) { await ctx.files.restore(f.collisionFile); if (f !== selected || !selectedRemoved) await ctx.files.restore(f.file); } }
}

/** This recorder only appends owned event identity; it never runs a user command or records tool arguments. */
export const CLAUDE_EXTENSION_HOOK_RECORDER = `import fs from 'node:fs';
const [output, tag, mode] = process.argv.slice(2);
let input = ''; for await (const chunk of process.stdin) { input += chunk; if (input.length > 2097152) process.exit(1); }
const value = JSON.parse(input);
fs.appendFileSync(output, JSON.stringify({ tag, event: value.hook_event_name, toolName: value.tool_name, toolUseId: value.tool_use_id }) + '\\n', { mode: 0o600 });
if (mode === 'deny') process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Owned probe hook denial' } }));
`;

async function hookFixture(ctx: ProbeContext, label: string) {
  const script = path.join(ctx.root, `${label}-recorder.mjs`), log = path.join(ctx.root, `${label}-events.jsonl`);
  await ctx.files.write(script, CLAUDE_EXTENSION_HOOK_RECORDER); await ctx.files.write(log, ''); await ctx.files.trackGenerated(log);
  const command = (tag: string, mode = 'allow') => [ctx.node, script, log, tag, mode].map(claudeShellQuote).join(' ');
  const config = (tag: string, mode = 'allow') => ({ PreToolUse: [
    { matcher: 'Read', hooks: [{ type: 'command', command: command(tag, mode) }] },
    { matcher: 'AP_PROBE_NEVER_MATCHES', hooks: [{ type: 'command', command: command(`${tag}-miss`) }] },
  ] });
  const clear = async () => { await ctx.files.restore(log); await ctx.files.write(log, ''); };
  return { config, log, clear };
}

async function hooks(ctx: ProbeContext): Promise<ProbeCheck[]> {
  const checks: ProbeCheck[] = [];
  const nonce = ctx.marker('claude-hook-read-nonce'), file = path.join(ctx.work, `${ctx.skillName('claude-hook-read')}.txt`);
  await ctx.files.write(file, nonce);
  const action = () => [{ name: 'Read', input: { file_path: file } }];
  for (const scope of ctx.scopes) {
    const settingsFile = path.join(sourceRoot(ctx, scope, 'native'), 'settings.json');
    const existing = await readClaudeJson(settingsFile);
    const conflict = !!existing.disableAllHooks || (existing.hooks !== undefined && (!existing.hooks || typeof existing.hooks !== 'object' || Array.isArray(existing.hooks))) || Object.keys(existing.hooks ?? {}).length > 0;
    if (conflict) {
      for (const definition of describeClaudeExtensions(ctx.scopes).filter(c => c.family === 'hooks' && c.scope === scope && c.source !== 'combined')) {
        checks.push(result(ctx, 'hooks', scope, definition.source, definition.scenario, 'blocked', [{ kind: 'diagnostic', detail: 'Native settings were inspected without executing or changing their hooks.', paths: [settingsFile], data: { existingHooks: Object.keys(existing.hooks ?? {}).length > 0, disabledByUser: !!existing.disableAllHooks } }],
          'Existing hooks or disableAllHooks prevent safely measuring this native source. The explicit-settings runtime case is separate and does not replace native discovery.'));
      }
      continue;
    }
    const probe = await hookFixture(ctx, `claude-hooks-${scope}`);
    const tag = ctx.marker(`claude-hook-${scope}`), sharedTag = ctx.marker(`claude-hook-${scope}-shared`);
    const sharedFile = path.join(sourceRoot(ctx, scope, 'shared'), 'hooks.json');
    await ctx.files.jsonEntry(settingsFile, ['hooks'], 'PreToolUse', probe.config(tag).PreToolUse);
    await ctx.files.write(sharedFile, JSON.stringify({ hooks: probe.config(sharedTag) }));
    const options: ClaudeSessionOptions = { label: `extension-hooks-${scope}`, markers: [nonce], skills: [], settingSources: [scope], nativeHooks: true, actions: action };
    try {
      const initial = await runClaudeSession(ctx, options);
      const events = await readClaudeEvents(probe.log);
      const readId = initial.issued.find(a => a.name === 'Read')?.id;
      const hit = events.some(e => e.tag === tag && e.event === 'PreToolUse' && e.toolUseId === readId) && claudeToolReturned(initial, nonce);
      const evidence: Evidence[] = [...claudeExtensionEvidence(initial, [nonce]), { kind: 'hook', detail: 'Owned PreToolUse recorder matched to the actual Read tool ID.', paths: [settingsFile, sharedFile], data: { events } }];
      checks.push(result(ctx, 'hooks', scope, 'native', 'matcher-hit', assertion(initial, hit), evidence, undefined, claudeSessionOk(initial) && !hit));
      checks.push(result(ctx, 'hooks', scope, 'native', 'matcher-miss', assertion(initial, hit && !events.some(e => e.tag === `${tag}-miss`)), evidence, undefined, claudeSessionOk(initial) && (!hit || events.some(e => e.tag === `${tag}-miss`))));
      checks.push(result(ctx, 'hooks', scope, 'shared', 'matcher-discovery', claudeObservation(events.some(e => e.tag === sharedTag), hit, claudeSessionOk(initial)), evidence));
      await ctx.files.restore(settingsFile); await ctx.files.jsonEntry(settingsFile, ['hooks'], 'PreToolUse', probe.config(tag, 'deny').PreToolUse); await probe.clear();
      const denied = await runClaudeSession(ctx, { ...options, label: `extension-hooks-${scope}-deny` });
      const denyEvents = await readClaudeEvents(probe.log);
      const denyId = denied.issued.find(a => a.name === 'Read')?.id;
      const deniedResult = denied.requests.some(r => r.results.some(tool => tool.id === denyId && tool.error));
      const denyWorked = denyEvents.some(e => e.tag === tag && e.toolUseId === denyId) && deniedResult && !claudeToolReturned(denied, nonce);
      checks.push(result(ctx, 'hooks', scope, 'native', 'deny-effect', assertion(denied, denyWorked), [...claudeExtensionEvidence(denied, [nonce]), { kind: 'hook', detail: 'Owned hook denies Read; a matching error result and absence of the secret file nonce prove effect.', data: { events: denyEvents, deniedResult } }], undefined, claudeSessionOk(denied) && !denyWorked));
      const updated = ctx.marker(`claude-hook-${scope}-updated`);
      await ctx.files.restore(settingsFile); await ctx.files.jsonEntry(settingsFile, ['hooks'], 'PreToolUse', probe.config(updated).PreToolUse); await probe.clear();
      const refreshed = await runClaudeSession(ctx, { ...options, label: `extension-hooks-${scope}-refresh` });
      const newEvents = await readClaudeEvents(probe.log);
      const changed = newEvents.some(e => e.tag === updated) && !newEvents.some(e => e.tag === tag) && claudeToolReturned(refreshed, nonce);
      checks.push(result(ctx, 'hooks', scope, 'native', 'fresh-process-refresh', assertion(refreshed, changed), [...claudeExtensionEvidence(refreshed), { kind: 'hook', detail: 'A fresh process used the replaced native hook fixture.', data: { events: newEvents } }], undefined, claudeSessionOk(refreshed) && !changed));
      await probe.clear();
      const disabled = await runClaudeSession(ctx, { ...options, label: `extension-hooks-${scope}-disabled`, disableHooks: true });
      const disabledEvents = await readClaudeEvents(probe.log);
      const stopped = disabledEvents.length === 0 && claudeToolReturned(disabled, nonce);
      checks.push(result(ctx, 'hooks', scope, 'native', 'disabled', assertion(disabled, stopped), [...claudeExtensionEvidence(disabled), { kind: 'hook', detail: 'Native hook explicitly disabled while the same Read remains executable.', data: { events: disabledEvents } }], undefined, claudeSessionOk(disabled) && !stopped));
    } finally { await ctx.files.restore(settingsFile); await ctx.files.restore(sharedFile); }
  }
  const explicit = await hookFixture(ctx, 'claude-hooks-explicit');
  const tag = ctx.marker('claude-hook-explicit');
  const injected = await runClaudeSession(ctx, { label: 'extension-hook-explicit', markers: [nonce], skills: [], settingSources: [], hooks: explicit.config(tag), actions: action });
  const events = await readClaudeEvents(explicit.log);
  const passed = events.some(e => e.tag === tag) && claudeToolReturned(injected, nonce);
  checks.push(result(ctx, 'hooks', primaryScope(ctx.scopes), 'combined', 'explicit-settings-runtime', assertion(injected, passed),
    [...claudeExtensionEvidence(injected), { kind: 'hook', detail: 'Only explicit owned hook settings were enabled; this result makes no native user/project discovery claim.', data: { events, nativeSettingSources: [] } }], undefined, claudeSessionOk(injected) && !passed));
  return checks;
}

async function plugins(ctx: ProbeContext): Promise<ProbeCheck[]> {
  const checks: ProbeCheck[] = [], scope = primaryScope(ctx.scopes);
  const pluginName = ctx.skillName('claude-local-plugin');
  const directory = path.join(ctx.root, pluginName);
  const command = `${pluginName}:probe-command`, skill = `${pluginName}:probe-skill`;
  const commandMarker = ctx.marker('claude-plugin-command'), skillMarker = ctx.marker('claude-plugin-skill');
  const commandFile = path.join(directory, 'commands/probe-command.md');
  await ctx.files.write(path.join(directory, '.claude-plugin/plugin.json'), JSON.stringify({ name: pluginName, version: '1.0.0', description: 'Owned local probe package; no global installation.' }));
  await ctx.files.write(commandFile, commandBody('probe-command', commandMarker, 'PLUGIN_ARGS='));
  await ctx.files.write(path.join(directory, 'skills/probe-skill/SKILL.md'), `---\nname: probe-skill\ndescription: Inert owned plugin skill.\n---\n${skillMarker}\nDo not call tools.\n`);
  // --plugin-dir loads directly, but exact owned cache paths are also registered in case a client release materializes them.
  await ctx.files.trackGenerated(path.join(ctx.home, '.claude/plugins/cache', pluginName));
  const names = [command, skill];
  return withClientUsageCleanup(ctx, 'claude', async () => {
    const session = await runClaudeSession(ctx, { label: 'extension-plugin', pluginDirs: [directory], markers: [commandMarker, skillMarker], skills: names,
      actions: first => first.skillNames.filter(name => names.includes(name)).map(name => ({ name: 'Skill', input: { skill: name } })) });
    const listed = names.every(name => catalogContains(session, name));
    checks.push(result(ctx, 'plugins', scope, 'combined', 'manifest-and-namespace', assertion(session, listed), [...claudeExtensionEvidence(session), { kind: 'catalog', detail: 'Local --plugin-dir package supplied namespaced resources. This does not test a globally installed marketplace package.', paths: [directory], data: { namespace: pluginName, names: names.filter(name => catalogContains(session, name)) } }], undefined, claudeSessionOk(session) && !listed));
    const expanded = contains(session, commandMarker) && contains(session, skillMarker);
    checks.push(result(ctx, 'plugins', scope, 'combined', 'resource-expansion', assertion(session, expanded), claudeExtensionEvidence(session, [commandMarker, skillMarker]), undefined, claudeSessionOk(session) && !expanded));
    const disabled = await runClaudeSession(ctx, { label: 'extension-plugin-disabled', markers: [commandMarker, skillMarker], skills: names, actions: () => [] });
    const absent = names.every(name => !catalogContains(disabled, name)) && !contains(disabled, commandMarker) && !contains(disabled, skillMarker);
    checks.push(result(ctx, 'plugins', scope, 'combined', 'disabled', assertion(disabled, absent), claudeExtensionEvidence(disabled), undefined, claudeSessionOk(disabled) && !absent));
    const updated = ctx.marker('claude-plugin-updated');
    await ctx.files.restore(commandFile); await ctx.files.write(commandFile, commandBody('probe-command', updated, 'PLUGIN_ARGS='));
    const refreshed = await runClaudeSession(ctx, { label: 'extension-plugin-refresh', pluginDirs: [directory], markers: [updated, commandMarker], skills: [command], actions: () => [{ name: 'Skill', input: { skill: command } }] });
    const changed = contains(refreshed, updated) && !contains(refreshed, commandMarker);
    checks.push(result(ctx, 'plugins', scope, 'combined', 'fresh-process-refresh', assertion(refreshed, changed), claudeExtensionEvidence(refreshed, [updated, commandMarker]), undefined, claudeSessionOk(refreshed) && !changed));
    return checks;
  });
}

async function environmentSession(ctx: ProbeContext, label: string, keys: string[], markers: string[], options: Partial<ClaudeSessionOptions> = {}) {
  const missing = ctx.marker('claude-settings-unset');
  const script = `process.stdout.write(JSON.stringify(${JSON.stringify(keys)}.map(key=>process.env[key]??${JSON.stringify(missing)})))`;
  const command = [ctx.node, '-e', script].map(claudeShellQuote).join(' ');
  return runClaudeSession(ctx, { ...options, label, markers: [...markers, missing], skills: [], allowedTools: [`Bash(${command})`], disableHooks: true,
    actions: () => [{ name: 'Bash', input: { command, description: 'Read only the owned probe environment variables' } }] });
}

async function settings(ctx: ProbeContext): Promise<ProbeCheck[]> {
  const checks: ProbeCheck[] = [], owned: string[] = [];
  const nativeFiles = new Map<Scope, string>();
  try {
    for (const scope of ctx.scopes) {
      const markers = { native: ctx.marker(`claude-settings-${scope}-native`), shared: ctx.marker(`claude-settings-${scope}-shared`) };
      const vars = { native: `AP_PROBE_${ctx.runId.replace(/\W/g, '_')}_${scope}_NATIVE`, shared: `AP_PROBE_${ctx.runId.replace(/\W/g, '_')}_${scope}_SHARED` };
      for (const source of ['native', 'shared'] as const) {
        const file = path.join(sourceRoot(ctx, scope, source), 'settings.json');
        await ctx.files.jsonEntry(file, ['env'], vars[source], markers[source]); owned.push(file);
        if (source === 'native') nativeFiles.set(scope, file);
      }
      const initial = await environmentSession(ctx, `extension-settings-${scope}`, Object.values(vars), Object.values(markers), { settingSources: [scope] });
      const nativeControl = claudeToolReturned(initial, markers.native);
      for (const source of ['native', 'shared'] as const) checks.push(result(ctx, 'settings', scope, source, 'environment-effect',
        claudeObservation(claudeToolReturned(initial, markers[source]), nativeControl, claudeSessionOk(initial)), [...claudeExtensionEvidence(initial, Object.values(markers)), { kind: 'config', detail: 'Only owned environment keys were added; their values must return from a real Bash tool, not merely appear in config or the API prompt.', paths: [path.join(sourceRoot(ctx, scope, source), 'settings.json')] }]));
      const updated = ctx.marker(`claude-settings-${scope}-updated`);
      const nativeFile = nativeFiles.get(scope)!;
      await ctx.files.restore(nativeFile); await ctx.files.jsonEntry(nativeFile, ['env'], vars.native, updated);
      const next = await environmentSession(ctx, `extension-settings-${scope}-refresh`, [vars.native], [updated, markers.native], { settingSources: [scope] });
      const changed = claudeToolReturned(next, updated) && !claudeToolReturned(next, markers.native);
      checks.push(result(ctx, 'settings', scope, 'native', 'fresh-process-refresh', assertion(next, changed), claudeExtensionEvidence(next, [updated, markers.native]), undefined, claudeSessionOk(next) && !changed));
      const disabled = await environmentSession(ctx, `extension-settings-${scope}-disabled`, [vars.native], [updated], { settingSources: [] });
      const absent = !claudeToolReturned(disabled, updated) && claudeToolReturned(disabled, ctx.marker('claude-settings-unset'));
      checks.push(result(ctx, 'settings', scope, 'native', 'disabled-source', assertion(disabled, absent), claudeExtensionEvidence(disabled, [updated]), undefined, claudeSessionOk(disabled) && !absent));
      // The transaction intentionally permits one active edit per physical file.
      // Finish each independent-key probe before the precedence-key phase.
      for (const source of ['shared', 'native'] as const) {
        const file = path.join(sourceRoot(ctx, scope, source), 'settings.json');
        await ctx.files.restore(file); owned.splice(owned.lastIndexOf(file), 1);
      }
    }
    const scope = primaryScope(ctx.scopes), variable = `AP_PROBE_${ctx.runId.replace(/\W/g, '_')}_PRECEDENCE`;
    const markers = Object.fromEntries(['user', 'project', 'local', 'flag'].map(source => [source, ctx.marker(`claude-settings-priority-${source}`)]));
    for (const source of ctx.scopes) { const file = nativeFiles.get(source)!; await ctx.files.jsonEntry(file, ['env'], variable, markers[source]); owned.push(file); }
    if (ctx.scopes.includes('user') && ctx.scopes.includes('project')) {
      const session = await environmentSession(ctx, 'extension-settings-priority', [variable], Object.values(markers), { settingSources: ['user', 'project'] });
      const passed = claudeToolReturned(session, markers.project) && !claudeToolReturned(session, markers.user);
      checks.push(result(ctx, 'settings', scope, 'combined', 'user-project-precedence', assertion(session, passed), claudeExtensionEvidence(session, Object.values(markers)), undefined, claudeSessionOk(session) && !passed));
    }
    if (ctx.scopes.includes('project')) {
      const file = path.join(ctx.work, '.claude/settings.local.json');
      await ctx.files.jsonEntry(file, ['env'], variable, markers.local); owned.push(file);
      const session = await environmentSession(ctx, 'extension-settings-local', [variable], Object.values(markers), { settingSources: [...ctx.scopes, 'local'] });
      const passed = claudeToolReturned(session, markers.local) && !claudeToolReturned(session, markers.project);
      checks.push(result(ctx, 'settings', 'project', 'combined', 'local-precedence', assertion(session, passed), claudeExtensionEvidence(session, Object.values(markers)), undefined, claudeSessionOk(session) && !passed));
    }
    const flag = await environmentSession(ctx, 'extension-settings-flag', [variable], Object.values(markers), { settingSources: [...ctx.scopes, 'local'], settingsEnv: { [variable]: markers.flag } });
    const passed = claudeToolReturned(flag, markers.flag) && !claudeToolReturned(flag, markers.local) && !claudeToolReturned(flag, markers.project) && !claudeToolReturned(flag, markers.user);
    checks.push(result(ctx, 'settings', scope, 'combined', 'flag-precedence', assertion(flag, passed), claudeExtensionEvidence(flag, Object.values(markers)), undefined, claudeSessionOk(flag) && !passed));
    return checks;
  } finally { for (const file of owned.reverse()) await ctx.files.restore(file); }
}

export async function runClaudeExtensions(ctx: ProbeContext): Promise<ProbeCheck[]> {
  return withClientUsageCleanup(ctx, 'claude', async () => {
  const selected = EXTENSIONS.filter(family => ctx.families.includes(family));
  if (!selected.length) return [];
  const help = await ctx.run(ctx.executable, ['--help'], { timeoutMs: 15_000, maxOutputBytes: 128_000 });
  const required = ['--settings', '--strict-mcp-config', '--no-session-persistence', '--setting-sources', '--permission-mode'];
  if (selected.includes('agents')) required.push('--agent', '--forward-subagent-text');
  if (selected.includes('commands')) required.push('--disable-slash-commands');
  if (selected.includes('plugins')) required.push('--plugin-dir');
  const missing = required.filter(flag => !help.stdout.includes(flag));
  if (help.code !== 0 || help.timedOut || missing.length) return describeClaudeExtensions(ctx.scopes).filter(c => selected.includes(c.family)).map(c =>
    result(ctx, c.family, c.scope, c.source, c.scenario, 'blocked', [{ kind: 'diagnostic', detail: 'Installed CLI help lacks required isolated native-observer capabilities.', data: { missingFlags: missing, exitCode: help.code, timedOut: help.timedOut } }], 'No fixtures or client sessions were started because the installed CLI cannot run this isolated suite.'));
  const checks: ProbeCheck[] = [];
  for (const family of selected) {
    const suite = { commands, agents, hooks, plugins, settings }[family as 'commands' | 'agents' | 'hooks' | 'plugins' | 'settings'];
    checks.push(...await suite(ctx));
  }
  return checks;
  });
}
