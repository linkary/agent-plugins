import { afterEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  captureProcess, inspectProcess, ProcessJournal, recoverProbeProcesses, sameProcessIdentity, terminateRecordedProcess,
  type ProcessBackend, type ProcessIdentity,
} from '../scripts/client-probes/process-journal.js';
import { runProcess, setProcessJournal, stopProbeProcesses } from '../scripts/client-probes/process.js';

const roots: string[] = [];
const recoveryFiles: string[] = [];
afterEach(async () => {
  stopProbeProcesses(); setProcessJournal();
  for (const file of recoveryFiles.splice(0)) { try { recoverProbeProcesses(file); } catch {} }
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});

async function root() {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ap-process-recovery-')));
  roots.push(dir); return dir;
}

function fake() {
  const identity: ProcessIdentity = { pid: 12345, ppid: 9876, pgid: 12345, sid: 12345,
    uid: 501, start: '1000.123456', bootId: 'boot-a', running: true };
  let current: ProcessIdentity | null | 'unknown' = { ...identity };
  let members: number[] | 'unknown' = [identity.pid];
  const signals: { pgid: number; signal: NodeJS.Signals }[] = [];
  const backend: ProcessBackend = { ownerPid: 9876, ownerUid: 501,
    inspect: () => current, members: () => members,
    signal(pgid, signal) { signals.push({ pgid, signal }); },
  };
  return { identity, backend, signals, setCurrent(value: typeof current) { current = value; }, setMembers(value: typeof members) { members = value; } };
}

describe('durable probe process ownership', () => {
  it('captures only an owned detached process and compares kernel birth identity', () => {
    const f = fake();
    expect(captureProcess(f.identity.pid, f.backend).identity).toEqual(f.identity);
    expect(sameProcessIdentity(f.identity, { ...f.identity, ppid: 1 })).toBe(true);
    expect(sameProcessIdentity(f.identity, { ...f.identity, start: '1000.123457' })).toBe(false);
    f.setCurrent({ ...f.identity, ppid: 99 });
    expect(captureProcess(f.identity.pid, f.backend).identity).toBeNull();
    expect(() => captureProcess(f.backend.ownerPid, f.backend)).toThrow();
  });

  it('persists a private atomic journal without argv or environment', async () => {
    const f = fake(); const dir = await root(); const file = path.join(dir, 'processes.json');
    const journal = new ProcessJournal(file, 'run-test', f.backend);
    journal.add(captureProcess(f.identity.pid, f.backend));
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    const contents = await fs.readFile(file, 'utf8');
    expect(contents).not.toContain('argv'); expect(contents).not.toContain('env');
    expect(await fs.readdir(dir)).toEqual(['processes.json']);
    expect(ProcessJournal.load(file, f.backend).records[0].identity?.start).toBe(f.identity.start);
  });

  it('never kills a reused PID, even when PGID, UID and command would be the same', async () => {
    const f = fake(); const file = path.join(await root(), 'processes.json');
    const journal = new ProcessJournal(file, 'run-test', f.backend);
    journal.add(captureProcess(f.identity.pid, f.backend));
    f.setCurrent({ ...f.identity, start: '1000.123457' });
    const result = ProcessJournal.load(file, f.backend).recover();
    expect(result.killed).toEqual([]); expect(result.conflicts).toHaveLength(1); expect(f.signals).toEqual([]);
  });

  it('refuses a different boot, session, or unreadable identity', () => {
    for (const actual of [{ bootId: 'boot-b' }, { sid: 5555 }, { pgid: 9999 }]) {
      const f = fake(); const record = captureProcess(f.identity.pid, f.backend);
      f.setCurrent({ ...f.identity, ...actual });
      expect(terminateRecordedProcess(record, 'SIGKILL', f.backend).conflicts).toHaveLength(1);
      expect(f.signals).toEqual([]);
    }
    const f = fake(); const record = captureProcess(f.identity.pid, f.backend); f.setCurrent('unknown');
    expect(terminateRecordedProcess(record, 'SIGKILL', f.backend).conflicts).toHaveLength(1);
    expect(f.signals).toEqual([]);
  });

  it('retains a leaderless surviving group as a conflict instead of guessing ownership', () => {
    const f = fake(); const record = captureProcess(f.identity.pid, f.backend);
    f.setCurrent(null); f.setMembers([12346]);
    const result = terminateRecordedProcess(record, 'SIGKILL', f.backend);
    expect(result.conflicts[0].reason).toContain('Group leader exited'); expect(f.signals).toEqual([]);
    f.setMembers([]);
    expect(terminateRecordedProcess(record, 'SIGKILL', f.backend).gone).toEqual([f.identity.pid]);
  });

  it('recovers a reparented process but rechecks its identity immediately before signaling', () => {
    const f = fake(); const record = captureProcess(f.identity.pid, f.backend);
    f.setCurrent({ ...f.identity, ppid: 1 });
    expect(terminateRecordedProcess(record, 'SIGKILL', f.backend).killed).toEqual([f.identity.pid]);
    expect(f.signals).toHaveLength(1);
    const g = fake(); const other = captureProcess(g.identity.pid, g.backend); let reads = 0;
    g.backend.inspect = () => ++reads === 1 ? g.identity : { ...g.identity, start: 'reused' };
    expect(terminateRecordedProcess(other, 'SIGKILL', g.backend).conflicts).toHaveLength(1);
    expect(g.signals).toEqual([]);
  });

  it('accepts EPERM only after confirming that the process group is empty', () => {
    const f = fake(); const record = captureProcess(f.identity.pid, f.backend);
    f.backend.signal = () => { throw Object.assign(new Error('denied'), { code: 'EPERM' }); };
    expect(terminateRecordedProcess(record, 'SIGKILL', f.backend).conflicts).toHaveLength(1);
    f.setMembers([]);
    expect(terminateRecordedProcess(record, 'SIGKILL', f.backend).gone).toEqual([f.identity.pid]);
  });

  it('rejects symlink and nonprivate recovery journals', async () => {
    const dir = await root(); const file = path.join(dir, 'processes.json');
    new ProcessJournal(file, 'run-test').save();
    const link = path.join(dir, 'link.json'); await fs.symlink(file, link);
    expect(() => ProcessJournal.load(link)).toThrow();
    await fs.chmod(file, 0o644);
    expect(() => ProcessJournal.load(file)).toThrow();
  });

  it('journals runProcess and leaves no running owned group after normal completion', async () => {
    const file = path.join(await root(), 'processes.json');
    setProcessJournal(file, 'normal-run');
    const result = await runProcess(process.execPath, ['-e', 'setTimeout(()=>process.exit(0),100)']);
    expect(result.code).toBe(0);
    setProcessJournal();
    const recovered = recoverProbeProcesses(file);
    expect(recovered.conflicts).toEqual([]);
    const records = ProcessJournal.load(file).records;
    expect(records).toHaveLength(1);
    expect(records[0].state).toBe('gone');
  });

  it('recovers an orphan from a different runner that was killed with SIGKILL', async () => {
    const dir = await root(); const file = path.join(dir, 'processes.json'); recoveryFiles.push(file);
    const pidFile = path.join(dir, 'child.json'); const runner = path.join(dir, 'runner.ts');
    const module = path.resolve('scripts/client-probes/process.ts');
    await fs.writeFile(runner, [
      `import { spawn } from 'node:child_process';`,
      `import { writeFileSync } from 'node:fs';`,
      `import { setProcessJournal, trackProbeProcess } from ${JSON.stringify(module)};`,
      `setProcessJournal(${JSON.stringify(file)}, 'crashed-run');`,
      `const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { detached: true, stdio: 'ignore' });`,
      `trackProbeProcess(child.pid!);`,
      `writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({pid:child.pid}));`,
      `process.kill(process.pid, 'SIGKILL');`,
    ].join('\n'));
    const child = spawn(process.execPath, [runner], { stdio: ['ignore', 'ignore', 'pipe'] });
    let diagnostic = ''; child.stderr.on('data', value => { diagnostic += value.toString(); });
    const signal = await new Promise<NodeJS.Signals | null>((resolve, reject) => {
      child.once('error', reject); child.once('close', (_code, value) => resolve(value));
    });
    expect(diagnostic).toBe(''); expect(signal).toBe('SIGKILL');
    const { pid } = JSON.parse(await fs.readFile(pidFile, 'utf8'));
    const record = ProcessJournal.load(file).records[0];
    expect(record.pid).toBe(pid); expect(record.identity).not.toBeNull();
    const result = recoverProbeProcesses(file);
    expect(result.conflicts).toEqual([]); expect(result.killed).toEqual([pid]);
    let alive = true;
    for (let attempt = 0; attempt < 20 && alive; attempt++) {
      const current = inspectProcess(pid);
      alive = current === 'unknown' || Boolean(current?.running);
      if (alive) await new Promise(resolve => setTimeout(resolve, 25));
    }
    expect(alive).toBe(false);
  }, 10_000);
});
