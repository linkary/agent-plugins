import type { ProbeCaseDefinition } from './contracts.ts';
import type { Family, ProbeCheck, Scope, Source, Stage } from './types.ts';

const BASE_FAMILIES: Family[] = ['memory', 'rules', 'skills', 'mcp'];
interface NativeBinding {
  checkId?: string;
  idSuffix?: string;
  candidatePath?: string;
  conditional?: boolean;
  /** The legacy driver intentionally refreshes one selected skill, not every root. */
  representative?: boolean;
}
export interface NativeCaseDefinition extends ProbeCaseDefinition {
  candidate: string;
  binding: NativeBinding;
}
// Encode punctuation injectively: .agents/mcp.json and .agents/.mcp.json
// are different candidates and must never collapse to the same requirement.
const safe = (text: string) => text.replace(/[^a-zA-Z0-9-]/g, character => `_${character.charCodeAt(0).toString(16)}_`);

/**
 * Static expectations, independent of outcomes and run-generated resource names.
 * Candidate paths are relative to the declared scope root. CODEX_HOME denotes
 * the actual native user configuration override, not an assumed ~/.codex.
 */
export function describeNativeCases(target: string, families: Family[], scopes: Scope[]): NativeCaseDefinition[] {
  const cases: NativeCaseDefinition[] = [];
  const add = (family: Family, scope: Scope, source: Source, candidate: string, scenario: string, stage: Stage, binding: NativeBinding,
    evidence: string, implementation: 'implemented' | 'missing' = 'implemented') => {
    if (!families.includes(family) || !BASE_FAMILIES.includes(family)) return;
    cases.push({ id: `native.${target}.${family}.${scope}.${source}.${safe(candidate)}.${safe(scenario)}`,
      target, surface: 'cli', layer: 'native', family, scope, source, candidate, scenario, stage,
      origin: 'handwritten-native', implementation, binding,
      observer: target === 'codex' ? 'Installed app-server JSON-RPC, prompt-input export and execpolicy diagnostics'
        : target === 'claude' ? 'Installed CLI with local fixed API, typed catalog and owned tool/marker observations'
          : target === 'qodercli' ? 'Native CLI catalogs, InstructionsLoaded hooks and version-gated fixed responses'
            : 'Original-provider CLI, owned local context records and independent MCP JSON-RPC log',
      expectedEvidence: [`Exact candidate: ${candidate}`, evidence] });
  };
  if (target === 'codex') {
    for (const scope of scopes) for (const source of ['native', 'shared'] as const) {
      const directory = source === 'shared' ? '.agents' : scope === 'user' ? 'CODEX_HOME' : '.codex';
      const id = (family: Family, stage: Stage, scenario = 'coexist') => `codex:${family}:${scope}:${source}:${stage}:${scenario}`;
      add('memory', scope, source, source === 'native' && scope === 'project' ? 'AGENTS.md' : `${directory}/AGENTS.md`, 'initial-context', 'context', { checkId: id('memory', 'context') }, 'Unique body marker in validated prompt-input export');
      const skill = `${directory}/skills/<name>/SKILL.md`;
      add('skills', scope, source, skill, 'catalog', 'discovery', { checkId: id('skills', 'discovery') }, 'Exact owned name in skills/list with forceReload');
      add('skills', scope, source, skill, 'catalog-in-context', 'context', { checkId: id('skills', 'context') }, 'Skill metadata name in validated prompt-input; this is not the skill body');
      add('skills', scope, source, skill, 'explicit-body-expansion', 'activation', {}, 'Owned skill body after actual invocation; prompt-input metadata alone cannot satisfy it', 'missing');
      const rule = `${directory}/rules/<name>.rules`;
      add('rules', scope, source, rule, 'automatic-policy-discovery', 'discovery', { checkId: id('rules', 'discovery') }, 'Exact candidate in actual thread policy_paths');
      add('rules', scope, source, rule, 'explicit-file-evaluation', 'activation', { checkId: id('rules', 'activation', 'explicit-file-evaluation') }, 'forbidden from explicit execpolicy --rules evaluation, separately from automatic loading');
      add('rules', scope, source, rule, 'runtime-policy-enforcement', 'execution', {}, 'A real attempted command denied by the automatically loaded policy', 'missing');
      const mcp = `${directory}/config.toml`;
      add('mcp', scope, source, mcp, 'effective-config', 'discovery', { checkId: id('mcp', 'discovery') }, 'Exact owned server in config/read');
      add('mcp', scope, source, mcp, 'connection', 'activation', { checkId: id('mcp', 'activation', 'connection') }, 'Server tools available in the same ephemeral thread');
      add('mcp', scope, source, mcp, 'tool-call', 'execution', { checkId: id('mcp', 'execution', 'tool-call') }, 'Client tool response and independent server RESULT share the nonce');
    }
    // The selected path remains in the observation evidence. Root-specific
    // discovery cases above cannot be fulfilled by this representative probe.
    const scope = scopes.includes('project') ? 'project' : scopes[0];
    if (scope) for (const scenario of ['delete-forceReload', 'modify-forceReload']) add('skills', scope, 'combined', 'representative-discovered-skill', scenario, 'refresh', { idSuffix: `:refresh:${scenario}`, representative: true }, 'The selected discovered skill changes in the same app-server process; record its actual source/path');
  } else if (target === 'claude') {
    for (const scope of scopes) for (const source of ['native', 'shared'] as const) {
      const dot = source === 'native' ? '.claude' : '.agents';
      const id = (family: Family, scenario: string) => `claude.${family}.${scope}.${source}.${scenario}`;
      add('memory', scope, source, source === 'shared' ? '.agents/AGENTS.md' : scope === 'user' ? '.claude/CLAUDE.md' : 'CLAUDE.md', 'initial-context', 'context', { checkId: id('memory', 'initial-context') }, 'Owned body marker in the first real local API request');
      const rule = `${dot}/rules/<name>.md`;
      add('rules', scope, source, rule, 'unconditional-initial-context', 'context', { checkId: id('rules', 'unconditional-initial-context') }, 'Unconditional rule body marker in the initial request');
      add('rules', scope, source, `${dot}/rules/<name>-conditional.md`, 'matching-read-activates', 'activation', { checkId: id('rules', 'matching-read-activates') }, 'Conditional body appears only after the matching Read');
      add('rules', scope, source, `${dot}/rules/<name>-nonmatch.md`, 'unmatched-read-control', 'activation', { checkId: id('rules', 'unmatched-read-control') }, 'Unmatched and never-matching bodies remain absent while native matched control activates');
      const skill = `${dot}/skills/<name>/SKILL.md`;
      add('skills', scope, source, skill, 'catalog', 'discovery', { checkId: id('skills', 'catalog') }, 'Owned name in typed initial catalog or request metadata');
      add('skills', scope, source, skill, 'explicit-body-expansion', 'activation', { checkId: id('skills', 'explicit-body-expansion') }, 'Owned skill body after an explicit Skill invocation');
      add('skills', scope, source, `${dot}/skills/<collision>/SKILL.md`, 'same-name-selected-body', 'activation', { checkId: id('skills', 'same-name-selected-body') }, 'Exact candidate body identifies the selected same-name skill');
      const candidates = source === 'native' ? [scope === 'user' ? '.claude.json' : '.mcp.json'] : ['.agents/mcp.json', '.agents/mcp_config.json', '.agents/.mcp.json', '.agents/config.toml'];
      for (const candidate of candidates) {
        const basename = candidate.split('/').at(-1)!;
        add('mcp', scope, source, candidate, 'resolver-lookup', 'discovery', { checkId: id('mcp', basename) }, 'mcp get resolves the exact unique server in this candidate file');
        add('mcp', scope, source, candidate, 'tool-call', 'execution', { checkId: id('mcp', `${basename}.call`) }, 'Previously discovered server is called in strict isolation; actual return contains the server nonce');
      }
    }
    const scope = scopes[0];
    if (scope) add('skills', scope, 'native', '.claude/skills/<name>/SKILL.md', 'fresh-session-refresh', 'refresh', { checkId: `claude.skills.${scope}.native.fresh-session-refresh` }, 'Updated body replaces old body in a fresh process; does not assert a watcher');
  } else if (target === 'qodercli') {
    for (const scope of scopes) for (const source of ['native', 'shared'] as const) {
      const dot = source === 'native' ? '.qoder' : '.agents';
      const memory = source === 'native' && scope === 'project' ? 'AGENTS.md' : `${dot}/AGENTS.md`;
      add('memory', scope, source, memory, 'instruction-load', 'context', { candidatePath: memory }, 'InstructionsLoaded identifies this exact file');
      const rule = `${dot}/rules/<name>.md`, conditional = `${dot}/rules/<name>-conditional.md`;
      add('rules', scope, source, rule, 'unconditional-load', 'context', { candidatePath: rule, conditional: false }, 'Exact unconditional rule path in InstructionsLoaded');
      add('rules', scope, source, conditional, 'conditional-baseline', 'context', { candidatePath: conditional, conditional: true }, 'Baseline is explicitly inapplicable to a read-triggered rule; activation is separate');
      add('rules', scope, source, conditional, 'matching-and-nonmatching-read', 'activation', { candidatePath: conditional, conditional: true }, 'Successful Read controls and trigger_file_path tie activation to the matching file');
      const skill = `${dot}/skills/<name>/SKILL.md`;
      add('skills', scope, source, skill, 'catalog', 'discovery', { candidatePath: skill }, 'Exact fixture name in native skills list');
      add('skills', scope, source, skill, 'explicit-tool-result', 'activation', { candidatePath: skill }, 'Skill tool request and result matched by ID and fixture name');
      add('skills', scope, source, skill, 'expanded-body', 'context', { candidatePath: skill }, 'Owned body in a client user/tool-result message, never merely assistant output');
      const candidates = source === 'native' ? [`${dot}/settings.json`, ...(scope === 'project' ? ['.mcp.json'] : [])]
        : ['settings.json', 'mcp.json', 'mcp_config.json', '.mcp.json'].map(name => `${dot}/${name}`);
      for (const candidate of candidates) {
        add('mcp', scope, source, candidate, 'resolver-lookup', 'discovery', { candidatePath: candidate }, 'mcp get JSON matches the exact fixture command and arguments');
        add('mcp', scope, source, candidate, 'tool-call', 'execution', { candidatePath: candidate }, 'Server tools/call and RESULT nonce match the actual successful client tool result');
      }
    }
  } else if (target === 'agy') {
    for (const scope of scopes) {
      const memory: Array<[string, Source, string]> = scope === 'user'
        ? [['.gemini', 'native', 'gemini'], ['.gemini/config', 'native', 'config'], ['.agents', 'shared', 'shared']]
        : [['', 'native', 'root'], ['.agents', 'shared', 'shared'], ['.agent', 'legacy', 'legacy']];
      for (const [directory, source, label] of memory) for (const name of ['AGENTS.md', 'GEMINI.md']) {
        const candidate = [directory, name].filter(Boolean).join('/');
        add('memory', scope, source, candidate, 'assembled-context', 'context', { checkId: `agy.memory_${scope}_${label}_${name.replace('.', '_')}` }, 'Owned marker in validated local assembled context with the root memory control');
      }
      const skills: Array<[string, Source, string]> = scope === 'user'
        ? [['.gemini/config/skills', 'native', 'config'], ['.gemini/antigravity-cli/skills', 'native', 'cli'], ['.gemini/skills', 'native', 'gemini'], ['.gemini/antigravity/skills', 'legacy', 'legacy'], ['.agents/skills', 'shared', 'shared']]
        : [['.agents/skills', 'shared', 'shared'], ['.agent/skills', 'legacy', 'legacy']];
      for (const [directory, source, label] of skills) {
        const candidate = `${directory}/<name>/SKILL.md`;
        add('skills', scope, source, candidate, 'metadata-context', 'discovery', { checkId: `agy.skills_${scope}_${label}` }, 'Owned metadata marker and a same-run skills control in assembled context');
        add('skills', scope, source, candidate, 'explicit-body-expansion', 'activation', {}, 'A real explicit skill invocation expands the distinct body marker; metadata alone is insufficient', 'missing');
      }
      const rules: Array<[string, Source, string]> = scope === 'user'
        ? [['.gemini/config/rules', 'native', 'config'], ['.agents/rules', 'shared', 'shared']]
        : [['.agents/rules', 'shared', 'shared'], ['.agent/rules', 'legacy', 'legacy']];
      for (const [directory, source, label] of rules) add('rules', scope, source, `${directory}/<name>.md`, 'always-on-context', 'context', { checkId: `agy.rules_${scope}_${label}` }, 'Owned body marker plus validated context and same-run native rule control');
      const mcps: Array<[string, Source]> = scope === 'user'
        ? [['.gemini/config/mcp_config.json', 'native'], ['.agents/mcp_config.json', 'shared'], ['.agents/mcp.json', 'shared']]
        : [['.agents/mcp_config.json', 'shared'], ['.agent/mcp_config.json', 'legacy'], ['.agents/mcp.json', 'shared']];
      for (const [candidate, source] of mcps) {
        add('mcp', scope, source, candidate, 'handshake', 'discovery', { candidatePath: candidate, idSuffix: '.handshake' }, 'Independent server log records initialize and tools/list for this server');
        add('mcp', scope, source, candidate, 'tool-call', 'execution', { candidatePath: candidate, idSuffix: '.call' }, 'Client-driven tools/call returns the independent server nonce; strict-permission startup is not an execution adapter', 'missing');
      }
    }
    if (scopes.includes('project')) {
      for (const mode of ['glob', 'manual', 'model_decision']) for (const part of ['body', 'description']) add('rules', 'project', 'shared', `.agents/rules/<${mode}>.md`, `${mode}-baseline-${part}`, part === 'body' ? 'context' : 'discovery', { checkId: `agy.rules.${mode}.baseline.${part}` }, `Distinct untriggered ${part} marker with a same-run rules control`);
      for (const variant of ['hit', 'miss']) add('rules', 'project', 'shared', '.agents/rules/<glob>.md', `glob-${variant}`, 'activation', { checkId: `agy.rules.glob.${variant}` }, 'A successful actual file read proves whether the rule activated; current strict permissions prevent this', 'missing');
      add('rules', 'project', 'shared', '.agents/rules/<model_decision>.md', 'task-selected-body', 'activation', { checkId: 'agy.rules.model_decision.activation' }, 'Actual rule-file read chosen for a matching task; baseline index is not activation', 'missing');
      add('rules', 'project', 'shared', '.agents/rules/<manual>.md', 'manual-mention-cli-boundary', 'activation', { checkId: 'agy.rules.manual.activation' }, 'Evidence documents CLI versus App/IDE @-mention capability boundary');
    }
  }
  return cases;
}

function matchesPath(candidate: string, file: string): boolean {
  const expression = candidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/<[^>]+>/g, '[^/]+');
  return new RegExp(`(?:^|/)${expression}$`).test(file.replaceAll('\\', '/'));
}

function matches(check: ProbeCheck, definition: NativeCaseDefinition): boolean {
  const binding = definition.binding;
  if (check.family !== definition.family || check.stage !== definition.stage) return false;
  if (!binding.representative && (check.scope !== definition.scope || check.source !== definition.source)) return false;
  // An empty binding is a real missing observer, not a wildcard for any positive result.
  if (!binding.checkId && !binding.idSuffix && !binding.candidatePath) return false;
  if (binding.checkId && check.id !== binding.checkId) return false;
  if (binding.idSuffix && !check.id.endsWith(binding.idSuffix)) return false;
  if (binding.conditional !== undefined && (check.scenario === 'path-conditioned rule') !== binding.conditional) return false;
  if (binding.candidatePath && !check.evidence.some(e => e.paths?.some(file => matchesPath(binding.candidatePath!, file)))) return false;
  return true;
}

/**
 * Bind observations to the pre-existing manifest. Nothing is inferred from a
 * successful sibling family/root. An un-emitted case stays not-run. Only an
 * explicit whole-family preflight failure fans out to its blocked cases.
 */
export function bindNativeChecks(target: string, checks: ProbeCheck[], definitions: ProbeCaseDefinition[]): ProbeCheck[] {
  const cases = definitions.filter((c): c is NativeCaseDefinition => c.target === target && c.layer === 'native' && 'binding' in c);
  return checks.flatMap(check => {
    if (check.caseId) return [check];
    const preflight = check.outcome === 'blocked' && (target === 'claude' && /^claude\.(memory|rules|skills|mcp)\.(user|project)\.capabilities$/.test(check.id)
      || target === 'agy' && /^agy\.preflight\.(user|project)\.(memory|rules|skills|mcp)$/.test(check.id));
    if (preflight) return cases.filter(c => c.family === check.family && c.scope === check.scope).map(c => ({
      ...check, id: `${check.id}::${c.id}`, caseId: c.id, target, layer: 'native' as const, origin: 'handwritten-native' as const,
      source: c.source, stage: c.stage, scenario: c.scenario,
      evidence: [...check.evidence, { kind: 'diagnostic' as const, detail: 'The explicit startup preflight prevented this declared candidate case; this is not a discovery or execution result.', data: { preflightCheckId: check.id, candidate: c.candidate } }],
    }));
    const candidates = cases.filter(c => matches(check, c));
    if (candidates.length > 1) throw new Error(`Ambiguous native probe identity: ${check.id}`);
    if (!candidates.length) return [{ ...check, target, layer: 'native', origin: 'handwritten-native' }];
    const candidate = candidates[0];
    return [{ ...check, caseId: candidate.id, target, layer: 'native', origin: 'handwritten-native', scenario: candidate.scenario,
      evidence: [...check.evidence, { kind: 'diagnostic' as const, detail: 'Observation matched the predeclared native candidate.', data: { originalScenario: check.scenario, originalCheckId: check.id } }],
      ...(candidate.binding.representative ? { scope: candidate.scope, source: candidate.source, scenario: candidate.scenario,
        evidence: [...check.evidence, { kind: 'diagnostic' as const, detail: 'Legacy driver selects one discovered skill for refresh. This fulfills only the declared representative case; it does not establish refresh for every candidate root.', data: { actualScope: check.scope, actualSource: check.source, originalCheckId: check.id } }] } : {}),
    }];
  });
}
