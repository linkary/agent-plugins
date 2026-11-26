import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import type { ProcessOptions, ProcessResult } from './types.js';
import { captureProcess, nativeProcessBackend, ProcessJournal, terminateRecordedProcess,
  type ProcessRecord, type ProcessRecoveryResult } from './process-journal.js';
export { recoverProbeProcesses } from './process-journal.js';

const active = new Map<number, { record: ProcessRecord; journal?: ProcessJournal; child?: ChildProcess; shutdown?: () => void }>();
let journal: ProcessJournal | undefined;

/** Enable before launching a run; disable only after stopping its owned processes. */
export function setProcessJournal(file?: string, runId?: string) {
  if (active.size) throw new Error('Cannot switch process journals while owned processes remain active');
  if (!file) { journal = undefined; return; }
  if (!runId) throw new Error('A process-journal run ID is required');
  const next = fs.existsSync(file) ? ProcessJournal.load(file) : new ProcessJournal(file, runId);
  if (next.runId !== runId) throw new Error('Existing process journal belongs to another run');
  if (next.records.some(record => record.state !== 'gone')) throw new Error('Recover unresolved process records before resuming this journal');
  next.save(); journal = next;
}

export function trackProbeProcess(pid: number, child?: ChildProcess, shutdown?: () => void) {
  if (active.has(pid)) throw new Error('Process is already tracked');
  if (child && child.pid !== pid) throw new Error('Live child handle does not match the tracked process');
  const record = captureProcess(pid);
  if (!record.identity && nativeProcessBackend.members(pid).length === 0) record.state = 'gone';
  active.set(pid, { record, journal, child, shutdown });
  journal?.add(record);
}
export function untrackProbeProcess(pid: number) {
  const owned = active.get(pid);
  try { if (owned) owned.journal?.release(owned.record); }
  finally {
    // An unresolved record stays in the durable journal even after the live handle closes.
    active.delete(pid);
  }
}
/** Only the original live ChildProcess handle may use this fallback. Never use
 * a recorded PID here, and never infer ownership of the entire process group.
 * Once Node has reaped the child, kill() has no live native handle to signal.
 */
export function signalLiveChild(child: ChildProcess, signal: NodeJS.Signals): boolean {
  if (child.exitCode !== null || child.signalCode !== null) return false;
  try { return child.kill(signal); } catch { return false; }
}
export function detachChildStreams(child: ChildProcess) {
  child.stdin?.destroy(); child.stdout?.destroy(); child.stderr?.destroy(); child.unref();
}
export function terminateGroup(pid: number, signal: NodeJS.Signals = 'SIGTERM') {
  const owned = active.get(pid);
  if (!owned) return { killed: [], gone: [], conflicts: [{ pid, reason: 'Process group is not owned by this runner; no signal was sent.' }] };
  let result: ProcessRecoveryResult;
  try { result = owned.journal ? owned.journal.terminate(owned.record, signal) : terminateRecordedProcess(owned.record, signal); }
  catch {
    owned.record.state = 'conflict'; owned.record.reason = 'Owned process termination or journal persistence failed.';
    result = { killed: [], gone: [], conflicts: [{ pid, reason: owned.record.reason }] };
  }
  if (result.conflicts.length && owned.child) signalLiveChild(owned.child, signal);
  // A direct-child fallback is not evidence that an unverified group was killed.
  return result;
}
export function stopProbeProcesses(): ProcessRecoveryResult {
  const result: ProcessRecoveryResult = { killed: [], gone: [], conflicts: [] };
  for (const pid of [...active.keys()]) {
    const current = terminateGroup(pid, 'SIGKILL');
    result.killed.push(...current.killed); result.gone.push(...current.gone); result.conflicts.push(...current.conflicts);
    const owned = active.get(pid);
    try {
      if (owned?.shutdown) owned.shutdown();
      else untrackProbeProcess(pid);
    } catch { result.conflicts.push({ pid, reason: 'Owned process shutdown or journal release failed.' }); }
  }
  return result;
}

/** No shell interpolation; stdout/stderr are bounded and returned only to the driver. */
export async function runProcess(executable: string, args: string[], options: ProcessOptions = {}): Promise<ProcessResult> {
  const env = { ...process.env, ...options.env };
  for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
  const child = spawn(executable, args, { cwd: options.cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
  const completion = new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  void completion.catch(() => {});
  let finishBounded!: (code: null) => void;
  const boundedCompletion = new Promise<null>(resolve => { finishBounded = resolve; });
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  const boundShutdown = () => {
    if (!closeTimer) closeTimer = setTimeout(() => { detachChildStreams(child); finishBounded(null); }, 1000);
  };
  if (child.pid) {
    try { trackProbeProcess(child.pid, child, boundShutdown); }
    catch (error) {
      terminateGroup(child.pid, 'SIGKILL'); signalLiveChild(child, 'SIGKILL');
      try { untrackProbeProcess(child.pid); } finally { detachChildStreams(child); }
      throw error;
    }
  }
  let stdout = ''; let stderr = ''; let bytes = 0; let truncated = false; let timedOut = false;
  const limit = options.maxOutputBytes ?? 8 * 1024 * 1024;
  const append = (stream: 'stdout' | 'stderr', value: Buffer) => {
    const allowed = Math.max(0, limit - bytes); bytes += value.length;
    if (bytes > limit) truncated = true;
    const text = value.subarray(0, allowed).toString();
    if (stream === 'stdout') stdout += text; else stderr += text;
  };
  child.stdout.on('data', (v: Buffer) => append('stdout', v));
  child.stderr.on('data', (v: Buffer) => append('stderr', v));
  child.stdin.on('error', () => {});
  child.stdin.end(options.stdin);
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const timer = setTimeout(() => {
    timedOut = true;
    boundShutdown();
    if (child.pid) { terminateGroup(child.pid); killTimer = setTimeout(() => terminateGroup(child.pid!, 'SIGKILL'), 750); }
  }, options.timeoutMs ?? 30_000);
  try {
    const code = await Promise.race([completion, boundedCompletion]);
    return { code, stdout, stderr, timedOut, truncated };
  } finally {
    clearTimeout(timer); if (killTimer) clearTimeout(killTimer); if (closeTimer) clearTimeout(closeTimer);
    // Reap descendants even when the parent exits before its helpers.
    try { if (child.pid) { terminateGroup(child.pid, 'SIGKILL'); untrackProbeProcess(child.pid); } }
    finally { detachChildStreams(child); }
  }
}
