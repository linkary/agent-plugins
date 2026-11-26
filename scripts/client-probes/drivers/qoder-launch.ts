import path from 'node:path';
import { statSync } from 'node:fs';
import type { ProbeContext } from '../types.js';

const quote = (value: string) => `'${value.replace(/'/g, `'"'"'`)}'`;

/** Qoder normalizes some event paths; accept aliases only when the filesystem proves identity. */
export function sameQoderFile(left: string, right: string): boolean {
  if (path.resolve(left) === path.resolve(right)) return true;
  try {
    const a = statSync(left, { bigint: true });
    const b = statSync(right, { bigint: true });
    return a.dev === b.dev && a.ino === b.ino;
  } catch { return false; }
}

/** --setting-sources filters flag hooks in 1.1.81; place observers in the owned local settings scope. */
export async function withQoderHooks<T>(ctx: ProbeContext, eventsPath: string, names: string[], action: () => Promise<T>): Promise<T> {
  const local = path.join(ctx.work, '.qoder', 'settings.local.json');
  const command = [ctx.node, ctx.hookRecorder, eventsPath].map(quote).join(' ');
  const hooks = Object.fromEntries(names.map(name => [name, [{ hooks: [{ type: 'command', command }] }]]));
  await ctx.files.write(local, JSON.stringify({ hooks, hooksConfig: { enabled: true }, disableAllHooks: false }));
  try { return await action(); } finally { await ctx.files.restore(local); }
}
