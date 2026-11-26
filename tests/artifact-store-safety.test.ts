import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getCentralSkillPath } from '../src/core/skill-store.js';
import { getCentralAgentPath } from '../src/core/agent-store.js';
import { getCentralCommandDir, getCentralCommandFile } from '../src/core/command-store.js';
import { isGitHubShorthand } from '../src/util/git-utils.js';

const cli = path.resolve(import.meta.dir, '../src/cli.ts');
let sandbox: string;

beforeEach(async () => {
  sandbox = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-artifact-safety-'));
});
afterEach(async () => {
  await fs.rm(sandbox, { recursive: true, force: true });
});

async function runCli(args: string[], cwd = sandbox) {
  const child = Bun.spawn([process.execPath, cli, ...args], {
    cwd,
    env: { ...process.env, APG_HOME: path.join(sandbox, 'central') },
    stdout: 'pipe', stderr: 'pipe',
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

describe('artifact store path safety', () => {
  it('rejects root, parent and multi-component names at every central path constructor', () => {
    for (const name of ['', ' ', '.', '..', '../skills', '../agents', '../commands', '/tmp/escape', 'a/b', 'a\\b', 'a\0b']) {
      expect(() => getCentralSkillPath(name)).toThrow('Invalid skill name');
      expect(() => getCentralAgentPath(name)).toThrow('Invalid agent name');
      expect(() => getCentralCommandDir(name)).toThrow('Invalid command name');
      expect(() => getCentralCommandFile(name)).toThrow('Invalid command name');
    }
  });

  it('distinguishes explicit relative paths from GitHub shorthand', () => {
    for (const source of ['./aliren', '../aliren', 'owner/.', 'owner/..']) {
      expect(isGitHubShorthand(source)).toBe(false);
    }
    expect(isGitHubShorthand('owner/repo')).toBe(true);
  });

  it('adds an agent from . without clearing sibling agents', async () => {
    const src = path.join(sandbox, 'source', 'aliren');
    const agents = path.join(sandbox, 'central', 'agents');
    await fs.mkdir(path.join(src, 'docs'), { recursive: true });
    await fs.writeFile(path.join(src, 'AGENT.md'), '---\nname: source-agent\n---\nPrompt\n');
    await fs.writeFile(path.join(src, 'docs', 'guide.md'), 'resource\n');
    await fs.mkdir(agents, { recursive: true });
    await fs.writeFile(path.join(agents, 'keep.md'), 'existing agent\n');

    const result = await runCli(['agents', 'add', '.', '--force'], src);

    expect(result.code).toBe(0);
    expect(await fs.readFile(path.join(agents, 'keep.md'), 'utf8')).toBe('existing agent\n');
    expect(await fs.readFile(path.join(agents, 'aliren', 'prompt.md'), 'utf8')).toBe('Prompt\n');
    expect(await fs.readFile(path.join(agents, 'aliren', 'resources', 'docs', 'guide.md'), 'utf8')).toBe('resource\n');
  });

  it('rejects direct target removal names before touching the target roots', async () => {
    const targetRoots = ['.agents/skills', '.claude/agents', '.claude/commands'];
    for (const root of targetRoots) {
      await fs.mkdir(path.join(sandbox, root), { recursive: true });
      await fs.writeFile(path.join(sandbox, root, 'keep.md'), 'keep\n');
    }
    for (const [group, target] of [['skills', 'agents'], ['agents', 'claude-code'], ['commands', 'claude-code']]) {
      const result = await runCli([group!, 'rm', '.', '--target', target!, '--scope', 'local']);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain('Invalid');
    }
    for (const root of targetRoots) {
      expect(await fs.readFile(path.join(sandbox, root, 'keep.md'), 'utf8')).toBe('keep\n');
    }
  });
});
