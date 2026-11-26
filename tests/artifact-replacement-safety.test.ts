import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const cli = path.resolve(import.meta.dir, '../src/cli.ts');
let fixture: string;
let central: string;

async function write(file: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
}

async function canonicalAgent(dir: string, name: string): Promise<void> {
  await write(path.join(dir, 'agent.toml'), `name = "${name}"\n`);
  await write(path.join(dir, 'prompt.md'), `${name} prompt\n`);
  await write(path.join(dir, 'resources', 'keep.txt'), `${name} resource\n`);
}

async function snapshot(): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  async function visit(dir: string): Promise<void> {
    for (const entry of (await fs.readdir(dir)).sort()) {
      if (dir === fixture && entry === 'home') continue;
      const file = path.join(dir, entry);
      const relative = path.relative(fixture, file);
      const stat = await fs.lstat(file);
      if (stat.isSymbolicLink()) result[relative] = `link:${await fs.readlink(file)}`;
      else if (stat.isDirectory()) {
        result[relative] = 'directory';
        await visit(file);
      } else result[relative] = (await fs.readFile(file)).toString('base64');
    }
  }
  await visit(fixture);
  return result;
}

function run(args: string[], cwd = fixture) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 15_000,
    env: { ...process.env, HOME: path.join(fixture, 'home'), APG_HOME: central, AGENT_PLUGINS_HOME: central },
  });
  if (result.error) throw result.error;
  return result;
}

async function expectSafeRejection(args: string[], cwd = fixture): Promise<void> {
  const before = await snapshot();
  const result = run(args, cwd);
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(/overlap|directory/);
  expect(await snapshot()).toEqual(before);
}

beforeEach(async () => {
  fixture = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ap-artifact-replacement-')));
  central = path.join(fixture, 'central');
  await canonicalAgent(path.join(central, 'agents', 'kept-agent'), 'kept-agent');
  await write(path.join(central, 'commands', 'kept-command.md'), 'kept command\n');
  await write(path.join(central, 'commands', 'kept-command', 'keep.txt'), 'kept command resource\n');
  await write(path.join(central, 'registry.json'), JSON.stringify({ version: 1, skills: {}, agents: {}, commands: {}, repos: {} }));
});

afterEach(async () => {
  await fs.rm(fixture, { recursive: true, force: true });
});

describe('agent and command replacement safety', () => {
  it('rejects agents add . --force when its destination links to the agents root', async () => {
    const agents = path.join(central, 'agents');
    // Make the root a readable agent so comparison reaches the destructive writer.
    await canonicalAgent(agents, 'root-agent');
    const source = path.join(fixture, 'source', 'aliren');
    await write(path.join(source, 'AGENT.md'), '# New Agent\n');
    await write(path.join(source, 'docs', 'source.txt'), 'source resource\n');
    await fs.symlink(agents, path.join(agents, 'aliren'));
    await expectSafeRejection(['agents', 'add', '.', '--force'], source);
  });

  it('rejects replacing a canonical agent with itself before deleting resources', async () => {
    const source = path.join(central, 'agents', 'aliren');
    await canonicalAgent(source, 'aliren');
    await expectSafeRejection(['agents', 'add', '.', '--force'], source);
  });

  it('rejects an agent source inside the directory being replaced', async () => {
    const destination = path.join(central, 'agents', 'aliren');
    await canonicalAgent(destination, 'old-agent');
    const source = path.join(destination, 'nested');
    await write(path.join(source, 'AGENT.md'), '# Nested Source\n');
    await write(path.join(source, 'docs', 'source.txt'), 'nested resource\n');
    await expectSafeRejection(['agents', 'add', source, '--name=aliren', '--force']);
  });

  it('rejects an agent destination containing the central agents root', async () => {
    await canonicalAgent(central, 'central-parent');
    const source = path.join(fixture, 'source', 'aliren');
    await write(path.join(source, 'AGENT.md'), '# Source Agent\n');
    await fs.symlink(central, path.join(central, 'agents', 'aliren'));
    await expectSafeRejection(['agents', 'add', '.', '--force'], source);
  });

  it('rejects commands add when its source resources alias destination resources', async () => {
    const commands = path.join(central, 'commands');
    const source = path.join(fixture, 'source');
    await write(path.join(commands, 'demo.md'), '# Old Command\n');
    await write(path.join(commands, 'demo', 'keep.txt'), 'resource to preserve\n');
    // Different Markdown ensures this reaches replacement instead of the identical shortcut.
    await write(path.join(source, 'demo.md'), '# New Command\n');
    await fs.symlink(path.join(commands, 'demo'), path.join(source, 'demo'));
    await expectSafeRejection(['commands', 'add', path.join(source, 'demo.md'), '--force']);
  });

  it('rejects a command collection whose source directories equal their destinations', async () => {
    const commands = path.join(central, 'commands');
    await write(path.join(commands, 'demo', 'index.md'), '# Directory Command\n');
    await write(path.join(commands, 'demo', 'keep.txt'), 'directory resource\n');
    await expectSafeRejection(['commands', 'add', commands, '--force']);
  });

  it('rejects a dry-run when command resources link to the entire commands root', async () => {
    const commands = path.join(central, 'commands');
    const source = path.join(fixture, 'source');
    await write(path.join(commands, 'demo.md'), '# Old Command\n');
    await write(path.join(source, 'demo.md'), '# New Command\n');
    await fs.symlink(commands, path.join(source, 'demo'));
    await expectSafeRejection(['commands', 'add', path.join(source, 'demo.md'), '--force', '--dry-run']);
  });
});
