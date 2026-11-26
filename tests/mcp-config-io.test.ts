import { describe, expect, it, beforeEach, afterEach, spyOn } from 'bun:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { readMcpServers, writeMcpServer, removeMcpServer } from '../src/util/mcp-config-io.js';
import type { McpConfigSpec, McpServerDef } from '../src/core/mcp-types.js';

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'apg-mcp-io-test-'));
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

const stdioDef: McpServerDef = {
  type: 'stdio',
  command: 'npx',
  args: ['-y', 'tavily-mcp@0.1.4'],
  env: { TAVILY_API_KEY: 'tvly-test' },
};

const sseDef: McpServerDef = {
  type: 'sse',
  url: 'https://mcp.deepwiki.com/sse',
};

// ─── JSON 格式测试 ──────────────────────────────────────────────────────

describe('mcp-config-io (JSON)', () => {
  function jsonSpec(filename = 'mcp.json'): McpConfigSpec {
    return { configPath: path.join(tmpDir, filename), format: 'json', serversKey: 'mcpServers' };
  }

  describe('readMcpServers', () => {
    it('文件不存在时返回空对象', async () => {
      const result = await readMcpServers(jsonSpec());
      expect(result).toEqual({});
    });

    it('应读取已有的 MCP 服务器定义', async () => {
      const config = { mcpServers: { tavily: stdioDef, deepwiki: sseDef } };
      await fs.writeFile(jsonSpec().configPath, JSON.stringify(config), 'utf8');
      const result = await readMcpServers(jsonSpec());
      expect(result).toEqual({ tavily: stdioDef, deepwiki: sseDef });
    });

    it('无 mcpServers 键时返回空对象', async () => {
      await fs.writeFile(jsonSpec().configPath, JSON.stringify({ other: 'data' }), 'utf8');
      const result = await readMcpServers(jsonSpec());
      expect(result).toEqual({});
    });

    it('无效 JSON 时明确失败并保留原配置', async () => {
      await fs.writeFile(jsonSpec().configPath, 'not json!!!', 'utf8');
      await expect(readMcpServers(jsonSpec())).rejects.toThrow('MCP configuration');
      await expect(writeMcpServer(jsonSpec(), 'tavily', stdioDef)).rejects.toThrow('MCP configuration');
      await expect(removeMcpServer(jsonSpec(), 'tavily')).rejects.toThrow('MCP configuration');
      expect(await fs.readFile(jsonSpec().configPath, 'utf8')).toBe('not json!!!');
    });

    it('拒绝无效根对象和服务器映射', async () => {
      for (const raw of ['[]', 'null', '{"mcpServers":[]}', '{"mcpServers":{"test":null}}']) {
        await fs.writeFile(jsonSpec().configPath, raw, 'utf8');
        await expect(writeMcpServer(jsonSpec(), 'tavily', stdioDef)).rejects.toThrow('MCP configuration');
        expect(await fs.readFile(jsonSpec().configPath, 'utf8')).toBe(raw);
      }
    });

    it('读取目录错误不能当作缺失配置', async () => {
      await fs.mkdir(jsonSpec().configPath);
      await expect(readMcpServers(jsonSpec())).rejects.toThrow('MCP configuration');
    });
  });

  describe('writeMcpServer', () => {
    it('应创建新配置文件并写入服务器', async () => {
      await writeMcpServer(jsonSpec(), 'tavily', stdioDef);
      const raw = await fs.readFile(jsonSpec().configPath, 'utf8');
      const config = JSON.parse(raw);
      expect(config.mcpServers.tavily).toEqual(stdioDef);
    });

    it('应保留已有的其他服务器', async () => {
      await writeMcpServer(jsonSpec(), 'tavily', stdioDef);
      await writeMcpServer(jsonSpec(), 'deepwiki', sseDef);
      const raw = await fs.readFile(jsonSpec().configPath, 'utf8');
      const config = JSON.parse(raw);
      expect(config.mcpServers.tavily).toEqual(stdioDef);
      expect(config.mcpServers.deepwiki).toEqual(sseDef);
    });

    it('应保留配置文件中的其他键', async () => {
      const existing = { otherSetting: true, mcpServers: {} };
      await fs.writeFile(jsonSpec().configPath, JSON.stringify(existing), 'utf8');
      await writeMcpServer(jsonSpec(), 'tavily', stdioDef);
      const raw = await fs.readFile(jsonSpec().configPath, 'utf8');
      const config = JSON.parse(raw);
      expect(config.otherSetting).toBe(true);
      expect(config.mcpServers.tavily).toEqual(stdioDef);
    });

    it('应覆盖同名服务器', async () => {
      await writeMcpServer(jsonSpec(), 'tavily', stdioDef);
      await writeMcpServer(jsonSpec(), 'tavily', sseDef);
      const raw = await fs.readFile(jsonSpec().configPath, 'utf8');
      const config = JSON.parse(raw);
      expect(config.mcpServers.tavily).toEqual(sseDef);
    });
  });

  describe('removeMcpServer', () => {
    it('文件不存在时返回 false', async () => {
      const result = await removeMcpServer(jsonSpec(), 'tavily');
      expect(result).toBe(false);
    });

    it('服务器不存在时返回 false', async () => {
      const existing = { mcpServers: { other: sseDef } };
      await fs.writeFile(jsonSpec().configPath, JSON.stringify(existing), 'utf8');
      const result = await removeMcpServer(jsonSpec(), 'tavily');
      expect(result).toBe(false);
    });

    it('应删除指定服务器并保留其他', async () => {
      await writeMcpServer(jsonSpec(), 'tavily', stdioDef);
      await writeMcpServer(jsonSpec(), 'deepwiki', sseDef);
      const removed = await removeMcpServer(jsonSpec(), 'tavily');
      expect(removed).toBe(true);
      const raw = await fs.readFile(jsonSpec().configPath, 'utf8');
      const config = JSON.parse(raw);
      expect(config.mcpServers.tavily).toBeUndefined();
      expect(config.mcpServers.deepwiki).toEqual(sseDef);
    });
  });
});

// ─── TOML 格式测试 ──────────────────────────────────────────────────────

describe('mcp-config-io (TOML)', () => {
  function tomlSpec(filename = 'config.toml'): McpConfigSpec {
    return { configPath: path.join(tmpDir, filename), format: 'toml', serversKey: 'mcp_servers' };
  }

  describe('readMcpServers', () => {
    it('文件不存在时返回空对象', async () => {
      const result = await readMcpServers(tomlSpec());
      expect(result).toEqual({});
    });

    it('应读取 TOML 格式的 MCP 服务器定义', async () => {
      const tomlContent = [
        '[mcp_servers.tavily]',
        'command = "npx"',
        'args = ["-y", "tavily-mcp"]',
        'enabled = true',
        '',
        '[mcp_servers.tavily.env]',
        'TAVILY_API_KEY = "test-key"',
      ].join('\n');
      await fs.writeFile(tomlSpec().configPath, tomlContent, 'utf8');
      const result = await readMcpServers(tomlSpec());
      expect(result.tavily).toBeDefined();
      expect(result.tavily.command).toBe('npx');
      expect(result.tavily.args).toEqual(['-y', 'tavily-mcp']);
      expect(result.tavily.env).toEqual({ TAVILY_API_KEY: 'test-key' });
    });

    it('无 mcp_servers 节时返回空对象', async () => {
      await fs.writeFile(tomlSpec().configPath, 'other = "value"\n', 'utf8');
      const result = await readMcpServers(tomlSpec());
      expect(result).toEqual({});
    });
  });

  describe('writeMcpServer', () => {
    it('应创建新 TOML 配置文件', async () => {
      const def: McpServerDef = { command: 'npx', args: ['-y', 'pkg'], enabled: true };
      await writeMcpServer(tomlSpec(), 'test', def);
      const raw = await fs.readFile(tomlSpec().configPath, 'utf8');
      expect(raw).toContain('[mcp_servers.test]');
      expect(raw).toContain('command = "npx"');
    });

    it('应保留 TOML 文件中的其他配置', async () => {
      const existing = 'model = "gpt-4"\nsandbox = true\n';
      await fs.writeFile(tomlSpec().configPath, existing, 'utf8');
      const def: McpServerDef = { command: 'npx', args: ['-y', 'pkg'] };
      await writeMcpServer(tomlSpec(), 'test', def);
      const raw = await fs.readFile(tomlSpec().configPath, 'utf8');
      // smol-toml round-trip：其他键应保留
      expect(raw).toContain('model = "gpt-4"');
      expect(raw).toContain('[mcp_servers.test]');
    });

    it('应添加多个服务器', async () => {
      const def1: McpServerDef = { command: 'npx', args: ['-y', 'pkg1'] };
      const def2: McpServerDef = { url: 'https://example.com/sse' };
      await writeMcpServer(tomlSpec(), 'server1', def1);
      await writeMcpServer(tomlSpec(), 'server2', def2);
      const result = await readMcpServers(tomlSpec());
      expect(result.server1.command).toBe('npx');
      expect(result.server2.url).toBe('https://example.com/sse');
    });

    it('updates only the selected Codex server and preserves native fields and other comments', async () => {
      const spec = { ...tomlSpec(), target: 'codex' as const };
      const raw = `# Keep user settings\nmodel = "test-model"\n
[mcp_servers.test]
command = "old-command"
cwd = "/tmp/work"
env_vars = ["TEST_TOKEN"]
enabled_tools = ["read"]

[mcp_servers.test.oauth]
client_id = "test-client"

# Keep this other server comment
[mcp_servers.other]
command = "other-command"

# Keep project trust comment
[projects."/tmp/project"]
trust_level = "trusted"
`;
      await fs.writeFile(spec.configPath, raw);
      await writeMcpServer(spec, 'test', { url: 'https://example.com/mcp', http_headers: { A: '1' } });
      const updated = await fs.readFile(spec.configPath, 'utf8');
      expect(updated).toContain('# Keep user settings');
      expect(updated).toContain('# Keep this other server comment');
      expect(updated).toContain('# Keep project trust comment');
      const servers = await readMcpServers(spec);
      expect(servers.test).toEqual({ url: 'https://example.com/mcp', http_headers: { A: '1' }, cwd: '/tmp/work', env_vars: ['TEST_TOKEN'], enabled_tools: ['read'], oauth: { client_id: 'test-client' } });
      expect(servers.other.command).toBe('other-command');
    });

    it('rejects malformed TOML without changing the file', async () => {
      const raw = '[mcp_servers.test\ncommand = "broken"';
      await fs.writeFile(tomlSpec().configPath, raw);
      await expect(writeMcpServer(tomlSpec(), 'test', stdioDef)).rejects.toThrow('MCP configuration');
      expect(await fs.readFile(tomlSpec().configPath, 'utf8')).toBe(raw);
    });
  });

  describe('removeMcpServer', () => {
    it('应删除指定服务器', async () => {
      const def1: McpServerDef = { command: 'npx', args: ['-y', 'pkg1'] };
      const def2: McpServerDef = { url: 'https://example.com/sse' };
      await writeMcpServer(tomlSpec(), 'server1', def1);
      await writeMcpServer(tomlSpec(), 'server2', def2);
      const removed = await removeMcpServer(tomlSpec(), 'server1');
      expect(removed).toBe(true);
      const result = await readMcpServers(tomlSpec());
      expect(result.server1).toBeUndefined();
      expect(result.server2).toBeDefined();
    });
  });
});

// ─── 跨格式一致性测试 ──────────────────────────────────────────────────

describe('mcp-config-io (cross-format consistency)', () => {
  it('JSON 和 TOML 的 read-write-read 应一致', async () => {
    const jsonSpec: McpConfigSpec = { configPath: path.join(tmpDir, 'test.json'), format: 'json', serversKey: 'mcpServers' };
    const tomlSpecObj: McpConfigSpec = { configPath: path.join(tmpDir, 'test.toml'), format: 'toml', serversKey: 'mcp_servers' };

    const def: McpServerDef = { command: 'npx', args: ['-y', 'test-pkg'] };

    await writeMcpServer(jsonSpec, 'test', def);
    await writeMcpServer(tomlSpecObj, 'test', def);

    const jsonResult = await readMcpServers(jsonSpec);
    const tomlResult = await readMcpServers(tomlSpecObj);

    expect(jsonResult.test.command).toBe(tomlResult.test.command);
    expect(jsonResult.test.args).toEqual(tomlResult.test.args);
  });
});

describe('mcp-config-io (native JSONC)', () => {
  it('retains an existing file mode and symlink target', async () => {
    const actual = path.join(tmpDir, 'actual.json');
    const configPath = path.join(tmpDir, 'linked.json');
    await fs.writeFile(actual, '{}', { mode: 0o600 });
    await fs.symlink(actual, configPath);
    await writeMcpServer({ configPath, format: 'json', serversKey: 'mcpServers' }, 'demo', stdioDef);
    expect((await fs.lstat(configPath)).isSymbolicLink()).toBe(true);
    expect((await fs.stat(actual)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await fs.readFile(actual, 'utf8')).mcpServers.demo).toEqual(stdioDef);
  });
  it('updates managed fields while preserving comments and native settings', async () => {
    const spec: McpConfigSpec = {
      configPath: path.join(tmpDir, 'opencode.jsonc'), format: 'jsonc', serversKey: 'mcp', target: 'opencode',
    };
    const raw = `{
      // Keep this model choice
      "model": "test-model",
      "mcp": {
        "test": {
          "type": "remote",
          "url": "https://old.example/mcp",
          // Keep manual OAuth setup
          "oauth": { "clientId": "test-client" },
          "timeout": 5000,
        },
        // Another server must not change
        "other": { "type": "local", "command": ["test-command"] },
      },
    }`;
    await fs.writeFile(spec.configPath, raw);
    await writeMcpServer(spec, 'test', { type: 'local', command: ['new-command'], environment: { A: '1' } });
    const updated = await fs.readFile(spec.configPath, 'utf8');
    expect(updated).toContain('// Keep this model choice');
    expect(updated).toContain('// Keep manual OAuth setup');
    expect(updated).toContain('// Another server must not change');
    const servers = await readMcpServers(spec);
    expect(servers.test).toEqual({ type: 'local', command: ['new-command'], environment: { A: '1' }, oauth: { clientId: 'test-client' } });
    expect(servers.other).toEqual({ type: 'local', command: ['test-command'] });
    await removeMcpServer(spec, 'test');
    expect((await readMcpServers(spec)).other).toBeDefined();
    expect(await fs.readFile(spec.configPath, 'utf8')).toContain('// Keep this model choice');
  });

  it('does not rewrite invalid JSONC', async () => {
    const spec: McpConfigSpec = { configPath: path.join(tmpDir, 'bad.jsonc'), format: 'jsonc', serversKey: 'mcp' };
    const raw = '{ // valid comment\n "mcp": { broken } }';
    await fs.writeFile(spec.configPath, raw);
    await expect(writeMcpServer(spec, 'test', stdioDef)).rejects.toThrow('MCP configuration');
    expect(await fs.readFile(spec.configPath, 'utf8')).toBe(raw);
  });
});

describe('mcp-config-io concurrent writes', () => {
  it('identifies a retained lock without changing the configuration or deleting the lock', async () => {
    const configPath = path.join(await fs.realpath(tmpDir), 'retained-lock.json');
    const spec: McpConfigSpec = { configPath, format: 'json', serversKey: 'mcpServers' };
    const raw = '{"mcpServers":{"original":{"command":"keep"}}}';
    const lockPath = configPath + '.ap-mcp.lock';
    await fs.writeFile(configPath, raw);
    await fs.writeFile(lockPath, 'previous-owner\n');
    await expect(writeMcpServer(spec, 'alpha', { command: 'alpha' })).rejects.toThrow('Lock file: ' + lockPath);
    await expect(removeMcpServer(spec, 'original')).rejects.toThrow('confirm no AP operation is running');
    expect(await fs.readFile(configPath, 'utf8')).toBe(raw);
    expect(await fs.readFile(lockPath, 'utf8')).toBe('previous-owner\n');
  });

  for (const existing of [false, true]) {
    it(`${existing ? 'existing' : 'new'} configurations never lose a successful concurrent write`, async () => {
      const spec: McpConfigSpec = { configPath: path.join(tmpDir, 'concurrent.json'), format: 'json', serversKey: 'mcpServers' };
      if (existing) await fs.writeFile(spec.configPath, '{"clientSetting":true,"mcpServers":{"original":{"command":"keep"}}}');
      const names = ['alpha', 'beta'];
      const results = await Promise.allSettled(names.map((name) => writeMcpServer(spec, name, { command: name })));
      const servers = await readMcpServers(spec);
      expect(results.some((result) => result.status === 'fulfilled')).toBe(true);
      for (let i = 0; i < results.length; i++) {
        if (results[i]!.status === 'fulfilled') expect(servers[names[i]!]!.command).toBe(names[i]);
        else expect((results[i] as PromiseRejectedResult).reason.message).toMatch(/being updated|changed while updating/);
      }
      if (existing) expect(servers.original).toEqual({ command: 'keep' });
    });
  }

  it('does not overwrite a client-created configuration during first creation', async () => {
    const spec: McpConfigSpec = { configPath: path.join(tmpDir, 'client-race.json'), format: 'json', serversKey: 'mcpServers' };
    const originalWrite = fs.writeFile.bind(fs);
    const clientConfig = '{"clientSetting":true,"mcpServers":{"client":{"command":"keep"}}}';
    const mock = spyOn(fs, 'writeFile').mockImplementation(async (...args) => {
      await originalWrite(...args);
      if (String(args[0]).startsWith(spec.configPath + '.tmp-')) await originalWrite(spec.configPath, clientConfig);
    });
    try {
      await expect(writeMcpServer(spec, 'alpha', { command: 'alpha' })).rejects.toThrow('changed while updating');
      expect(await fs.readFile(spec.configPath, 'utf8')).toBe(clientConfig);
    } finally { mock.mockRestore(); }
  });

  it('rechecks an existing configuration after writing the temporary file', async () => {
    const configPath = await fs.realpath(tmpDir) + '/existing-client-race.json';
    const spec: McpConfigSpec = { configPath, format: 'json', serversKey: 'mcpServers' };
    await fs.writeFile(configPath, '{"mcpServers":{}}');
    const originalWrite = fs.writeFile.bind(fs);
    const clientConfig = '{"clientSetting":true,"mcpServers":{"client":{"command":"keep"}}}';
    const mock = spyOn(fs, 'writeFile').mockImplementation(async (...args) => {
      await originalWrite(...args);
      if (String(args[0]).startsWith(configPath + '.tmp-')) await originalWrite(configPath, clientConfig);
    });
    try {
      await expect(writeMcpServer(spec, 'alpha', { command: 'alpha' })).rejects.toThrow('changed while updating');
      expect(await fs.readFile(configPath, 'utf8')).toBe(clientConfig);
      expect(await fs.exists(configPath + '.ap-mcp.lock')).toBe(false);
    } finally { mock.mockRestore(); }
  });

  for (const existing of [false, true]) {
    it(`protects ${existing ? 'existing' : 'new'} configurations across separate AP processes`, async () => {
      const spec: McpConfigSpec = { configPath: path.join(tmpDir, 'process-race.json'), format: 'json', serversKey: 'mcpServers' };
      if (existing) await fs.writeFile(spec.configPath, '{"mcpServers":{"original":{"command":"keep"}}}');
      const modulePath = fileURLToPath(new URL('../src/util/mcp-config-io.ts', import.meta.url));
      const names = ['alpha', 'beta', 'gamma', 'delta'];
      const results = await Promise.all(names.map(async (name) => {
        const code = `import { writeMcpServer } from ${JSON.stringify(modulePath)}; await writeMcpServer(JSON.parse(process.env.TEST_MCP_SPEC), process.env.TEST_MCP_NAME, {command:process.env.TEST_MCP_NAME});`;
        const child = Bun.spawn([process.execPath, '-e', code], {
          env: { ...process.env, TEST_MCP_SPEC: JSON.stringify(spec), TEST_MCP_NAME: name }, stdout: 'pipe', stderr: 'pipe',
        });
        const [status, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
        return { name, status, stderr };
      }));
      const servers = await readMcpServers(spec);
      expect(results.some((result) => result.status === 0)).toBe(true);
      for (const result of results) {
        if (result.status === 0) expect(servers[result.name]?.command).toBe(result.name);
        else expect(result.stderr).toContain('being updated');
      }
      if (existing) expect(servers.original).toEqual({ command: 'keep' });
      expect(await fs.exists(spec.configPath + '.ap-mcp.lock')).toBe(false);
    });
  }
});
