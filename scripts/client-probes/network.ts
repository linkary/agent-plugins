import type { ProcessOptions, ProcessResult } from './types.js';

type Run = (file: string, args: string[], options?: ProcessOptions) => Promise<ProcessResult>;
export interface ProbeNetwork {
  env: Record<string, string | undefined>;
  summary: { mode: string; source: string; endpoints: Array<{ protocol: string; host: string; port: string; authenticated: boolean }> };
}
const keys = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy'];
const loopbackBypass = '127.0.0.1,localhost,::1';

/** scutil output contains no proxy credentials; only explicitly enabled HTTP(S) entries are used. */
export function parseSystemProxy(text: string): { http?: string; https?: string } {
  const fields = new Map<string, string>();
  for (const line of text.split('\n')) {
    const match = line.match(/^\s*(HTTPEnable|HTTPProxy|HTTPPort|HTTPSEnable|HTTPSProxy|HTTPSPort)\s*:\s*(\S+)\s*$/);
    if (match) fields.set(match[1], match[2]);
  }
  const result: { http?: string; https?: string } = {};
  for (const [prefix, key] of [['HTTP', 'http'], ['HTTPS', 'https']] as const) {
    const host = fields.get(`${prefix}Proxy`); const port = fields.get(`${prefix}Port`);
    if (fields.get(`${prefix}Enable`) !== '1' || !host || !port) continue;
    if (!/^[a-zA-Z0-9.:[\]-]+$/.test(host) || !/^\d+$/.test(port) || +port < 1 || +port > 65535) throw new Error('Invalid system proxy endpoint');
    result[key] = `http://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${port}`;
  }
  return result;
}
function endpoint(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('Invalid proxy URL; raw value omitted'); }
  if (!['http:', 'https:', 'socks5:', 'socks5h:'].includes(url.protocol) || url.pathname !== '/' && url.pathname !== '' || url.search || url.hash) throw new Error('Unsupported proxy URL; raw value omitted');
  return { protocol: url.protocol.slice(0, -1), host: url.hostname, port: url.port || (url.protocol === 'https:' ? '443' : url.protocol === 'http:' ? '80' : '1080'), authenticated: Boolean(url.username || url.password) };
}

/** Process-only routing. Never changes the OS proxy, HOME, or client configuration. */
export async function resolveProbeNetwork(mode: string, run: Run, environment = process.env, platform = process.platform): Promise<ProbeNetwork> {
  const env: ProbeNetwork['env'] = {};
  let source = mode;
  if (mode === 'direct') for (const key of keys) env[key] = undefined;
  else if (mode === 'environment') {
    for (const key of keys) env[key] = environment[key];
  } else if (mode === 'system') {
    if (platform !== 'darwin') throw new Error('System proxy discovery is implemented for macOS; use --proxy environment or an explicit proxy URL');
    const result = await run('/usr/sbin/scutil', ['--proxy'], { timeoutMs: 5000, maxOutputBytes: 16384 });
    if (result.code !== 0 || result.timedOut || result.truncated) throw new Error('Cannot read system proxy settings');
    const proxy = parseSystemProxy(result.stdout);
    if (!proxy.http && !proxy.https) throw new Error('No enabled system HTTP(S) proxy; refusing an implicit direct connection');
    for (const key of keys) env[key] = undefined;
    env.HTTP_PROXY = env.http_proxy = proxy.http ?? proxy.https;
    env.HTTPS_PROXY = env.https_proxy = proxy.https ?? proxy.http;
  } else {
    endpoint(mode); source = 'explicit';
    for (const key of keys) env[key] = mode;
  }
  env.NO_PROXY = env.no_proxy = [...new Set(`${environment.NO_PROXY ?? environment.no_proxy ?? ''},${loopbackBypass}`.split(',').filter(Boolean))].join(',');
  const values = [...new Set(keys.map(key => env[key]).filter((value): value is string => Boolean(value)))];
  return { env, summary: { mode: source, source: source === 'system' ? 'macOS scutil --proxy' : source, endpoints: values.map(endpoint) } };
}
