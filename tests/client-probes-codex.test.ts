import { describe, expect, it } from 'bun:test';
import { codexMcpResolver, codexMcpUnavailableStages, codexObservation, loadedPolicyPaths, tomlInline } from '../scripts/client-probes/drivers/codex.js';
import { parse } from 'smol-toml';
import { markdown, reportFailed, type ProbeReport } from '../scripts/client-probes/report.js';
import type { Scope, Source } from '../scripts/client-probes/types.ts';
import { describeNativeCases, bindNativeChecks } from '../scripts/client-probes/native-cases.ts';
import { evaluateCoverage } from '../scripts/client-probes/contracts.ts';

describe('Codex diagnostic evidence', () => {
  it('keeps TOML keys containing dots and spaces intact in a process-local override', () => {
    const value = { 'plugin.name': { enabled: false, args: ['path with space', '$(literal)'], env: { NAME: 'value' } } };
    expect(parse('entries=' + tomlInline(value)).entries).toEqual(value);
  });
  it('only treats absence as evidence after a successful matching positive control', () => {
    expect(codexObservation(false, false)).toBe('inconclusive');
    expect(codexObservation(false, true, false)).toBe('blocked');
    expect(codexObservation(false, true)).toBe('not-observed');
  });
  it('extracts loader provenance without exporting unrelated command rules', () => {
    const log = 'TRACE loaded exec policies policy_paths=["/a/probe.rules","/a/default.rules"]\nTRACE rules=secret command arguments\n';
    expect(loadedPolicyPaths(log)).toEqual(['/a/probe.rules', '/a/default.rules']);
    expect(JSON.stringify(loadedPolicyPaths(log))).not.toContain('secret');
  });
});

describe('Codex MCP stage eligibility', () => {
  const fixture = (scope: Scope, source: Source) => ({ family: 'mcp' as const, scope, source,
    path: `/owned/${scope}/${source === 'native' ? '.codex' : '.agents'}/config.toml`, marker: 'OWNED', name: `${scope}-${source}`,
    probe: { name: `${scope}_${source}`, nonce: 'NONCE', config: { command: '/owned/node', args: ['/owned/server.mjs'] }, eventsPath: '/owned/events.jsonl' } });
  const fixtures = (['user', 'project'] as const).flatMap(scope => (['native', 'shared'] as const).map(source => fixture(scope, source)));
  it('binds all four formerly omitted shared connection/tool-call stages to the fixed manifest', () => {
    const config = { config: { mcp_servers: { user_native: { command: '/owned/node' }, project_native: { command: '/owned/node' } } } };
    const checks = fixtures.flatMap(f => codexMcpUnavailableStages(f, codexMcpResolver(config, f, fixtures)));
    expect(checks).toHaveLength(4); expect(checks.every(check => check.outcome === 'not-applicable' && check.reason && check.evidence[0].data?.explicitConfigurationInjected === false)).toBe(true);
    const definitions = describeNativeCases('codex', ['mcp'], ['user', 'project']).filter(c => c.source === 'shared' && c.stage !== 'discovery');
    const coverage = evaluateCoverage(definitions, bindNativeChecks('codex', checks, definitions));
    expect(coverage.expected).toBe(4); expect(coverage.complete).toBe(true); expect(coverage.counts['not-run']).toBe(0);
  });
  it('does not borrow a successful native control from another scope', () => {
    const f = fixture('project', 'shared');
    const resolver = codexMcpResolver({ config: { mcp_servers: { user_native: {} } } }, f, fixtures);
    expect(resolver.sameScopeNativeControl).toBe(false);
    expect(codexMcpUnavailableStages(f, resolver).map(row => row.outcome)).toEqual(['inconclusive', 'inconclusive']);
  });
  it('keeps an invalid resolver blocked and a valid absent native control inconclusive', () => {
    const f = fixture('project', 'shared');
    for (const config of [undefined, {}, { config: [] }, { config: { mcp_servers: [] } }]) {
      expect(codexMcpUnavailableStages(f, codexMcpResolver(config, f, fixtures)).map(row => row.outcome)).toEqual(['blocked', 'blocked']);
    }
    expect(codexMcpUnavailableStages(f, codexMcpResolver({ config: {} }, f, fixtures)).map(row => row.outcome)).toEqual(['inconclusive', 'inconclusive']);
  });
});

describe('client report semantics', () => {
  const report = (): ProbeReport => ({ schemaVersion: 2, cases: [], runId: 'test', startedAt: '2026-11-06', finishedAt: '', platform: 'test', inventory: [], families: ['rules'], scopes: ['project'], requestedTargets: ['sample'], notRun: [], clients: [{ target: 'sample', version: '1', versionAfter: '1', executable: '/sample', binaryBefore: 'a', binaryAfter: 'a', versionChanged: false, notes: [], cleanup: { restored: [], removed: [], conflicts: [] }, checks: [] }] });
  it('does not equate negative discovery with a failed test or blocked with a pass', () => {
    const r = report(); r.clients[0].checks.push({ id: 'x', family: 'rules', scope: 'project', source: 'shared', scenario: 'coexist', stage: 'context', outcome: 'not-observed', evidence: [{ kind: 'hook', detail: 'native positive control loaded' }] });
    expect(reportFailed(r)).toBe(false);
    expect(markdown(r)).toContain('not-observed'); expect(markdown(r)).toContain('Blocked or inconclusive checks are not passes');
    r.clients[0].cleanup.conflicts.push('/file'); expect(reportFailed(r)).toBe(true);
  });
  it('invalidates a mixed-version run', () => {
    const r = report(); r.clients[0].versionChanged = true; expect(reportFailed(r)).toBe(true);
  });
});
