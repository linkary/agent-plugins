import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

export interface ProcessIdentity {
  pid: number; ppid: number; pgid: number; sid: number; uid: number;
  /** Kernel birth identity: Linux start ticks or macOS seconds + microseconds, never ps lstart. */
  start: string; bootId: string; running: boolean;
}
export interface ProcessBackend {
  inspect(pid: number): ProcessIdentity | null | 'unknown';
  members(pgid: number): number[] | 'unknown';
  signal(pgid: number, signal: NodeJS.Signals): void;
  ownerPid: number;
  ownerUid: number;
}
export interface ProcessRecord {
  pid: number; pgid: number; identity: ProcessIdentity | null;
  state: 'active' | 'signalled' | 'gone' | 'conflict'; reason?: string;
}
export interface ProcessRecoveryResult {
  killed: number[];
  gone: number[];
  conflicts: { pid: number; reason: string }[];
}
interface JournalData { version: 1; runId: string; records: ProcessRecord[] }

const MAC_IDENTITY = String.raw`
import ctypes, errno, json, os, sys
pid = int(sys.argv[1])
lib = ctypes.CDLL('/usr/lib/libproc.dylib', use_errno=True)
class Info(ctypes.Structure):
    _fields_ = [(n, ctypes.c_uint32) for n in ('flags','status','xstatus','pid','ppid','uid','gid','ruid','rgid','svuid','svgid','reserved')] + [('comm',ctypes.c_char*16),('name',ctypes.c_char*32)] + [(n,ctypes.c_uint32) for n in ('nfiles','pgid','pjobc','tdev','tpgid')] + [('nice',ctypes.c_int32),('sec',ctypes.c_uint64),('usec',ctypes.c_uint64)]
lib.proc_pidinfo.argtypes = [ctypes.c_int,ctypes.c_int,ctypes.c_uint64,ctypes.c_void_p,ctypes.c_int]
lib.proc_pidinfo.restype = ctypes.c_int
value = Info()
size = lib.proc_pidinfo(pid,3,0,ctypes.byref(value),ctypes.sizeof(value))
if size != ctypes.sizeof(value):
    if ctypes.get_errno() in (errno.ESRCH, errno.ENOENT): print('null')
    else:
        try: os.kill(pid,0)
        except ProcessLookupError: print('null')
        except PermissionError: print('"unknown"')
        else: print('"unknown"')
    sys.exit(0)
libc = ctypes.CDLL(None, use_errno=True)
length = ctypes.c_size_t(0)
if libc.sysctlbyname(b'kern.bootsessionuuid',None,ctypes.byref(length),None,0) != 0: print('"unknown"'); sys.exit(0)
buffer = ctypes.create_string_buffer(length.value)
if libc.sysctlbyname(b'kern.bootsessionuuid',buffer,ctypes.byref(length),None,0) != 0: print('"unknown"'); sys.exit(0)
try: sid = os.getsid(pid)
except ProcessLookupError: print('null'); sys.exit(0)
print(json.dumps(dict(pid=value.pid,ppid=value.ppid,pgid=value.pgid,sid=sid,uid=value.uid,start=str(value.sec)+'.'+str(value.usec).zfill(6),bootId=buffer.value.decode(),running=value.status != 5)))
`;

function validPid(pid: unknown): pid is number { return Number.isSafeInteger(pid) && (pid as number) > 1; }
function isIdentity(value: unknown): value is ProcessIdentity {
  if (!value || typeof value !== 'object') return false;
  const v = value as ProcessIdentity;
  return validPid(v.pid) && Number.isSafeInteger(v.ppid) && validPid(v.pgid) && validPid(v.sid)
    && Number.isSafeInteger(v.uid) && v.uid >= 0 && typeof v.start === 'string' && v.start.length > 0
    && typeof v.bootId === 'string' && v.bootId.length > 0 && typeof v.running === 'boolean';
}

export function sameProcessIdentity(expected: ProcessIdentity, actual: ProcessIdentity): boolean {
  // ppid changes after an owning runner crashes; executable names can change after exec().
  return expected.pid === actual.pid && expected.pgid === actual.pgid && expected.sid === actual.sid
    && expected.uid === actual.uid && expected.start === actual.start && expected.bootId === actual.bootId;
}

export function inspectProcess(pid: number): ProcessIdentity | null | 'unknown' {
  if (!validPid(pid)) return 'unknown';
  if (process.platform === 'darwin') {
    try {
      const result: unknown = JSON.parse(execFileSync('/usr/bin/python3', ['-I', '-c', MAC_IDENTITY, String(pid)],
        { encoding: 'utf8', timeout: 3000, maxBuffer: 8192, stdio: ['ignore', 'pipe', 'ignore'] }));
      return result === null ? null : isIdentity(result) ? result : 'unknown';
    } catch { return 'unknown'; }
  }
  if (process.platform === 'linux') {
    try {
      const text = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const fields = text.slice(text.lastIndexOf(')') + 2).trim().split(/\s+/);
      const value: ProcessIdentity = { pid, ppid: Number(fields[1]), pgid: Number(fields[2]), sid: Number(fields[3]),
        uid: fs.statSync(`/proc/${pid}`).uid, start: fields[19],
        bootId: fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(), running: !['Z', 'X'].includes(fields[0]) };
      return isIdentity(value) ? value : 'unknown';
    } catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'unknown'; }
  }
  return 'unknown';
}

function groupMembers(pgid: number): number[] | 'unknown' {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return 'unknown';
  try {
    // No command lines or environment are requested from ps.
    const text = execFileSync('/bin/ps', ['-axo', 'pid=,pgid=,stat='],
      { encoding: 'utf8', timeout: 3000, maxBuffer: 2 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    return text.trim().split('\n').flatMap(line => {
      const fields = line.trim().split(/\s+/);
      return Number(fields[1]) === pgid && !fields[2]?.startsWith('Z') ? [Number(fields[0])] : [];
    });
  } catch { return 'unknown'; }
}

export const nativeProcessBackend: ProcessBackend = {
  inspect: inspectProcess, members: groupMembers,
  signal(pgid, signal) { process.kill(-pgid, signal); },
  ownerPid: process.pid, ownerUid: process.getuid?.() ?? -1,
};

export function captureProcess(pid: number, backend = nativeProcessBackend): ProcessRecord {
  if (!validPid(pid) || pid === backend.ownerPid) throw new Error('Refusing to track an invalid or owning process');
  const identity = backend.inspect(pid);
  if (identity && identity !== 'unknown' && identity.ppid === backend.ownerPid
      && identity.uid === backend.ownerUid && identity.pgid === pid && identity.sid === pid) {
    return { pid, pgid: pid, identity, state: 'active' };
  }
  return { pid, pgid: pid, identity: null, state: 'conflict',
    reason: 'A detached direct-child process identity could not be captured.' };
}

export function terminateRecordedProcess(record: ProcessRecord, signal: NodeJS.Signals, backend = nativeProcessBackend): ProcessRecoveryResult {
  const output: ProcessRecoveryResult = { killed: [], gone: [], conflicts: [] };
  const conflict = (reason: string) => { record.state = 'conflict'; record.reason = reason; output.conflicts.push({ pid: record.pid, reason }); return output; };
  if (record.pid === backend.ownerPid || record.pgid !== record.pid) return conflict('Refusing an invalid or owning process group.');
  const current = backend.inspect(record.pid);
  if (current === 'unknown') return conflict('Kernel process identity is unavailable; no signal was sent.');
  if (current === null || !current.running) {
    const members = backend.members(record.pgid);
    if (members !== 'unknown' && members.length === 0) { record.state = 'gone'; delete record.reason; output.gone.push(record.pid); return output; }
    // A dead leader cannot anchor ownership of surviving descendants after a crash.
    // PID/PGID alone, command names, and a process's current cwd are not sufficient evidence.
    if (current === null) return conflict('Group leader exited; surviving or unreadable group members cannot be safely attributed.');
  }
  if (!record.identity) return conflict('No captured birth identity; no signal was sent.');
  if (!sameProcessIdentity(record.identity, current)) return conflict('PID, start identity, boot, UID, session, or process group changed; no signal was sent.');
  // Check again immediately before signaling. No fallback ever signals a PID-only record.
  const confirmed = backend.inspect(record.pid);
  if (!confirmed || confirmed === 'unknown' || !sameProcessIdentity(record.identity, confirmed)) {
    return conflict('Process identity changed during recovery; no signal was sent.');
  }
  try {
    backend.signal(record.pgid, signal); record.state = 'signalled'; delete record.reason; output.killed.push(record.pid);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') { record.state = 'gone'; delete record.reason; output.gone.push(record.pid); }
    else if ((error as NodeJS.ErrnoException).code === 'EPERM' && backend.members(record.pgid).length === 0) {
      // macOS/Bun may report EPERM for a group whose last process has just disappeared.
      record.state = 'gone'; delete record.reason; output.gone.push(record.pid);
    }
    else return conflict('The verified process group could not be signalled.');
  }
  return output;
}

function validateJournal(value: unknown): JournalData {
  const v = value as JournalData;
  if (!v || v.version !== 1 || typeof v.runId !== 'string' || !v.runId || !Array.isArray(v.records)) throw new Error('Invalid process journal');
  const seen = new Set<number>();
  for (const record of v.records) {
    if (!record || !validPid(record.pid) || record.pgid !== record.pid || seen.has(record.pid)
      || !['active', 'signalled', 'gone', 'conflict'].includes(record.state)
      || record.identity !== null && (!isIdentity(record.identity) || record.identity.pid !== record.pid
        || record.identity.pgid !== record.pgid || record.identity.sid !== record.pid)) throw new Error('Invalid process identity journal');
    seen.add(record.pid);
  }
  return v;
}

/** Synchronous atomic 0600 persistence closes the normal async-write crash window. */
export class ProcessJournal {
  private data: JournalData;
  constructor(readonly file: string, runId: string, readonly backend = nativeProcessBackend, data?: JournalData) {
    if (!path.isAbsolute(file) || !runId) throw new Error('Process journal requires an absolute path and run ID');
    this.data = data ?? { version: 1, runId, records: [] };
  }
  static load(file: string, backend = nativeProcessBackend): ProcessJournal {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0 || stat.uid !== (process.getuid?.() ?? stat.uid)) {
      throw new Error('Process journal must be a private regular file owned by the current user');
    }
    const data = validateJournal(JSON.parse(fs.readFileSync(file, 'utf8')));
    return new ProcessJournal(file, data.runId, backend, data);
  }
  get runId() { return this.data.runId; }
  get records(): readonly ProcessRecord[] { return this.data.records; }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    try { if (fs.lstatSync(this.file).isSymbolicLink()) throw new Error('Refusing a symlink process journal'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const temp = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    const fd = fs.openSync(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(this.data, null, 2) + '\n'); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    try {
      fs.renameSync(temp, this.file);
      const directory = fs.openSync(path.dirname(this.file), fs.constants.O_RDONLY);
      try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
    } catch (error) { try { fs.unlinkSync(temp); } catch {} throw error; }
  }
  add(record: ProcessRecord) {
    const existing = this.data.records.find(r => r.pid === record.pid);
    if (existing && existing.state !== 'gone') throw new Error('An unresolved journal record already owns this PID');
    this.data.records = this.data.records.filter(r => r.pid !== record.pid);
    this.data.records.push(record); this.save();
  }
  terminate(record: ProcessRecord, signal: NodeJS.Signals): ProcessRecoveryResult {
    const result = terminateRecordedProcess(record, signal, this.backend); this.save(); return result;
  }
  release(record: ProcessRecord) {
    const members = this.backend.members(record.pgid);
    if (members !== 'unknown' && members.length === 0) { record.state = 'gone'; delete record.reason; }
    this.save();
  }
  recover(): ProcessRecoveryResult {
    const result: ProcessRecoveryResult = { killed: [], gone: [], conflicts: [] };
    for (const record of this.data.records) {
      if (record.state === 'gone') continue;
      const current = this.terminate(record, 'SIGKILL');
      result.killed.push(...current.killed); result.gone.push(...current.gone); result.conflicts.push(...current.conflicts);
    }
    return result;
  }
}

export function recoverProbeProcesses(file: string): ProcessRecoveryResult { return ProcessJournal.load(file).recover(); }
