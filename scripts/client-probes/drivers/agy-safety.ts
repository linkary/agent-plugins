import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { parse, type ParseError } from 'jsonc-parser';
import { auditAgyObservationalHooks, type AgyObservationalHook } from './agy-observational-hooks.js';

export interface AgyStartupIssue {
  path: string;
  kind: 'mcp' | 'hooks' | 'plugins' | 'settings';
  reason: 'existing-executable-customization' | 'unclassified-configuration' | 'unreadable-configuration';
}
export type OwnedAgyMcp = Map<string, Record<string, unknown>>;

function object(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function nonempty(value: unknown): boolean {
  return Array.isArray(value) ? value.length > 0 : object(value) ? Object.keys(value).length > 0 : value !== undefined && value !== null && value !== false && value !== '';
}

/** Pure classification: never include server commands, hook bodies, or config values in evidence. */
export function classifyAgyStartupConfig(kind: AgyStartupIssue['kind'], text: string, ownedMcp: Record<string, unknown> = {}): AgyStartupIssue['reason'] | undefined {
  if (!text.trim()) return undefined;
  const errors: ParseError[] = [];
  const config = parse(text, errors, { allowTrailingComma: true });
  if (errors.length || !object(config)) return 'unclassified-configuration';
  if (kind === 'mcp') {
    if (config.mcpServers === undefined) return Object.keys(config).length ? 'unclassified-configuration' : undefined;
    if (!object(config.mcpServers)) return 'unclassified-configuration';
    for (const [name, server] of Object.entries(config.mcpServers)) {
      if (ownedMcp[name] !== undefined && JSON.stringify(server) === JSON.stringify(ownedMcp[name])) continue;
      if (object(server) && server.disabled === true) continue;
      return 'existing-executable-customization';
    }
    return undefined;
  }
  if (kind === 'hooks') {
    for (const definition of Object.values(config)) {
      if (object(definition) && definition.enabled === false) continue;
      if (nonempty(definition)) return 'existing-executable-customization';
    }
    return undefined;
  }
  if (kind === 'plugins') {
    if (Object.values(config).some(nonempty)) return 'existing-executable-customization';
    return undefined;
  }
  const executionKeys = ['mcpServers', 'mcp', 'hooks', 'plugins', 'enabledPlugins', 'agent', 'agents', 'customizationDiscoveryConfig', 'customization_discovery_config', 'remoteControlEnabled', 'remote_control'];
  return executionKeys.some(key => nonempty(config[key])) ? 'existing-executable-customization' : undefined;
}

/** Read-only, fail-closed preflight. An unproven candidate path is not described as active. */
export async function inspectAgyStartup(home: string, work: string, owned: OwnedAgyMcp = new Map()): Promise<{ issues: AgyStartupIssue[]; observationalHooks: AgyObservationalHook[] }> {
  const issues: AgyStartupIssue[] = [];
  const observationalHooks: AgyObservationalHook[] = [];
  const files: [string, AgyStartupIssue['kind']][] = [];
  for (const directory of ['.gemini/config', '.gemini/antigravity-cli', '.gemini/antigravity', '.agents']) {
    for (const file of ['mcp_config.json', 'mcp.json', '.mcp.json']) files.push([path.join(home, directory, file), 'mcp']);
    files.push([path.join(home, directory, 'hooks.json'), 'hooks']);
    files.push([path.join(home, directory, 'plugins.json'), 'plugins']);
  }
  for (const directory of ['.agents', '.agent']) {
    for (const file of ['mcp_config.json', 'mcp.json', '.mcp.json']) files.push([path.join(work, directory, file), 'mcp']);
    files.push([path.join(work, directory, 'hooks.json'), 'hooks']);
    files.push([path.join(work, directory, 'plugins.json'), 'plugins']);
  }
  files.push([path.join(home, '.gemini/antigravity-cli/settings.json'), 'settings'], [path.join(home, '.gemini/config/config.json'), 'settings']);
  for (const [file, kind] of files) {
    try {
      const text = await readFile(file, 'utf8');
      const reason = classifyAgyStartupConfig(kind, text, owned.get(file));
      const audited = reason && kind === 'hooks' && file === path.join(home, '.gemini/config/hooks.json')
        ? await auditAgyObservationalHooks(text, home) : undefined;
      if (audited) observationalHooks.push(audited);
      else if (reason) issues.push({ path: file, kind, reason });
    } catch (error: any) {
      if (error.code !== 'ENOENT') issues.push({ path: file, kind, reason: 'unreadable-configuration' });
    }
  }
  for (const directory of [
    path.join(home, '.gemini/config/plugins'), path.join(home, '.gemini/antigravity-cli/plugins'),
    path.join(home, '.gemini/antigravity/plugins'), path.join(home, '.agents/plugins'),
    path.join(work, '.agents/plugins'), path.join(work, '.agent/plugins'),
  ]) {
    try {
      if ((await readdir(directory)).length) issues.push({ path: directory, kind: 'plugins', reason: 'existing-executable-customization' });
    } catch (error: any) {
      if (error.code !== 'ENOENT') issues.push({ path: directory, kind: 'plugins', reason: 'unreadable-configuration' });
    }
  }
  return { issues, observationalHooks };
}

export function safeAgyError(error: unknown): { name: string; code?: string } {
  const candidate = error as { code?: unknown; name?: unknown } | null;
  const allowedCodes = ['ENOENT', 'EACCES', 'EPERM', 'EBUSY', 'SQLITE_BUSY', 'SQLITE_ERROR'];
  return { name: candidate?.name === 'SQLiteError' ? 'SQLiteError' : 'Error', ...(typeof candidate?.code === 'string' && allowedCodes.includes(candidate.code) ? { code: candidate.code } : {}) };
}
