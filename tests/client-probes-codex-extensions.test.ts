import { describe, expect, it } from 'bun:test';
import { codexBodyObserved, codexPolicyCommand, codexPolicyOutcomes, codexPolicyReceipt, codexConfigHasLayer, codexMcpCallParams, codexPromptObservation, describeCodexExtensions, runCodexExtensions } from '../scripts/client-probes/drivers/codex-extensions.js';
import { evaluateCoverage, validateCaseDefinitions } from '../scripts/client-probes/contracts.js';
import type { ProbeContext } from '../scripts/client-probes/types.js';

describe('Codex extension evidence contracts', () => {
  it('declares native/shared scopes before running and separates catalog from runtime execution', () => {
    const definitions = describeCodexExtensions(['user', 'project']); validateCaseDefinitions(definitions);
    expect(definitions).toHaveLength(48);
    expect(definitions.find(d => d.family === 'agents' && d.scenario === 'child')?.stage).toBe('execution');
    expect(definitions.find(d => d.family === 'hooks' && d.scenario === 'catalog')?.stage).toBe('discovery');
    expect(describeCodexExtensions(['project'], ['settings'])).toHaveLength(2);
    expect(definitions.filter(d => d.family === 'agents' && d.scenario === 'child').every(d => d.implementation === 'implemented')).toBe(true);
    expect(definitions.filter(d => d.family === 'plugins' && d.scenario === 'activation').every(d => d.implementation === 'missing')).toBe(true);
    expect(definitions.filter(d => d.family === 'commands').every(d => d.implementation === 'implemented' && d.applicability === 'unsupported-with-evidence')).toBe(true);
  });
  it('recognizes project configuration folder attribution without confusing a shared candidate', () => {
    const layers = [{ name: { type: 'project', dotCodexFolder: '/private/owned/.codex' } }];
    expect(codexConfigHasLayer(layers, '/owned/.codex/config.toml', '/private/owned/.codex/config.toml')).toBe(true);
    expect(codexConfigHasLayer(layers, '/owned/.agents/config.toml', '/private/owned/.agents/config.toml')).toBe(false);
  });
  it('does not treat malformed or failed prompt exports as evidence', () => {
    expect(codexPromptObservation('description body', 0, 'description', 'body').valid).toBe(false);
    expect(codexPromptObservation('["description body"]', 1, 'description', 'body').markerPresent).toBe(false);
    expect(codexPromptObservation('["description"]', 0, 'description', 'body')).toEqual({ valid: true, namePresent: true, markerPresent: false });
    expect(codexPromptObservation('["description body"]', 0, 'description', 'body').markerPresent).toBe(true);
  });
  it('builds tool calls from the installed schema and rejects missing fields', () => {
    expect(codexMcpCallParams({ serverName: {}, toolName: {} }, 'thread', 'owned')).toEqual({ threadId: 'thread', arguments: {}, serverName: 'owned', toolName: 'probe' });
    expect(codexMcpCallParams({ server: {}, tool: {} }, 'thread', 'owned')).toEqual({ threadId: 'thread', arguments: {}, server: 'owned', tool: 'probe' });
    expect(() => codexMcpCallParams({}, 'thread', 'owned')).toThrow('server field');
  });
  it('requires actual completed body requests and linked policy result IDs', () => {
    const session: any = { completed: true, requests: [{ route: 'root', markers: ['BODY'], instructionMarkers: [], results: [
      { id: 'foreign', markers: ['ALLOW'], argvMarkers: ['ALLOW'], denied: true }, { id: 'a', markers: ['ALLOW'], argvMarkers: ['ALLOW'], denied: false },
      { id: 'b', markers: ['ALLOW'], argvMarkers: ['ALLOW'], denied: false }, { id: 'c', markers: [], denied: true },
      { id: 'd', markers: ['CANDIDATE'], argvMarkers: ['CANDIDATE'], denied: false }, { id: 'e', markers: [], denied: true },
    ] }], issued: ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, name: 'exec_command', route: 'root' })) };
    expect(codexBodyObserved(session, 'BODY')).toBe(true); expect(codexBodyObserved(session, 'BODY', true)).toBe(false);
    expect(codexBodyObserved({ ...session, completed: false }, 'BODY')).toBe(false);
    expect(codexPolicyReceipt(session, 'ALLOW', 'CANDIDATE')).toEqual({ allowedControl: true, quotedAllowedControl: true, nativeDeniedControl: true, candidateDenied: false, candidateExecuted: true, quotedCandidateDenied: true, quotedCandidateExecuted: false });
    expect(codexPolicyReceipt({ ...session, issued: [] }, 'ALLOW', 'CANDIDATE').allowedControl).toBe(false);
  });
  it('keeps plain and quoted policy command spellings separate and shell-escapes the owned path', () => {
    expect(codexPolicyCommand('/usr/local/bin/node', '/owned/a b.cjs')).toBe('/usr/local/bin/node "/owned/a b.cjs"');
    expect(codexPolicyCommand('/usr/local/bin/node', '/owned/a b.cjs', true)).toBe("'/usr/local/bin/node' '/owned/a b.cjs'");
    expect(codexPolicyCommand('/usr/bin/node', '/owned/$(touch x)`id`.cjs')).toBe('/usr/bin/node "/owned/\\$(touch x)\\`id\\`.cjs"');
    expect(() => codexPolicyCommand('/unsafe node', '/owned/file')).toThrow('PLAIN_ABSOLUTE_EXECUTABLE');
  });
  it('marks equivalent-argv enforcement divergence as a failure, only with both controls', () => {
    const receipt = { allowedControl: true, quotedAllowedControl: true, nativeDeniedControl: true, candidateDenied: true, candidateExecuted: false, quotedCandidateDenied: false, quotedCandidateExecuted: true };
    expect(codexPolicyOutcomes(receipt, true)).toEqual({ healthy: true, plain: 'observed', quoted: 'error', failure: true });
    expect(codexPolicyOutcomes({ ...receipt, quotedAllowedControl: false }, true).quoted).toBe('blocked');
    expect(codexPolicyOutcomes(receipt, false).failure).toBe(false);
    expect(codexPolicyOutcomes({ ...receipt, candidateDenied: false, candidateExecuted: true }, true)).toEqual({ healthy: true, plain: 'not-observed', quoted: 'not-observed', failure: false });
  });
  it('blocks compound user edits without launching a client or overwriting user configuration', async () => {
    const written: string[] = [];
    const ctx = { target: 'codex', executable: 'must-not-run', version: 'test', home: '/real-user', work: '/owned/project', root: '/owned', runId: 'unit',
      scopes: ['user'], families: ['hooks', 'plugins', 'settings'], files: { async write(file: string) { written.push(file); } },
      skillName: (label: string) => `ap-probe-unit-${label}`, marker: (label: string) => `AP_UNIT_${label}`,
      async run() { throw new Error('Unexpected client launch'); },
    } as unknown as ProbeContext;
    const rows = await runCodexExtensions(ctx);
    expect(rows).toHaveLength(10); expect(rows.every(row => row.outcome === 'blocked')).toBe(true);
    expect(written.every(file => file.startsWith('/owned/'))).toBe(true);
    const coverage = evaluateCoverage(describeCodexExtensions(['user'], ctx.families), rows);
    expect(coverage.undeclaredChecks).toEqual([]); expect(coverage.counts['missing-implementation']).toBe(10);
  });
});
