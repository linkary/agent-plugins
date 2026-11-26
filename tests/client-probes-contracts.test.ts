import { describe, expect, it } from 'bun:test';
import { declareUnimplementedFamilies, evaluateCoverage, validateCaseDefinitions, type ProbeCaseDefinition } from '../scripts/client-probes/contracts.js';
import type { ProbeCheck } from '../scripts/client-probes/types.js';

const requirement = (id: string): ProbeCaseDefinition => ({ id, target: 'sample', surface: 'cli', layer: 'native', family: 'commands',
  scope: 'project', source: 'native', scenario: 'slash expansion', stage: 'context', origin: 'handwritten-native',
  implementation: 'implemented', observer: 'actual request capture', expectedEvidence: ['command body and arguments in request'] });
const observed = (id: string): ProbeCheck => ({ id: 'run:' + id, caseId: id, family: 'commands', scope: 'project', source: 'native',
  target: 'sample', layer: 'native', origin: 'handwritten-native',
  scenario: 'slash expansion', stage: 'context', outcome: 'observed', evidence: [{ kind: 'context', detail: 'body and argument markers captured' }] });

describe('declared probe coverage', () => {
  it('keeps selected unimplemented families in the pre-run denominator', () => {
    const existing = requirement('implemented-command');
    const missing = declareUnimplementedFamilies(['sample'], ['commands', 'workflows'], ['project', 'user'], [existing]);
    expect(missing.map(row => `${row.family}:${row.scope}`)).toEqual(['commands:user', 'workflows:project', 'workflows:user']);
    expect(missing.every(row => row.implementation === 'missing')).toBe(true);
  });
  it('does not call a report complete when a declared case was silently omitted', () => {
    const report = evaluateCoverage([requirement('a'), requirement('b')], [observed('a')]);
    expect(report.expected).toBe(2); expect(report.executed).toBe(1); expect(report.resolved).toBe(1);
    expect(report.counts['not-run']).toBe(1); expect(report.complete).toBe(false);
  });
  it('separates missing implementation, missing installation and runtime blockers', () => {
    const a = requirement('a'); a.implementation = 'missing';
    const b = requirement('b'); b.target = 'absent';
    const c = observed('c'); c.outcome = 'blocked';
    const report = evaluateCoverage([a, b, requirement('c')], [c], new Set(['absent']));
    expect(report.counts['missing-implementation']).toBe(1); expect(report.counts['not-installed']).toBe(1);
    expect(report.counts.blocked).toBe(1); expect(report.resolved).toBe(0);
    const writer = { ...requirement('writer'), target: 'absent', layer: 'product' as const, origin: 'ap-output' as const };
    expect(evaluateCoverage([writer], [{ ...observed('writer'), target: 'absent', layer: 'product', origin: 'ap-output' }], new Set(['absent'])).counts.observed).toBe(1);
  });
  it('requires an explicit evidence contract and rejects duplicate requirement IDs', () => {
    expect(() => validateCaseDefinitions([requirement('a'), requirement('a')])).toThrow('duplicate');
    expect(() => validateCaseDefinitions([{ ...requirement('a'), applicability: 'unsupported-with-evidence' }])).toThrow('lacks evidence');
  });
  it('rejects success inferred from the wrong scope or an empty observation', () => {
    const wrong = observed('a'); wrong.scope = 'user';
    expect(evaluateCoverage([requirement('a')], [wrong]).counts.failed).toBe(1);
    const empty = observed('a'); empty.evidence = [];
    expect(evaluateCoverage([requirement('a')], [empty]).counts.inconclusive).toBe(1);
    for (const field of ['target', 'layer', 'origin', 'scenario'] as const) {
      const mismatch = { ...observed('a'), [field]: undefined } as ProbeCheck;
      expect(evaluateCoverage([requirement('a')], [mismatch]).counts.failed).toBe(1);
    }
  });
  it('retains undeclared checks instead of manufacturing a denominator from results', () => {
    const result = evaluateCoverage([requirement('a')], [observed('a'), observed('extra')]);
    expect(result.undeclaredChecks).toEqual(['run:extra']); expect(result.complete).toBe(false);
  });
  it('resolves a valid negative observation without treating blocked as a pass', () => {
    const row = observed('a'); row.outcome = 'not-observed';
    expect(evaluateCoverage([requirement('a')], [row]).complete).toBe(true);
    row.outcome = 'blocked'; expect(evaluateCoverage([requirement('a')], [row]).complete).toBe(false);
  });
});
