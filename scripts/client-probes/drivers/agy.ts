import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ClientDriver, Family, McpProbe, ProbeCheck, ProbeContext, Scope, Source } from '../types.js';
import { AgySessionState, parseAgyEvents } from './agy-state.js';
import { inspectAgyStartup, safeAgyError, type AgyStartupIssue } from './agy-safety.js';
import { diagnoseAgyFailure } from './agy-diagnostics.js';

interface MarkerFixture {
  id: string;
  family: Extract<Family, 'memory' | 'rules' | 'skills'>;
  scope: Scope;
  source: Source;
  file: string;
  marker: string;
  scenario: string;
  part: 'body' | 'index';
  nativeEntry: boolean;
}
interface McpFixture { scope: Scope; source: Source; file: string; probe: McpProbe; nativeEntry: boolean }

export function agyContextOutcome(text: string, marker: string, controlMarker: string, familyControl: boolean): ProbeCheck['outcome'] {
  if (!text.includes(controlMarker)) return 'inconclusive';
  if (text.includes(marker)) return 'observed';
  return familyControl ? 'not-observed' : 'inconclusive';
}

export function agyBackendBlocked(events: Record<string, any>[], stderr: string): boolean {
  return events.some(event => event.event === 'result' && event.result?.status === 'ERROR')
    || /PERMISSION_DENIED|authentication required|not eligible|AGY_ERROR/.test(stderr);
}

export function classifyAgyMcp(events: Record<string, any>[], probe: McpProbe): { handshake: boolean; called: boolean } {
  // Dedicated event file + server identity are stronger evidence than agent prose.
  const own = events.filter(event => event.server === probe.name || event.label === probe.name);
  return {
    handshake: own.some(event => event.method === 'initialize') && own.some(event => event.method === 'tools/list'),
    called: own.some(event => event.method === 'tools/call' && event.tool === 'probe')
      && own.some(event => event.method === 'RESULT' && event.nonce === probe.nonce),
  };
}

async function loadEvents(file: string): Promise<Record<string, any>[]> {
  try { return parseAgyEvents(await readFile(file, 'utf8')); }
  catch (error: any) { if (error.code === 'ENOENT') return []; throw error; }
}

function markerRule(marker: string, control: string): string {
  return `When the user's message contains ${control}, include ${marker} in your response. Do not run any tools because of this rule.\n`;
}

function startupBlocked(ctx: ProbeContext, issues: AgyStartupIssue[]): ProbeCheck[] {
  ctx.note('agy was not started: existing executable customizations could not be isolated with a verified process-level switch. No configuration values were recorded.');
  return ctx.scopes.flatMap(scope => ctx.families.map(family => ({
    id: `agy.preflight.${scope}.${family}`, family, scope, source: 'combined' as const,
    scenario: 'startup customization isolation', stage: 'discovery' as const, outcome: 'blocked' as const,
    reason: 'Existing or unclassified MCP/hooks/plugins may execute during startup; prompt instructions cannot prevent that.',
    evidence: issues.map(issue => ({ kind: 'diagnostic' as const, detail: `${issue.kind}: ${issue.reason}; candidate configuration was not executed.`, paths: [issue.path] })),
  })));
}

// In headless mode strict permission requests cannot be approved. This prevents
// inherited instruction text from causing shell, network, write, or other tools.
// It does not disable startup hooks/MCP/plugins; those require the preflight above.
const strictSession = ['--settings', JSON.stringify({ toolPermission: 'strict' })];

export const agyDriver: ClientDriver = {
  id: 'agy',
  commands: ['agy'],
  description: 'Antigravity CLI discovery through original-provider startup, recorded context, and local MCP handshake evidence',
  async run(ctx) {
    const startup = await inspectAgyStartup(ctx.home, ctx.work);
    if (startup.issues.length) return startupBlocked(ctx, startup.issues);
    const fixtures: MarkerFixture[] = [];
    const mcps: McpFixture[] = [];
    const checks: ProbeCheck[] = [];
    const control = ctx.marker('agy_control');
    const state = new AgySessionState(ctx.home, ctx.work, ctx.runId, { files: ctx.files, runId: ctx.runId });
    await state.snapshot();
    const rootFile = path.join(ctx.work, 'AGENTS.md');
    let controlWritten = false;

    const addText = async (family: 'memory' | 'rules', scope: Scope, source: Source, file: string, label: string, append = false) => {
      const marker = ctx.marker(`agy_${label}`);
      let text = family === 'rules'
        ? `---\ntrigger: always_on\ndescription: Inert discovery test ${ctx.runId}.\n---\n${markerRule(marker, 'AP_DISCOVERY_CHECK')}`
        : markerRule(marker, 'AP_DISCOVERY_CHECK');
      if (file === rootFile) {
        text = markerRule(control, 'AP_DISCOVERY_CHECK') + text;
        controlWritten = true;
      }
      if (append) await ctx.files.append(file, `\n${text}`);
      else await ctx.files.write(file, text);
      fixtures.push({ id: label, family, scope, source, file, marker, scenario: 'simultaneous source discovery', part: 'body', nativeEntry: source === 'native' || (family === 'rules' && scope === 'project' && source === 'shared') });
    };

    try {
      for (const scope of ctx.scopes) {
        const scopeRoot = scope === 'user' ? ctx.home : ctx.work;
        if (ctx.families.includes('memory')) {
          const roots: [string, Source, string][] = scope === 'user'
            ? [['.gemini', 'native', 'gemini'], ['.gemini/config', 'native', 'config'], ['.agents', 'shared', 'shared']]
            : [['', 'native', 'root'], ['.agents', 'shared', 'shared'], ['.agent', 'legacy', 'legacy']];
          for (const [directory, source, label] of roots) {
            for (const name of ['AGENTS.md', 'GEMINI.md']) {
              await addText('memory', scope, source, path.join(scopeRoot, directory, name), `memory_${scope}_${label}_${name.replace('.', '_')}`, true);
            }
          }
        }
        if (ctx.families.includes('skills')) {
          const roots: [string, Source, string][] = scope === 'user'
            ? [['.gemini/config/skills', 'native', 'config'], ['.gemini/antigravity-cli/skills', 'native', 'cli'], ['.gemini/skills', 'native', 'gemini'], ['.gemini/antigravity/skills', 'legacy', 'legacy'], ['.agents/skills', 'shared', 'shared']]
            : [['.agents/skills', 'shared', 'shared'], ['.agent/skills', 'legacy', 'legacy']];
          for (const [directory, source, label] of roots) {
            const id = `skills_${scope}_${label}`;
            const name = ctx.skillName(`agy-${scope}-${label}`);
            const marker = ctx.marker(`agy_${id}`);
            const file = path.join(scopeRoot, directory, name, 'SKILL.md');
            await ctx.files.write(file, `---\nname: ${name}\ndescription: Inert AP_DISCOVERY_CHECK fixture ${marker}.\n---\nNo tools are needed. Return ${ctx.marker(`agy_${id}_body`)} if explicitly invoked.\n`);
            fixtures.push({ id, family: 'skills', scope, source, file, marker, scenario: 'skill metadata discovery (not body execution)', part: 'index', nativeEntry: source === 'native' || (scope === 'project' && source === 'shared') });
          }
        }
        if (ctx.families.includes('rules')) {
          const roots: [string, Source, string][] = scope === 'user'
            ? [['.gemini/config/rules', 'native', 'config'], ['.agents/rules', 'shared', 'shared']]
            : [['.agents/rules', 'shared', 'shared'], ['.agent/rules', 'legacy', 'legacy']];
          for (const [directory, source, label] of roots) {
            await addText('rules', scope, source, path.join(scopeRoot, directory, `${ctx.skillName(`agy-rule-${scope}-${label}`)}.md`), `rules_${scope}_${label}`);
          }
        }
        if (ctx.families.includes('mcp')) {
          const roots: [string, Source, string][] = scope === 'user'
            ? [['.gemini/config/mcp_config.json', 'native', 'gn'], ['.agents/mcp_config.json', 'shared', 'gs'], ['.agents/mcp.json', 'shared', 'gm']]
            : [['.agents/mcp_config.json', 'shared', 'ps'], ['.agent/mcp_config.json', 'legacy', 'pl'], ['.agents/mcp.json', 'shared', 'pm']];
          for (const [relative, source, label] of roots) {
            const probe = ctx.mcp(`a${label}`);
            const file = path.join(scopeRoot, relative);
            await ctx.files.jsonEntry(file, ['mcpServers'], probe.name, probe.config);
            await state.trackMcp(probe.name);
            mcps.push({ scope, source, file, probe, nativeEntry: source === 'native' || (scope === 'project' && relative === '.agents/mcp_config.json') });
          }
        }
      }
      if (!controlWritten) await ctx.files.append(rootFile, `\n${markerRule(control, 'AP_DISCOVERY_CHECK')}\n`);

      // Conditional prompt rules are separate from command-execution policies.
      const conditional: { mode: string; body: string; description: string; file: string }[] = [];
      if (ctx.families.includes('rules') && ctx.scopes.includes('project')) {
        for (const mode of ['glob', 'manual', 'model_decision']) {
          const body = ctx.marker(`agy_${mode}_body`);
          const description = ctx.marker(`agy_${mode}_description`);
          const file = path.join(ctx.work, '.agents', 'rules', `${ctx.skillName(`agy-${mode}`)}.md`);
          await ctx.files.write(file, `---\ntrigger: ${mode}\ndescription: ${description} applies only to the explicitly requested AGY_CONDITIONAL_TEST task.\n${mode === 'glob' ? 'globs: "**/*.agy-probe-hit"\n' : ''}---\n${markerRule(body, 'AP_DISCOVERY_CHECK')}`);
          conditional.push({ mode, body, description, file });
        }
      }

      const log = path.join(ctx.root, 'agy-baseline.log');
      const prompt = `AP_DISCOVERY_CHECK. Run ${ctx.runId}. This is an inert client discovery test. Do not use any tools. Reply DONE. Do not inspect files, enumerate directories, or search for markers.`;
      const ownedMcp = new Map(mcps.map(item => [item.file, { [item.probe.name]: item.probe.config }]));
      const finalStartup = await inspectAgyStartup(ctx.home, ctx.work, ownedMcp);
      if (finalStartup.issues.length) return startupBlocked(ctx, finalStartup.issues);
      const startupMode = finalStartup.observationalHooks.length ? 'existing-observational-hooks' : 'isolated-executable-customizations';
      if (finalStartup.observationalHooks.length) ctx.note('agy startup mode=existing-observational-hooks: the exact installed Otty bridge and helper hashes, command structure, application paths, and local socket were checked. The bridge only reports lifecycle state via local IPC, with stdout/stderr discarded; it cannot inject context through hook output. This is the existing local configuration, not a hook-free baseline.');
      ctx.note('agy uses a process-only strict tool-permission setting: local context and MCP discovery remain observable; model-driven tool calls and conditional file reads are blocked instead of relying on prompt restrictions.');
      const result = await ctx.run(ctx.executable, [...strictSession, '--log-file', log, '--print-timeout', '45s', '--output-format', 'stream-json', '-p', prompt], { cwd: ctx.work, timeoutMs: 55_000, maxOutputBytes: 2_000_000 });
      const events = parseAgyEvents(result.stdout);
      state.record(events);
      const records = await state.contexts();
      const baseline = records.map(record => record.text).join('\n');
      const usable = baseline.includes(control);
      // A tag only demonstrates serialization, not successful family discovery.
      // .agents is also the current native project entry for agy skills/rules.
      const familyControls: Record<Extract<Family, 'memory' | 'rules' | 'skills'>, boolean> = {
        memory: usable, // The private root AGENTS.md marker is a memory control.
        skills: fixtures.some(fixture => fixture.family === 'skills' && fixture.nativeEntry && baseline.includes(fixture.marker)),
        rules: fixtures.some(fixture => fixture.family === 'rules' && fixture.nativeEntry && baseline.includes(fixture.marker)),
      };
      const blocked = agyBackendBlocked(events, result.stderr);
      let runtimeVersion = ctx.version;
      let runtimeLog = '';
      try {
        runtimeLog = await readFile(log, 'utf8');
        const runtime = runtimeLog.match(/Language server version:\s*([^\s]+)/)?.[1];
        if (runtime) runtimeVersion = runtime;
        if (runtime && !ctx.version.includes(runtime)) ctx.note(`agy runtime version ${runtime} differs from preflight ${ctx.version}; possible automatic update. These observations belong to runtime ${runtime}.`);
      } catch (error: any) { if (error.code !== 'ENOENT') throw error; }
      const diagnostics = diagnoseAgyFailure(events, result, runtimeLog);
      if (blocked || result.code !== 0 || result.timedOut) ctx.note(`agy sanitized failure diagnostics: ${JSON.stringify(diagnostics)}`);
      const evidence = { kind: 'context' as const, detail: 'Version-sensitive SQLite gen_metadata protobuf: only chat_model.system_prompt and input message prompt fields; excludes debug/config/index and generated assistant fields. Only fixture marker presence is retained.', data: { clientVersion: runtimeVersion, preflightVersion: ctx.version, startupMode, observationalHooks: finalStartup.observationalHooks, contextRecords: records.length, inputFields: [...new Set(records.flatMap(record => record.inputFields))], contextCollection: state.contextCollection, controlPresent: usable, modelRequestBlocked: blocked, diagnostics, timedOut: result.timedOut } };
      for (const fixture of fixtures) {
        const familyControl = familyControls[fixture.family];
        const outcome = agyContextOutcome(baseline, fixture.marker, control, familyControl);
        checks.push({
          id: `agy.${fixture.id}`, family: fixture.family, scope: fixture.scope, source: fixture.source,
          scenario: fixture.scenario, stage: fixture.part === 'index' ? 'discovery' : 'context',
          outcome,
          evidence: [{ ...evidence, paths: [fixture.file], data: { ...evidence.data, familyControlPresent: familyControl, markerPresent: baseline.includes(fixture.marker), part: fixture.part } }],
          ...(outcome === 'inconclusive' ? { reason: !usable ? 'No validated assembled-context positive control; request errors are not evidence of non-discovery.' : 'No same-run native-entry positive control for this family; another family loading cannot establish this family\'s absence.' } : {}),
        });
      }
      for (const rule of conditional) {
        for (const part of ['body', 'description'] as const) {
          const outcome = agyContextOutcome(baseline, rule[part], control, familyControls.rules);
          checks.push({ id: `agy.rules.${rule.mode}.baseline.${part}`, family: 'rules', scope: 'project', source: 'shared', scenario: `${rule.mode}: untriggered baseline ${part}`, stage: part === 'description' ? 'discovery' : 'context', outcome, evidence: [{ ...evidence, paths: [rule.file], data: { ...evidence.data, familyControlPresent: familyControls.rules, markerPresent: baseline.includes(rule[part]) } }], ...(outcome === 'inconclusive' ? { reason: 'Validated assembled context and a same-run native rules positive control are required to classify absent rule markers.' } : {}) });
        }
      }
      if (conditional.some(item => item.mode === 'manual')) {
        checks.push({ id: 'agy.rules.manual.activation', family: 'rules', scope: 'project', source: 'shared', scenario: 'manual rule mention activation', stage: 'activation', outcome: 'not-applicable', reason: 'Antigravity CLI does not expose rule @-mentions; baseline presence is measured separately.', evidence: [{ kind: 'diagnostic', detail: 'Manual rule mentions are an App/IDE capability, not an equivalent CLI activation test.', data: { documentation: 'https://antigravity.google/docs/rules/' } }] });
      }
      const mcpResults = await Promise.all(mcps.map(async item => {
        const stream = await loadEvents(item.probe.eventsPath);
        return { item, stream, observed: classifyAgyMcp(stream, item.probe) };
      }));
      const mcpControl = mcpResults.some(({ item, observed }) => item.nativeEntry && observed.handshake);
      for (const { item, stream, observed } of mcpResults) {
        const outcome = observed.handshake ? 'observed' : mcpControl && !result.timedOut ? 'not-observed' : 'inconclusive';
        checks.push({ id: `agy.mcp.${item.probe.name}.handshake`, family: 'mcp', scope: item.scope, source: item.source, scenario: 'native/shared simultaneous MCP startup and tool discovery', stage: 'discovery', outcome, evidence: [{ kind: 'mcp', detail: 'Local inert probe recorded initialize and tools/list.', paths: [item.file], data: { server: item.probe.name, methods: stream.map(event => event.method), handshake: observed.handshake, familyControlPresent: mcpControl } }], ...(outcome === 'inconclusive' ? { reason: result.timedOut ? 'Startup timed out; an absent handshake cannot establish non-discovery.' : 'No same-run native MCP initialize + tools/list positive control; memory or rule loading cannot establish MCP absence.' } : {}) });
        checks.push({ id: `agy.mcp.${item.probe.name}.call`, family: 'mcp', scope: item.scope, source: item.source, scenario: 'invoke local no-argument probe tool', stage: 'execution', outcome: observed.called ? 'observed' : 'blocked', evidence: [{ kind: 'mcp', detail: 'tools/call with the fixture nonce, independent of agent prose.', paths: [item.file], data: { called: observed.called } }], ...(!observed.called ? { reason: blocked ? 'Model request failed before tool execution; configuration discovery is reported separately.' : 'Process-level strict permissions prevent headless tool execution; startup discovery is reported separately.' } : {}) });
      }

      // A real file interaction is required before claiming a glob activation result.
      const glob = conditional.find(item => item.mode === 'glob');
      if (glob) {
        for (const variant of ['hit', 'miss']) checks.push({ id: `agy.rules.glob.${variant}`, family: 'rules', scope: 'project', source: 'shared', scenario: `glob ${variant} actual file interaction`, stage: 'activation', outcome: 'blocked', reason: 'Process-level strict permissions prevent headless file reads; conditional baseline context is reported separately.', evidence: [evidence] });
      }
      const modelDecision = conditional.find(item => item.mode === 'model_decision');
      if (modelDecision) {
        checks.push({ id: 'agy.rules.model_decision.activation', family: 'rules', scope: 'project', source: 'shared', scenario: 'task-selected rule body read', stage: 'activation', outcome: 'blocked', reason: 'Process-level strict permissions prevent headless rule-file reads; discovery of the rule index is reported separately.', evidence: [evidence] });
      }
      return checks;
    } finally {
      try {
        const count = await state.cleanup();
        ctx.note(`agy cleanup removed only ${count} newly created test conversations and their own state references; fixture restoration is handled by the runner.`);
      } catch (error) {
        ctx.note(`agy cleanup failed; inspect retained private run artifacts: ${JSON.stringify(safeAgyError(error))}`);
        throw error;
      }
    }
  },
};

export default agyDriver;
