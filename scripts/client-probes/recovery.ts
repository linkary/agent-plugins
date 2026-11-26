import fs from 'node:fs/promises';
import path from 'node:path';

export interface LockOwner { pid: number; root: string }

/** Read-only gate: never restore fixtures belonging to a live runner. */
export async function inspectRecoveryLock(lockPath: string): Promise<LockOwner | undefined> {
  let text: string;
  try { text = await fs.readFile(lockPath, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  const owner = JSON.parse(text) as LockOwner;
  if (!Number.isInteger(owner.pid) || owner.pid < 1 || typeof owner.root !== 'string' || !path.isAbsolute(owner.root)) throw new Error('Invalid probe lock');
  let alive = true;
  try { process.kill(owner.pid, 0); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') alive = false; else throw error; }
  if (alive) throw Object.assign(new Error('Recovery refused: a live probe runner owns the lock. Stop that runner before recovery.'), { code: 'ACTIVE_PROBE_RUN' });
  return owner;
}
