import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RpcProcess } from '../scripts/client-probes/rpc.js';
import { inspectRecoveryLock } from '../scripts/client-probes/recovery.js';
import { reportStatus, type ProbeReport } from '../scripts/client-probes/report.js';

let root: string;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-probe-protocol-test-')); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

describe('bounded private RPC diagnostics', () => {
  it('retains method/code without copying private server error text', async () => {
    const server = new RpcProcess(process.execPath, ['-e', 'process.stdin.on("data",d=>{const v=JSON.parse(d);console.log(JSON.stringify({id:v.id,error:{code:-32001,message:"private_config_secret"}}))})'], root);
    try { await expect(server.request('config/read', {})).rejects.toThrow('RPC config/read failed (code -32001)'); }
    finally { await server.close(); }
  });
  it('rejects an unbounded line before buffering the whole stream', async () => {
    const server = new RpcProcess(process.execPath, ['-e', 'process.stdin.on("data",()=>process.stdout.write("x".repeat(10000)));setInterval(()=>{},1000)'], root, {}, { lineBytes: 128, totalBytes: 1024 * 1024 });
    try { await expect(server.request('probe', {}, 2000)).rejects.toThrow('line limit'); }
    finally { await server.close(); }
  });
  it('bounds cumulative notification output', async () => {
    const server = new RpcProcess(process.execPath, ['-e', 'process.stdin.on("data",()=>{for(let i=0;i<1000;i++)console.log(JSON.stringify({method:"tick"}));});setInterval(()=>{},1000)'], root, {}, { lineBytes: 128, totalBytes: 512 });
    try { await expect(server.request('probe', {}, 2000)).rejects.toThrow('total limit'); }
    finally { await server.close(); }
  });
});

describe('recovery and report semantics', () => {
  it('rejects a live lock without touching its files', async () => {
    const lock = path.join(root, 'lock'); const bytes = JSON.stringify({ pid: process.pid, root });
    await fs.writeFile(lock, bytes);
    await expect(inspectRecoveryLock(lock)).rejects.toHaveProperty('code', 'ACTIVE_PROBE_RUN');
    expect(await fs.readFile(lock, 'utf8')).toBe(bytes);
    expect(await inspectRecoveryLock(path.join(root, 'absent'))).toBeUndefined();
  });
  it('reports missing or blocked requested clients as unresolved, not success', () => {
    const definition = { id: 'codex.test', target: 'codex', surface: 'cli', layer: 'native', family: 'memory', scope: 'project', source: 'native', scenario: 'test', stage: 'context', origin: 'handwritten-native', implementation: 'implemented', observer: 'actual request', expectedEvidence: ['marker'] };
    const report = { clients: [], cases: [definition], requestedTargets: ['codex'], notRun: [] } as unknown as ProbeReport;
    expect(reportStatus(report)).toBe('unresolved');
    const client = { target: 'codex', checks: [{ ...definition, caseId: definition.id, outcome: 'blocked', evidence: [{ kind: 'context', detail: 'actual request' }] }], cleanup: { conflicts: [] }, versionChanged: false };
    report.clients = [client] as ProbeReport['clients'];
    expect(reportStatus(report)).toBe('unresolved');
    client.checks[0].outcome = 'not-observed';
    expect(reportStatus(report)).toBe('completed');
    client.checks[0].outcome = 'error';
    expect(reportStatus(report)).toBe('failed');
  });
});
