import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { ProbeCaseDefinition } from './contracts.js';
import { PRODUCT_TARGETS, type ProductArtifact, type ProductFamily, type ProductTarget } from './product.js';
import type { ProbeCheck, ProbeContext, Stage } from './types.js';
import { executable } from './inventory.js';
import { runClaudeSession, claudeSessionOk, readClaudeEvents } from './drivers/claude.js';
import { qoderExtensionSession } from './drivers/qoder-extensions.js';
import { artifactCleanupTracker, catalogContains, qoderMcpConfigMatches } from './drivers/qoder.js';
import { qoderFakeCapability } from './drivers/qoder-fake.js';
import { qoderSkillBodyEvidence } from './drivers/qoder-transcript.js';
import { sameQoderFile } from './drivers/qoder-launch.js';
import { observeCodexArtifact } from './drivers/codex-extensions.js';
import { observeAgyArtifact } from './drivers/agy-extensions.js';
import { withClientUsageCleanup } from './usage.js';
import { resolveProbeNetwork } from './network.js';

const CLI: Partial<Record<ProductTarget, string>> = { 'claude-code': 'claude', qodercli: 'qodercli', codex: 'codex', antigravity: 'agy' };
const SHARED_CONSUMERS = ['codex', 'claude-code', 'qodercli', 'antigravity'] as const;
const secondStage = (family: ProductFamily, target?: ProductTarget): Stage => family === 'mcp' || family === 'agents' && target === 'qodercli' ? 'execution' : family === 'agents' || family === 'rules' ? 'context' : 'activation';
export function describeIntegrations(families: readonly string[]): ProbeCaseDefinition[] {
  return (Object.entries(PRODUCT_TARGETS) as [ProductTarget, typeof PRODUCT_TARGETS[ProductTarget]][]).flatMap(([target, capabilities]) =>
    (Object.keys(capabilities) as ProductFamily[]).filter(family => families.includes(family)).flatMap(family => target === 'agents'
      ? SHARED_CONSUMERS.flatMap(consumer => ['discovery', 'activation'].map(stage => ({
        id: `integration:agents:${consumer}:${family}:${stage}`, target, consumer, surface: 'cli' as const,
        layer: 'integration' as const, family, scope: 'project' as const, source: 'shared' as const,
        scenario: `ap-output/${consumer}/${stage}`, stage: stage as Stage, origin: 'ap-output' as const, implementation: 'implemented' as const,
        observer: `Installed ${consumer} independently consumes the unchanged AP .agents/skills output`,
        expectedEvidence: ['AP shared-writer entry path and SHA-256', 'Consumer version and original protocol/body evidence', 'A missing shared resource requires a same-family native positive control'],
      })))
      : ['discovery', secondStage(family, target)].map(stage => ({
      id: `integration:${target}:${family}:${stage}`, target, surface: target === 'qoder' || target === 'cursor' ? 'gui' as const : 'cli' as const,
      layer: 'integration' as const, family, scope: 'project' as const, source: 'combined' as const, scenario: `ap-output/${stage}`, stage: stage as Stage,
      origin: 'ap-output' as const, implementation: (target === 'claude-code' || target === 'qodercli' || target === 'codex' || target === 'antigravity') && !(target === 'qodercli' && stage === 'context') ? 'implemented' as const : 'missing' as const,
      observer: stage === 'discovery' ? 'Installed client native catalog/resolver reads the unmodified AP output' : 'Installed client consumes the unmodified AP output, observed through actual request/tool protocol',
      expectedEvidence: ['AP output path and SHA-256', 'Installed consumer version', 'Independent client event, actual request, or paired tool result; never assistant prose'],
    }))));
}
function check(artifact: ProductArtifact, stage: Stage, outcome: ProbeCheck['outcome'], data: Record<string, unknown>, reason?: string): ProbeCheck {
  const id = `integration:${artifact.target}:${artifact.family}:${stage}`;
  return { id, caseId: id, target: artifact.target, layer: 'integration', origin: 'ap-output', family: artifact.family, scope: 'project', source: 'combined',
    scenario: `ap-output/${stage}`, stage, outcome, evidence: [{ kind: stage === 'discovery' ? 'catalog' : artifact.family === 'mcp' ? 'mcp' : 'context',
      detail: 'Actual installed client consuming AP-generated native output; the output file is not rewritten by this observer.', paths: [artifact.entry], data }], ...(reason ? { reason } : {}) };
}
const contains = (values: unknown, name: string) => Array.isArray(values) && values.some(value => value === name || value?.name === name);
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export async function observeClaudeArtifact(ctx: ProbeContext, artifact: ProductArtifact): Promise<ProbeCheck[]> {
  const { family, name, bodyMarker } = artifact;
  if (family === 'mcp') {
    if (!artifact.mcp) throw new Error('MCP integration requires an executable probe artifact');
    const p = artifact.mcp;
    const lookup = await ctx.run(ctx.executable, ['mcp', 'get', name], { cwd: ctx.work, timeoutMs: 25_000 });
    const discovered = lookup.code === 0 && lookup.stdout.includes(name) && !lookup.timedOut;
    const out = [check(artifact, 'discovery', discovered ? 'observed' : 'inconclusive', { exitCode: lookup.code, nativeResolverMatched: discovered })];
    if (!discovered) return [...out, check(artifact, 'execution', 'blocked', {}, 'Native resolver did not discover this AP output; explicit MCP config is not used to bypass that test.')];
    const session = await runClaudeSession(ctx, { label: 'ap-mcp', markers: [p.nonce], skills: [], mcp: [p], actions: first => first.toolNames.includes(`mcp__${name}__probe`) ? [{ name: `mcp__${name}__probe`, input: {} }] : [] });
    const events = await readClaudeEvents(p.eventsPath);
    const called = events.some(e => e.method === 'tools/call') && events.some(e => e.method === 'RESULT' && e.nonce === p.nonce);
    const returned = session.snapshots.some(s => s.markers.includes(p.nonce));
    out.push(check(artifact, 'execution', called && returned ? 'observed' : 'inconclusive', { nativeResolverMatched: true, isolatedExecution: true, toolsCallRecorded: called, nonceInRequest: returned }));
    return out;
  }
  const control = ctx.skillName(`integration-${family}-control`); const controlMarker = ctx.marker(`${family}-body-control`);
  const directory = path.join(ctx.work, '.claude', family);
  const controlFile = path.join(directory, family === 'skills' ? `${control}/SKILL.md` : `${control}.md`);
  const metadata = family === 'rules' ? 'paths:\n  - "src/**/*.ts"' : `name: ${control}\ndescription: Inert integration positive control`;
  await ctx.files.write(controlFile, `---\n${metadata}\n---\n${controlMarker}\n`);
  const hit = path.join(ctx.work, 'src', 'ap-integration.ts');
  if (family === 'rules') await ctx.files.write(hit, 'export const probe = true;\n');
  const options = { markers: [bodyMarker, controlMarker], skills: [name, control], allowedTools: ['Read', 'Skill', 'Agent'], settingSources: ['project', 'local'] as Array<'project' | 'local'> };
  const baseline = await runClaudeSession(ctx, { ...options, label: `ap-${family}-catalog`, actions: () => [] });
  const catalog = (resource: string) => baseline.catalog.includes(resource) || baseline.snapshots[0]?.skillNames.includes(resource);
  let discovered = Boolean(catalog(name)); let positive = Boolean(catalog(control));
  let session = baseline; let controlSession = baseline;
  if (family === 'agents') {
    controlSession = await runClaudeSession(ctx, { ...options, label: 'ap-agent-control', agent: control, actions: () => [] });
    if (discovered) session = await runClaudeSession(ctx, { ...options, label: 'ap-agent-body', agent: name, actions: () => [] });
  } else if (family === 'commands') {
    controlSession = await runClaudeSession(ctx, { ...options, label: 'ap-command-control', prompt: `/${control}`, actions: () => [] });
    if (discovered) session = await runClaudeSession(ctx, { ...options, label: 'ap-command-body', prompt: `/${name}`, actions: () => [] });
  } else {
    session = await runClaudeSession(ctx, { ...options, label: `ap-${family}-body`, actions: () => family === 'rules'
      ? [{ name: 'Read', input: { file_path: hit } }]
      : [{ name: 'Skill', input: { skill: control } }, ...(discovered ? [{ name: 'Skill', input: { skill: name } }] : [])] });
    controlSession = session;
  }
  const body = session.snapshots.some(s => s.markers.includes(bodyMarker));
  const controlBody = controlSession.snapshots.some(s => s.markers.includes(controlMarker));
  if (family === 'rules') { discovered = body; positive = controlBody; }
  return [check(artifact, 'discovery', discovered ? 'observed' : positive && claudeSessionOk(baseline) ? 'not-observed' : 'inconclusive', { nativePositiveControl: positive, resourceInClient: discovered }),
    check(artifact, secondStage(family), body ? 'observed' : controlBody && claudeSessionOk(session) ? 'not-observed' : 'inconclusive', { bodyMarkerInActualRequest: body, nativeBodyPositiveControl: controlBody, requestCount: session.snapshots.length })];
}

async function qoder(ctx: ProbeContext, artifact: ProductArtifact): Promise<ProbeCheck[]> {
  const unsupported = qoderFakeCapability(ctx.version, await fs.readFile(await fs.realpath(ctx.executable)));
  if (unsupported) return ['discovery', secondStage(artifact.family, artifact.target)].map(stage => check(artifact, stage as Stage, 'blocked', {}, unsupported));
  const cleanup = await artifactCleanupTracker(ctx);
  try {
    const { family, name } = artifact;
    if (family === 'mcp') {
      const p = artifact.mcp; if (!p) throw new Error('MCP integration requires an executable artifact');
      const lookup = await ctx.run(ctx.executable, ['mcp', 'get', name, '--json'], { cwd: ctx.work, timeoutMs: 20_000 });
      const found = lookup.code === 0 && qoderMcpConfigMatches(lookup.stdout, name, p.config);
      const out = [check(artifact, 'discovery', found ? 'observed' : 'inconclusive', { nativeConfigMatches: found })];
      if (!found) return [...out, check(artifact, 'execution', 'blocked', {}, 'AP output was not discovered through the native resolver.')];
      const session = await qoderExtensionSession(ctx, { scope: 'project', label: 'ap-mcp', mcp: [p], steps: [{ name: `mcp__${name}__probe`, args: {} }] });
      const events = await readClaudeEvents(p.eventsPath);
      const called = events.some(e => e.method === 'tools/call') && events.some(e => e.method === 'RESULT' && e.nonce === p.nonce);
      const returned = session.tools.some(t => t.name === `mcp__${name}__probe` && t.successful && t.content.includes(p.nonce));
      return [...out, check(artifact, 'execution', called && returned ? 'observed' : 'inconclusive', { nativeConfigMatches: true, isolatedExecution: true, toolsCallRecorded: called, nonceInToolResult: returned })];
    }
    if (family === 'agents') {
      const listed = await ctx.run(ctx.executable, ['--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', 'agents', 'list'], { cwd: ctx.work, timeoutMs: 15_000 });
      const found = listed.code === 0 && catalogContains(listed.stdout, name);
      if (!found) return [check(artifact, 'discovery', 'inconclusive', { nativeAgentCatalog: false }), check(artifact, 'execution', 'blocked', {}, 'AP agent was not advertised by the native catalog.')];
      const child = await qoderExtensionSession(ctx, { scope: 'project', label: 'ap-agent-dispatch', child: true,
        steps: [{ name: 'Agent', args: { subagent_type: name, description: 'Owned AP integration', prompt: 'Return a harmless answer without tools.' } }] });
      const call = child.tools.find(tool => tool.name === 'Agent' && tool.input.subagent_type === name);
      const dispatched = Boolean(call && child.rows.some(row => row.type === 'system' && row.subtype === 'task_started' && row.subagent_type === name && row.tool_use_id === call.id));
      return [check(artifact, 'discovery', found ? 'observed' : 'inconclusive', { nativeAgentCatalog: found }),
        check(artifact, 'execution', dispatched && call?.successful ? 'observed' : 'inconclusive', { nativeAgentCatalog: found, dispatched, pairedAgentResult: call?.successful === true, bodyInjectionNotClaimed: true })];
    }
    if (family === 'rules') {
      const log = path.join(ctx.root, 'ap-qoder-rule-events.jsonl'); await ctx.files.write(log, ''); await ctx.files.trackGenerated(log);
      const quote = (s: string) => `'${s.replace(/'/g, `'"'"'`)}'`;
      const hit = path.join(ctx.work, 'src/ap-integration.ts'); await ctx.files.write(hit, 'export const probe = true;\n');
      const control = path.join(ctx.work, '.qoder/rules', `${ctx.skillName('integration-rule-control')}.md`);
      await ctx.files.write(control, '---\ntrigger: glob\nglob: "src/**/*.ts"\n---\nInert native positive control.\n');
      const session = await qoderExtensionSession(ctx, { scope: 'project', label: 'ap-rules',
        hooks: { InstructionsLoaded: [{ hooks: [{ type: 'command', command: [ctx.node, ctx.hookRecorder, log].map(quote).join(' ') }] }] }, settings: { hooksConfig: { enabled: true }, disableAllHooks: false }, steps: [{ name: 'Read', args: { file_path: hit } }] });
      const events = await readClaudeEvents(log);
      const matched = (file: string) => events.some(event => typeof event.file_path === 'string' && sameQoderFile(event.file_path, file));
      const loaded = matched(artifact.entry); const positive = matched(control);
      return [check(artifact, 'discovery', loaded ? 'observed' : positive && session.healthy ? 'not-observed' : 'inconclusive', { nativeInstructionsLoaded: loaded, nativePositiveControl: positive, clientHealthy: session.healthy }),
        check(artifact, 'context', 'blocked', { nativeInstructionsLoaded: loaded }, 'InstructionsLoaded proves resource loading; this observer cannot independently capture the AP rule body in model input.')];
    }
    const ownedTranscriptRoot = family === 'skills' ? cleanup.ownedPaths.find(p => path.dirname(p) === path.join(ctx.home, '.qoder/projects')) : undefined;
    const session = await qoderExtensionSession(ctx, { scope: 'project', label: `ap-${family}`, steps: [{ name: 'Skill', args: { skill: name } }], ...(ownedTranscriptRoot ? { ownedTranscriptRoot } : {}) });
    const found = contains(session.init?.[family === 'commands' ? 'slash_commands' : 'skills'], name);
    const used = session.tools.some(t => t.name === 'Skill' && t.input.skill === name && t.successful);
    const body = family === 'skills' ? qoderSkillBodyEvidence(session.result.stdout, session.tools, name, artifact.bodyMarker, session.transcript, session.storedTranscript?.entries) : undefined;
    return [check(artifact, 'discovery', found ? 'observed' : 'inconclusive', { nativeCatalog: found }),
      check(artifact, 'activation', found && used && (family !== 'skills' || body?.observed) ? 'observed' : 'inconclusive', { nativeCatalog: found, pairedSkillToolSucceeded: used,
        ...(body ? { bodyEvidence: body, transcriptRead: session.storedTranscript?.summary } : { bodyInjectionNotClaimed: true }) })];
  } finally { await cleanup(); }
}

export async function observeSharedProductArtifact(artifact: ProductArtifact, consumers: readonly string[] | undefined,
  consume: (artifact: ProductArtifact) => Promise<ProbeCheck[]>): Promise<ProbeCheck[]> {
    const rows: ProbeCheck[] = [];
    for (const consumer of SHARED_CONSUMERS.filter(target => !consumers?.length || consumers.includes(target))) {
      // Dispatch to the consumer adapter while preserving the actual shared entry.
      // Restore producer identity in every returned requirement and provenance row.
      let consumed: ProbeCheck[];
      try { consumed = await consume({ ...artifact, target: consumer }); }
      catch {
        consumed = (['discovery', 'activation'] as const).map(stage => check(artifact, stage, 'blocked', { consumer },
          'This shared-output consumer failed before returning evidence; other consumers remain independent. Raw errors are omitted.'));
      }
      for (const row of consumed) {
        row.id = row.caseId = `integration:agents:${consumer}:${artifact.family}:${row.stage}`;
        row.target = 'agents'; row.source = 'shared'; row.scenario = `ap-output/${consumer}/${row.stage}`;
        row.evidence.push({ kind: 'config', detail: 'The AP shared producer is independently consumed by this installed client; the original entry is not rewritten or migrated.',
          paths: [artifact.entry], data: { producer: 'agents', consumer, originalSharedEntry: artifact.entry } });
        rows.push(row);
      }
    }
    return rows;
}

/** The caller supplies a still-existing output from real AP sync. */
export async function observeProductArtifact(ctx: ProbeContext, artifact: ProductArtifact, options: { proxy?: string; consumers?: readonly string[] } = {}): Promise<ProbeCheck[]> {
  if (artifact.target === 'agents') return observeSharedProductArtifact(artifact, options.consumers, candidate => observeProductArtifact(ctx, candidate, options));
  const name = CLI[artifact.target];
  if (!name || !['claude-code', 'qodercli', 'codex', 'antigravity'].includes(artifact.target)) return [];
  const command = await executable(name);
  if (!command) return ['discovery', secondStage(artifact.family, artifact.target)].map(stage => check(artifact, stage as Stage, 'blocked', {}, 'Installed consumer executable is absent.'));
  const before = await fs.readFile(artifact.entry); const hash = sha(before);
  const binaryBefore = sha(await fs.readFile(await fs.realpath(command)));
  const network = await resolveProbeNetwork(options.proxy ?? (name === 'agy' && process.platform === 'darwin' ? 'system' : 'environment'), ctx.run);
  const run: ProbeContext['run'] = (file, args, runOptions = {}) => ctx.run(file, args, { cwd: artifact.project, ...runOptions, env: { ...network.env, ...runOptions.env, ...(name === 'agy' ? { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' } : {}) } });
  const version = await run(command, ['--version'], { timeoutMs: 15_000, maxOutputBytes: 8192 });
  if (version.code !== 0 || version.timedOut) throw new Error('Cannot query consumer version');
  const derived = { ...ctx, run, executable: command, target: name, version: version.stdout.trim().split('\n')[0], work: artifact.project, scopes: ['project'] as const as ['project'], families: [artifact.family] };
  const rows = artifact.target === 'codex' ? await observeCodexArtifact(derived, artifact)
    : artifact.target === 'antigravity' ? await observeAgyArtifact(derived, artifact)
    : await withClientUsageCleanup(derived, artifact.target === 'claude-code' ? 'claude' : 'qodercli', () => artifact.target === 'claude-code' ? observeClaudeArtifact(derived, artifact) : qoder(derived, artifact));
  const versionAfter = await run(command, ['--version'], { timeoutMs: 15_000, maxOutputBytes: 8192 });
  const unchanged = hash === sha(await fs.readFile(artifact.entry));
  const binaryAfter = sha(await fs.readFile(await fs.realpath(command)));
  const stable = versionAfter.code === 0 && versionAfter.stdout.trim().split('\n')[0] === derived.version && binaryBefore === binaryAfter;
  for (const row of rows) {
    row.evidence.push({ kind: 'config', detail: 'Artifact provenance, consumer entry SHA-256 and version checked before and after observation.', data: { sha256: hash, artifactUnchanged: unchanged, clientVersion: derived.version, versionStable: stable, binaryBefore, binaryAfter, network: network.summary, ...(name === 'agy' ? { processAutoUpdateDisabled: true } : {}) } });
    if (!unchanged || !stable) { row.failure = true; row.outcome = 'error'; }
  }
  return rows;
}
