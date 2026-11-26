import { describe, expect, test } from 'bun:test';
import { bindNativeChecks, describeNativeCases, type NativeCaseDefinition } from '../scripts/client-probes/native-cases.ts';
import { evaluateCoverage, validateCaseDefinitions } from '../scripts/client-probes/contracts.ts';
import type { Family, ProbeCheck, Scope } from '../scripts/client-probes/types.ts';

const FAMILIES: Family[] = ['memory', 'rules', 'skills', 'mcp'];
const SCOPES: Scope[] = ['user', 'project'];
function row(overrides: Partial<ProbeCheck> = {}): ProbeCheck {
  return { id: 'unknown', family: 'mcp', scope: 'user', source: 'native', scenario: 'probe', stage: 'discovery', outcome: 'observed',
    evidence: [{ kind: 'mcp', detail: 'Owned local evidence' }], ...overrides };
}

describe('fixed native probe denominator', () => {
  test('declares distinct candidates before executing a client, including unavailable observers', () => {
    for (const target of ['codex', 'claude', 'qodercli', 'agy']) for (const scopes of [['user'], ['project'], SCOPES] as Scope[][]) {
      const cases = describeNativeCases(target, FAMILIES, scopes);
      expect(cases.length).toBeGreaterThan(0);
      expect(() => validateCaseDefinitions(cases)).not.toThrow();
      expect(cases.every(c => scopes.includes(c.scope) && c.origin === 'handwritten-native' && c.layer === 'native')).toBe(true);
      const coverage = evaluateCoverage(cases, []);
      expect(coverage.executed).toBe(0);
      expect(coverage.complete).toBe(false);
    }
    expect(describeNativeCases('claude', ['commands'], SCOPES)).toEqual([]);
    expect(describeNativeCases('not-installed-client', FAMILIES, SCOPES)).toEqual([]);
    expect(describeNativeCases('agy', ['skills'], SCOPES).filter(c => c.implementation === 'missing')).toHaveLength(7);
    expect(describeNativeCases('codex', ['rules'], SCOPES).filter(c => c.implementation === 'missing')).toHaveLength(4);
  });

  test('Claude shared MCP filenames including dot-prefixed files retain independent requirements', () => {
    const cases = describeNativeCases('claude', ['mcp'], ['user']);
    const checks = bindNativeChecks('claude', [
      row({ id: 'claude.mcp.user.shared.mcp.json', source: 'shared' }),
      row({ id: 'claude.mcp.user.shared..mcp.json', source: 'shared', outcome: 'not-observed' }),
    ], cases);
    expect(checks.every(c => c.caseId)).toBe(true);
    expect(checks[0].caseId).not.toBe(checks[1].caseId);
    const coverage = evaluateCoverage(cases, checks);
    expect(coverage.executed).toBe(2);
    expect(coverage.cases.find(c => c.definition.id === checks[0].caseId)?.state).toBe('observed');
    expect(coverage.cases.find(c => c.definition.id === checks[1].caseId)?.state).toBe('not-observed');
    expect(coverage.counts['not-run']).toBe(cases.length - 2);
  });

  test('Qoder cannot use a positive settings.json lookup to fulfill another MCP candidate', () => {
    const cases = describeNativeCases('qodercli', ['mcp'], ['project']);
    const checks = bindNativeChecks('qodercli', [row({
      id: 'qodercli:mcp:project:shared:run-specific-name:discovery', scope: 'project', source: 'shared',
      evidence: [{ kind: 'config', detail: 'Exact owned command/args matched', paths: ['/owned/work/.agents/settings.json'] }],
    })], cases);
    expect(checks[0].caseId).toBe(cases.find(c => c.candidate === '.agents/settings.json' && c.stage === 'discovery')!.id);
    const coverage = evaluateCoverage(cases, checks);
    expect(coverage.counts.observed).toBe(1);
    expect(coverage.cases.filter(c => (c.definition as NativeCaseDefinition).candidate !== '.agents/settings.json').every(c => c.state === 'not-run')).toBe(true);
    const wrongSource = bindNativeChecks('qodercli', [{ ...checks[0], caseId: undefined, source: 'native' }], cases);
    expect(wrongSource[0].caseId).toBeUndefined();
  });

  test('Qoder conditional and unconditional paths do not cross-bind', () => {
    const cases = describeNativeCases('qodercli', ['rules'], ['project']);
    const checks = bindNativeChecks('qodercli', [row({ family: 'rules', scope: 'project', stage: 'context', scenario: 'path-conditioned rule',
      evidence: [{ kind: 'hook', detail: 'Conditional baseline', paths: ['/owned/.qoder/rules/ap-probe-id-rules-conditional.md'] }] })], cases);
    expect(checks[0].caseId).toBe(cases.find(c => c.source === 'native' && c.scenario === 'conditional-baseline')!.id);
    expect(evaluateCoverage(cases, checks).counts.observed).toBe(1);
  });

  test('agy same-scope native memory roots and MCP files are not inferred from sibling controls', () => {
    const cases = describeNativeCases('agy', ['memory', 'mcp'], ['user']);
    const checks = bindNativeChecks('agy', [
      row({ id: 'agy.memory_user_config_AGENTS_md', family: 'memory', stage: 'context' }),
      row({ id: 'agy.mcp.random-server-name.handshake', source: 'shared', evidence: [{ kind: 'mcp', detail: 'initialize plus tools/list', paths: ['/owned/home/.agents/mcp_config.json'] }] }),
    ], cases);
    expect(checks.every(c => c.caseId)).toBe(true);
    const coverage = evaluateCoverage(cases, checks);
    expect(coverage.counts.observed).toBe(2);
    expect(coverage.cases.find(c => (c.definition as NativeCaseDefinition).candidate === '.gemini/AGENTS.md')?.state).toBe('not-run');
    expect(coverage.cases.find(c => (c.definition as NativeCaseDefinition).candidate === '.agents/mcp.json' && c.definition.stage === 'discovery')?.state).toBe('not-run');
    expect(coverage.counts['missing-implementation']).toBe(3);
  });

  test('only explicit preflight blocks fan out, preserving every candidate identity', () => {
    for (const target of ['agy', 'claude']) {
      const cases = describeNativeCases(target, ['memory', 'skills'], SCOPES);
      const preflight = row({ id: target === 'agy' ? 'agy.preflight.user.memory' : 'claude.memory.user.capabilities', family: 'memory', scope: 'user', source: 'combined', outcome: 'blocked', reason: 'Startup was not safe.' });
      const bound = bindNativeChecks(target, [preflight], cases);
      expect(bound.length).toBe(cases.filter(c => c.family === 'memory' && c.scope === 'user').length);
      expect(bound.every(c => c.stage === 'context' && c.outcome === 'blocked' && c.caseId)).toBe(true);
      const coverage = evaluateCoverage(cases, bound);
      expect(coverage.counts.blocked).toBe(bound.length);
      expect(coverage.cases.filter(c => c.definition.scope === 'project').every(c => ['not-run', 'missing-implementation'].includes(c.state))).toBe(true);
      expect(bindNativeChecks(target, [{ ...preflight, id: 'unknown-summary' }], cases)[0].caseId).toBeUndefined();
    }
  });

  test('representative Codex refresh retains its actual path and never fulfills root discovery', () => {
    const cases = describeNativeCases('codex', ['skills'], SCOPES);
    const checks = bindNativeChecks('codex', [row({ id: 'codex:skills:user:shared:refresh:delete-forceReload', family: 'skills', scope: 'user', source: 'shared', stage: 'refresh', scenario: 'delete-forceReload',
      evidence: [{ kind: 'catalog', detail: 'Selected owned skill disappeared', paths: ['/owned/home/.agents/skills/probe/SKILL.md'] }] })], cases);
    expect(checks[0].source).toBe('combined');
    expect(checks[0].evidence.at(-1)?.data).toMatchObject({ actualScope: 'user', actualSource: 'shared' });
    expect(checks[0].evidence[0].paths).toEqual(['/owned/home/.agents/skills/probe/SKILL.md']);
    const coverage = evaluateCoverage(cases, checks);
    expect(coverage.counts.observed).toBe(1);
    expect(coverage.cases.filter(c => c.definition.stage === 'discovery').every(c => c.state === 'not-run')).toBe(true);
  });

  test('actual blocked diagnostic rows cannot promote an unimplemented execution adapter', () => {
    const cases = describeNativeCases('agy', ['rules'], ['project']);
    const checks = bindNativeChecks('agy', [row({ id: 'agy.rules.glob.hit', family: 'rules', scope: 'project', source: 'shared', stage: 'activation', outcome: 'blocked', reason: 'Strict permissions prevent file reads.' })], cases);
    const coverage = evaluateCoverage(cases, checks);
    expect(coverage.cases.find(c => c.definition.id === checks[0].caseId)?.state).toBe('missing-implementation');
    expect(coverage.complete).toBe(false);
  });
});
