import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { detachChildStreams, signalLiveChild, terminateGroup, trackProbeProcess, untrackProbeProcess } from './process.js';

export class RpcProcess {
  private child: ChildProcessWithoutNullStreams;
  private sequence = 0;
  private pending = new Map<number, { method: string; resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private ended?: string;
  private completion: Promise<void>;
  private closing?: Promise<void>;
  private terminated = false;
  private terminate() {
    if (!this.terminated && this.child.pid) {
      terminateGroup(this.child.pid, 'SIGKILL');
      // stopProbeProcesses may already have released tracking. The still-live
      // original handle can stop only its own child, never a reused PID/group.
      signalLiveChild(this.child, 'SIGKILL'); this.terminated = true;
    }
  }
  stderr = '';
  notifications: any[] = [];
  constructor(command: string, args: string[], cwd: string, env: Record<string, string | undefined> = {}, limits = { lineBytes: 8 * 1024 * 1024, totalBytes: 64 * 1024 * 1024 }) {
    this.child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    this.completion = new Promise(resolve => this.child.once('close', () => resolve()));
    this.child.once('error', () => {});
    if (this.child.pid) {
      try { trackProbeProcess(this.child.pid, this.child, () => { void this.close().catch(() => {}); }); }
      catch (error) {
        this.terminate(); detachChildStreams(this.child);
        try { untrackProbeProcess(this.child.pid); } catch { /* Durable conflict retained. */ }
        throw error;
      }
    }
    this.child.stdin.on('error', () => {});
    this.child.stderr.on('data', (buffer: Buffer) => { if (this.stderr.length < 4 * 1024 * 1024) this.stderr += buffer.toString(); });
    const fail = (reason: string) => {
      this.ended = reason;
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error(reason)); }
      this.pending.clear();
    };
    const onLine = (line: string) => {
      let value: any; try { value = JSON.parse(line); } catch { return; }
      if (!value || typeof value !== 'object' || Array.isArray(value)) return;
      if (value.id !== undefined && value.method) {
        this.child.stdin.write(JSON.stringify({ id: value.id, error: { code: -32601, message: 'Probe client does not grant interactive approvals' } }) + '\n');
      } else if (value.id !== undefined) {
        const request = this.pending.get(value.id); if (!request) return;
        clearTimeout(request.timer); this.pending.delete(value.id);
        if (value.error) request.reject(new Error(`RPC ${request.method} failed (code ${Number.isInteger(value.error.code) ? value.error.code : 'unknown'})`));
        else request.resolve(value.result);
      } else if (this.notifications.length < 4096) this.notifications.push(value);
    };
    const decoder = new StringDecoder('utf8'); let buffered = ''; let bytes = 0;
    this.child.stdout.on('data', (buffer: Buffer) => {
      if (this.ended) return;
      bytes += buffer.length;
      if (bytes > limits.totalBytes) { fail('RPC stdout exceeded total limit'); this.terminate(); return; }
      buffered += decoder.write(buffer);
      let newline: number;
      while ((newline = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, newline); buffered = buffered.slice(newline + 1);
        if (Buffer.byteLength(line) > limits.lineBytes) { fail('RPC stdout exceeded line limit'); break; }
        onLine(line);
      }
      if (Buffer.byteLength(buffered) > limits.lineBytes) fail('RPC stdout exceeded line limit');
      if (this.ended) this.terminate();
    });
    this.child.once('error', () => fail('App server failed to start'));
    this.child.once('close', () => { fail(this.ended ?? 'App server exited'); });
  }
  async request(method: string, params: unknown, timeoutMs = 30_000): Promise<any> {
    if (this.ended) throw new Error(this.ended);
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`RPC timeout: ${method}`)); }, timeoutMs);
      this.pending.set(id, { method, resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    });
  }
  notify(method: string, params: unknown) { this.child.stdin.write(JSON.stringify({ method, params }) + '\n'); }
  async close() {
    if (this.closing) return this.closing;
    this.ended ??= 'App server closed';
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error(this.ended)); }
    this.pending.clear();
    this.closing = (async () => {
      this.terminate();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([this.completion, new Promise<void>(resolve => { timer = setTimeout(resolve, 1000); })]);
      } finally {
        if (timer) clearTimeout(timer);
        detachChildStreams(this.child);
        if (this.child.pid) untrackProbeProcess(this.child.pid);
      }
    })();
    return this.closing;
  }
}
