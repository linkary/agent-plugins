import { test, expect } from 'bun:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { describeIntegrations, observeClaudeArtifact, observeSharedProductArtifact } from '../scripts/client-probes/integration.js';
import { evaluateCoverage, validateCaseDefinitions } from '../scripts/client-probes/contracts.js';
import { FixtureTransaction } from '../scripts/client-probes/files.js';
import type { ProbeContext } from '../scripts/client-probes/types.js';
import type { ProductArtifact } from '../scripts/client-probes/product.js';

test('shared AP output keeps all consumers in the denominator when one observer fails', async () => {
  const artifact: ProductArtifact = { target: 'agents', family: 'skills', project: '/owned/project', central: '/owned/central',
    name: 'ap-probe-unit-shared', entry: '/owned/project/.agents/skills/ap-probe-unit-shared/SKILL.md', marker: 'DESCRIPTION', bodyMarker: 'BODY', files: {} };
  const before = JSON.stringify(artifact); const visited: string[] = [];
  const rows = await observeSharedProductArtifact(artifact, undefined, async candidate => {
    visited.push(candidate.target); expect(candidate.entry).toBe(artifact.entry); expect(candidate.bodyMarker).toBe('BODY');
    if (candidate.target === 'claude-code') throw new Error('private diagnostic must be omitted');
    return (['discovery', 'activation'] as const).map(stage => ({ id: 'consumer-result', family: 'skills', scope: 'project', source: 'combined',
      layer: 'integration', origin: 'ap-output', target: candidate.target, stage, scenario: 'consumer', outcome: 'observed', evidence: [{ kind: 'context', detail: 'Independent client receipt' }] }));
  });
  expect(visited).toEqual(['codex', 'claude-code', 'qodercli', 'antigravity']); expect(JSON.stringify(artifact)).toBe(before);
  const coverage = evaluateCoverage(describeIntegrations(['skills']).filter(c => c.target === 'agents'), rows);
  expect(coverage.executed).toBe(8); expect(coverage.counts.observed).toBe(6); expect(coverage.counts.blocked).toBe(2);
  expect(coverage.undeclaredChecks).toEqual([]); expect(JSON.stringify(rows)).not.toContain('private diagnostic');
});

test('AP consumption denominator retains distinct producers and never treats GUI as CLI', () => {
  const cases = describeIntegrations(['skills', 'commands', 'agents', 'rules', 'mcp']);
  validateCaseDefinitions(cases); expect(cases).toHaveLength(70);
  const shared = cases.filter(c => c.target === 'agents');
  expect(shared).toHaveLength(8);
  expect(new Set(shared.map(c => c.consumer))).toEqual(new Set(['codex', 'claude-code', 'qodercli', 'antigravity']));
  expect(shared.every(c => c.source === 'shared' && c.implementation === 'implemented')).toBe(true);
  expect(cases.filter(c => c.target === 'qoder').every(c => c.surface === 'gui' && c.implementation === 'missing')).toBe(true);
  expect(cases.some(c => c.target === 'antigravity' && c.family === 'commands')).toBe(false);
  expect(cases.every(c => c.origin === 'ap-output')).toBe(true);
});

for (const expandBody of [true, false]) test(`AP command context requires actual body expansion (${expandBody})`, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-integrationunit-'));
  const work = path.join(root, 'work'); const home = path.join(root, 'home');
  await fs.mkdir(work); await fs.mkdir(home);
  const tx = new FixtureTransaction(path.join(root, 'transaction'), 'integrationunit'); await tx.initialize();
  const name = 'ap-probe-integrationunit-product-commands'; const description = 'DESCRIPTION_ONLY'; const bodyMarker = 'AP_ACTUAL_BODY';
  const file = path.join(work, '.claude/commands', `${name}.md`);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const original = `---\nname: ${name}\ndescription: ${description}\n---\n${bodyMarker}\n`;
  await fs.writeFile(file, original);
  const ctx: ProbeContext = { root, work, home, runId: 'integrationunit', target: 'claude', version: 'fake', executable: '/fake/claude', files: tx,
    scopes: ['project'], families: ['commands'], node: process.execPath, hookRecorder: path.resolve('scripts/client-probes/fixtures/hook-recorder.mjs'),
    marker: label => `CONTROL_${label}`, skillName: label => `ap-probe-integrationunit-${label}`, note() {}, mcp() { throw new Error('Unexpected MCP'); },
    async run(_command, args, options) {
      const entries = await fs.readdir(path.dirname(file));
      const names = entries.map(entry => entry.slice(0, -3));
      const requested = args[1].startsWith('/') ? args[1].slice(1) : '';
      let prompt = args[1];
      if (requested && (expandBody || requested !== name)) prompt = await fs.readFile(path.join(path.dirname(file), `${requested}.md`), 'utf8');
      const body = { stream: false, system: `Catalog: ${names.join(',')} ${description}`, tools: [{ name: 'Skill' }], messages: [{ role: 'user', content: prompt }] };
      const response = await fetch(`${options!.env!.ANTHROPIC_BASE_URL}/v1/messages`, { method: 'POST', body: JSON.stringify(body) });
      expect(response.status).toBe(200);
      return { code: 0, stdout: JSON.stringify({ type: 'system', subtype: 'init', slash_commands: names }), stderr: '', timedOut: false, truncated: false };
    },
  };
  try {
    const rows = await observeClaudeArtifact(ctx, { target: 'claude-code', family: 'commands', name, marker: description, bodyMarker, project: work, central: root, entry: file, files: {} });
    expect(rows[0].outcome).toBe('observed');
    expect(rows[1].outcome).toBe(expandBody ? 'observed' : 'not-observed');
    expect(rows[1].evidence[0].data?.bodyMarkerInActualRequest).toBe(expandBody);
    expect(await fs.readFile(file, 'utf8')).toBe(original);
  } finally {
    expect((await tx.cleanup()).conflicts).toEqual([]);
    await fs.rm(root, { recursive: true, force: true });
  }
});
