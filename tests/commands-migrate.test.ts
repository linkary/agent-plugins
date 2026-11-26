import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import { runCli } from '../src/runner/cli.js';
import { cmdCommandsSync } from '../src/commands/commands/sync.js';
import { cmdCommandsCollect } from '../src/commands/commands/collect.js';

let fixture: string;
let previousApgHome: string | undefined;
let previousLegacyHome: string | undefined;

beforeEach(async () => {
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-command-migration-'));
  previousApgHome = process.env.APG_HOME;
  previousLegacyHome = process.env.AGENT_PLUGINS_HOME;
  process.env.APG_HOME = path.join(fixture, 'central');
  delete process.env.AGENT_PLUGINS_HOME;
});

afterEach(async () => {
  if (previousApgHome === undefined) delete process.env.APG_HOME;
  else process.env.APG_HOME = previousApgHome;
  if (previousLegacyHome === undefined) delete process.env.AGENT_PLUGINS_HOME;
  else process.env.AGENT_PLUGINS_HOME = previousLegacyHome;
  await fs.rm(fixture, { recursive: true, force: true });
});

async function centralCommand(content: string) {
  const dir = path.join(process.env.APG_HOME!, 'commands');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'deploy.md'), content);
}

describe('commands migration', () => {
  it('rejects retired Antigravity workflow writes before creating a target directory', async () => {
    await centralCommand('# Deploy\nRun deployment.\n');
    const project = path.join(fixture, 'project');
    await fs.mkdir(project);
    expect(await cmdCommandsSync(['deploy'], { target: 'antigravity', scope: 'local', force: true }, { cwd: project })).toBe(1);
    expect(await fs.exists(path.join(project, '.agent', 'workflows'))).toBe(false);
  });

  it('keeps explicit legacy collection and converts its body to a real central skill', async () => {
    const project = path.join(fixture, 'project');
    const workflows = path.join(project, '.agent', 'workflows');
    await fs.mkdir(workflows, { recursive: true });
    const original = '---\ndescription: Deploy to staging\n---\n# Deploy\nRead references/config.json.\n';
    await fs.writeFile(path.join(workflows, 'deploy.md'), original);
    expect(await cmdCommandsCollect(['deploy'], { target: 'antigravity', scope: 'local' }, { cwd: project })).toBe(0);
    expect(await runCli(['commands', 'migrate', 'deploy', '--target', 'antigravity'], { cwd: project })).toBe(0);
    const skill = await fs.readFile(path.join(process.env.APG_HOME!, 'skills', 'deploy', 'SKILL.md'), 'utf8');
    expect(skill).toContain('name: deploy');
    expect(skill).toContain('description: "Deploy to staging"');
    expect(skill).toContain('# Deploy\nRead references/config.json.');
    expect(await fs.readFile(path.join(workflows, 'deploy.md'), 'utf8')).toBe(original);
    expect(await fs.readFile(path.join(process.env.APG_HOME!, 'commands', 'deploy.md'), 'utf8')).toBe(original);
  });

  it('copies directory resources without changing their relative references', async () => {
    const command = path.join(process.env.APG_HOME!, 'commands', 'deploy');
    await fs.mkdir(path.join(command, 'references'), { recursive: true });
    await fs.writeFile(path.join(command, 'deploy.md'), '# Deploy\nRead references/config.json.\n');
    await fs.writeFile(path.join(command, 'references', 'config.json'), '{"environment":"staging"}');
    expect(await runCli(['commands', 'migrate', 'deploy', '--target', 'antigravity'], { cwd: fixture })).toBe(0);
    expect(await fs.readFile(path.join(process.env.APG_HOME!, 'skills', 'deploy', 'references', 'config.json'), 'utf8')).toBe('{"environment":"staging"}');
  });

  it('keeps a multiline YAML description instead of replacing it with a block marker', async () => {
    await centralCommand('---\ndescription: >-\n  Deploy the staging service\n  after running validation.\n---\n# Deploy\nRun deployment.\n');
    expect(await runCli(['commands', 'migrate', 'deploy', '--target', 'antigravity'], { cwd: fixture })).toBe(0);
    const skill = await fs.readFile(path.join(process.env.APG_HOME!, 'skills', 'deploy', 'SKILL.md'), 'utf8');
    const header = skill.match(/^---\n([\s\S]*?)\n---/)![1]!;
    expect(parse(header).description).toBe('Deploy the staging service after running validation.');
  });

  it('rejects escaping file resources before creating the skill', async () => {
    await centralCommand('---\ndescription: Deploy\nresources:\n  - ../outside.txt\n---\nRun deployment.\n');
    await fs.writeFile(path.join(process.env.APG_HOME!, 'outside.txt'), 'Outside command resources');
    expect(await runCli(['commands', 'migrate', 'deploy', '--target', 'antigravity'], { cwd: fixture })).toBe(1);
    expect(await fs.exists(path.join(process.env.APG_HOME!, 'skills', 'deploy'))).toBe(false);
  });

  it('does not persist a migration preview', async () => {
    await centralCommand('# Deploy\nRun deployment.\n');
    expect(await runCli(['commands', 'migrate', 'deploy', '--target', 'antigravity', '--dry-run'], { cwd: fixture })).toBe(0);
    expect(await fs.exists(path.join(process.env.APG_HOME!, 'skills'))).toBe(false);
  });

  it('requires explicit acceptance of metadata loss and preserves existing skills', async () => {
    await centralCommand('---\ndescription: Deploy\nallowed-tools: Bash\n---\nRun deployment.\n');
    expect(await runCli(['commands', 'migrate', 'deploy', '--target', 'antigravity'], { cwd: fixture })).toBe(1);
    expect(await fs.exists(path.join(process.env.APG_HOME!, 'skills', 'deploy'))).toBe(false);
    expect(await runCli(['commands', 'migrate', 'deploy', '--target', 'antigravity', '--force'], { cwd: fixture })).toBe(0);
    await centralCommand('# New deploy\nChanged deployment.\n');
    const skill = path.join(process.env.APG_HOME!, 'skills', 'deploy', 'SKILL.md');
    const original = await fs.readFile(skill, 'utf8');
    expect(await runCli(['commands', 'migrate', 'deploy', '--target', 'antigravity'], { cwd: fixture })).toBe(1);
    expect(await fs.readFile(skill, 'utf8')).toBe(original);
  });

  it('preserves explicit invocation policy for Cursor and Codex command migrations', async () => {
    await centralCommand('# Deploy\nRun deployment.\n');
    expect(await runCli(['commands', 'migrate', 'deploy', '--target', 'cursor'], { cwd: fixture })).toBe(0);
    const skill = path.join(process.env.APG_HOME!, 'skills', 'deploy');
    expect(await fs.readFile(path.join(skill, 'SKILL.md'), 'utf8')).toContain('disable-model-invocation: true');
    expect(await runCli(['commands', 'migrate', 'deploy', '--target', 'codex', '--force'], { cwd: fixture })).toBe(0);
    expect(await fs.readFile(path.join(skill, 'agents', 'openai.yaml'), 'utf8')).toContain('allow_implicit_invocation: false');
  });
});
