import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readMcpServers } from '../src/util/mcp-config-io.js';
import type { McpConfigSpec } from '../src/core/mcp-types.js';

let fixture: string;
let project: string;
let central: string;
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

beforeEach(async () => {
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-mcp-native-'));
  project = path.join(fixture, 'project');
  central = path.join(fixture, 'central');
  await fs.mkdir(project, { recursive: true });
  await fs.mkdir(path.join(central, 'mcp'), { recursive: true });
});

afterEach(async () => { await fs.rm(fixture, { recursive: true, force: true }); });

async function run(args: string[]) {
  const child = Bun.spawn([process.execPath, 'run', cli, 'mcp', ...args], {
    cwd: project,
    env: { ...process.env, HOME: path.join(fixture, 'home'), CODEX_HOME: path.join(fixture, 'home', '.codex'), APG_HOME: central },
    stdout: 'pipe', stderr: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { stdout, stderr, code };
}

describe('native MCP command integration', () => {
  for (const target of ['codex', 'antigravity', 'opencode'] as const) {
    it(`${target}: sync preserves native fields and collect uses the same canonical baseline`, async () => {
      const spec: McpConfigSpec = {
        configPath: path.join(project, target === 'codex' ? '.codex/config.toml' : target === 'antigravity' ? '.agents/mcp_config.json' : 'opencode.jsonc'),
        format: target === 'codex' ? 'toml' : target === 'opencode' ? 'jsonc' : 'json',
        serversKey: target === 'codex' ? 'mcp_servers' : target === 'opencode' ? 'mcp' : 'mcpServers', target,
      };
      await fs.mkdir(path.dirname(spec.configPath), { recursive: true });
      const raw = target === 'codex'
        ? '# Preserve model choice\nmodel = "test-model"\n[mcp_servers.demo]\ncommand = "old"\ncwd = "/tmp/work"\nenv_vars = ["TEST_TOKEN"]\nenabled_tools = ["read"]\n[mcp_servers.demo.oauth]\nclient_id = "test-client"\n'
        : target === 'opencode'
          ? '{ // Preserve model choice\n "model": "test-model", "mcp": {"demo": {"type":"local", "command":["old"], "cwd":"/tmp/work", "oauth":{"clientId":"test-client"}}}}'
          : '{"otherSetting":true,"mcpServers":{"demo":{"command":"old","cwd":"/tmp/work","oauth":{"clientId":"test-client"},"enabledTools":["read"]}}}';
      await fs.writeFile(spec.configPath, raw);
      const definition = { type: 'streamable-http', url: 'https://example.com/mcp', headers: { 'X-Test': '1' }, enabled: false, tool_timeout_sec: 45 };
      await fs.writeFile(path.join(central, 'mcp', 'demo.json'), JSON.stringify(definition));

      const synced = await run(['sync', 'demo', '-t', target, '--scope', 'local', '--force']);
      expect(synced.code).toBe(0);
      expect(synced.stdout).toContain('Synced:');
      const native = (await readMcpServers(spec)).demo!;
      expect(native.cwd).toBe('/tmp/work');
      expect(native.oauth).toEqual(target === 'codex' ? { client_id: 'test-client' } : { clientId: 'test-client' });
      expect(native.command).toBeUndefined();
      if (target === 'codex') {
        expect(native.env_vars).toEqual(['TEST_TOKEN']);
        expect(native.enabled_tools).toEqual(['read']);
        expect(native.http_headers).toEqual({ 'X-Test': '1' });
      } else if (target === 'antigravity') {
        expect(native.disabled).toBe(true);
        expect(native.serverUrl).toBe(definition.url);
        expect(native.enabledTools).toEqual(['read']);
      } else {
        expect(native.type).toBe('remote');
        expect(native.timeout).toBe(45000);
      }
      const second = await run(['sync', 'demo', '-t', target, '--scope', 'local']);
      expect(second.code).toBe(0);
      expect(second.stdout).toContain('Up-to-date:');

      const changed = (await fs.readFile(spec.configPath, 'utf8')).replace('https://example.com/mcp', 'https://changed.example/mcp');
      await fs.writeFile(spec.configPath, changed);
      const collected = await run(['collect', 'demo', '-t', target, '--scope', 'local']);
      expect(collected.code).toBe(0);
      expect(collected.stdout).toContain('Collected:');
      expect(JSON.parse(await fs.readFile(path.join(central, 'mcp', 'demo.json'), 'utf8'))).toEqual({ ...definition, url: 'https://changed.example/mcp' });
      expect((await run(['sync', 'demo', '-t', target, '--scope', 'local'])).code).toBe(0);
    });
  }

  it('invalid target configuration aborts sync and dry-run without writing', async () => {
    const configPath = path.join(project, 'opencode.jsonc');
    const raw = '{ // Broken config\n"mcp": {';
    await fs.writeFile(configPath, raw);
    await fs.writeFile(path.join(central, 'mcp', 'demo.json'), JSON.stringify({ command: 'new-command' }));
    for (const extra of [[], ['--dry-run']]) {
      const result = await run(['sync', 'demo', '-t', 'opencode', '--scope', 'local', '--force', ...extra]);
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain('Invalid MCP configuration');
      expect(await fs.readFile(configPath, 'utf8')).toBe(raw);
    }
  });

  it('invalid central configuration cannot be overwritten by collect --force', async () => {
    await fs.mkdir(path.join(project, '.agents'), { recursive: true });
    await fs.writeFile(path.join(project, '.agents', 'mcp_config.json'), JSON.stringify({ mcpServers: { demo: { command: 'test-command' } } }));
    const centralPath = path.join(central, 'mcp', 'demo.json');
    await fs.writeFile(centralPath, 'broken json');
    const result = await run(['collect', 'demo', '-t', 'antigravity', '--scope', 'local', '--force']);
    expect(result.code).not.toBe(0);
    expect(await fs.readFile(centralPath, 'utf8')).toBe('broken json');
  });

  for (const target of ['antigravity', 'opencode', 'qodercli'] as const) {
    it(`${target}: explicitly imports legacy configuration without moving or rewriting it`, async () => {
      const scope = target === 'antigravity' ? 'global' : 'local';
      const legacyPath = target === 'antigravity'
        ? path.join(fixture, 'home', '.gemini', 'antigravity', 'mcp_config.json')
        : path.join(project, target === 'opencode' ? '.opencode/mcp.json' : '.qoder/settings.json');
      await fs.mkdir(path.dirname(legacyPath), { recursive: true });
      const original = JSON.stringify({ other: true, mcpServers: { legacyDemo: { command: 'legacy-command', args: ['--read'] } } });
      await fs.writeFile(legacyPath, original);
      const args = ['collect', 'legacyDemo', '-t', target, '--scope', scope, '--legacy'];
      const preview = await run([...args, '--dry-run']);
      expect(preview.code).toBe(0);
      expect(preview.stdout).toContain('[legacy]');
      expect(await fs.exists(path.join(central, 'mcp', 'legacyDemo.json'))).toBe(false);
      const result = await run(args);
      expect(result.code).toBe(0);
      expect(JSON.parse(await fs.readFile(path.join(central, 'mcp', 'legacyDemo.json'), 'utf8'))).toEqual({ type: 'stdio', command: 'legacy-command', args: ['--read'] });
      expect(await fs.readFile(legacyPath, 'utf8')).toBe(original);
      const registry = JSON.parse(await fs.readFile(path.join(central, 'registry.json'), 'utf8'));
      expect(await fs.realpath(registry.mcp.legacyDemo.source.from.configPath)).toBe(await fs.realpath(legacyPath));
      expect(registry.mcp.legacyDemo.source.from.schema).toBe('legacy');
      await fs.writeFile(legacyPath, original.replace('legacy-command', 'changed-command'));
      project = path.join(fixture, 'another-project');
      await fs.mkdir(project);
      expect((await run(['update', 'legacyDemo'])).code).toBe(0);
      expect(JSON.parse(await fs.readFile(path.join(central, 'mcp', 'legacyDemo.json'), 'utf8')).command).toBe('changed-command');
    });
  }

  it('malformed legacy configuration aborts collection without creating a central definition', async () => {
    const legacyPath = path.join(project, '.opencode', 'mcp.json');
    await fs.mkdir(path.dirname(legacyPath), { recursive: true });
    const raw = '{ invalid legacy';
    await fs.writeFile(legacyPath, raw);
    const result = await run(['collect', 'demo', '-t', 'opencode', '--scope', 'local', '--legacy', '--force']);
    expect(result.code).not.toBe(0);
    expect(await fs.readFile(legacyPath, 'utf8')).toBe(raw);
    expect(await fs.exists(path.join(central, 'mcp', 'demo.json'))).toBe(false);
  });

  it('manages shared Qoder target paths once', async () => {
    await fs.writeFile(path.join(central, 'mcp', 'demo.json'), JSON.stringify({ command: 'test-command' }));
    const result = await run(['sync', 'demo', '-t', 'qoder,qodercli', '--scope', 'local']);
    expect(result.code).toBe(0);
    expect(result.stdout.match(/Synced:/g)?.length).toBe(1);
  });

  it('an explicitly unsupported legacy SSE sync fails without creating a native config', async () => {
    await fs.writeFile(path.join(central, 'mcp', 'demo.json'), JSON.stringify({ type: 'sse', url: 'https://example.com/sse' }));
    const result = await run(['sync', 'demo', '-t', 'codex', '--scope', 'local', '--force']);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('does not support');
    expect(await fs.exists(path.join(project, '.codex', 'config.toml'))).toBe(false);
  });
});
