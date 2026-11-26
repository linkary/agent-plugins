import { describe, expect, it } from 'bun:test';
import { parse } from 'smol-toml';
import { editTomlMcpServer } from '../src/util/mcp-toml-edit.js';

describe('MCP TOML local edits', () => {
  it('recognizes quoted server names without altering table-looking multiline instructions', () => {
    const instructions = 'developer_instructions = """\n[mcp_servers.fake]\nDo not edit this text.\n"""\n';
    const raw = instructions + '[mcp_servers."demo.with.dot"]\ncommand = "old"\n\n# Preserve other server\n[mcp_servers.other]\ncommand = "other"\n';
    const updated = editTomlMcpServer(raw, 'mcp_servers', 'demo.with.dot', { command: 'new' });
    expect(updated).toStartWith(instructions);
    expect(updated).toContain('# Preserve other server');
    expect((parse(updated).mcp_servers as Record<string, {command: string}>)['demo.with.dot']!.command).toBe('new');
  });

  it('rejects inline server maps instead of reformatting unrelated settings', () => {
    expect(() => editTomlMcpServer('model = "test"\nmcp_servers = { demo = { command = "old" } }\n', 'mcp_servers', 'demo', { command: 'new' }))
      .toThrow('Cannot safely edit inline MCP TOML');
    expect(() => editTomlMcpServer('[mcp_servers]\ndemo = { command = "old" }\n', 'mcp_servers', 'demo', { command: 'new' }))
      .toThrow('Cannot safely edit inline MCP TOML');
  });
});
