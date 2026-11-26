import { afterEach, beforeEach, describe, expect, test, spyOn } from 'bun:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { ChildProcess } from 'node:child_process';
import { nativeProcessBackend, ProcessJournal, recoverProbeProcesses } from '../scripts/client-probes/process-journal.ts';
import { runProcess, setProcessJournal, signalLiveChild, stopProbeProcesses } from '../scripts/client-probes/process.ts';
import { RpcProcess } from '../scripts/client-probes/rpc.ts';

let root: string;
beforeEach(async () => { root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ap-probe-bounded-'))); });
afterEach(async () => { stopProbeProcesses(); setProcessJournal(); await fs.rm(root, { recursive: true, force: true }); });

describe('bounded live-process shutdown without unsafe PID fallback', () => {
  test('an unknown birth identity cannot prevent timeout of a direct live child', async () => {
    const journal = path.join(root, 'processes.json');
    setProcessJournal(journal, 'unknown-identity');
    const inspect = spyOn(nativeProcessBackend, 'inspect').mockReturnValue('unknown');
    const groupSignal = spyOn(nativeProcessBackend, 'signal');
    try {
      const started = Date.now();
      const result = await runProcess(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { timeoutMs: 30 });
      expect(result.timedOut).toBe(true);
      expect(result.code).toBeNull();
      expect(Date.now() - started).toBeLessThan(3000);
      expect(groupSignal).not.toHaveBeenCalled();
      expect(ProcessJournal.load(journal).records[0].state).toBe('gone');
    } finally { inspect.mockRestore(); groupSignal.mockRestore(); }
  });

  test('unavailable termination still returns at the cap and retains the unresolved journal', async () => {
    const journal = path.join(root, 'processes.json');
    setProcessJournal(journal, 'unavailable-termination');
    const handles = new Set<ChildProcess>();
    const inspect = spyOn(nativeProcessBackend, 'inspect').mockReturnValue('unknown');
    const kill = spyOn(ChildProcess.prototype, 'kill').mockImplementation(function (this: ChildProcess) { handles.add(this); return false; });
    try {
      const started = Date.now();
      const result = await runProcess(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { timeoutMs: 20 });
      expect(result.timedOut).toBe(true);
      expect(result.code).toBeNull();
      expect(Date.now() - started).toBeLessThan(3500);
      expect(ProcessJournal.load(journal).records[0].state).toBe('conflict');
      expect(handles.size).toBe(1);
    } finally {
      inspect.mockRestore(); kill.mockRestore();
      for (const child of handles) {
        const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
        signalLiveChild(child, 'SIGKILL');
        await closed;
      }
      expect(recoverProbeProcesses(journal).conflicts).toEqual([]);
    }
  });

  test('global SIGINT-style shutdown settles RPC pending work and close', async () => {
    const journal = path.join(root, 'processes.json');
    setProcessJournal(journal, 'rpc-stop');
    const inspect = spyOn(nativeProcessBackend, 'inspect').mockReturnValue('unknown');
    const server = new RpcProcess(process.execPath, ['-e', 'process.stdin.resume();setInterval(()=>{},1000)'], root);
    const pending = server.request('no-response', {}, 20_000).catch(error => error);
    try {
      const started = Date.now();
      stopProbeProcesses();
      await server.close();
      expect(await pending).toBeInstanceOf(Error);
      expect(Date.now() - started).toBeLessThan(3000);
      expect(ProcessJournal.load(journal).records[0].state).toBe('gone');
    } finally { inspect.mockRestore(); await server.close(); }
  });

  test('global shutdown bounds runProcess without falsely calling it a command timeout', async () => {
    const journal = path.join(root, 'processes.json');
    setProcessJournal(journal, 'external-stop');
    const handles = new Set<ChildProcess>();
    const inspect = spyOn(nativeProcessBackend, 'inspect').mockReturnValue('unknown');
    const kill = spyOn(ChildProcess.prototype, 'kill').mockImplementation(function (this: ChildProcess) { handles.add(this); return false; });
    try {
      const pending = runProcess(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { timeoutMs: 20_000 });
      const started = Date.now();
      expect(stopProbeProcesses().conflicts.length).toBeGreaterThan(0);
      const result = await pending;
      expect(Date.now() - started).toBeLessThan(3500);
      expect(result.timedOut).toBe(false);
      expect(result.code).toBeNull();
      expect(ProcessJournal.load(journal).records[0].state).toBe('conflict');
    } finally {
      inspect.mockRestore(); kill.mockRestore();
      for (const child of handles) {
        const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
        signalLiveChild(child, 'SIGKILL'); await closed;
      }
      expect(recoverProbeProcesses(journal).conflicts).toEqual([]);
    }
  });

  test('RPC close is bounded even when its live child refuses all signals', async () => {
    const journal = path.join(root, 'processes.json');
    setProcessJournal(journal, 'rpc-unkillable');
    const handles = new Set<ChildProcess>();
    const inspect = spyOn(nativeProcessBackend, 'inspect').mockReturnValue('unknown');
    const kill = spyOn(ChildProcess.prototype, 'kill').mockImplementation(function (this: ChildProcess) { handles.add(this); return false; });
    const server = new RpcProcess(process.execPath, ['-e', 'process.stdin.resume();setInterval(()=>{},1000)'], root);
    try {
      const started = Date.now();
      stopProbeProcesses();
      await server.close();
      expect(Date.now() - started).toBeLessThan(3500);
      expect(ProcessJournal.load(journal).records[0].state).toBe('conflict');
    } finally {
      inspect.mockRestore(); kill.mockRestore();
      for (const child of handles) {
        const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
        signalLiveChild(child, 'SIGKILL'); await closed;
      }
      expect(recoverProbeProcesses(journal).conflicts).toEqual([]);
    }
  });

  test('a reaped child handle is never signalled again', () => {
    const child = new ChildProcess();
    child.exitCode = 0;
    const kill = spyOn(child, 'kill');
    try { expect(signalLiveChild(child, 'SIGKILL')).toBe(false); expect(kill).not.toHaveBeenCalled(); }
    finally { kill.mockRestore(); }
  });
});
