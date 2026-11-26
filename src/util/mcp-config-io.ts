/** Strict MCP configuration I/O. JSON/JSONC edits preserve comments; TOML preserves values. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { applyEdits, modify, parse as parseJsonc, printParseErrorCode, type ParseError } from 'jsonc-parser';
import { ensureDir } from './fs-utils.js';
import { resolvePathIdentity } from './path-identity.js';
import { getManagedMcpKeys } from './mcp-transform.js';
import { editTomlMcpServer } from './mcp-toml-edit.js';
import type { McpConfigSpec, McpServerDef } from '../core/mcp-types.js';

type ConfigDocument = { config: Record<string, unknown>; raw: string; exists: boolean };

/** Lock the complete AP read-modify-write, including writes through symlink aliases. */
async function withConfigLock<T>(spec: McpConfigSpec, operation: () => Promise<T>): Promise<T> {
  const destination = await resolvePathIdentity(spec.configPath);
  await ensureDir(path.dirname(destination));
  const lockPath = destination + '.ap-mcp.lock';
  let lock;
  try {
    lock = await fs.open(lockPath, 'wx', 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error('MCP configuration is being updated ' + spec.configPath + '; retry after the other operation finishes. Lock file: ' + lockPath + '. If an AP process stopped unexpectedly, confirm no AP operation is running before removing this lock.', { cause: error });
    }
    throw error;
  }
  try {
    await lock.writeFile(String(process.pid) + '\n');
    return await operation();
  } finally {
    await lock.close();
    await fs.rm(lockPath, { force: true });
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateConfig(config: unknown, spec: McpConfigSpec): Record<string, unknown> {
  if (!isRecord(config)) throw new Error('root must be an object');
  if (Object.hasOwn(config, spec.serversKey)) {
    const servers = config[spec.serversKey];
    if (!isRecord(servers)) throw new Error(spec.serversKey + ' must be an object');
    for (const [name, def] of Object.entries(servers)) {
      if (!isRecord(def)) throw new Error('server ' + JSON.stringify(name) + ' must be an object');
    }
  }
  return config;
}

/** Only ENOENT is an absent config. No read, parse, or shape failure can permit writing. */
async function readDocument(spec: McpConfigSpec): Promise<ConfigDocument> {
  let raw: string;
  try {
    raw = await fs.readFile(spec.configPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { config: {}, raw: '{}', exists: false };
    throw new Error('Cannot read MCP configuration ' + spec.configPath, { cause: error });
  }
  try {
    let parsed: unknown;
    if (spec.format === 'toml') parsed = parseToml(raw);
    else if (spec.format === 'json') parsed = JSON.parse(raw);
    else {
      const errors: ParseError[] = [];
      parsed = parseJsonc(raw, errors, { allowTrailingComma: true });
      if (errors.length) throw new Error(printParseErrorCode(errors[0]!.error) + ' at offset ' + errors[0]!.offset);
    }
    return { config: validateConfig(parsed, spec), raw, exists: true };
  } catch (error) {
    throw new Error('Invalid MCP configuration ' + spec.configPath + ': ' + (error as Error).message, { cause: error });
  }
}

/** Atomically replace an AP-locked existing file, or create a new file without clobbering a competing creator. */
async function saveDocument(spec: McpConfigSpec, document: ConfigDocument, raw: string): Promise<void> {
  if (document.exists && raw === document.raw) return;
  const destination = document.exists ? await fs.realpath(spec.configPath) : spec.configPath;
  if (document.exists && (await fs.readFile(destination, 'utf8')) !== document.raw) {
    throw new Error('MCP configuration changed while updating ' + spec.configPath + '; retry after reviewing it');
  }
  await ensureDir(path.dirname(destination));
  const mode = document.exists ? (await fs.stat(destination)).mode & 0o777 : 0o600;
  const temporary = destination + '.tmp-' + process.pid + '-' + Math.random().toString(16).slice(2);
  try {
    await fs.writeFile(temporary, raw, { encoding: 'utf8', mode });
    if (document.exists) {
      if ((await fs.readFile(destination, 'utf8')) !== document.raw) {
        throw new Error('MCP configuration changed while updating ' + spec.configPath + '; retry after reviewing it');
      }
      await fs.rename(temporary, destination);
    } else {
      try {
        await fs.link(temporary, destination);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          throw new Error('MCP configuration changed while updating ' + spec.configPath + '; retry after reviewing it', { cause: error });
        }
        throw error;
      }
    }
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

function editJson(raw: string, editPath: string[], value: unknown): string {
  return applyEdits(raw, modify(raw, editPath, value, {
    formattingOptions: { insertSpaces: true, tabSize: 2, eol: raw.includes('\r\n') ? '\r\n' : '\n' },
  }));
}

export async function readMcpServers(spec: McpConfigSpec): Promise<Record<string, McpServerDef>> {
  const { config } = await readDocument(spec);
  return (config[spec.serversKey] ?? {}) as Record<string, McpServerDef>;
}

/** Update ap-managed fields only; native OAuth, cwd, tool permissions, etc. are retained. */
export async function writeMcpServer(spec: McpConfigSpec, name: string, def: McpServerDef): Promise<void> {
  if (!isRecord(def)) throw new Error('MCP server definition must be an object');
  return withConfigLock(spec, () => writeMcpServerLocked(spec, name, def));
}

async function writeMcpServerLocked(spec: McpConfigSpec, name: string, def: McpServerDef): Promise<void> {
  const document = await readDocument(spec);
  const servers = (document.config[spec.serversKey] ?? {}) as Record<string, McpServerDef>;
  const previous = Object.hasOwn(servers, name) ? servers[name]! : undefined;
  const merged = { ...previous };
  const managedKeys = getManagedMcpKeys(spec.target);
  for (const key of managedKeys) delete merged[key];
  const next = { ...merged, ...def };

  let raw: string;
  if (spec.format === 'toml') {
    raw = editTomlMcpServer(document.exists ? document.raw : '', spec.serversKey, name, next);
  } else {
    raw = document.raw;
    if (!previous) raw = editJson(raw, [spec.serversKey, name], next);
    else {
      for (const key of managedKeys) {
        if (Object.hasOwn(previous, key) && !Object.hasOwn(next, key)) {
          raw = editJson(raw, [spec.serversKey, name, key], undefined);
        }
      }
      for (const [key, value] of Object.entries(def)) {
        if (JSON.stringify(previous[key]) !== JSON.stringify(value)) {
          raw = editJson(raw, [spec.serversKey, name, key], value);
        }
      }
    }
    if (!raw.endsWith('\n')) raw += '\n';
  }
  await saveDocument(spec, document, raw);
}

export async function removeMcpServer(spec: McpConfigSpec, name: string): Promise<boolean> {
  return withConfigLock(spec, () => removeMcpServerLocked(spec, name));
}

async function removeMcpServerLocked(spec: McpConfigSpec, name: string): Promise<boolean> {
  const document = await readDocument(spec);
  const servers = document.config[spec.serversKey] as Record<string, McpServerDef> | undefined;
  if (!servers || !Object.hasOwn(servers, name)) return false;
  let raw: string;
  if (spec.format === 'toml') {
    raw = editTomlMcpServer(document.raw, spec.serversKey, name);
  } else raw = editJson(document.raw, [spec.serversKey, name], undefined);
  await saveDocument(spec, document, raw);
  return true;
}
