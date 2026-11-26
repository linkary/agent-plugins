import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { parse, type ParseError } from 'jsonc-parser';

// These bytes were inspected locally: the shell bridge only reports lifecycle
// state through Otty's local IPC. Both output streams are discarded by the
// bridge, so its output cannot inject model context. A changed installation
// requires a fresh audit; matching a hook's name is never sufficient.
const SCRIPT = '/Applications/Otty.app/Contents/Resources/agent-integration/antigravity/otty-hook.sh';
const HELPER = '/Applications/Otty.app/Contents/MacOS/otty-cli';
export const AGY_OTTY_SCRIPT_SHA256 = '64b126e49cce3b794ef877231ce4356e7f7049a31edca4b6cd649370baecbd76';
export const AGY_OTTY_HELPER_SHA256 = 'e6847e1792e9cb4d3590bd6ba6fdd1dd3f7fac0b6ca76712d80f0c386a861480';

export interface AgyObservationalHook {
  mode: 'existing-observational-hooks';
  scriptSha256: string;
  helperSha256: string;
}
export interface AgyHookFile {
  kind: 'file' | 'socket' | 'other';
  canonical: boolean;
  owner: number;
  sha256?: string;
}
type FileInspector = (file: string) => Promise<AgyHookFile>;

export async function inspectAgyHookFile(file: string): Promise<AgyHookFile> {
  const info = await lstat(file);
  const kind = info.isSymbolicLink() ? 'other' : info.isSocket() ? 'socket' : info.isFile() && info.nlink === 1 ? 'file' : 'other';
  // Bun/macOS realpath(socket) returns EOPNOTSUPP. lstat already rules out
  // a symlink at the socket; resolving its parent verifies the remaining path.
  const canonical = kind === 'socket' ? await realpath(path.dirname(file)) === path.dirname(file) : await realpath(file) === file;
  return { kind, canonical, owner: info.uid,
    ...(kind === 'file' ? { sha256: createHash('sha256').update(await readFile(file)).digest('hex') } : {}) };
}

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
function exactKeys(value: unknown, keys: string[]): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort());
}

/** Narrow audit of this installed lifecycle bridge, never a general hook allowlist. */
export async function auditAgyObservationalHooks(text: string, home: string, inspect: FileInspector = inspectAgyHookFile): Promise<AgyObservationalHook | undefined> {
  const errors: ParseError[] = [];
  const config = parse(text, errors, { allowTrailingComma: true });
  if (errors.length || !exactKeys(config, ['_otty']) || !exactKeys(config._otty, ['PreInvocation', 'Stop'])) return;
  const socket = path.join(home, 'Library/Application Support/io.appmakes.otty/otty.sock');
  for (const [event, state] of [['PreInvocation', 'processing'], ['Stop', 'idle']]) {
    const handlers = config._otty[event];
    if (!Array.isArray(handlers) || handlers.length !== 1 || !exactKeys(handlers[0], ['command', 'type']) || handlers[0].type !== 'command') return;
    const expected = `OTTY_CLI=${quote(HELPER)} OTTY_SOCKET=${quote(socket)} ${quote(SCRIPT)} ${state} "$PPID"`;
    if (handlers[0].command !== expected) return;
  }
  try {
    const [script, helper, ipc] = await Promise.all([inspect(SCRIPT), inspect(HELPER), inspect(socket)]);
    if (script.kind !== 'file' || !script.canonical || script.sha256 !== AGY_OTTY_SCRIPT_SHA256
      || helper.kind !== 'file' || !helper.canonical || helper.sha256 !== AGY_OTTY_HELPER_SHA256
      || ipc.kind !== 'socket' || !ipc.canonical || ipc.owner !== process.getuid?.()) return;
  } catch { return; }
  return { mode: 'existing-observational-hooks', scriptSha256: AGY_OTTY_SCRIPT_SHA256, helperSha256: AGY_OTTY_HELPER_SHA256 };
}
