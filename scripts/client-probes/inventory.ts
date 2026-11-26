import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { runProcess } from './process.js';

export interface InstalledClient { id: string; surface: 'cli' | 'app'; path: string; realPath: string; driver: boolean; bundleId?: string; version?: string }
export async function executable(name: string): Promise<string | undefined> {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const file = path.join(dir, name);
    try { await fs.access(file, 0o1); if ((await fs.stat(file)).isFile()) return file; } catch {}
  }
}
export async function inventory(): Promise<InstalledClient[]> {
  const entries: InstalledClient[] = [];
  for (const name of ['codex', 'claude', 'agy', 'qodercli', 'opencode', 'cursor-agent', 'cursor', 'gemini', 'qwen', 'pi']) {
    const file = await executable(name);
    if (file) entries.push({ id: name, surface: 'cli', path: file, realPath: await fs.realpath(file), driver: ['codex', 'claude', 'agy', 'qodercli'].includes(name) });
  }
  if (process.platform === 'darwin') {
    for (const base of ['/Applications', path.join(os.homedir(), 'Applications')]) {
      const names = await fs.readdir(base).catch(() => [] as string[]);
      for (const name of names.filter(n => /^(Codex|ChatGPT|Claude|Qoder|QoderWork|Antigravity|Cursor|OpenCode)\.app$/i.test(n))) {
        const file = path.join(base, name); const plist = path.join(file, 'Contents', 'Info.plist');
        const fields: Record<string, string> = {};
        for (const key of ['CFBundleIdentifier', 'CFBundleShortVersionString']) {
          const r = await runProcess('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, plist], { timeoutMs: 3000 });
          if (r.code === 0) fields[key] = r.stdout.trim();
        }
        entries.push({ id: name.slice(0, -4), surface: 'app', path: file, realPath: await fs.realpath(file), driver: false, bundleId: fields.CFBundleIdentifier, version: fields.CFBundleShortVersionString });
      }
    }
  }
  return entries;
}
