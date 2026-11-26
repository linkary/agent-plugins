import fs from 'node:fs/promises';
import path from 'node:path';
import { parse, type ParseError } from 'jsonc-parser';
import type { ClientDriver, Family, McpProbe, ProbeCheck, ProbeContext, ProcessResult, Scope, Source } from '../types.js';
import { probeQoderFakeExecution } from './qoder-fake.js';
import { sameQoderFile, withQoderHooks } from './qoder-launch.js';
import { withClientUsageCleanup } from '../usage.js';

export type QoderFixture = { family: Family; scope: Scope; source: Source; path: string; name: string; conditional?: boolean; resolvedPath?: string; marker?: string };
type Fixture = QoderFixture;
export type QoderMcpMeasurement = { fixture: Fixture; probe: McpProbe; discovered: boolean;
  discoveryOutcome: 'observed' | 'not-observed' | 'inconclusive'; nativePositiveControl: boolean };
type HookEvent = Record<string, unknown>;

const SOURCES = ['native', 'shared'] as const;
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;

/** A catalog match is discovery evidence, never evidence that the skill ran. */
export function catalogContains(output: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-zA-Z0-9_-])${escaped}($|[^a-zA-Z0-9_-])`, 'm').test(output.replace(ANSI, ''));
}

export function parseHookEvents(contents: string): HookEvent[] {
  return contents.split('\n').flatMap(line => {
    try {
      const event: unknown = JSON.parse(line);
      return event && typeof event === 'object' && !Array.isArray(event) ? [event as HookEvent] : [];
    } catch { return []; }
  });
}

export function instructionEvent(events: HookEvent[], file: string): HookEvent | undefined {
  return events.find(event => event.hook_event_name === 'InstructionsLoaded'
    && typeof event.file_path === 'string' && sameQoderFile(event.file_path, file));
}

function check(fixture: Fixture, stage: ProbeCheck['stage'], outcome: ProbeCheck['outcome'], detail: string,
  data?: Record<string, unknown>, reason?: string): ProbeCheck {
  return {
    id: `qodercli:${fixture.family}:${fixture.scope}:${fixture.source}:${fixture.name}:${stage}`,
    family: fixture.family, scope: fixture.scope, source: fixture.source,
    scenario: fixture.conditional ? 'path-conditioned rule' : path.basename(fixture.path), stage, outcome,
    evidence: [{ kind: stage === 'discovery' ? (fixture.family === 'mcp' ? 'config' : 'catalog') : 'hook',
      detail, paths: [fixture.path], ...(data ? { data } : {}) }], ...(reason ? { reason } : {}),
  };
}

function processSummary(result: ProcessResult): Record<string, unknown> {
  // Never persist arbitrary client output: catalogs/settings can contain unrelated private data.
  return { exitCode: result.code, timedOut: result.timedOut, truncated: result.truncated };
}

function succeeded(result: ProcessResult): boolean {
  return result.code === 0 && !result.timedOut && !result.truncated;
}

export function qoderMcpConfigMatches(stdout: string, name: string, config: { command: string; args: string[] }): boolean {
  try {
    const value = JSON.parse(stdout)?.[name];
    return value?.command === config.command && JSON.stringify(value.args) === JSON.stringify(config.args);
  } catch { return false; }
}

function quote(value: string): string { return `'${value.replace(/'/g, `'"'"'`)}'`; }

/** Qoder 1.1.81's workspace-key encoder; bounded to the client's documented workspace storage. */
export function qoderWorkspaceKey(work: string): string {
  const encoded = work.replace(/[^a-zA-Z0-9]/g, '-');
  if (encoded.length <= 200) return encoded;
  let hash = 5381;
  for (let index = 0; index < work.length; index++) hash = (hash * 33) ^ work.charCodeAt(index);
  return `${encoded.slice(0, 200)}-${Math.abs(hash).toString(36)}`;
}

export function qoderOwnedArtifactCandidates(home: string, work: string, runId: string): string[] {
  if (!runId || !path.isAbsolute(work) || !work.includes(runId)) return [];
  const key = qoderWorkspaceKey(work);
  // The transaction also checks runId. A truncated identifier is not sufficient ownership evidence.
  if (!key.includes(runId)) return [];
  return ['tmp', 'logs', 'projects'].map(dir => path.join(home, '.qoder', dir, key));
}

async function directoryNames(dir: string): Promise<Set<string>> {
  try { return new Set(await fs.readdir(dir)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Set(); throw error; }
}

/** Client-created run logs have random names; the manifest is their explicit workspace provenance. */
export function qoderRunLogOwned(manifest: unknown, name: string, work: string, runId: string): boolean {
  if (!manifest || typeof manifest !== 'object' || !runId || !work.includes(runId)) return false;
  const value = manifest as Record<string, unknown>;
  return value.cwd === work && value.run_id === name && value.project_id === qoderWorkspaceKey(work)
    && Number.isInteger(value.pid) && Number(value.pid) > 0 && value.process_role === 'main';
}

async function removeOwnedRunLog(dir: string, work: string, runId: string): Promise<boolean> {
  try {
    const before = await fs.lstat(dir);
    if (!before.isDirectory() || before.isSymbolicLink()) return false;
    const names = await fs.readdir(dir);
    if (!names.includes('manifest.json')) return false;
    for (const name of names) {
      const stat = await fs.lstat(path.join(dir, name));
      if (!stat.isFile() || stat.isSymbolicLink()) return false;
    }
    const file = path.join(dir, 'manifest.json');
    const manifest = await fs.readFile(file, 'utf8');
    if (!qoderRunLogOwned(JSON.parse(manifest), path.basename(dir), work, runId)) return false;
    const after = await fs.lstat(dir);
    if (!after.isDirectory() || after.isSymbolicLink() || before.dev !== after.dev || before.ino !== after.ino
      || manifest !== await fs.readFile(file, 'utf8')) return false;
    await fs.rm(dir, { recursive: true });
    return true;
  } catch { return false; }
}

export type QoderArtifactTracker = (() => Promise<void>) & { ownedPaths: readonly string[] };
export async function artifactCleanupTracker(ctx: ProbeContext): Promise<QoderArtifactTracker> {
  const owned: string[] = [];
  for (const candidate of qoderOwnedArtifactCandidates(ctx.home, ctx.work, ctx.runId)) {
    try { await fs.lstat(candidate); ctx.note('A Qoder workspace artifact already existed; it will not be deleted.'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      // Establish ownership in the durable cleanup journal before launching a client.
      await ctx.files.write(path.join(candidate, `.ap-probe-${ctx.runId}`), 'Owned client-probe workspace artifacts.\n');
      await ctx.files.trackGenerated(candidate);
      owned.push(candidate);
    }
  }
  const logRoot = path.join(ctx.home, '.qoder', 'logs');
  const beforeRuns = await directoryNames(path.join(logRoot, 'runs'));
  const sharedFiles = [path.join(logRoot, 'qodercli.log'), path.join(ctx.home, '.qoder', 'qodercli.log')];
  const beforeSizes = await Promise.all(sharedFiles.map(file => fs.stat(file).then(stat => stat.size).catch(() => 0)));
  return Object.assign(async () => {
    for (const candidate of owned) {
      const stat = await fs.lstat(candidate).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null; throw error;
      });
      if (!stat) continue;
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        ctx.note('A generated Qoder workspace artifact was not a plain directory; preserved for review.');
        continue;
      }
      await ctx.files.trackGenerated(candidate);
    }
    const afterRuns = await directoryNames(path.join(logRoot, 'runs'));
    const addedRuns = [...afterRuns].filter(name => !beforeRuns.has(name));
    let removedRuns = 0;
    for (const name of addedRuns) if (await removeOwnedRunLog(path.join(logRoot, 'runs', name), ctx.work, ctx.runId)) removedRuns++;
    if (removedRuns) ctx.note(`Removed ${removedRuns} new Qoder diagnostic run-log directories after verifying exact unique workspace, project key, run ID, and regular-file ownership.`);
    if (addedRuns.length > removedRuns) ctx.note(`Preserved ${addedRuns.length - removedRuns} new Qoder diagnostic run-log entries without exact probe-workspace provenance; concurrent client activity cannot be excluded.`);
    ctx.note('A hard kill before the Qoder cleanup helper runs can leave random-name diagnostic logs; the common fixture journal cannot reconstruct their ownership.');
    for (let index = 0; index < sharedFiles.length; index++) {
      const size = await fs.stat(sharedFiles[index]).then(stat => stat.size).catch(() => 0);
      if (size > beforeSizes[index]) ctx.note(`Qoder shared log grew by ${size - beforeSizes[index]} bytes. Appended shared-log records cannot be safely rolled back and were preserved.`);
    }
  }, { ownedPaths: Object.freeze([...owned]) });
}

export function initializationInput(requestId: string): string {
  // No `user` message: initialize the harness without asking a remote model to do anything.
  return JSON.stringify({ type: 'control_request', request_id: requestId, request: { subtype: 'initialize' } }) + '\n';
}

export function initializationSucceeded(stdout: string, requestId: string): boolean {
  return parseHookEvents(stdout).some(event => {
    const response = event.response as Record<string, unknown> | undefined;
    return event.type === 'control_response' && response?.request_id === requestId && response.subtype === 'success';
  });
}

/** Only inspect execution-bearing settings; do not copy credentials into evidence. */
export function startupSettingsRisk(contents: string): string | undefined {
  const errors: ParseError[] = [];
  const value = parse(contents, errors, { allowTrailingComma: true });
  if (errors.length || !value || typeof value !== 'object' || Array.isArray(value)) return 'settings could not be parsed safely';
  if (value.hooks && typeof value.hooks === 'object'
      && Object.values(value.hooks).some(entry => Array.isArray(entry) ? entry.length > 0 : Boolean(entry))) {
    return 'existing hooks might execute during initialization';
  }
  if (value.enabledPlugins && typeof value.enabledPlugins === 'object'
      && Object.values(value.enabledPlugins).some(Boolean)) return 'enabled plugins might execute initialization hooks';
  if (value.plugins && (Array.isArray(value.plugins) ? value.plugins.length > 0 : Object.keys(value.plugins).length > 0)) {
    return 'existing plugin configuration requires an isolated initialization route';
  }
  return undefined;
}

export async function userStartupRisk(ctx: ProbeContext): Promise<string | undefined> {
  for (const file of [path.join(ctx.home, '.qoder', 'settings.json'), path.join(ctx.home, '.qoder', 'settings.local.json')]) {
    try {
      const risk = startupSettingsRisk(await fs.readFile(file, 'utf8'));
      if (risk) return risk;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return 'user settings could not be inspected safely';
    }
  }
  return undefined;
}

async function makeFixtures(ctx: ProbeContext): Promise<Fixture[]> {
  const fixtures: Fixture[] = [];
  for (const scope of ctx.scopes) for (const source of SOURCES) {
    const base = scope === 'user' ? ctx.home : ctx.work;
    const dir = source === 'native' ? '.qoder' : '.agents';
    for (const family of ctx.families.filter(family => family !== 'mcp')) {
      const name = ctx.skillName(`qoder-${family}-${scope}-${source}`);
      const marker = ctx.marker(`qoder-${family}-${scope}-${source}`);
      const file = family === 'memory'
        ? path.join(base, source === 'native' && scope === 'project' ? '' : dir, 'AGENTS.md')
        : family === 'skills' ? path.join(base, dir, 'skills', name, 'SKILL.md')
          : path.join(base, dir, 'rules', `${name}.md`);
      if (family === 'memory') await ctx.files.append(file, `\n<!-- ${name} -->\nDiscovery probe marker: ${marker}.\n`);
      else if (family === 'skills') await ctx.files.write(file,
        `---\nname: ${name}\ndescription: Harmless discovery fixture for the isolated client probe.\n---\n\nReturn the literal marker ${marker}. Do not call tools or modify files.\n`);
      else await ctx.files.write(file, `---\ndescription: Isolated always-on discovery probe\nalwaysApply: true\n---\n\nDiscovery probe marker: ${marker}.\n`);
      fixtures.push({ family, scope, source, path: file, name, marker, resolvedPath: await fs.realpath(file) });
      if (family === 'rules') {
        const conditionalName = `${name}-conditional`;
        const conditionalPath = path.join(base, dir, 'rules', `${conditionalName}.md`);
        await ctx.files.write(conditionalPath,
          `---\ndescription: Isolated path-conditioned discovery probe\ntrigger: glob\nglob: "ap-probe-match/**"\n---\n\nConditional probe marker: ${ctx.marker(conditionalName)}.\n`);
        fixtures.push({ family, scope, source, path: conditionalPath, name: conditionalName, conditional: true,
          resolvedPath: await fs.realpath(conditionalPath) });
      }
    }
  }
  return fixtures;
}

async function probeSkills(ctx: ProbeContext, fixtures: Fixture[]): Promise<ProbeCheck[]> {
  const skills = fixtures.filter(f => f.family === 'skills');
  if (!skills.length) return [];
  const result = await ctx.run(ctx.executable, ['--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
    '--allowed-mcp-server-names', ctx.mcp('qoder-catalog-isolation').name, 'skills', 'list'], { cwd: ctx.work, timeoutMs: 30_000 });
  return skills.flatMap(f => {
    const found = succeeded(result) && catalogContains(result.stdout, f.name);
    const positiveControl = skills.some(other => other.scope === f.scope && other.source === 'native'
      && catalogContains(result.stdout, other.name));
    const outcome = !succeeded(result) ? 'blocked' : found ? 'observed' : positiveControl ? 'not-observed' : 'inconclusive';
    return [check(f, 'discovery', outcome, 'CLI skills list exact fixture-name match.',
      { ...processSummary(result), matched: found, nativePositiveControl: positiveControl }),
    check(f, 'activation', 'blocked', 'Catalog discovery does not establish skill-body expansion.', undefined,
      'Requires an isolated execution adapter or local model endpoint; this driver sends no model requests.')];
  });
}

async function probeMcp(ctx: ProbeContext, ownedConfigs: string[]): Promise<{ checks: ProbeCheck[]; measurements: QoderMcpMeasurement[] }> {
  if (!ctx.families.includes('mcp')) return { checks: [], measurements: [] };
  const entries: { fixture: Fixture; config: { command: string; args: string[] }; probe: McpProbe }[] = [];
  for (const scope of ctx.scopes) for (const source of SOURCES) {
    const base = scope === 'user' ? ctx.home : ctx.work;
    const candidates = source === 'native'
      ? [path.join(base, '.qoder', 'settings.json'), ...(scope === 'project' ? [path.join(base, '.mcp.json')] : [])]
      : ['settings.json', 'mcp.json', 'mcp_config.json', '.mcp.json'].map(name => path.join(base, '.agents', name));
    for (let index = 0; index < candidates.length; index++) {
      const probe = ctx.mcp(`qoder-${scope}-${source}-${index}`);
      await ctx.files.jsonEntry(candidates[index], ['mcpServers'], probe.name, probe.config);
      ownedConfigs.push(candidates[index]);
      entries.push({ fixture: { family: 'mcp', scope, source, path: candidates[index], name: probe.name }, config: probe.config, probe });
    }
  }
  const measurements: { entry: typeof entries[number]; result: ProcessResult; found: boolean; missing: boolean }[] = [];
  for (const entry of entries) {
    const result = await ctx.run(ctx.executable, ['mcp', 'get', entry.fixture.name, '--json'], { cwd: ctx.work, timeoutMs: 30_000 });
    let found = false;
    if (succeeded(result)) {
      found = qoderMcpConfigMatches(result.stdout, entry.fixture.name, entry.config);
    }
    measurements.push({ entry, result, found, missing: !result.timedOut && !result.truncated
      && /(?:not found|no .*server.*found|does not exist)/i.test(result.stderr + '\n' + result.stdout) });
  }
  const checks = measurements.flatMap(({ entry: { fixture }, result, found, missing }) => {
    const positiveControl = measurements.some(m => m.entry.fixture.scope === fixture.scope && m.entry.fixture.source === 'native' && m.found);
    return [check(fixture, 'discovery', found ? 'observed' : missing && positiveControl ? 'not-observed' : 'inconclusive',
      'mcp get --json compares only the unique fixture command and arguments.',
      { ...processSummary(result), matched: found, nativePositiveControl: positiveControl }),
    check(fixture, 'execution', 'blocked', 'Stored MCP configuration does not prove a connection or tools/call.', undefined,
      'No user message or model task is sent; actual MCP execution needs a controlled tool-call adapter.')];
  });
  return { checks, measurements: measurements.map(m => {
    const nativePositiveControl = measurements.some(other => other.entry.fixture.scope === m.entry.fixture.scope
      && other.entry.fixture.source === 'native' && other.found);
    return { fixture: m.entry.fixture, probe: m.entry.probe, discovered: m.found, nativePositiveControl,
      discoveryOutcome: m.found ? 'observed' : m.missing && nativePositiveControl ? 'not-observed' : 'inconclusive' };
  }) };
}

async function probeInstructions(ctx: ProbeContext, fixtures: Fixture[]): Promise<ProbeCheck[]> {
  const instructions = fixtures.filter(f => f.family === 'memory' || f.family === 'rules');
  if (!instructions.length) return [];
  const checks: ProbeCheck[] = [];
  const risk = await userStartupRisk(ctx);
  // --setting-sources also filters memory discovery in Qoder; project-only results cannot speak for user files.
  for (const scope of ctx.scopes) {
    const selected = instructions.filter(f => f.scope === scope);
    if (scope === 'user' && risk) {
      checks.push(...selected.map(f => check(f, 'context', 'blocked', 'User initialization was not launched.', undefined, risk)));
      continue;
    }
    const eventsPath = path.join(ctx.root, `qoder-${scope}-instructions.jsonl`);
    await ctx.files.write(eventsPath, '');
    await ctx.files.trackGenerated(eventsPath);
    const requestId = ctx.marker(`qoder-initialize-${scope}`);
    const result = await withQoderHooks(ctx, eventsPath, ['InstructionsLoaded', 'SessionStart'], () => ctx.run(ctx.executable, [
      '--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--no-session-persistence',
      '--permission-mode', 'dont_ask', '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
      '--setting-sources', scope === 'project' ? 'project,local' : 'user,project,local',
      '--max-model-request-retries', '0', '--settings', JSON.stringify({
        hooksConfig: { enabled: true }, disableAllHooks: false,
      }),
    ], { cwd: ctx.work, stdin: initializationInput(requestId), timeoutMs: 45_000 }));
    const events = parseHookEvents(await fs.readFile(eventsPath, 'utf8'));
    const initialized = initializationSucceeded(result.stdout, requestId);
    const recorderHealthy = events.some(e => e.hook_event_name === 'SessionStart' || e.hook_event_name === 'InstructionsLoaded');
    const baseline = { ...processSummary(result), initialized, recorderHealthy,
      configurationSources: scope === 'project' ? ['project', 'local'] : ['user', 'project', 'local'],
      noUserMessages: true, externalMcpDisabled: true };
    for (const fixture of selected) {
      const event = instructionEvent(events, fixture.resolvedPath ?? fixture.path);
      const positiveControl = selected.some(f => f.family === fixture.family && f.source === 'native' && !f.conditional
        && instructionEvent(events, f.resolvedPath ?? f.path));
      const reliable = initialized && recorderHealthy && succeeded(result);
      if (fixture.conditional) {
        checks.push(check(fixture, 'context', 'not-applicable',
          'This rule is conditioned on a file read. Its nonmatching/matching sessions are evaluated at the activation stage.',
          { conditionalFixture: true, configuredTrigger: 'glob', matchingAndNonmatchingReadsMeasuredAt: 'activation' },
          'The fixture declares a glob trigger, so unconditional startup context is not its expected activation path; the separate activation case requires matching and nonmatching Read evidence.'));
        checks.push(check(fixture, 'activation', 'blocked',
          'Startup-only observation cannot establish path-conditioned activation.', undefined,
          'A real successful read of a matching and a nonmatching fixture is required.'));
        continue;
      }
      const outcome = event ? 'observed' : !reliable ? 'blocked' : fixture.conditional ? 'inconclusive'
        : positiveControl ? 'not-observed' : 'inconclusive';
      checks.push(check(fixture, 'context', outcome,
        'InstructionsLoaded matches the exact fixture path. Controlled configuration sources do not represent all user extensions.',
        { ...baseline, nativePositiveControl: positiveControl, ...(event ? {
          loadReason: event.load_reason, memoryType: event.memory_type,
        } : {}) }, !reliable ? 'Initialization or hook recorder was not confirmed; absence is not a discovery result.' : undefined));
    }
  }
  return checks;
}

export const qoderDriver: ClientDriver = {
  id: 'qodercli', commands: ['qodercli'],
  description: 'Qoder CLI native catalogs and initialization-only instruction hooks; no remote model calls.',
  async run(ctx) {
    return withClientUsageCleanup(ctx, 'qodercli', async () => {
    ctx.note('Qoder CLI results do not apply to Qoder App, QoderWork, or Qoder IDE. Execution probes use a version-gated local fake-response interface.');
    const trackArtifacts = await artifactCleanupTracker(ctx);
    const ownedMcpConfigs: string[] = [];
    try {
      const fixtures = await makeFixtures(ctx);
      // Test hooks before adding MCP fixtures: startup uses strict empty MCP configuration regardless.
      const initial = [...await probeSkills(ctx, fixtures), ...await probeInstructions(ctx, fixtures)];
      const mcp = await probeMcp(ctx, ownedMcpConfigs);
      initial.push(...mcp.checks);
      const transcriptRoot = trackArtifacts.ownedPaths.find(file => path.dirname(file) === path.join(ctx.home, '.qoder', 'projects'));
      const execution = await probeQoderFakeExecution(ctx, fixtures, mcp.measurements, await userStartupRisk(ctx), transcriptRoot);
      const combined = new Map(initial.map(check => [check.id, check]));
      for (const check of execution) {
        const prior = combined.get(check.id);
        if (prior?.outcome === 'observed' && check.outcome !== 'observed') continue;
        combined.set(check.id, check);
      }
      return [...combined.values()];
    } finally {
      // The extension phase reuses settings.json for hooks/settings. Release
      // only this phase's MCP keys once discovery and execution have finished.
      // The transaction still owns any failed restore for final recovery.
      try { for (const file of [...ownedMcpConfigs].reverse()) await ctx.files.restore(file); }
      finally { await trackArtifacts(); }
    }
    });
  },
};

/** A runnable checklist for separate desktop adapters, not fabricated desktop measurements. */
export const qoderDesktopCapabilities = {
  qoder: {
    automated: false,
    isolation: 'Open an independent test window/workspace; never switch an existing user task.',
    skills: 'Record Installed and / suggestions, then Task Monitor execution in a new test task.',
    rules: 'First discover whether this installed build exposes instruction-load hooks or a context inspector with file provenance.',
    mcp: 'Record connector tool-list load, then a local probe tools/call and matching nonce.',
    boundary: 'Skills counts and connector installation alone do not prove invocation; CLI results do not apply.',
  },
  qoderwork: {
    automated: false,
    isolation: 'Verify independent test-window support before starting any task.',
    skills: 'Record the Skills page and / suggestions, then separately observe invocation.',
    rules: 'No instruction-load observer has been verified for the installed Work build; block until a safe observer is found.',
    mcp: 'Record connector discovery separately from server-side tools/call.',
    boundary: 'Do not infer shared/project scope support from Qoder CLI or Qoder App.',
  },
} as const;
