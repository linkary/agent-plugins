import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { cmdSkillsCollect } from '../src/commands/skills/collect.js';
import { cmdSkillsSync } from '../src/commands/skills/sync.js';
import { cmdSkillsUpdate } from '../src/commands/skills/update.js';
import { assertSafeSkillDestination, assertSafeSkillReplacement, assertSafeSkillReplacementBatch } from '../src/util/skill-transfer.js';

let fixture: string;
let central: string;
let project: string;
let originalApgHome: string | undefined;
let stdinTTY: PropertyDescriptor | undefined;
let stdoutTTY: PropertyDescriptor | undefined;

async function writeSkill(directory: string, content = '# demo\n'): Promise<void> {
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, 'SKILL.md'), content);
}

beforeEach(async () => {
  originalApgHome = process.env.APG_HOME;
  stdinTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  stdoutTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-skill-transfer-'));
  central = path.join(fixture, 'central');
  project = path.join(fixture, 'project');
  await fs.mkdir(project);
  process.env.APG_HOME = central;
  Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
  Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true });
});

afterEach(async () => {
  if (originalApgHome === undefined) delete process.env.APG_HOME;
  else process.env.APG_HOME = originalApgHome;
  if (stdinTTY) Object.defineProperty(process.stdin, 'isTTY', stdinTTY);
  else delete (process.stdin as { isTTY?: boolean }).isTTY;
  if (stdoutTTY) Object.defineProperty(process.stdout, 'isTTY', stdoutTTY);
  else delete (process.stdout as { isTTY?: boolean }).isTTY;
  await fs.rm(fixture, { recursive: true, force: true });
});

describe('physical skill replacement boundaries', () => {
  it('allows copying between sibling packages without creating a destination', async () => {
    const root = path.join(fixture, 'skills');
    const source = path.join(root, 'demo');
    const destination = path.join(root, 'other');
    await writeSkill(source);
    await assertSafeSkillReplacement(source, destination, [root]);
    expect(await fs.exists(destination)).toBe(false);
    expect(await fs.readFile(path.join(source, 'SKILL.md'), 'utf8')).toBe('# demo\n');
  });

  it('rejects a skills root and every ancestor as a destination', async () => {
    const root = path.join(fixture, 'skills');
    await writeSkill(path.join(root, 'demo'));
    await expect(assertSafeSkillDestination(root, [root])).rejects.toThrow('skills directory');
    await expect(assertSafeSkillDestination(fixture, [root])).rejects.toThrow('skills directory');
  });

  it('rejects a destination link to a protected root', async () => {
    const root = path.join(fixture, 'skills');
    await writeSkill(path.join(root, 'demo'));
    const link = path.join(fixture, 'root-link');
    await fs.symlink(root, link);
    await expect(assertSafeSkillDestination(link, [root])).rejects.toThrow('skills directory');
    expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
  });

  it('resolves a root alias even when the destination does not exist', async () => {
    const root = path.join(fixture, 'skills');
    const source = path.join(root, 'demo');
    await writeSkill(source);
    const alias = path.join(fixture, 'skills-alias');
    await fs.symlink(root, alias);
    await expect(assertSafeSkillReplacement(source, path.join(alias, 'demo', 'nested'), [root])).rejects.toThrow('overlap');
  });

  it('rejects copying a package onto itself through a source link', async () => {
    const source = path.join(fixture, 'source');
    await writeSkill(source);
    const link = path.join(fixture, 'source-link');
    await fs.symlink(source, link);
    await expect(assertSafeSkillReplacement(link, source, [])).rejects.toThrow('overlap');
  });

  it('rejects a destination inside the source', async () => {
    const source = path.join(fixture, 'source');
    await writeSkill(source);
    await expect(assertSafeSkillReplacement(source, path.join(source, 'nested'), [])).rejects.toThrow('overlap');
  });

  it('rejects replacing an ancestor of the source', async () => {
    const destination = path.join(fixture, 'destination');
    const source = path.join(destination, 'nested');
    await writeSkill(source);
    await expect(assertSafeSkillReplacement(source, destination, [])).rejects.toThrow('overlap');
  });

  it('allows an external source package link without altering the link', async () => {
    const source = path.join(fixture, 'source');
    await writeSkill(source);
    const link = path.join(fixture, 'source-link');
    await fs.symlink(source, link);
    await assertSafeSkillReplacement(link, path.join(central, 'skills', 'demo'), [path.join(central, 'skills')]);
    expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
  });

  it('compares path segments instead of a shared string prefix', async () => {
    const source = path.join(fixture, 'demo');
    await writeSkill(source);
    await assertSafeSkillReplacement(source, path.join(fixture, 'demo-other'), [path.join(fixture, 'demo-other-skills')]);
  });

  it('checks mutating batch destinations against additional protected sources', async () => {
    const source = path.join(fixture, 'source');
    const protectedSource = path.join(fixture, 'other-source');
    await writeSkill(source);
    await writeSkill(protectedSource);
    await expect(assertSafeSkillReplacementBatch(
      [{ sourcePath: source, destinationPath: protectedSource }], [], [protectedSource], 'agents',
    )).rejects.toThrow('agents source and destination overlap');
    expect(await fs.readFile(path.join(protectedSource, 'SKILL.md'), 'utf8')).toBe('# demo\n');
  });
});

describe('skill command replacement safety', () => {
  it('keeps an identical sync package link pointing at its own central source', async () => {
    const source = path.join(central, 'skills', 'demo');
    await writeSkill(source);
    const targetRoot = path.join(project, '.cursor', 'skills');
    await fs.mkdir(targetRoot, { recursive: true });
    const link = path.join(targetRoot, 'demo');
    await fs.symlink(source, link);
    expect(await cmdSkillsSync(['demo'], { target: 'cursor', native: true, scope: 'local', force: true }, { cwd: project })).toBe(0);
    expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
    expect(await fs.readFile(path.join(source, 'SKILL.md'), 'utf8')).toBe('# demo\n');
  });

  it('rejects a sync destination that would overwrite another selected source package', async () => {
    const alpha = path.join(central, 'skills', 'alpha');
    const beta = path.join(central, 'skills', 'beta');
    await writeSkill(alpha, '# alpha\n');
    await writeSkill(beta, '# beta\n');
    const targetRoot = path.join(project, '.cursor', 'skills');
    await fs.mkdir(targetRoot, { recursive: true });
    await fs.symlink(beta, path.join(targetRoot, 'alpha'));
    expect(await cmdSkillsSync(['alpha', 'beta'], { target: 'cursor', native: true, scope: 'local', force: true }, { cwd: project })).toBe(1);
    expect(await fs.readFile(path.join(alpha, 'SKILL.md'), 'utf8')).toBe('# alpha\n');
    expect(await fs.readFile(path.join(beta, 'SKILL.md'), 'utf8')).toBe('# beta\n');
    expect(await fs.exists(path.join(targetRoot, 'beta'))).toBe(false);
  });

  it('rejects a collect destination that would overwrite another selected source package', async () => {
    const sourceRoot = path.join(project, '.cursor', 'skills');
    const alpha = path.join(sourceRoot, 'alpha');
    const beta = path.join(sourceRoot, 'beta');
    await writeSkill(alpha, '# alpha\n');
    await writeSkill(beta, '# beta\n');
    await writeSkill(path.join(central, 'skills', 'beta'), '# central beta\n');
    await fs.symlink(beta, path.join(central, 'skills', 'alpha'));
    expect(await cmdSkillsCollect(['alpha', 'beta'], { target: 'cursor', native: true, scope: 'local', force: true }, { cwd: project })).toBe(1);
    expect(await fs.readFile(path.join(alpha, 'SKILL.md'), 'utf8')).toBe('# alpha\n');
    expect(await fs.readFile(path.join(beta, 'SKILL.md'), 'utf8')).toBe('# beta\n');
    expect(await fs.readFile(path.join(central, 'skills', 'beta', 'SKILL.md'), 'utf8')).toBe('# central beta\n');
  });

  it('rejects syncing a package link to its entire target skills directory', async () => {
    await writeSkill(path.join(central, 'skills', 'demo'));
    const targetRoot = path.join(project, '.cursor', 'skills');
    await fs.mkdir(targetRoot, { recursive: true });
    await fs.writeFile(path.join(targetRoot, 'keep.txt'), 'keep\n');
    await fs.symlink(targetRoot, path.join(targetRoot, 'demo'));
    expect(await cmdSkillsSync(['demo'], { target: 'cursor', native: true, scope: 'local', force: true }, { cwd: project })).toBe(1);
    expect(await fs.readFile(path.join(targetRoot, 'keep.txt'), 'utf8')).toBe('keep\n');
    expect((await fs.lstat(path.join(targetRoot, 'demo'))).isSymbolicLink()).toBe(true);
  });

  it('rejects collecting into a link to the entire source skills directory', async () => {
    const sourceRoot = path.join(project, '.cursor', 'skills');
    await writeSkill(path.join(sourceRoot, 'demo'));
    await fs.writeFile(path.join(sourceRoot, 'keep.txt'), 'keep\n');
    await fs.mkdir(path.join(central, 'skills'), { recursive: true });
    await fs.symlink(sourceRoot, path.join(central, 'skills', 'demo'));
    expect(await cmdSkillsCollect(['demo'], { target: 'cursor', native: true, scope: 'local', force: true }, { cwd: project })).toBe(1);
    expect(await fs.readFile(path.join(sourceRoot, 'keep.txt'), 'utf8')).toBe('keep\n');
    expect(await fs.readFile(path.join(sourceRoot, 'demo', 'SKILL.md'), 'utf8')).toBe('# demo\n');
  });

  it('rejects a local update whose source is inside the replaced package', async () => {
    const destination = path.join(central, 'skills', 'demo');
    const source = path.join(destination, 'nested');
    await writeSkill(destination, '# central\n');
    await writeSkill(source, '# source\n');
    await fs.writeFile(path.join(central, 'registry.json'), JSON.stringify({
      version: 1,
      skills: { demo: { name: 'demo', addedAt: '', updatedAt: '', source: { type: 'local', path: source } } },
      repos: {},
    }));
    await expect(cmdSkillsUpdate(['demo'], { force: true }, { cwd: project })).rejects.toThrow('overlap');
    expect(await fs.readFile(path.join(destination, 'SKILL.md'), 'utf8')).toBe('# central\n');
    expect(await fs.readFile(path.join(source, 'SKILL.md'), 'utf8')).toBe('# source\n');
  });
});
