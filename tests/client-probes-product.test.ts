import { describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PRODUCT_REQUIREMENTS, PRODUCT_OPERATIONS, PRODUCT_TARGETS, runProductProbes, describeProductProbes } from '../scripts/client-probes/product.js';
import { evaluateCoverage, validateCaseDefinitions } from '../scripts/client-probes/contracts.js';
import { runProcess } from '../scripts/client-probes/process.js';
import { SUBCOMMANDS, AGENT_SUBCOMMANDS, COMMAND_SUBCOMMANDS, RULE_SUBCOMMANDS, MCP_SUBCOMMANDS } from '../src/util/cli-defs.js';

describe('product CLI coverage', () => {
  it('declares all 47 dispatched operation requirements and all eight adapters', () => {
    const actual = { skills: SUBCOMMANDS, agents: AGENT_SUBCOMMANDS, commands: COMMAND_SUBCOMMANDS, rules: RULE_SUBCOMMANDS, mcp: MCP_SUBCOMMANDS };
    expect(PRODUCT_REQUIREMENTS).toHaveLength(47);
    for (const family of Object.keys(actual) as (keyof typeof actual)[]) expect([...PRODUCT_OPERATIONS[family]].sort()).toEqual(Object.keys(actual[family]).sort());
    expect(Object.keys(PRODUCT_TARGETS)).toHaveLength(8);
    const definitions = describeProductProbes(); validateCaseDefinitions(definitions);
    expect(definitions.filter(d => d.target === 'ap')).toHaveLength(47);
    expect(describeProductProbes(['hooks', 'plugins'])).toEqual([]);
  });

  it('runs the built Node CLI against isolated central/project stores, then cleans every fixture', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-product-suite-'));
    const beforeHome = process.env.HOME; const beforeCodex = process.env.CODEX_HOME; const beforeApg = process.env.APG_HOME;
    let observedArtifacts = 0;
    try {
      const checks = await runProductProbes({ root, work: root, runId: 'product-test', run(executable, args, options) {
        expect(options?.env?.HOME).toBeUndefined(); expect(options?.env?.CODEX_HOME).toBeUndefined();
        if (options?.env?.APG_HOME) expect(options.env.APG_HOME.startsWith(root + path.sep)).toBe(true);
        return runProcess(executable, args, options);
      }, async observeArtifact(artifact) {
        expect(artifact.entry.startsWith(root + path.sep)).toBe(true);
        expect((await fs.readFile(artifact.entry, 'utf8'))).toContain(artifact.marker);
        expect(artifact.name).toStartWith('ap-probe-product-test-product-');
        if (artifact.family !== 'mcp') {
          expect(artifact.bodyMarker).not.toBe(artifact.marker);
          expect((await fs.readFile(artifact.entry, 'utf8'))).toContain(artifact.bodyMarker);
        }
        observedArtifacts++; return [];
      } });
      const failures = checks.filter(c => c.failure || c.outcome === 'blocked').map(c => ({ id: c.id, reason: c.reason }));
      expect(failures).toEqual([]);
      for (const requirement of PRODUCT_REQUIREMENTS) expect(checks.some(c => c.id.startsWith(requirement.id + ':') && c.outcome === 'observed' && c.evidence.some(e => e.kind === 'diagnostic'))).toBe(true);
      expect(observedArtifacts).toBe(32);
      const coverage = evaluateCoverage(describeProductProbes(), checks);
      expect(coverage.undeclaredChecks).toEqual([]); expect(coverage.complete).toBe(true);
      expect(coverage.counts['not-observed']).toBe(0);
      expect(checks.every(check => check.caseId && check.layer === 'product' && check.origin === 'ap-output' && check.target)).toBe(true);
      expect(await fs.readdir(root)).toEqual([]);
      expect(process.env.HOME).toBe(beforeHome); expect(process.env.CODEX_HOME).toBe(beforeCodex); expect(process.env.APG_HOME).toBe(beforeApg);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }, 240_000);

  it('preserves exact MCP inputs and keeps downstream observer failures out of product coverage', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-product-mcp-artifact-')); let observed = 0;
    try {
      const checks = await runProductProbes({ root, work: root, runId: 'mcp-artifact', families: ['mcp'], run: runProcess,
        mcp(target, suggestedName) {
          const name = `${suggestedName}-${target}`; const eventsPath = path.join(root, `${target}-events.jsonl`);
          return { name, nonce: 'MCP_ARTIFACT_NONCE', eventsPath, config: { command: 'node', args: [path.resolve('scripts/client-probes/fixtures/mcp-server.mjs'), eventsPath, name, 'MCP_ARTIFACT_NONCE', 'argument with spaces'] } };
        },
        async observeArtifact(artifact) {
          expect(artifact.mcp?.name).toBe(artifact.name); expect(artifact.mcp?.nonce).toBe(artifact.bodyMarker);
          expect(await fs.readFile(artifact.entry, 'utf8')).toContain('argument with spaces'); observed++;
          throw new Error('SECRET_probe_credential_in_downstream_error');
        },
      });
      const product = checks.filter(check => check.layer === 'product'); const downstream = checks.filter(check => check.layer === 'integration');
      expect(product.filter(check => check.failure || check.outcome === 'blocked').map(check => ({ id: check.id, reason: check.reason }))).toEqual([]);
      expect(observed).toBe(7); expect(evaluateCoverage(describeProductProbes(['mcp']), product).complete).toBe(true);
      expect(downstream).toHaveLength(14); expect(downstream.every(check => check.outcome === 'blocked')).toBe(true);
      expect(JSON.stringify(checks)).not.toContain('SECRET_probe_credential');
      expect(await fs.readdir(root)).toEqual([]);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }, 90_000);

  it('reports unexecuted requirements as blocked and removes its temporary build on failure', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-product-build-failure-'));
    try {
      const checks = await runProductProbes({ root, work: root, runId: 'failed-build', async run() { return { code: 1, stdout: '', stderr: 'synthetic unavailable builder', timedOut: false, truncated: false }; } });
      expect(checks.filter(c => c.outcome === 'blocked')).toHaveLength(describeProductProbes().length - 1);
      expect(checks.some(c => c.outcome === 'observed')).toBe(false);
      const coverage = evaluateCoverage(describeProductProbes(), checks);
      expect(coverage.undeclaredChecks).toEqual([]); expect(coverage.complete).toBe(false);
      expect(coverage.counts['not-run']).toBe(0);
      expect(await fs.readdir(root)).toEqual([]);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });
});
