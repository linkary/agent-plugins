import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { cmdCommandsSync } from '../src/commands/commands/sync.js';
import { cmdCommandsRemove } from '../src/commands/commands/rm.js';
import { cmdCommandsCollect } from '../src/commands/commands/collect.js';

let fixture: string;
let previousHome: string | undefined;
let previousLegacyHome: string | undefined;

beforeEach(async () => {
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-command-binding-'));
  previousHome = process.env.APG_HOME;
  previousLegacyHome = process.env.AGENT_PLUGINS_HOME;
  process.env.APG_HOME = path.join(fixture, 'central');
  delete process.env.AGENT_PLUGINS_HOME;
  await fs.mkdir(path.join(process.env.APG_HOME, 'commands'), { recursive: true });
  await fs.writeFile(path.join(process.env.APG_HOME, 'commands', 'deploy.md'), '# Deploy\nVersion one.\n');
});

afterEach(async () => {
  if (previousHome === undefined) delete process.env.APG_HOME;
  else process.env.APG_HOME = previousHome;
  if (previousLegacyHome === undefined) delete process.env.AGENT_PLUGINS_HOME;
  else process.env.AGENT_PLUGINS_HOME = previousLegacyHome;
  await fs.rm(fixture, { recursive: true, force: true });
});

describe('commands destination bindings', () => {
  it('does not borrow history after a single command file link changes target', async () => {
    const project = path.join(fixture, 'project');
    const commands = path.join(project, '.cursor', 'commands');
    await fs.mkdir(commands, { recursive: true });
    const oldFile = path.join(fixture, 'old-command.md');
    const newFile = path.join(fixture, 'new-command.md');
    const previousContent = '# Deploy\nVersion one.\n';
    await fs.writeFile(oldFile, previousContent);
    await fs.writeFile(newFile, previousContent);
    const link = path.join(commands, 'deploy.md');
    await fs.symlink(oldFile, link);
    expect(await cmdCommandsSync(['deploy'], { target: 'cursor', scope: 'local' }, { cwd: project })).toBe(0);
    await fs.writeFile(path.join(process.env.APG_HOME!, 'commands', 'deploy.md'), '# Deploy\nVersion two.\n');
    await fs.unlink(link);
    await fs.symlink(newFile, link);
    expect(await cmdCommandsSync(['deploy'], { target: 'cursor', scope: 'local' }, { cwd: project })).toBe(1);
    expect(await fs.readlink(link)).toBe(newFile);
    expect(await fs.readFile(newFile, 'utf8')).toBe(previousContent);
  });

  it('does not collect a retargeted command file using another file baseline', async () => {
    const project = path.join(fixture, 'project');
    const commands = path.join(project, '.cursor', 'commands');
    await fs.mkdir(commands, { recursive: true });
    const oldFile = path.join(fixture, 'old-command.md');
    const newFile = path.join(fixture, 'new-command.md');
    const centralFile = path.join(process.env.APG_HOME!, 'commands', 'deploy.md');
    await fs.writeFile(oldFile, '# Deploy\nVersion one.\n');
    await fs.writeFile(newFile, '# Deploy\nIncoming version.\n');
    const link = path.join(commands, 'deploy.md');
    await fs.symlink(oldFile, link);
    expect(await cmdCommandsSync(['deploy'], { target: 'cursor', scope: 'local' }, { cwd: project })).toBe(0);
    await fs.unlink(link);
    await fs.symlink(newFile, link);
    expect(await cmdCommandsCollect(['deploy'], { target: 'cursor', scope: 'local' }, { cwd: project })).toBe(1);
    expect(await fs.readFile(centralFile, 'utf8')).toBe('# Deploy\nVersion one.\n');
    expect(await fs.readlink(link)).toBe(newFile);
  });

  it('keeps normal command edits eligible for sync and collect at the same physical paths', async () => {
    const project = path.join(fixture, 'project');
    await fs.mkdir(project);
    const flags = { target: 'cursor', scope: 'local' };
    const centralFile = path.join(process.env.APG_HOME!, 'commands', 'deploy.md');
    const targetFile = path.join(project, '.cursor', 'commands', 'deploy.md');
    expect(await cmdCommandsSync(['deploy'], flags, { cwd: project })).toBe(0);
    await fs.writeFile(centralFile, '# Deploy\nVersion two.\n');
    expect(await cmdCommandsSync(['deploy'], flags, { cwd: project })).toBe(0);
    await fs.writeFile(targetFile, '# Deploy\nVersion three.\n');
    expect(await cmdCommandsCollect(['deploy'], flags, { cwd: project })).toBe(0);
    expect(await fs.readFile(centralFile, 'utf8')).toBe('# Deploy\nVersion three.\n');
  });

  it('does not borrow a command baseline after its resource directory link is retargeted', async () => {
    const project = path.join(fixture, 'project');
    const commands = path.join(project, '.cursor', 'commands');
    const first = path.join(fixture, 'resources-first');
    const second = path.join(fixture, 'resources-second');
    await fs.mkdir(commands, { recursive: true });
    await fs.mkdir(first);
    await fs.mkdir(second);
    // Empty directories have no hash contribution, but still have distinct physical identities.
    const link = path.join(commands, 'deploy');
    await fs.symlink(first, link);
    expect(await cmdCommandsSync(['deploy'], { target: 'cursor', scope: 'local' }, { cwd: project })).toBe(0);
    await fs.writeFile(path.join(process.env.APG_HOME!, 'commands', 'deploy.md'), '# Deploy\nVersion two.\n');
    await fs.unlink(link);
    await fs.symlink(second, link);
    expect(await cmdCommandsSync(['deploy'], { target: 'cursor', scope: 'local' }, { cwd: project })).toBe(1);
    expect(await fs.readlink(link)).toBe(second);
  });

  it('requires review when a symlink switches to a different destination containing the old baseline', async () => {
    const project = path.join(fixture, 'project');
    const first = path.join(fixture, 'first');
    const second = path.join(fixture, 'second');
    await fs.mkdir(project);
    await fs.mkdir(path.join(first, 'commands'), { recursive: true });
    await fs.mkdir(path.join(second, 'commands'), { recursive: true });
    const link = path.join(project, '.cursor');
    await fs.symlink(first, link);
    expect(await cmdCommandsSync(['deploy'], { target: 'cursor', scope: 'local' }, { cwd: project })).toBe(0);
    await fs.writeFile(path.join(second, 'commands', 'deploy.md'), '# Deploy\nVersion one.\n');
    await fs.writeFile(path.join(process.env.APG_HOME!, 'commands', 'deploy.md'), '# Deploy\nVersion two.\n');
    await fs.unlink(link);
    await fs.symlink(second, link);
    expect(await cmdCommandsSync(['deploy'], { target: 'cursor', scope: 'local' }, { cwd: project })).toBe(1);
    expect(await fs.readFile(path.join(second, 'commands', 'deploy.md'), 'utf8')).toBe('# Deploy\nVersion one.\n');
  });

  it('clears bound command history after removing the target command', async () => {
    const project = path.join(fixture, 'project');
    await fs.mkdir(project);
    expect(await cmdCommandsSync(['deploy'], { target: 'cursor', scope: 'local' }, { cwd: project })).toBe(0);
    const stateFile = path.join(process.env.APG_HOME!, 'sync-state.json');
    const stateBefore = JSON.parse(await fs.readFile(stateFile, 'utf8'));
    expect(Object.values(stateBefore.contexts).some((context: any) => context.commands?.deploy)).toBe(true);
    expect(await cmdCommandsRemove(['deploy'], { target: 'cursor', scope: 'local' }, { cwd: project })).toBe(0);
    const stateAfter = JSON.parse(await fs.readFile(stateFile, 'utf8'));
    expect(Object.values(stateAfter.contexts).some((context: any) => context.commands?.deploy)).toBe(false);
  });
});
