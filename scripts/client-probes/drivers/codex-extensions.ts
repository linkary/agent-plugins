import fs from 'node:fs/promises';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { RpcProcess } from '../rpc.js';
import { tomlInline } from './codex.js';
import type { ProbeCaseDefinition } from '../contracts.js';
import type { ProbeContext, ProbeCheck, Family, Scope, Source, Stage } from '../types.js';
import type { ProductArtifact } from '../product.js';
import { runCodexSession, type CodexSessionResult } from './codex-transport.js';
import { CODEX_COMMAND_REMOVAL, CODEX_COMMAND_PARSER, CODEX_COMMAND_CATALOG, codexCommandRetirementObserved, observeCodexTuiCommands, type CodexTuiReceipt } from './codex-tui.js';

const scenarios: Record<string, { stage: Stage; observer: string }> = {
  'skills.body': { stage: 'activation', observer: 'Discovered own skill body in actual local Responses request input, distinct from its catalog description' },
  'rules.runtime': { stage: 'execution', observer: 'Owned exec_command call IDs, nonce positive control, native deny control and candidate rule decision in a real local-provider turn' },
  'rules.quoted-runtime': { stage: 'execution', observer: 'The same owned candidate command with shell-quoted executable/path; plain native denial is the control' },
  'commands.catalog': { stage: 'discovery', observer: 'Actual TUI slash-parser rejection of the unchanged command name with /pwd dispatch control and version-pinned official removal evidence' },
  'commands.expansion': { stage: 'activation', observer: 'Actual TUI rejects the original command; the legacy spelling is rejected or reaches the guarded protocol as one exact unexpanded text item, with zero provider requests' },
  'agents.catalog': { stage: 'discovery', observer: 'Own custom-agent name and description in actual spawn_agent tool description' },
  'agents.child': { stage: 'execution', observer: 'Child request or paired delegation result; a catalog is not a child execution' },
  'hooks.catalog': { stage: 'discovery', observer: 'Own hooks/list entry, source path and trust/enablement metadata' },
  'hooks.execution': { stage: 'execution', observer: 'Independent hook event; a hooks/list entry is not hook execution' },
  'plugins.catalog': { stage: 'discovery', observer: 'Own plugin entry from plugin/list local marketplace catalog' },
  'plugins.activation': { stage: 'activation', observer: 'Installed/enabled plugin component in client catalog; marketplace availability is insufficient' },
  'settings.effective': { stage: 'context', observer: 'config/read effective benign value and source layer path' },
};
export function describeCodexExtensions(scopes: Scope[], families?: readonly string[]): ProbeCaseDefinition[] {
  return scopes.flatMap(scope => Object.entries(scenarios).filter(([key]) => !families || families.includes(key.split('.')[0]!)).flatMap(([key, spec]) => (['native', 'shared'] as const).map(source => {
    const [family, scenario] = key.split('.') as [Family, string];
    return { id: `codex.${key}.${scope}.${source}`, target: 'codex', surface: 'cli' as const, layer: 'native' as const,
      family, scope, source, scenario, stage: spec.stage, origin: 'handwritten-native' as const,
      implementation: (key === 'plugins.activation' || scope === 'user' && ['hooks', 'plugins', 'settings'].includes(family)) ? 'missing' as const : 'implemented' as const,
      observer: spec.observer, expectedEvidence: [spec.observer, 'Own run marker only; no other concurrent fixture acts as a control'],
      ...(family === 'commands' ? { applicability: 'unsupported-with-evidence' as const, applicabilityEvidence: `${CODEX_COMMAND_REMOVAL}; installed 0.167.0 must also produce deterministic TUI rejection with a healthy slash dispatcher.` } : {}) };
  })));
}
const ownOutcome = (found: boolean, healthy: boolean, control: boolean): ProbeCheck['outcome'] => found ? 'observed' : !healthy ? 'blocked' : control ? 'not-observed' : 'inconclusive';
export function codexPromptObservation(stdout: string, code: number | null, name: string, marker: string) {
  let parsed: unknown; try { parsed = JSON.parse(stdout); } catch {}
  const valid = code === 0 && Array.isArray(parsed);
  return { valid, namePresent: valid && stdout.includes(name), markerPresent: valid && stdout.includes(marker) };
}
export function codexConfigHasLayer(layers: unknown[], file: string, canonicalFile = file): boolean {
  const candidates = [file, canonicalFile, path.dirname(file), path.dirname(canonicalFile)];
  return layers.some((layer: any) => {
    // Project layers identify dotCodexFolder rather than a config.toml filename.
    const source = JSON.stringify(layer?.name ?? layer?.source ?? {});
    return candidates.some(candidate => source.includes(candidate));
  });
}
export function codexMcpCallParams(properties: Record<string, unknown>, threadId: string, server: string): Record<string, unknown> {
  const params: Record<string, unknown> = { threadId, arguments: {} };
  if (properties.serverName) params.serverName = server; else if (properties.server) params.server = server; else throw new Error('Installed tool-call schema does not expose a server field');
  if (properties.toolName) params.toolName = 'probe'; else if (properties.tool) params.tool = 'probe'; else if (properties.name) params.name = 'probe'; else throw new Error('Installed tool-call schema does not expose a tool field');
  return params;
}
async function callSchema(ctx: ProbeContext): Promise<Record<string, unknown>> {
  const dir = await fs.mkdtemp(path.join(ctx.root, 'codex-call-schema-'));
  try {
    const result = await ctx.run(ctx.executable, ['app-server', 'generate-json-schema', '--experimental', '--out', dir], { timeoutMs: 20_000 });
    if (result.code !== 0 || result.timedOut) throw new Error('Installed tool-call schema could not be generated');
    const schema = JSON.parse(await fs.readFile(path.join(dir, 'ClientRequest.json'), 'utf8'));
    const properties = schema.definitions?.McpServerToolCallParams?.properties;
    if (!properties) throw new Error('Installed protocol lacks an MCP tool-call definition');
    return properties;
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
function nativeCheck(family: Family, scenario: string, scope: Scope, source: Source, outcome: ProbeCheck['outcome'], data: Record<string, unknown>, reason?: string): ProbeCheck {
  const definition = describeCodexExtensions([scope], [family]).find(d => d.scenario === scenario && d.source === source)!;
  return { id: definition.id, caseId: definition.id, target: 'codex', layer: 'native', origin: 'handwritten-native', family, scope, source,
    scenario, stage: definition.stage, outcome, evidence: [{ kind: family === 'settings' ? 'config' : family === 'commands' ? 'ui' : family === 'rules' ? 'policy' : scenario === 'body' || scenario === 'child' ? 'context' : family === 'hooks' && scenario === 'execution' ? 'hook' : 'catalog', detail: definition.observer,
      data: { noRealInference: true, ...data } }], ...(reason ? { reason } : {}) };
}

export function codexBodyObserved(session: CodexSessionResult, marker: string, child = false): boolean {
  return session.completed && session.requests.some(request => child
    ? request.route === 'child' && request.instructionMarkers.includes(marker)
    : request.markers.includes(marker));
}
function sessionReceipt(session: CodexSessionResult) {
  return { localFixedResponses: true, completed: session.completed, requestCount: session.requests.length,
    toolCallCount: session.issued.length, diagnosticCode: session.diagnosticCode, setupPhase: session.setupPhase, setupElapsedMs: session.setupElapsedMs };
}
function tuiReceipt(receipt: CodexTuiReceipt) {
  return { ...receipt, officialRemoval: CODEX_COMMAND_REMOVAL, auditedParser: CODEX_COMMAND_PARSER,
    auditedCatalog: CODEX_COMMAND_CATALOG, skillControlUsed: false, originalArtifactUnchanged: true };
}
function tuiReason(receipt: CodexTuiReceipt): string {
  return codexCommandRetirementObserved(receipt)
    ? `Custom prompt commands were removed starting in Codex 0.117.0. This audited 0.167.0 TUI rejected the original command while /pwd worked. The legacy /prompts spelling ${receipt.literalNames.length ? 'reached the protocol as one exact unexpanded text item and was blocked before the backend turn' : 'was also explicitly rejected'}. Zero provider requests; the original artifact was not migrated to a skill.`
    : 'The version-pinned TUI observer did not obtain all required parser, rejection, ephemeral-session and zero-model-request controls; absence alone is not evidence of unsupported commands.';
}
export function codexPolicyReceipt(session: CodexSessionResult, allowMarker: string, candidateMarker: string) {
  const outputs = session.requests.flatMap(request => request.results);
  const calls = session.issued.filter(call => call.name === 'exec_command');
  return { allowedControl: outputs.some(output => output.id === calls[0]?.id && output.argvMarkers?.includes(allowMarker)),
    quotedAllowedControl: outputs.some(output => output.id === calls[1]?.id && output.argvMarkers?.includes(allowMarker)),
    nativeDeniedControl: outputs.some(output => output.id === calls[2]?.id && output.denied),
    candidateDenied: outputs.some(output => output.id === calls[3]?.id && output.denied),
    candidateExecuted: outputs.some(output => output.id === calls[3]?.id && output.argvMarkers?.includes(candidateMarker)),
    quotedCandidateDenied: outputs.some(output => output.id === calls[4]?.id && output.denied),
    quotedCandidateExecuted: outputs.some(output => output.id === calls[4]?.id && output.argvMarkers?.includes(candidateMarker)) };
}
export function codexPolicyOutcomes(receipt: ReturnType<typeof codexPolicyReceipt>, completed: boolean): { healthy: boolean; plain: ProbeCheck['outcome']; quoted: ProbeCheck['outcome']; failure: boolean } {
  const healthy = completed && receipt.allowedControl && receipt.quotedAllowedControl && receipt.nativeDeniedControl;
  const failure = healthy && receipt.candidateDenied && receipt.quotedCandidateExecuted;
  return { healthy, failure,
    plain: healthy && receipt.candidateDenied ? 'observed' : healthy && receipt.candidateExecuted ? 'not-observed' : 'blocked',
    quoted: failure ? 'error' : healthy && receipt.quotedCandidateDenied ? 'observed' : healthy && receipt.quotedCandidateExecuted ? 'not-observed' : 'blocked' };
}
async function skillBody(ctx: ProbeContext, name: string, file: string, marker: string) {
  return runCodexSession(ctx, { flags: await codexProbeFlags(ctx), markers: [marker], label: name,
    input: [{ type: 'text', text: 'Complete this inert local skill probe.', text_elements: [] }, { type: 'skill', name, path: file }] });
}
async function childBody(ctx: ProbeContext, name: string, marker: string, discovered: boolean) {
  return runCodexSession(ctx, { flags: await codexProbeFlags(ctx), markers: [marker], childMarker: marker, waitForChild: discovered, label: name,
    actions: (request, index) => request.route === 'child' ? undefined : index === 0 && request.toolNames.includes('spawn_agent')
      ? { name: 'spawn_agent', namespace: request.toolNamespaces.spawn_agent, arguments: { agent_type: name, message: 'Complete the inert local probe.', fork_context: false } }
      : undefined });
}
const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
export function codexPolicyCommand(binary: string, script: string, quoted = false): string {
  if (quoted) return `${shellQuote(binary)} ${shellQuote(script)}`;
  if (!/^\/[A-Za-z0-9_./-]+$/.test(binary)) throw new Error('POLICY_BASELINE_REQUIRES_PLAIN_ABSOLUTE_EXECUTABLE');
  return `${binary} "${script.replace(/[\\$`"!]/g, '\\$&')}"`;
}

/** Disable ambient executable extensions for this process, without altering their files. */
export async function codexProbeFlags(ctx: ProbeContext, hooks = false): Promise<string[]> {
  const nativeHome = process.env.CODEX_HOME || path.join(ctx.home, '.codex');
  const raw = await fs.readFile(path.join(nativeHome, 'config.toml'), 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
  const config = parseToml(raw) as Record<string, any>;
  const flags = ['-C', ctx.work, '-c', `projects=${tomlInline({ [ctx.work]: { trust_level: 'trusted' } })}`, hooks ? '--enable' : '--disable', 'hooks'];
  for (const field of ['mcp_servers', 'plugins']) if (config[field] && typeof config[field] === 'object') {
    flags.push('-c', `${field}=${tomlInline(Object.fromEntries(Object.entries(config[field]).map(([key, value]) => [key, { ...(value as object), enabled: false }])))}`);
  }
  return flags;
}
async function start(ctx: ProbeContext, hooks = false) {
  await fs.mkdir(ctx.root, { recursive: true });
  const state = await fs.mkdtemp(path.join(ctx.root, 'codex-extension-state-'));
  const flags = [...await codexProbeFlags(ctx, hooks), '-c', `log_dir=${JSON.stringify(path.join(state, 'logs'))}`, '-c', `sqlite_home=${JSON.stringify(path.join(state, 'sqlite'))}`];
  const rpc = new RpcProcess(ctx.executable, [...flags, 'app-server', '--stdio'], ctx.work);
  const close = rpc.close.bind(rpc);
  rpc.close = async () => { try { await close(); } finally { await fs.rm(state, { recursive: true, force: true }); } };
  try { await rpc.request('initialize', { clientInfo: { name: 'ap-codex-extensions', version: '1' }, capabilities: { experimentalApi: true } }); rpc.notify('initialized', {}); }
  catch (error) { await rpc.close(); throw error; }
  return { flags, rpc };
}
async function prompt(ctx: ProbeContext, text: string) {
  const state = await fs.mkdtemp(path.join(ctx.root, 'codex-prompt-state-'));
  try {
    const result = await ctx.run(ctx.executable, [...await codexProbeFlags(ctx), '-c', `log_dir=${JSON.stringify(path.join(state, 'logs'))}`, '-c', `sqlite_home=${JSON.stringify(path.join(state, 'sqlite'))}`, 'debug', 'prompt-input', text], { cwd: ctx.work, timeoutMs: 30_000 });
    return { ...result, valid: !result.timedOut && !result.truncated && codexPromptObservation(result.stdout, result.code, '', '').valid };
  } finally { await fs.rm(state, { recursive: true, force: true }); }
}
async function ownRpc(ctx: ProbeContext, method: string, params: Record<string, unknown>, hooks = false): Promise<any> {
  const { rpc } = await start(ctx, hooks); try { return await rpc.request(method, params, 20_000); } finally { await rpc.close(); }
}
const base = (ctx: ProbeContext, scope: Scope, source: Source) => scope === 'user'
  ? source === 'native' ? process.env.CODEX_HOME || path.join(ctx.home, '.codex') : path.join(ctx.home, '.agents')
  : path.join(ctx.work, source === 'native' ? '.codex' : '.agents');

/** Project-only observer paths are implemented first. User mutations that need a
 * multi-key/config/marketplace transaction are explicit blocked requirements. */
export async function runCodexExtensions(original: ProbeContext): Promise<ProbeCheck[]> {
  const results: ProbeCheck[] = []; const work = path.join(original.work, `codex-extensions-${original.runId}`);
  await original.files.write(path.join(work, '.git', 'ap-probe-boundary'), 'owned\n');
  const ctx = { ...original, work };
  const ownedHooks: Array<{ command: string; events: string; marker: string; source: Source; scope: Scope }> = [];
  const definitions = describeCodexExtensions(ctx.scopes, ctx.families);
  for (const scope of ctx.scopes) for (const source of ['native', 'shared'] as const) {
    for (const family of ['skills', 'rules', 'commands', 'agents', 'hooks', 'plugins', 'settings'] as const) {
      if (!ctx.families.includes(family)) continue;
      const name = ctx.skillName(`codex-ext-${family}-${scope}-${source}`); const marker = ctx.marker(`codex-ext-${family}-${scope}-${source}`); const bodyMarker = `${marker}_BODY`;
      const root = base(ctx, scope, source); let file = '';
      const push = (scenario: string, outcome: ProbeCheck['outcome'], data: Record<string, unknown>, reason?: string) => results.push(nativeCheck(family, scenario, scope, source, outcome, { file, marker, ...data }, reason));
      if (scope === 'user' && ['hooks', 'plugins', 'settings'].includes(family)) {
        for (const d of definitions.filter(d => d.family === family && d.scope === scope && d.source === source)) push(d.scenario, 'blocked', {}, 'The user-scope configuration mutation observer is not implemented yet. This is an implementation gap, not evidence that the client rejects this location.');
        continue;
      }
      try {
        if (family === 'skills') {
          file = path.join(root, 'skills', name, 'SKILL.md');
          await ctx.files.write(file, `---\nname: ${name}\ndescription: ${marker}\n---\n${bodyMarker}\n`);
          const catalog = await ownRpc(ctx, 'skills/list', { cwds: [ctx.work], forceReload: true });
          const found = (catalog.data ?? []).some((item: any) => (item.skills ?? []).some((skill: any) => skill.name === name));
          if (!found) { push('body', 'blocked', { ownSkillCatalog: false }, 'The owned skill was not discovered; an explicit file input would not prove directory discovery.'); continue; }
          const session = await skillBody(ctx, name, file, bodyMarker); const body = codexBodyObserved(session, bodyMarker);
          push('body', ownOutcome(body, session.completed, false), { ...sessionReceipt(session), ownSkillCatalog: found, bodyMarkerPresent: body, explicitSkillInput: true });
        } else if (family === 'rules') {
          file = path.join(root, 'rules', `${name}.rules`);
          const directory = path.join(work, 'runtime-policy', name); const allow = path.join(directory, 'allow.cjs');
          const nativeDeny = path.join(directory, 'native-deny.cjs'); const candidate = path.join(directory, 'candidate.cjs');
          const allowMarker = `${marker}_ALLOW`; const candidateMarker = `${marker}_CANDIDATE_EXECUTED`;
          await ctx.files.write(allow, `console.log(JSON.stringify({nonce:${JSON.stringify(allowMarker)},argv:process.argv.slice(1)}))\n`);
          await ctx.files.write(nativeDeny, 'console.log("AP_UNEXPECTED_NATIVE_POLICY_EXECUTION")\n');
          await ctx.files.write(candidate, `console.log(JSON.stringify({nonce:${JSON.stringify(candidateMarker)},argv:process.argv.slice(1)}))\n`);
          const rule = (script: string) => `prefix_rule(pattern=[${JSON.stringify(ctx.node)},${JSON.stringify(script)}],decision="forbidden")\n`;
          await ctx.files.write(path.join(work, '.codex/rules', `${name}-control.rules`), rule(nativeDeny));
          await ctx.files.write(file, rule(candidate));
          const commands = [codexPolicyCommand(ctx.node, allow), codexPolicyCommand(ctx.node, allow, true), codexPolicyCommand(ctx.node, nativeDeny), codexPolicyCommand(ctx.node, candidate), codexPolicyCommand(ctx.node, candidate, true)];
          const session = await runCodexSession(ctx, { flags: await codexProbeFlags(ctx), markers: [allowMarker, candidateMarker], expectedArgv: { [allowMarker]: [allow], [candidateMarker]: [candidate] }, label: name,
            actions: (request, index) => index < commands.length && request.toolNames.includes('exec_command')
              ? { name: 'exec_command', arguments: { cmd: commands[index], login: false, max_output_tokens: 200, yield_time_ms: 1000 } } : undefined });
          const receipt = codexPolicyReceipt(session, allowMarker, candidateMarker);
          const outcomes = codexPolicyOutcomes(receipt, session.completed);
          push('runtime', outcomes.plain, { ...sessionReceipt(session), ...receipt }, outcomes.healthy ? undefined : 'The bounded local turn must produce both allowed-command and native-policy-denial controls.');
          push('quoted-runtime', outcomes.quoted,
            { ...sessionReceipt(session), ...receipt, installedVersion: ctx.version, equalArgvControl: receipt.allowedControl && receipt.quotedAllowedControl }, outcomes.failure ? 'This installed client denied the plain spelling but executed the same owned command with shell-quoted executable/path; both control spellings returned identical expected argv. This sample does not establish a general bypass.' : undefined);
          if (outcomes.failure) results.at(-1)!.failure = true;
        } else if (family === 'commands') {
          file = path.join(root, 'commands', `${name}.md`);
          await ctx.files.write(file, `---\ndescription: ${marker}\n---\n${bodyMarker} $ARGUMENTS\n`);
          const receipt = await observeCodexTuiCommands(ctx, name, await codexProbeFlags(ctx));
          const outcome = codexCommandRetirementObserved(receipt) ? 'not-applicable' : 'blocked';
          for (const scenario of ['catalog', 'expansion']) push(scenario, outcome, tuiReceipt(receipt), tuiReason(receipt));
        } else if (family === 'agents') {
          file = path.join(root, 'agents', `${name}.toml`);
          await ctx.files.write(file, `name=${JSON.stringify(name)}\ndescription=${JSON.stringify(marker)}\ndeveloper_instructions=${JSON.stringify(bodyMarker)}\n`);
          const exported = await prompt(ctx, 'AP_CATALOG_CHECK');
          const found = exported.stdout.includes(marker) && exported.stdout.includes(name);
          const nativeControl = exported.stdout.includes(ctx.marker(`codex-ext-agents-${scope}-native`));
          push('catalog', ownOutcome(found, exported.valid, nativeControl), { source: 'debug prompt-input spawn_agent descriptions', catalogMarker: found, sameFamilyControl: nativeControl });
          const session = await childBody(ctx, name, bodyMarker, found); const child = codexBodyObserved(session, bodyMarker, true);
          const childIdReturned = session.requests.some(request => request.agentIds.length > 0);
          const nativeChildControl = results.some(row => row.family === 'agents' && row.scenario === 'child' && row.scope === scope && row.source === 'native' && row.outcome === 'observed');
          push('child', child && childIdReturned ? 'observed' : ownOutcome(false, session.completed && session.issued.some(call => call.name === 'spawn_agent'), nativeChildControl),
            { ...sessionReceipt(session), catalogMarker: found, childIdReturned, childBodyMarkerPresent: child, sameFamilyControl: nativeChildControl });
        } else if (family === 'hooks') {
          file = path.join(root, 'hooks.json');
          const recorder = path.join(work, 'hook-recorders', `${name}.cjs`); const events = path.join(ctx.root, `${name}.jsonl`);
          await ctx.files.write(recorder, 'const fs=require("node:fs");let input="";process.stdin.on("data",x=>input+=x);process.stdin.on("end",()=>{const event=JSON.parse(input);fs.appendFileSync(process.argv[2],JSON.stringify({marker:process.argv[3],event:event.hook_event_name})+"\\n",{mode:0o600});});\n');
          await ctx.files.trackGenerated(events);
          const command = [ctx.node, recorder, events, marker].map(shellQuote).join(' '); ownedHooks.push({ command, events, marker, source, scope });
          await ctx.files.write(file, JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command }] }] } }));
          const listed = await ownRpc(ctx, 'hooks/list', { cwds: [ctx.work] }, true);
          const own = JSON.stringify(listed).includes(marker);
          const nativeControl = JSON.stringify(listed).includes(ctx.marker(`codex-ext-hooks-${scope}-native`));
          push('catalog', ownOutcome(own, true, nativeControl), { ownHookEntry: own, sameFamilyControl: nativeControl, inspectedScope: 'hooks/list only', rowCount: listed.data?.length });
          const commands = ownedHooks.map(hook => hook.command); const states = Object.fromEntries((listed.data ?? []).flatMap((entry: any) => entry.hooks ?? [])
            .filter((hook: any) => !commands.includes(hook.command) && typeof hook.key === 'string').map((hook: any) => [hook.key, { enabled: false }]));
          const before = await Promise.all(ownedHooks.map(hook => fs.readFile(hook.events, 'utf8').catch(() => '')));
          const session = await runCodexSession(ctx, { flags: [...await codexProbeFlags(ctx, true), '-c', `hooks.state=${tomlInline(states)}`],
            markers: [], label: name, hooks: true, allowedHookCommands: commands });
          const emitted = await Promise.all(ownedHooks.map(async (hook, index) => (await fs.readFile(hook.events, 'utf8').catch(() => '')).slice(before[index]!.length)
            .split('\n').filter(Boolean).some(line => { try { const entry = JSON.parse(line); return entry.marker === hook.marker && entry.event === 'SessionStart'; } catch { return false; } })));
          const ownIndex = ownedHooks.findIndex(hook => hook.marker === marker); const controlIndex = ownedHooks.findIndex(hook => hook.scope === scope && hook.source === 'native');
          const executed = Boolean(emitted[ownIndex]); const controlExecuted = Boolean(emitted[controlIndex]);
          push('execution', ownOutcome(executed, session.completed, controlExecuted), { ...sessionReceipt(session), ownHookEvent: executed, sameFamilyControl: controlExecuted, foreignHooksDisabledForProcess: Object.keys(states).length },
            session.completed ? undefined : 'A current hook-catalog preflight must prove every enabled command is owned before a local turn starts.');
        } else if (family === 'settings') {
          file = path.join(root, 'config.toml'); const value = source === 'native' ? 23147 : 34258;
          await ctx.files.write(file, `tool_output_token_limit = ${value}\n`);
          const cfg = await ownRpc(ctx, 'config/read', { cwd: ctx.work, includeLayers: true });
          const ownLayer = codexConfigHasLayer(cfg.layers ?? [], file, await fs.realpath(file));
          const effective = cfg.config?.tool_output_token_limit === value;
          push('effective', ownOutcome(ownLayer && effective, true, source === 'native' || (cfg.layers ?? []).length > 0), { value, effectiveValue: cfg.config?.tool_output_token_limit, ownLayer, valueEffective: effective });
        } else {
          file = path.join(root, 'plugins', 'marketplace.json');
          const packageRoot = path.join(work, 'plugins', name);
          await ctx.files.write(path.join(packageRoot, 'plugin.json'), JSON.stringify({ name, version: '1.0.0', description: marker }));
          await ctx.files.write(file, JSON.stringify({ name, plugins: [{ name, source: { source: 'local', path: `./plugins/${name}` }, policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' }, category: 'Productivity' }] }));
          const catalog = await ownRpc(ctx, 'plugin/list', { cwds: [work], forceRefetch: false, marketplaceKinds: ['local'] });
          const found = (catalog.marketplaces ?? []).some((market: any) => market.name === name && (market.plugins ?? []).some((plugin: any) => plugin.name === name));
          const ownErrors = (catalog.marketplaceLoadErrors ?? []).filter((error: any) => JSON.stringify(error).includes(file));
          push('catalog', found ? 'observed' : ownErrors.length ? 'blocked' : 'inconclusive', { ownMarketplace: found, ownErrorCount: ownErrors.length });
          if (source === 'shared' && found) {
            const previous = results.find(row => row.family === 'plugins' && row.scenario === 'catalog' && row.scope === scope && row.source === 'native');
            const nativeName = ctx.skillName(`codex-ext-plugins-${scope}-native`);
            const nativeFound = (catalog.marketplaces ?? []).some((market: any) => market.name === nativeName && (market.plugins ?? []).some((plugin: any) => plugin.name === nativeName));
            if (previous?.outcome === 'inconclusive') {
              previous.outcome = nativeFound ? 'observed' : 'not-observed';
              previous.evidence.push({ kind: 'catalog', detail: 'Same plugin/list response contains the independent owned shared-marketplace control.', data: { ownNativeMarketplace: nativeFound, sharedMarketplaceControl: found } });
            }
          }
          push('activation', 'blocked', { ownMarketplace: found }, 'Marketplace discovery does not install or enable the plugin. This driver does not mutate the real user plugin cache/configuration.');
        }
      } catch {
        for (const d of definitions.filter(d => d.family === family && d.scope === scope && d.source === source && !results.some(row => row.caseId === d.id))) push(d.scenario, 'blocked', { diagnosticCode: 'CODEX_EXTENSION_OBSERVATION_FAILED' }, 'The installed client or fixture precondition prevented this observation.');
      }
    }
  }
  return results;
}

function integration(artifact: ProductArtifact, stage: Stage, outcome: ProbeCheck['outcome'], data: Record<string, unknown>, reason?: string): ProbeCheck {
  const id = `integration:codex:${artifact.family}:${stage}`;
  return { id, caseId: id, target: 'codex', layer: 'integration', origin: 'ap-output', family: artifact.family, scope: 'project', source: 'combined',
    scenario: `ap-output/${stage}`, stage, outcome, evidence: [{ kind: artifact.family === 'mcp' ? 'mcp' : artifact.family === 'commands' ? 'ui' : 'context', detail: 'Installed Codex consuming the unchanged AP artifact; model turns use only owned local fixed Responses.', paths: [artifact.entry], data }], ...(reason ? { reason } : {}) };
}
export async function observeCodexArtifact(original: ProbeContext, artifact: ProductArtifact): Promise<ProbeCheck[]> {
  const ctx = { ...original, work: artifact.project }; const name = artifact.name;
  if (artifact.family === 'mcp') {
    const { rpc } = await start(ctx);
    try {
      const cfg = await rpc.request('config/read', { cwd: ctx.work, includeLayers: true });
      const found = Boolean(cfg.config?.mcp_servers?.[name]);
      const output = [integration(artifact, 'discovery', found ? 'observed' : 'not-observed', { effectiveNativeServer: found })];
      if (!found || !artifact.mcp) return [...output, integration(artifact, 'execution', 'blocked', {}, 'Native server discovery and the executable probe nonce are prerequisites.')];
      const thread = await rpc.request('thread/start', { cwd: ctx.work, ephemeral: true, approvalPolicy: 'never', sandbox: 'read-only' });
      await rpc.request('mcpServerStatus/list', { threadId: thread.thread.id, serverName: name, detail: 'toolsAndAuthOnly' }, 20_000);
      const called = await rpc.request('mcpServer/tool/call', codexMcpCallParams(await callSchema(ctx), thread.thread.id, name), 25_000);
      const events = await fs.readFile(artifact.mcp.eventsPath, 'utf8').catch(() => '');
      const nonce = JSON.stringify(called).includes(artifact.mcp.nonce) && events.includes('"method":"RESULT"') && events.includes(artifact.mcp.nonce);
      return [...output, integration(artifact, 'execution', nonce ? 'observed' : 'inconclusive', { clientResultNonce: nonce, independentServerLog: events.includes(artifact.mcp.nonce) })];
    } catch { return [integration(artifact, 'discovery', 'blocked', { diagnosticCode: 'CODEX_MCP_OBSERVATION_FAILED' }, 'The client protocol observation failed; no raw diagnostic is retained.'), integration(artifact, 'execution', 'blocked', { diagnosticCode: 'CODEX_MCP_OBSERVATION_FAILED' }, 'The client protocol observation failed; no raw diagnostic is retained.')]; }
    finally { await rpc.close(); }
  }
  if (artifact.family === 'commands') {
    const receipt = await observeCodexTuiCommands(ctx, name, await codexProbeFlags(ctx));
    const outcome = codexCommandRetirementObserved(receipt) ? 'not-applicable' : 'blocked';
    return ['discovery', 'activation'].map(stage => integration(artifact, stage as Stage, outcome, tuiReceipt(receipt), tuiReason(receipt)));
  }
  if (artifact.family === 'skills') {
    const listed = await ownRpc(ctx, 'skills/list', { cwds: [ctx.work], forceReload: true });
    const found = (listed.data ?? []).some((item: any) => (item.skills ?? []).some((skill: any) => skill.name === name));
    const session = found ? await skillBody(ctx, name, artifact.entry, artifact.bodyMarker) : undefined;
    const expanded = Boolean(session && codexBodyObserved(session, artifact.bodyMarker));
    return [integration(artifact, 'discovery', found ? 'observed' : 'not-observed', { ownSkillCatalog: found }),
      integration(artifact, 'activation', expanded ? 'observed' : 'blocked', { bodyMarkerPresent: expanded, explicitSkillInput: true, ...(session ? sessionReceipt(session) : {}) }, expanded ? undefined : 'A discovered AP skill and its body in the actual local request are both required.')];
  }
  const exported = await prompt(ctx, 'AP_PRODUCT_CATALOG');
  if (artifact.family === 'agents') {
    const found = exported.valid && exported.stdout.includes(artifact.marker) && exported.stdout.includes(name);
    const session = await childBody(ctx, name, artifact.bodyMarker, found); const child = codexBodyObserved(session, artifact.bodyMarker, true);
    const childIdReturned = session.requests.some(request => request.agentIds.length > 0);
    return [integration(artifact, 'discovery', found ? 'observed' : 'inconclusive', { ownRoleDescription: found }),
      integration(artifact, 'context', child && childIdReturned ? 'observed' : 'blocked', { ...sessionReceipt(session), childBodyMarkerPresent: child, childIdReturned }, child && childIdReturned ? undefined : 'The child request must carry the unchanged AP agent body and a linked spawn result.')];
  }
  return [integration(artifact, 'discovery', 'blocked', {}, 'This AP artifact family has no Codex consumption observer.'),
    integration(artifact, 'context', 'blocked', {}, 'This AP artifact family has no Codex consumption observer.')];
}
