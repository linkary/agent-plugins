import fs from 'node:fs/promises';
import path from 'node:path';
import type { ProbeCheck, ProbeContext, ProcessResult, Scope } from '../types.js';
import type { QoderFixture, QoderMcpMeasurement } from './qoder.js';
import { sameQoderFile, withQoderHooks } from './qoder-launch.js';
import { prepareQoderTranscript, qoderSkillBodyEvidence, readQoderTranscript } from './qoder-transcript.js';

type ObjectValue = Record<string, unknown>;
export interface QoderToolStep { name: string; args: Record<string, unknown> }
export interface QoderToolObservation { name: string; input: ObjectValue; id: string; successful: boolean; content: string }

// These are implementation fingerprints, not a promise of compatibility with another Qoder build.
export const QODER_FAKE_FINGERPRINTS = [
  '--fake-responses <path>', 'class eW{responses;callCounter=0;',
  'getNextResponse("generateContentStream"', 'let r=await uct(t);if(r){',
  'No more mock responses for', 'getNextResponse("utilityGenerateContent"',
] as const;

export function qoderFakeCapability(version: string, binary: Uint8Array): string | undefined {
  if (!/^1\.1\.81$/.test(version.trim())) return 'The internal fake-response adapter is verified only for Qoder CLI 1.1.81.';
  const contents = Buffer.from(binary).toString('utf8');
  if (!QODER_FAKE_FINGERPRINTS.every(fragment => contents.includes(fragment))) {
    return 'The installed executable does not match the inspected fake-response store and pre-network return path.';
  }
  return undefined;
}

/** Empty or malformed response arrays would allow Qoder to fall back to real inference: reject them. */
export function qoderFakeResponses(steps: QoderToolStep[]): string {
  const responses: unknown[] = steps.map(step => ({ method: 'generateContentStream', response: [{
    candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: step.name, args: step.args } }] }, finishReason: 'STOP' }],
  }] }));
  responses.push({ method: 'generateContentStream', response: [{ candidates: [{ content: {
    role: 'model', parts: [{ text: 'AP_QODER_FAKE_DONE' }],
  }, finishReason: 'STOP' }] }] });
  // QODER_FAKE_STREAM_DELAY_MS enables independent per-method cursors in this pinned build.
  // Exhaustion and mismatched methods throw; they do not use the network.
  for (let index = 0; index < 32; index++) responses.push({ method: 'utilityGenerateContent', response: '{}' });
  const text = responses.map(response => JSON.stringify(response)).join('\n') + '\n';
  validateQoderFakeResponses(text);
  return text;
}

export function validateQoderFakeResponses(text: string): void {
  for (const line of text.trim().split('\n')) {
    const row = JSON.parse(line);
    if (row.method === 'utilityGenerateContent') {
      if (typeof row.response !== 'string') throw new Error('Fake utility response must be a string');
      continue;
    }
    if (row.method !== 'generateContentStream' || !Array.isArray(row.response) || row.response.length === 0) {
      throw new Error('Fake response must be a nonempty generateContentStream array');
    }
    for (const chunk of row.response) {
      const parts = chunk?.candidates?.[0]?.content?.parts;
      if (!Array.isArray(parts) || parts.length === 0 || !parts.every(part =>
        typeof part.text === 'string' || (typeof part.functionCall?.name === 'string' && part.functionCall.args
          && typeof part.functionCall.args === 'object' && !Array.isArray(part.functionCall.args)))) {
        throw new Error('Invalid fake-response content parts');
      }
    }
  }
}

function object(value: unknown): ObjectValue | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as ObjectValue : undefined;
}

function jsonLines(text: string): ObjectValue[] {
  return text.split('\n').flatMap(line => { try { const row = object(JSON.parse(line)); return row ? [row] : []; } catch { return []; } });
}

/** Tool results must be paired to actual tool-use IDs; assistant text alone never proves execution. */
export function qoderToolObservations(stdout: string): QoderToolObservation[] {
  const calls = new Map<string, QoderToolObservation>();
  for (const event of jsonLines(stdout)) {
    const message = object(event.message);
    const content = message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (event.type === 'assistant' && block?.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
        calls.set(block.id, { id: block.id, name: block.name, input: object(block.input) ?? {}, successful: false, content: '' });
      }
      if (event.type === 'user' && block?.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        const call = calls.get(block.tool_use_id);
        if (call) { call.successful = block.is_error !== true; call.content = typeof block.content === 'string' ? block.content : JSON.stringify(block.content); }
      }
    }
  }
  return [...calls.values()];
}

function resultCheck(fixture: QoderFixture, stage: ProbeCheck['stage'], outcome: ProbeCheck['outcome'], detail: string,
  data: ObjectValue = {}, reason?: string): ProbeCheck {
  return { id: `qodercli:${fixture.family}:${fixture.scope}:${fixture.source}:${fixture.name}:${stage}`,
    family: fixture.family, scope: fixture.scope, source: fixture.source,
    scenario: fixture.conditional ? 'path-conditioned rule' : path.basename(fixture.path), stage, outcome,
    evidence: [{ kind: fixture.family === 'mcp' ? 'mcp' : fixture.family === 'skills' ? 'context' : 'hook',
      detail, paths: [fixture.path], data: { interface: 'Qoder 1.1.81 internal --fake-responses', ...data } }],
    ...(reason ? { reason } : {}) };
}

function quote(value: string): string { return `'${value.replace(/'/g, `'"'"'`)}'`; }
function okay(result: ProcessResult): boolean { return result.code === 0 && !result.timedOut && !result.truncated; }
async function events(file: string): Promise<ObjectValue[]> {
  try { return jsonLines(await fs.readFile(file, 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
}
function loaded(rows: ObjectValue[], fixture: QoderFixture): ObjectValue | undefined {
  return rows.find(row => row.hook_event_name === 'InstructionsLoaded' && typeof row.file_path === 'string'
    && sameQoderFile(row.file_path, fixture.resolvedPath ?? fixture.path));
}
function readSucceeded(observations: QoderToolObservation[], file: string): boolean {
  return observations.some(call => call.name === 'Read' && call.input.file_path === file && call.successful);
}
function triggeredByFile(event: ObjectValue | undefined, file: string): boolean {
  return Boolean(event && (event.load_reason === 'path_glob_match'
    || event.load_reason === 'nested_traversal') && typeof event.trigger_file_path === 'string'
    && sameQoderFile(event.trigger_file_path, file));
}

async function fakeSession(ctx: ProbeContext, scope: Scope, label: string, steps: QoderToolStep[], mcp: QoderMcpMeasurement[], transcriptRoot?: string) {
  const fakePath = path.join(ctx.root, `qoder-${scope}-${label}-responses.jsonl`);
  const hookPath = path.join(ctx.root, `qoder-${scope}-${label}-hooks.jsonl`);
  await ctx.files.write(fakePath, qoderFakeResponses(steps));
  await ctx.files.write(hookPath, '');
  await ctx.files.trackGenerated(hookPath);
  const configs = Object.fromEntries(mcp.map(entry => [entry.probe.name, entry.probe.config]));
  const transcript = steps.some(step => step.name === 'Skill') ? await prepareQoderTranscript(ctx, transcriptRoot) : undefined;
  if (transcript) ctx.note(`Qoder ${scope}/${label}: temporary transcript enabled only in the newly owned workspace directory; explicit session ID; ${transcript.beforeEntries} entries existed before launch. Only correlated nonce booleans enter the report.`);
  // Only our no-effect stdio probes are available. Source discovery was measured separately by mcp get.
  const args = ['--print', '--input-format', 'stream-json', '--output-format', 'stream-json',
    ...(transcript ? ['--session-id', transcript.sessionId] : ['--no-session-persistence']), '--session-mirror', '--replay-user-messages',
    '--permission-mode', 'dont_ask', '--tools', 'Read', 'Skill', '--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: configs }),
    '--setting-sources', scope === 'project' ? 'project,local' : 'user,project,local',
    '--max-model-request-retries', '0', '--fake-responses', fakePath,
    '--settings', JSON.stringify({ hooksConfig: { enabled: true }, disableAllHooks: false, mcp: { lazyLoad: false } }),
    '--allowed-tools', 'Read', '--allowed-tools', 'Skill',
    ...mcp.flatMap(entry => ['--allowed-tools', `mcp__${entry.probe.name}__probe`])];
  const result = await withQoderHooks(ctx, hookPath, ['InstructionsLoaded', 'PostToolUse', 'SessionStart'],
    () => ctx.run(ctx.executable, args, { cwd: ctx.work, timeoutMs: 60_000, env: { QODER_FAKE_STREAM_DELAY_MS: '0' },
      stdin: JSON.stringify({ type: 'user', message: { role: 'user', content: 'AP_DISCOVERY_CHECK' }, parent_tool_use_id: null }) + '\n' }));
  const hookEvents = await events(hookPath);
  const storedTranscript = transcript ? await readQoderTranscript(transcript) : undefined;
  if (storedTranscript) ctx.note(`Qoder ${scope}/${label} owned transcript: ${JSON.stringify(storedTranscript.summary)}.`);
  ctx.note(`Qoder ${scope}/${label} stream types: ${[...new Set(jsonLines(result.stdout).map(row => String(row.type)))].join(', ')}; hook events: ${hookEvents.length}.`);
  ctx.note(`Qoder ${scope}/${label} instruction metadata: ${JSON.stringify(hookEvents.filter(row => row.hook_event_name === 'InstructionsLoaded').map(row => ({ keys: Object.keys(row), path: row.file_path, reason: row.load_reason, type: row.memory_type })))}`);
  return { result, hooks: await events(hookPath), tools: qoderToolObservations(result.stdout), transcript, storedTranscript,
    completed: okay(result) && result.stdout.includes('AP_QODER_FAKE_DONE') };
}

export async function probeQoderFakeExecution(ctx: ProbeContext, fixtures: QoderFixture[], mcp: QoderMcpMeasurement[], userRisk?: string, transcriptRoot?: string): Promise<ProbeCheck[]> {
  const checks: ProbeCheck[] = [];
  let unavailable: string | undefined;
  try { unavailable = qoderFakeCapability(ctx.version, await fs.readFile(await fs.realpath(ctx.executable))); }
  catch { unavailable = 'The executable could not be inspected to establish a safe local fake-response path.'; }
  const executionFixtures = fixtures.filter(f => f.family === 'skills' || f.conditional);
  if (unavailable) return [...executionFixtures.map(f => resultCheck(f, 'activation', 'blocked', 'No deterministic tool session launched.', {}, unavailable)),
    ...fixtures.filter(f => f.family === 'skills').map(f => resultCheck(f, 'context', 'blocked', 'No skill-body expansion session launched.', {}, unavailable)),
    ...mcp.map(entry => resultCheck(entry.fixture, 'execution', 'blocked', 'No deterministic MCP session launched.', {}, unavailable))];

  const matchingFile = path.join(ctx.work, 'ap-probe-match', 'input.txt');
  const otherFile = path.join(ctx.work, 'ap-probe-other', 'input.txt');
  if (fixtures.some(f => f.conditional)) {
    await ctx.files.write(matchingFile, 'Harmless matching-file probe.\n');
    await ctx.files.write(otherFile, 'Harmless nonmatching-file probe.\n');
  }
  for (const scope of ctx.scopes) {
    const selected = fixtures.filter(f => f.scope === scope);
    const servers = mcp.filter(entry => entry.fixture.scope === scope && entry.discovered);
    const scopeMcp = mcp.filter(entry => entry.fixture.scope === scope);
    if (scope === 'user' && userRisk) {
      checks.push(...selected.filter(f => f.family === 'skills' || f.conditional).map(f =>
        resultCheck(f, 'activation', 'blocked', 'User-source initialization would execute ambient extensions.', {}, userRisk)),
      ...selected.filter(f => f.family === 'skills').map(f =>
        resultCheck(f, 'context', 'blocked', 'Skill-body expansion was not attempted because user-source initialization would execute ambient extensions.', {}, userRisk)),
      ...scopeMcp.map(entry => resultCheck(entry.fixture, 'execution', 'blocked', 'User-source initialization was not launched.', {}, userRisk)));
      continue;
    }
    const conditional = selected.filter(f => f.conditional);
    const nonmatch = conditional.length ? await fakeSession(ctx, scope, 'nonmatch', [{ name: 'Read', args: { file_path: otherFile } }], []) : undefined;
    const steps: QoderToolStep[] = [
      ...(conditional.length ? [{ name: 'Read', args: { file_path: matchingFile } }] : []),
      ...selected.filter(f => f.family === 'skills').map(f => ({ name: 'Skill', args: { skill: f.name } })),
      ...servers.map(entry => ({ name: `mcp__${entry.probe.name}__probe`, args: {} })),
    ];
    const active = await fakeSession(ctx, scope, 'activation', steps, servers, transcriptRoot);
    const summary = { completed: active.completed, exitCode: active.result.code, timedOut: active.result.timedOut,
      noRealInference: true, modelSelection: 'deterministic fixture responses; no model selection is measured',
      configurationSources: scope === 'project' ? ['project', 'local'] : ['user', 'project', 'local'] };
    for (const fixture of selected) {
      if (fixture.family === 'memory' || fixture.family === 'rules' && !fixture.conditional) {
        const event = loaded(active.hooks, fixture);
        const positive = selected.some(f => f.family === fixture.family && f.source === 'native' && !f.conditional && loaded(active.hooks, f));
        checks.push(resultCheck(fixture, 'context', event ? 'observed' : active.completed && positive ? 'not-observed' : 'inconclusive',
          'Exact InstructionsLoaded file path during a deterministic local-response session.',
          { ...summary, nativePositiveControl: positive, ...(event ? { loadReason: event.load_reason, memoryType: event.memory_type } : {}) }));
      }
      if (fixture.conditional) {
        const before = nonmatch ? loaded(nonmatch.hooks, fixture) : undefined;
        const event = loaded(active.hooks, fixture);
        const readControl = Boolean(nonmatch?.completed && readSucceeded(nonmatch.tools, otherFile)
          && active.completed && readSucceeded(active.tools, matchingFile));
        const nativeActive = conditional.some(f => f.source === 'native' && triggeredByFile(loaded(active.hooks, f), matchingFile));
        const activated = readControl && !before && triggeredByFile(event, matchingFile);
        checks.push(resultCheck(fixture, 'activation', activated ? 'observed' : readControl && nativeActive && !event ? 'not-observed' : 'inconclusive',
          'Separate nonmatching/matching Read sessions distinguish path activation from startup discovery.',
          { ...summary, readPositiveControl: readControl, nativePositiveControl: nativeActive, loadedOnNonmatch: Boolean(before),
            loadReason: event?.load_reason, triggerFilePath: event?.trigger_file_path }));
      }
      if (fixture.family === 'skills') {
        const call = active.tools.find(tool => tool.name === 'Skill' && tool.input.skill === fixture.name);
        const positive = selected.some(f => f.family === 'skills' && f.source === 'native'
          && active.tools.some(tool => tool.name === 'Skill' && tool.input.skill === f.name && tool.successful));
        const body = qoderSkillBodyEvidence(active.result.stdout, active.tools, fixture.name, fixture.marker!, active.transcript, active.storedTranscript?.entries);
        const nativeBodyPositiveControl = selected.some(f => f.family === 'skills' && f.source === 'native' && f.marker
          && qoderSkillBodyEvidence(active.result.stdout, active.tools, f.name, f.marker, active.transcript, active.storedTranscript?.entries).observed);
        checks.push(resultCheck(fixture, 'activation', call?.successful ? 'observed' : active.completed && positive && call ? 'not-observed' : 'inconclusive',
          'Skill tool result is paired with the requested fixture name; deterministic selection does not test model choice.',
          { ...summary, nativePositiveControl: positive, toolResultObserved: Boolean(call), toolSucceeded: Boolean(call?.successful) }));
        checks.push(resultCheck(fixture, 'context', body.observed ? 'observed'
          : active.completed && nativeBodyPositiveControl && call && !call.successful ? 'not-observed' : 'inconclusive',
          'Unique skill-body nonce appears in the paired Skill result or an owned-session supplementary user message whose parent chain reaches that result.',
          { ...summary, bodyMarkerObserved: body.observed, pairedToolResult: body.pairedToolResult,
            transcriptSupplementary: body.transcriptSupplementary, nativeBodyPositiveControl,
            temporaryOwnedTranscript: !!active.transcript, ...(active.storedTranscript ? { transcriptRead: active.storedTranscript.summary } : {}),
            skillResultSucceeded: call?.successful === true }));
      }
    }
    for (const entry of scopeMcp) {
      if (!entry.discovered) {
        const absent = entry.discoveryOutcome === 'not-observed' && entry.nativePositiveControl;
        checks.push(resultCheck(entry.fixture, 'execution', absent ? 'not-applicable' : 'inconclusive',
          'Only a server discovered at its actual candidate path can enter the isolated execution session.',
          { discoveryOutcome: entry.discoveryOutcome, nativePositiveControl: entry.nativePositiveControl, injectedIntoExecution: false },
          absent ? 'The resolver explicitly did not discover this candidate while a same-scope native server was discovered; no server from this path exists to invoke.'
            : 'Discovery was not established and lacks a controlled absence result; execution cannot be assessed.'));
        continue;
      }
      const serverEvents = (await events(entry.probe.eventsPath)).filter(event => event.server === entry.probe.name);
      if (serverEvents.length) await ctx.files.trackGenerated(entry.probe.eventsPath);
      const called = serverEvents.some(event => event.method === 'tools/call' && event.tool === 'probe');
      const returned = serverEvents.some(event => event.method === 'RESULT' && event.nonce === entry.probe.nonce);
      const received = active.tools.some(tool => tool.name === `mcp__${entry.probe.name}__probe` && tool.successful && tool.content.includes(entry.probe.nonce));
      checks.push(resultCheck(entry.fixture, 'execution', called && returned && received ? 'observed' : 'inconclusive',
        'Server tools/call + RESULT nonce and client tool result are correlated. Execution uses only explicitly isolated configs previously discovered.',
        { ...summary, configurationMode: 'strict explicit config after successful path discovery', toolsCall: called,
          serverReturnedNonce: returned, clientReceivedNonce: received }));
    }
  }
  return checks;
}
