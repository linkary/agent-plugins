import type { Family, ProbeCheck, ProbeLayer, Scope, Source, Stage } from './types.js';

/** The denominator is declared before fixtures or clients are started. */
export interface ProbeCaseDefinition {
  id: string;
  target: string;
  /** A shared AP producer can have several independently observed consumers. */
  consumer?: string;
  surface: 'cli' | 'gui' | 'product';
  layer: ProbeLayer;
  family: Family;
  scope: Scope;
  source: Source;
  scenario: string;
  stage: Stage;
  origin: 'handwritten-native' | 'ap-output';
  implementation: 'implemented' | 'missing';
  observer: string;
  expectedEvidence: string[];
  prerequisites?: string[];
  applicability?: 'applicable' | 'unsupported-with-evidence';
  applicabilityEvidence?: string;
}

export type CoverageState = 'observed' | 'not-observed' | 'not-applicable' | 'failed'
  | 'blocked' | 'inconclusive' | 'missing-implementation' | 'not-run' | 'not-installed';
export interface CaseCoverage { definition: ProbeCaseDefinition; state: CoverageState; checkIds: string[]; reason?: string }
export interface CoverageSummary {
  expected: number;
  implemented: number;
  executed: number;
  resolved: number;
  counts: Record<CoverageState, number>;
  undeclaredChecks: string[];
  cases: CaseCoverage[];
  complete: boolean;
}

/** A selected family can never vanish merely because no adapter implements it yet. */
export function declareUnimplementedFamilies(targets: string[], families: Family[], scopes: Scope[], existing: ProbeCaseDefinition[]): ProbeCaseDefinition[] {
  return targets.flatMap(target => families.flatMap(family => scopes.filter(scope => !existing.some(c => c.target === target && c.layer === 'native' && c.family === family && c.scope === scope)).map(scope => ({
    id: `missing:${target}:${family}:${scope}`, target, surface: 'cli' as const, layer: 'native' as const, family, scope,
    source: 'combined' as const, scenario: 'native-and-shared-resource-consumption', stage: 'context' as const, origin: 'handwritten-native' as const,
    implementation: 'missing' as const, observer: 'Installed client native/shared discovery and resource consumption with same-family positive control',
    expectedEvidence: ['Actual client protocol, request or independent effect; documentation and fixture existence alone do not fulfill this requirement'],
  }))));
}

export function validateCaseDefinitions(cases: ProbeCaseDefinition[]): void {
  const known = new Set<string>();
  for (const c of cases) {
    if (!c.id || known.has(c.id)) throw new Error('Missing or duplicate probe requirement ID');
    if (!c.observer || !c.expectedEvidence.length) throw new Error(`Probe requirement lacks an evidence contract: ${c.id}`);
    if (c.applicability === 'unsupported-with-evidence' && !c.applicabilityEvidence) throw new Error(`Unsupported requirement lacks evidence: ${c.id}`);
    known.add(c.id);
  }
  for (const c of cases) for (const prerequisite of c.prerequisites ?? []) {
    if (!known.has(prerequisite)) throw new Error(`Unknown probe prerequisite: ${c.id}`);
  }
}

export function evaluateCoverage(definitions: ProbeCaseDefinition[], checks: ProbeCheck[], notInstalled = new Set<string>()): CoverageSummary {
  validateCaseDefinitions(definitions);
  const byCase = new Map<string, ProbeCheck[]>();
  for (const c of checks) if (c.caseId) byCase.set(c.caseId, [...byCase.get(c.caseId) ?? [], c]);
  const declared = new Set(definitions.map(c => c.id));
  const counts: CoverageSummary['counts'] = { observed: 0, 'not-observed': 0, 'not-applicable': 0, failed: 0,
    blocked: 0, inconclusive: 0, 'missing-implementation': 0, 'not-run': 0, 'not-installed': 0 };
  const cases = definitions.map((definition): CaseCoverage => {
    const rows = byCase.get(definition.id) ?? [];
    let state: CoverageState;
    let reason: string | undefined;
    if (definition.implementation === 'missing') state = 'missing-implementation';
    else if (definition.layer !== 'product' && notInstalled.has(definition.target)) state = 'not-installed';
    else if (!rows.length) state = 'not-run';
    else if (rows.some(row => row.family !== definition.family || row.scope !== definition.scope || row.source !== definition.source || row.stage !== definition.stage
      || row.target !== definition.target || row.layer !== definition.layer || row.origin !== definition.origin || row.scenario !== definition.scenario)) {
      state = 'failed'; reason = 'Observation identity does not match its declared requirement.';
    }
    else if (rows.some(row => row.failure || row.outcome === 'error')) state = 'failed';
    else if (rows.some(row => row.outcome === 'blocked')) state = 'blocked';
    else if (rows.some(row => row.outcome === 'inconclusive')) state = 'inconclusive';
    else if (rows.some(row => !row.evidence.length)) { state = 'inconclusive'; reason = 'Observation has no evidence.'; }
    else if (rows.every(row => row.outcome === 'not-applicable')) {
      if (definition.applicability === 'unsupported-with-evidence' || rows.every(row => row.evidence.length && row.reason)) state = 'not-applicable';
      else { state = 'inconclusive'; reason = 'Not-applicable lacks capability evidence; omission is not a successful probe.'; }
    } else state = rows.some(row => row.outcome === 'observed') ? 'observed' : 'not-observed';
    counts[state]++;
    return { definition, state, checkIds: rows.map(row => row.id), ...(reason ? { reason } : {}) };
  });
  const undeclaredChecks = checks.filter(c => !c.caseId || !declared.has(c.caseId)).map(c => c.id);
  const executed = cases.filter(c => c.checkIds.length).length;
  const resolved = counts.observed + counts['not-observed'] + counts['not-applicable'];
  return { expected: definitions.length, implemented: definitions.filter(c => c.implementation === 'implemented').length,
    executed, resolved, counts, undeclaredChecks, cases, complete: definitions.length > 0 && resolved === definitions.length && !undeclaredChecks.length };
}
