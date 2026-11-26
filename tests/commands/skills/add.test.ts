import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const cliPath = path.resolve(import.meta.dir, '../../../src/cli.ts');
const mockSourceDir = path.join(import.meta.dir, 'fixtures', 'mock-skill');
const timestamp = '2026-01-01T00:00:00.000Z';

describe('skill add — CLI directory safety', () => {
  let fixture: string;
  let central: string;
  let skillsDir: string;
  let sourceRoot: string;
  let sourceDir: string;

  async function writeFile(file: string, content: string): Promise<void> {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  }

  async function readRegistry() {
    return JSON.parse(await fs.readFile(path.join(central, 'registry.json'), 'utf8'));
  }

  // Compare source and store files without following links or including Bun's HOME caches.
  async function snapshot(root: string): Promise<Record<string, string>> {
    const result: Record<string, string> = {};
    async function visit(dir: string): Promise<void> {
      for (const entry of (await fs.readdir(dir)).sort()) {
        if (dir === fixture && entry === 'home') continue;
        const file = path.join(dir, entry);
        const relative = path.relative(root, file);
        const stat = await fs.lstat(file);
        if (stat.isSymbolicLink()) result[relative] = `link:${await fs.readlink(file)}`;
        else if (stat.isDirectory()) {
          result[relative] = 'directory';
          await visit(file);
        } else result[relative] = (await fs.readFile(file)).toString('base64');
      }
    }
    await visit(root);
    return result;
  }

  function add(input: string, flags: string[] = [], cwd = sourceDir) {
    const result = spawnSync(process.execPath, [cliPath, 'skill', 'add', input, ...flags], {
      cwd,
      encoding: 'utf8',
      timeout: 15_000,
      env: {
        ...process.env,
        HOME: path.join(fixture, 'home'),
        APG_HOME: central,
        AGENT_PLUGINS_HOME: central,
      },
    });
    if (result.error) throw result.error;
    return result;
  }

  async function expectRejectedWithoutChanges(input: string, flags: string[], message: RegExp) {
    const before = await snapshot(fixture);
    const result = add(input, flags);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(message);
    expect(await snapshot(fixture)).toEqual(before);
  }

  async function seedConflictingSkill(): Promise<void> {
    await writeFile(path.join(skillsDir, 'aliren', 'SKILL.md'), '# Old Git Skill\n');
    await writeFile(path.join(skillsDir, 'aliren', 'stale.txt'), 'old resource\n');
    const registry = await readRegistry();
    registry.skills.aliren = {
      name: 'aliren',
      addedAt: timestamp,
      updatedAt: timestamp,
      source: { type: 'git', url: 'https://github.com/example/skills.git' },
    };
    registry.repos['github.com/example/skills'].skills.push('aliren');
    await fs.writeFile(path.join(central, 'registry.json'), JSON.stringify(registry));
  }

  beforeEach(async () => {
    fixture = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ap-skill-add-safety-')));
    central = path.join(fixture, '.agent-plugins');
    skillsDir = path.join(central, 'skills');
    sourceRoot = path.join(fixture, 'source');
    sourceDir = path.join(sourceRoot, 'aliren');
    await fs.mkdir(path.join(fixture, 'home'), { recursive: true });
    await fs.mkdir(sourceRoot, { recursive: true });
    await fs.cp(mockSourceDir, sourceDir, { recursive: true });
    await writeFile(path.join(sourceDir, 'scripts', 'helper.sh'), '#!/bin/sh\necho aliren\n');
    await writeFile(path.join(sourceDir, 'assets', 'example.txt'), 'source resource\n');
    await writeFile(path.join(sourceDir, '.git', 'config'), 'ignored git metadata\n');
    await writeFile(path.join(skillsDir, 'kept-skill', 'SKILL.md'), '# Keep This Skill\n');
    await writeFile(path.join(skillsDir, 'kept-skill', 'assets', 'keep.txt'), 'keep this resource\n');
    await writeFile(path.join(fixture, 'outside', 'keep.txt'), 'outside sentinel\n');
    await fs.writeFile(path.join(central, 'registry.json'), JSON.stringify({
      version: 1,
      skills: {
        'kept-skill': {
          name: 'kept-skill',
          addedAt: timestamp,
          updatedAt: timestamp,
          source: { type: 'git', url: 'https://github.com/example/skills.git' },
        },
      },
      repos: {
        'github.com/example/skills': {
          url: 'https://github.com/example/skills.git',
          skills: ['kept-skill'],
          addedAt: timestamp,
          updatedAt: timestamp,
        },
      },
    }));
  });

  afterEach(async () => {
    await fs.rm(fixture, { recursive: true, force: true });
  });

  for (const [input, cwdKind] of [
    ['.', 'source'],
    ['./', 'source'],
    ['../aliren', 'source'],
    ['./aliren', 'parent'],
  ]) {
    it(`adds ${input} under aliren and preserves unrelated skills and registry entries`, async () => {
      const keptBefore = await snapshot(path.join(skillsDir, 'kept-skill'));
      const registryBefore = await readRegistry();
      const result = add(input, [], cwdKind === 'parent' ? sourceRoot : sourceDir);

      expect(result.status).toBe(0);
      expect(result.stderr).toBe('');
      expect((await fs.readdir(skillsDir)).sort()).toEqual(['aliren', 'kept-skill']);
      expect(await snapshot(path.join(skillsDir, 'kept-skill'))).toEqual(keptBefore);
      for (const file of ['SKILL.md', 'agents/test.yaml', 'scripts/helper.sh', 'assets/example.txt']) {
        expect(await fs.readFile(path.join(skillsDir, 'aliren', file), 'utf8'))
          .toBe(await fs.readFile(path.join(sourceDir, file), 'utf8'));
      }
      expect(await fs.exists(path.join(skillsDir, 'aliren', '.git'))).toBe(false);
      const registry = await readRegistry();
      expect(registry.skills['kept-skill']).toEqual(registryBefore.skills['kept-skill']);
      expect(registry.repos).toEqual(registryBefore.repos);
      expect(registry.skills.aliren.source).toEqual({ type: 'local', path: sourceDir });
      expect(registry.skills['.']).toBeUndefined();
    });
  }

  for (const name of ['', '.', '..', '../skills', '../outside', 'a/b', 'a\\b', '/absolute-skill']) {
    for (const flag of ['--force', '--dry-run']) {
      it(`rejects --name=${JSON.stringify(name)} with ${flag} before changing files`, async () => {
        await expectRejectedWithoutChanges('.', [`--name=${name}`, flag], /Invalid skill name/);
      });
    }
  }

  it('rejects replacing the source skill with itself', async () => {
    await fs.cp(sourceDir, path.join(skillsDir, 'aliren'), { recursive: true });
    await expectRejectedWithoutChanges(path.join(skillsDir, 'aliren'), ['--force'], /overlap/);
  });

  it('rejects a source containing its destination', async () => {
    await writeFile(path.join(skillsDir, 'SKILL.md'), '# Source At Store Root\n');
    await expectRejectedWithoutChanges(skillsDir, ['--name=root-skill', '--force'], /overlap/);
  });

  it('rejects a source inside the directory being replaced', async () => {
    const nestedSource = path.join(skillsDir, 'aliren', 'nested');
    await fs.cp(sourceDir, nestedSource, { recursive: true });
    await expectRejectedWithoutChanges(nestedSource, ['--name=aliren', '--force'], /overlap/);
  });

  it('rejects source and destination aliases of the same physical directory', async () => {
    await fs.cp(sourceDir, path.join(skillsDir, 'aliren'), { recursive: true });
    const alias = path.join(fixture, 'source-alias');
    await fs.symlink(path.join(skillsDir, 'aliren'), alias);
    await expectRejectedWithoutChanges(alias, ['--name=aliren', '--force'], /overlap/);
  });

  it('rejects a destination symlink pointing to the source directory', async () => {
    await fs.symlink(sourceDir, path.join(skillsDir, 'aliren'));
    await expectRejectedWithoutChanges('.', ['--force'], /overlap/);
  });

  it('rejects a destination symlink pointing to the entire skills directory', async () => {
    await fs.symlink(skillsDir, path.join(skillsDir, 'aliren'));
    await expectRejectedWithoutChanges('.', ['--force'], /skills directory/);
  });

  it('allows replacing a different-source skill with --force', async () => {
    await seedConflictingSkill();
    const keptBefore = await snapshot(path.join(skillsDir, 'kept-skill'));
    const result = add('.', ['--force']);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(await fs.readFile(path.join(skillsDir, 'aliren', 'SKILL.md'), 'utf8'))
      .toBe(await fs.readFile(path.join(sourceDir, 'SKILL.md'), 'utf8'));
    expect(await fs.exists(path.join(skillsDir, 'aliren', 'stale.txt'))).toBe(false);
    expect(await snapshot(path.join(skillsDir, 'kept-skill'))).toEqual(keptBefore);
    const registry = await readRegistry();
    expect(registry.skills.aliren.source).toEqual({ type: 'local', path: sourceDir });
    expect(registry.repos['github.com/example/skills'].skills).toEqual(['kept-skill']);
  });

  it('returns failure and preserves a different-source skill without --force', async () => {
    await seedConflictingSkill();
    await expectRejectedWithoutChanges('.', [], /different source/);
  });

  it('allows an update from the same source without --force', async () => {
    expect(add('.').status).toBe(0);
    await writeFile(path.join(sourceDir, 'SKILL.md'), '# Updated Aliren\n');
    const result = add('.');

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(await fs.readFile(path.join(skillsDir, 'aliren', 'SKILL.md'), 'utf8')).toBe('# Updated Aliren\n');
    expect((await readRegistry()).skills.aliren.source).toEqual({ type: 'local', path: sourceDir });
  });

  it('previews a valid add without changing source, store, or registry', async () => {
    const before = await snapshot(fixture);
    const result = add('.', ['--dry-run']);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('[dry-run] add aliren');
    expect(await snapshot(fixture)).toEqual(before);
  });
});
