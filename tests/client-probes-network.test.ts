import { describe, expect, test } from 'bun:test';
import { parseSystemProxy, resolveProbeNetwork } from '../scripts/client-probes/network.js';
const run = async () => ({ code: 0, stdout: 'HTTPEnable : 1\nHTTPProxy : 127.0.0.1\nHTTPPort : 7890', stderr: '', timedOut: false, truncated: false });
describe('process-only proxy routing', () => {
  test('reads enabled macOS endpoints and rejects bad ports', () => {
    expect(parseSystemProxy('HTTPEnable : 0\nHTTPProxy : ignored\nHTTPPort : 7890')).toEqual({});
    expect(parseSystemProxy('HTTPSEnable : 1\nHTTPSProxy : ::1\nHTTPSPort : 7890')).toEqual({ https: 'http://[::1]:7890' });
    expect(() => parseSystemProxy('HTTPEnable : 1\nHTTPProxy : localhost\nHTTPPort : 65536')).toThrow();
  });
  test('system routing replaces stale env and bypasses local observers', async () => {
    const result = await resolveProbeNetwork('system', run, { ALL_PROXY: 'http://old:8888', NO_PROXY: 'internal' }, 'darwin');
    expect(result.env.HTTPS_PROXY).toBe('http://127.0.0.1:7890');
    expect(result.env.ALL_PROXY).toBeUndefined();
    expect(result.env.no_proxy).toBe('internal,127.0.0.1,localhost,::1');
    expect(result.summary.endpoints).toEqual([{ protocol: 'http', host: '127.0.0.1', port: '7890', authenticated: false }]);
    expect(result.env.HOME).toBeUndefined();
  });
  test('never reports proxy credentials or silently falls back to direct', async () => {
    const result = await resolveProbeNetwork('http://secret:password@127.0.0.1:7890', run, {});
    expect(JSON.stringify(result.summary)).not.toMatch(/secret|password/);
    expect(result.summary.endpoints[0].authenticated).toBe(true);
    await expect(resolveProbeNetwork('system', async () => ({ ...await run(), stdout: '' }), {}, 'darwin')).rejects.toThrow('No enabled');
    await expect(resolveProbeNetwork('http://user:secret@host/path', run, {})).rejects.toThrow('raw value omitted');
  });
  test('direct clears all inherited proxy variants; environment keeps routing', async () => {
    const env = { HTTP_PROXY: 'http://127.0.0.1:7890', all_proxy: 'socks5://localhost:7890' };
    expect((await resolveProbeNetwork('direct', run, env)).summary.endpoints).toEqual([]);
    expect((await resolveProbeNetwork('environment', run, env)).summary.endpoints).toHaveLength(2);
  });
});
