import crypto from 'node:crypto';
import type { McpServerDef, McpTransport } from '../core/mcp-types.js';
import type { TargetId } from '../targets/adapters.js';

export type CanonicalMcpDef = {
  type: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  enabled?: boolean;
  tool_timeout_sec?: number;
};

type McpCapability = {
  includeType: boolean;
  supportedTransports: McpTransport[];
  supportEnv: boolean;
  supportHeaders: boolean;
  supportEnabled: boolean;
  supportToolTimeout: boolean;
};

const DEFAULT_CAPABILITY: McpCapability = {
  includeType: true,
  supportedTransports: ['stdio', 'sse', 'http', 'streamable-http', 'ws'],
  supportEnv: true,
  supportHeaders: true,
  supportEnabled: true,
  supportToolTimeout: true,
};

/** Fields whose values ap owns; other native server options stay in the target. */
export function getManagedMcpKeys(target?: TargetId): string[] {
  const common = ['type', 'command', 'args', 'url', 'env', 'headers', 'enabled', 'tool_timeout_sec'];
  if (target === 'codex') return [...common, 'http_headers'];
  if (target === 'antigravity') return [...common, 'serverUrl', 'httpUrl', 'disabled', 'timeoutSeconds'];
  if (target === 'opencode') return [...common, 'environment', 'timeout'];
  return common;
}

function getMcpCapability(target: TargetId): McpCapability {
  switch (target) {
    case 'cursor':
      return {
        includeType: true,
        supportedTransports: ['stdio', 'sse', 'http', 'ws'],
        supportEnv: true,
        supportHeaders: true,
        supportEnabled: true,
        supportToolTimeout: true,
      };
    case 'codex':
      return {
        includeType: false,
        supportedTransports: ['stdio', 'streamable-http'],
        supportEnv: true,
        supportHeaders: true,
        supportEnabled: true,
        supportToolTimeout: true,
      };
    case 'antigravity':
      return {
        includeType: false,
        supportedTransports: ['stdio', 'streamable-http'],
        supportEnv: true,
        supportHeaders: true,
        supportEnabled: true,
        supportToolTimeout: true,
      };
    case 'opencode':
      return { ...DEFAULT_CAPABILITY, supportedTransports: ['stdio', 'streamable-http'] };
    default:
      return DEFAULT_CAPABILITY;
  }
}

function cleanStringMap(input: unknown): Record<string, string> | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (typeof value === 'string') out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function inferTransport(def: McpServerDef, target?: TargetId): McpTransport | null {
  if (target === 'opencode' && def.type === 'local') return 'stdio';
  if (target === 'opencode' && def.type === 'remote') return 'streamable-http';
  if (def.type) return ['stdio', 'sse', 'http', 'streamable-http', 'ws'].includes(def.type) ? def.type as McpTransport : null;
  if (target === 'opencode' && Array.isArray(def.command) && typeof def.command[0] === 'string') return 'stdio';
  if (typeof def.command === 'string' && def.command.trim()) return 'stdio';
  if (target === 'antigravity' && typeof def.serverUrl === 'string' && def.serverUrl.trim()) return 'streamable-http';
  if (typeof def.url === 'string' && def.url.trim() && ['codex', 'antigravity', 'opencode'].includes(target ?? '')) return 'streamable-http';
  if (typeof def.url === 'string' && def.url.trim()) return 'sse';
  return null;
}

export function parseMcpToCanonical(def: McpServerDef, target?: TargetId): { canonical: CanonicalMcpDef | null; error?: string } {
  if (!def || typeof def !== 'object' || Array.isArray(def)) return { canonical: null, error: 'MCP definition must be an object.' };
  const inferred = inferTransport(def, target);
  if (!inferred) return { canonical: null, error: 'Cannot infer MCP transport from definition.' };
  if (target && !getMcpCapability(target).supportedTransports.includes(inferred)) {
    return { canonical: null, error: `${target} does not support "${inferred}" transport.` };
  }

  const canonical: CanonicalMcpDef = { type: inferred };
  if (inferred === 'stdio') {
    const command = target === 'opencode' && Array.isArray(def.command) ? def.command[0] : def.command;
    if (typeof command !== 'string' || !command.trim()) {
      return { canonical: null, error: 'stdio transport requires non-empty command.' };
    }
    canonical.command = command;
    if (target === 'opencode' && Array.isArray(def.command)) {
      if (!def.command.every((item) => typeof item === 'string')) return { canonical: null, error: 'OpenCode command must be an array of strings.' };
      if (def.command.length > 1) canonical.args = def.command.slice(1);
    } else if (Array.isArray(def.args)) canonical.args = def.args.map((item) => String(item));
  } else {
    const url = target === 'antigravity' ? def.serverUrl ?? def.url : def.url;
    if (typeof url !== 'string' || !url.trim()) {
      return { canonical: null, error: `${inferred} transport requires non-empty url.` };
    }
    canonical.url = url;
  }

  const env = cleanStringMap(target === 'opencode' ? def.environment ?? def.env : def.env);
  if (env) canonical.env = env;
  const headers = cleanStringMap(target === 'codex' ? def.http_headers ?? def.headers : def.headers);
  if (headers) canonical.headers = headers;
  if (target === 'antigravity' && typeof def.disabled === 'boolean') canonical.enabled = !def.disabled;
  else if (typeof def.enabled === 'boolean') canonical.enabled = def.enabled;
  const timeout = target === 'antigravity' ? def.timeoutSeconds ?? def.tool_timeout_sec
    : target === 'opencode' && typeof def.timeout === 'number' ? def.timeout / 1000 : def.tool_timeout_sec;
  if (typeof timeout === 'number' && Number.isFinite(timeout)) canonical.tool_timeout_sec = timeout;
  return { canonical };
}

export function serializeCanonicalMcpForTarget(
  canonical: CanonicalMcpDef,
  target: TargetId,
): { def: McpServerDef | null; incompatibleReason?: string; lossy: boolean; lossyReasons: string[] } {
  const capability = getMcpCapability(target);
  const lossyReasons: string[] = [];

  if (!capability.supportedTransports.includes(canonical.type)) {
    return {
      def: null,
      incompatibleReason: `${target} does not support "${canonical.type}" transport`,
      lossy: false,
      lossyReasons,
    };
  }

  const out: McpServerDef = {};
  if (target === 'opencode') out.type = canonical.type === 'stdio' ? 'local' : 'remote';
  else if (capability.includeType) out.type = canonical.type;

  if (canonical.type === 'stdio') {
    if (!canonical.command || !canonical.command.trim()) {
      return {
        def: null,
        incompatibleReason: 'stdio transport requires non-empty command',
        lossy: false,
        lossyReasons,
      };
    }
    if (target === 'opencode') out.command = [canonical.command, ...(canonical.args ?? [])];
    else {
      out.command = canonical.command;
      if (canonical.args?.length) out.args = [...canonical.args];
    }
  } else {
    if (!canonical.url || !canonical.url.trim()) {
      return {
        def: null,
        incompatibleReason: `${canonical.type} transport requires non-empty url`,
        lossy: false,
        lossyReasons,
      };
    }
    if (target === 'antigravity') out.serverUrl = canonical.url;
    else out.url = canonical.url;
  }

  if (canonical.env) {
    if (capability.supportEnv) {
      if (target === 'opencode') out.environment = { ...canonical.env };
      else out.env = { ...canonical.env };
    }
    else lossyReasons.push('env');
  }

  if (canonical.headers) {
    if (capability.supportHeaders) {
      if (target === 'codex') out.http_headers = { ...canonical.headers };
      else out.headers = { ...canonical.headers };
    }
    else lossyReasons.push('headers');
  }

  if (typeof canonical.enabled === 'boolean') {
    if (capability.supportEnabled) {
      if (target === 'antigravity') out.disabled = !canonical.enabled;
      else out.enabled = canonical.enabled;
    }
    else lossyReasons.push('enabled');
  }

  if (typeof canonical.tool_timeout_sec === 'number') {
    if (capability.supportToolTimeout) {
      if (target === 'antigravity') out.timeoutSeconds = canonical.tool_timeout_sec;
      else if (target === 'opencode') out.timeout = canonical.tool_timeout_sec * 1000;
      else out.tool_timeout_sec = canonical.tool_timeout_sec;
    }
    else lossyReasons.push('tool_timeout_sec');
  }

  return { def: out, lossy: lossyReasons.length > 0, lossyReasons };
}

export function normalizeCentralMcpDef(def: McpServerDef, sourceTarget?: TargetId): { def: McpServerDef | null; error?: string } {
  const parsed = parseMcpToCanonical(def, sourceTarget);
  if (!parsed.canonical) return { def: null, error: parsed.error ?? 'Invalid MCP definition' };

  const canonical = parsed.canonical;
  const out: McpServerDef = { type: canonical.type };
  if (canonical.type === 'stdio') {
    out.command = canonical.command;
    if (canonical.args?.length) out.args = [...canonical.args];
  } else {
    out.url = canonical.url;
  }
  if (canonical.env) out.env = { ...canonical.env };
  if (canonical.headers) out.headers = { ...canonical.headers };
  if (typeof canonical.enabled === 'boolean') out.enabled = canonical.enabled;
  if (typeof canonical.tool_timeout_sec === 'number') out.tool_timeout_sec = canonical.tool_timeout_sec;

  return { def: out };
}

export function computeCanonicalMcpHash(canonical: CanonicalMcpDef): string {
  const normalized = JSON.stringify({
    type: canonical.type,
    command: canonical.command ?? null,
    args: canonical.args ?? [],
    url: canonical.url ?? null,
    env: canonical.env ? Object.fromEntries(Object.entries(canonical.env).sort(([a], [b]) => a.localeCompare(b))) : {},
    headers: canonical.headers
      ? Object.fromEntries(Object.entries(canonical.headers).sort(([a], [b]) => a.localeCompare(b)))
      : {},
    enabled: canonical.enabled ?? null,
    tool_timeout_sec: canonical.tool_timeout_sec ?? null,
  });
  return `sha256:${crypto.createHash('sha256').update(normalized).digest('hex')}`;
}
