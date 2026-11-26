import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { executeSkillRelocation, planSkillRelocation, type SkillRelocationInput } from '../src/util/skill-relocation.js';

let fixture: string;
let source: string;
let destination: string;

async function writeSkill(directory: string, content = '# demo\n') {
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, 'SKILL.md'), content);
}

function input(sourcePath = source, destinationPath = destination): SkillRelocationInput {
  return { name: 'demo', sourcePath, destinationPath };
}

beforeEach(async () => {
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-skill-relocation-'));
  source = path.join(fixture, '.qoder', 'skills', 'demo');
  destination = path.join(fixture, '.agents', 'skills', 'demo');
  await writeSkill(source);
});

afterEach(async () => { await fs.rm(fixture, { recursive: true, force: true }); });

describe('skill relocation planning', () => {
  it('plans without creating a shared root or modifying any source', async () => {
    const plan = await planSkillRelocation([input()]);
    expect(plan.entries).toHaveLength(1);
    expect(plan.entries[0]!.source.identity).toBe(await fs.realpath(source));
    expect(await fs.exists(path.join(fixture, '.agents'))).toBe(false);
    expect((await fs.lstat(source)).isDirectory()).toBe(true);
  });

  it('requires a SKILL.md regular file before any migration', async () => {
    await fs.unlink(path.join(source, 'SKILL.md'));
    await expect(planSkillRelocation([input()])).rejects.toThrow('SKILL.md');
    expect(await fs.exists(path.join(fixture, '.agents'))).toBe(false);
  });

  it('rejects different content across all sources before touching the first package', async () => {
    const other = path.join(fixture, '.cursor', 'skills', 'demo');
    await writeSkill(other, '# changed\n');
    await expect(planSkillRelocation([input(), input(other)])).rejects.toThrow('Different skill packages');
    expect((await fs.lstat(source)).isDirectory()).toBe(true);
    expect(await fs.readFile(path.join(other, 'SKILL.md'), 'utf8')).toBe('# changed\n');
    expect(await fs.exists(path.join(fixture, '.agents'))).toBe(false);
  });

  it('rejects a different shared destination and preserves both packages', async () => {
    await writeSkill(destination, '# shared edit\n');
    await expect(planSkillRelocation([input()])).rejects.toThrow('already exists with different content');
    expect(await fs.readFile(path.join(source, 'SKILL.md'), 'utf8')).toBe('# demo\n');
    expect(await fs.readFile(path.join(destination, 'SKILL.md'), 'utf8')).toBe('# shared edit\n');
  });

  it('includes .git metadata and empty directories in conflict comparison', async () => {
    const other = path.join(fixture, '.cursor', 'skills', 'demo');
    await writeSkill(other);
    await fs.mkdir(path.join(source, '.git'));
    await fs.writeFile(path.join(source, '.git', 'config'), 'local metadata\n');
    await fs.mkdir(path.join(source, 'empty'));
    await expect(planSkillRelocation([input(), input(other)])).rejects.toThrow('Different skill packages');
  });

  it('rejects relative links that would change their external resource after relocation', async () => {
    await fs.writeFile(path.join(path.dirname(source), 'external.txt'), 'external\n');
    await fs.symlink('../external.txt', path.join(source, 'outside'));
    await expect(planSkillRelocation([input()])).rejects.toThrow('Relative resource symlink leaves');
    expect(await fs.readlink(path.join(source, 'outside'))).toBe('../external.txt');
  });

  it('rejects overlapping package paths', async () => {
    await expect(planSkillRelocation([input(source, path.join(source, 'nested'))])).rejects.toThrow('overlap');
  });
});

describe('skill relocation execution', () => {
  it('preserves resources, metadata, empty directories, modes and internal links in link mode', async () => {
    await fs.mkdir(path.join(source, 'resources'));
    await fs.mkdir(path.join(source, 'empty'));
    await fs.mkdir(path.join(source, '.git'));
    await fs.writeFile(path.join(source, 'resources', 'run.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    await fs.writeFile(path.join(source, '.git', 'config'), 'local metadata\n');
    await fs.symlink('resources/run.sh', path.join(source, 'run'));
    const result = await executeSkillRelocation(await planSkillRelocation([input()]), { mode: 'link' });
    expect(result.entries[0]!.status).toBe('migrated');
    expect((await fs.lstat(source)).isSymbolicLink()).toBe(true);
    expect(await fs.realpath(source)).toBe(await fs.realpath(destination));
    expect(await fs.readFile(path.join(destination, '.git', 'config'), 'utf8')).toBe('local metadata\n');
    expect((await fs.stat(path.join(destination, 'empty'))).isDirectory()).toBe(true);
    expect((await fs.stat(path.join(destination, 'resources', 'run.sh'))).mode & 0o777).toBe(0o755);
    expect(await fs.readlink(path.join(destination, 'run'))).toBe('resources/run.sh');
    expect(await fs.readFile(path.join(source, 'run'), 'utf8')).toBe('#!/bin/sh\nexit 0\n');
    expect(await fs.readFile(path.join(result.entries[0]!.backupPath!, 'SKILL.md'), 'utf8')).toBe('# demo\n');
  });

  it('merges identical source copies into one shared package while retaining both native links', async () => {
    const other = path.join(fixture, '.cursor', 'skills', 'demo');
    await writeSkill(other);
    const result = await executeSkillRelocation(await planSkillRelocation([input(), input(other)]), { mode: 'link' });
    expect(result.entries).toHaveLength(2);
    expect(await fs.realpath(source)).toBe(await fs.realpath(destination));
    expect(await fs.realpath(other)).toBe(await fs.realpath(destination));
    expect(result.entries.every((entry) => entry.backupPath)).toBe(true);
  });

  it('keeps an existing identical destination and reuses it without replacement', async () => {
    await writeSkill(destination);
    const inode = (await fs.stat(destination)).ino;
    const result = await executeSkillRelocation(await planSkillRelocation([input()]), { mode: 'link' });
    expect((await fs.stat(destination)).ino).toBe(inode);
    expect(result.entries[0]!.backupPath).toBeDefined();
    expect(await fs.realpath(source)).toBe(await fs.realpath(destination));
  });

  it('treats the same physical package as already shared and remains idempotent', async () => {
    await executeSkillRelocation(await planSkillRelocation([input()]), { mode: 'link' });
    const previousLink = await fs.readlink(source);
    const next = await executeSkillRelocation(await planSkillRelocation([input()]), { mode: 'link' });
    expect(next.entries[0]!.status).toBe('already-shared');
    expect(next.entries[0]!.backupPath).toBeUndefined();
    expect(await fs.readlink(source)).toBe(previousLink);
    expect(await fs.readFile(path.join(destination, 'SKILL.md'), 'utf8')).toBe('# demo\n');
  });

  it('deduplicates native root aliases before converting their shared physical entry', async () => {
    const aliasRoot = path.join(fixture, 'alias-skills');
    await fs.symlink(path.dirname(source), aliasRoot);
    const alias = path.join(aliasRoot, 'demo');
    const plan = await planSkillRelocation([input(), input(alias)]);
    expect(plan.entries).toHaveLength(1);
    await executeSkillRelocation(plan, { mode: 'link' });
    expect(await fs.realpath(alias)).toBe(await fs.realpath(destination));
    expect(await fs.readFile(path.join(destination, 'SKILL.md'), 'utf8')).toBe('# demo\n');
  });

  it('bases a native link on the physical parent when migration uses only a root alias', async () => {
    const aliasRoot = path.join(fixture, 'alias-skills');
    await fs.symlink(path.dirname(source), aliasRoot);
    const alias = path.join(aliasRoot, 'demo');
    await executeSkillRelocation(await planSkillRelocation([input(alias)]), { mode: 'link' });
    expect(await fs.realpath(alias)).toBe(await fs.realpath(destination));
    expect(await fs.realpath(source)).toBe(await fs.realpath(destination));
    expect(await fs.readFile(path.join(alias, 'SKILL.md'), 'utf8')).toBe('# demo\n');
  });

  it('copies a root package symlink payload without moving or deleting its external target', async () => {
    await fs.rm(source, { recursive: true });
    const external = path.join(fixture, 'external-package');
    await writeSkill(external);
    await fs.symlink(external, source);
    const inode = (await fs.stat(external)).ino;
    const result = await executeSkillRelocation(await planSkillRelocation([input()]), { mode: 'link' });
    expect((await fs.stat(external)).ino).toBe(inode);
    expect(await fs.readFile(path.join(external, 'SKILL.md'), 'utf8')).toBe('# demo\n');
    expect(await fs.readlink(result.entries[0]!.backupPath!)).toBe(external);
    expect(await fs.realpath(source)).toBe(await fs.realpath(destination));
  });

  it('keeps a relative root package symlink backup readable at its new location', async () => {
    await fs.rm(source, { recursive: true });
    const external = path.join(fixture, 'external-package');
    await writeSkill(external);
    const originalLink = path.relative(path.dirname(source), external);
    await fs.symlink(originalLink, source);
    const result = await executeSkillRelocation(await planSkillRelocation([input()]), { mode: 'link' });
    const backupPath = result.entries[0]!.backupPath!;
    expect(await fs.realpath(backupPath)).toBe(await fs.realpath(external));
    expect(await fs.readFile(path.join(backupPath, 'SKILL.md'), 'utf8')).toBe('# demo\n');
    expect(await fs.readFile(path.join(external, 'SKILL.md'), 'utf8')).toBe('# demo\n');
    expect(await fs.realpath(source)).toBe(await fs.realpath(destination));
  });

  it('restores the original relative root link spelling if native link creation fails', async () => {
    await fs.rm(source, { recursive: true });
    const external = path.join(fixture, 'external-package');
    await writeSkill(external);
    const originalLink = path.relative(path.dirname(source), external);
    await fs.symlink(originalLink, source);
    const plan = await planSkillRelocation([input()]);
    const originalSymlink = fs.symlink.bind(fs);
    let failed = false;
    const mock = spyOn(fs, 'symlink').mockImplementation(async (target, linkPath, type) => {
      if (String(linkPath) === source && String(target) !== originalLink && !failed) {
        failed = true;
        throw new Error('fixture relative link failure');
      }
      return originalSymlink(target, linkPath, type);
    });
    try {
      await expect(executeSkillRelocation(plan, { mode: 'link' })).rejects.toThrow('fixture relative link failure');
    } finally { mock.mockRestore(); }
    expect(await fs.readlink(source)).toBe(originalLink);
    expect(await fs.realpath(source)).toBe(await fs.realpath(external));
    expect(await fs.readFile(path.join(source, 'SKILL.md'), 'utf8')).toBe('# demo\n');
    expect(await fs.exists(destination)).toBe(false);
  });

  it('copy mode preserves the source entry and does not create a backup', async () => {
    const inode = (await fs.stat(source)).ino;
    const result = await executeSkillRelocation(await planSkillRelocation([input()]), { mode: 'copy' });
    expect(result.entries[0]!.status).toBe('copied');
    expect(result.entries[0]!.backupPath).toBeUndefined();
    expect((await fs.stat(source)).ino).toBe(inode);
    expect(await fs.realpath(source)).not.toBe(await fs.realpath(destination));
    expect(await fs.readFile(path.join(destination, 'SKILL.md'), 'utf8')).toBe('# demo\n');
  });

  it('move mode removes the original entry while retaining a recoverable backup', async () => {
    const result = await executeSkillRelocation(await planSkillRelocation([input()]), { mode: 'move' });
    expect(await fs.exists(source)).toBe(false);
    expect(await fs.readFile(path.join(result.entries[0]!.backupPath!, 'SKILL.md'), 'utf8')).toBe('# demo\n');
    expect(await fs.readFile(path.join(destination, 'SKILL.md'), 'utf8')).toBe('# demo\n');
  });

  it('rejects move mode when an absolute internal resource link would break', async () => {
    await fs.symlink(path.join(source, 'SKILL.md'), path.join(source, 'absolute-skill'));
    await expect(executeSkillRelocation(await planSkillRelocation([input()]), { mode: 'move' })).rejects.toThrow('Move mode would break');
    expect((await fs.lstat(source)).isDirectory()).toBe(true);
    expect(await fs.exists(destination)).toBe(false);
  });

  it('rejects move mode when an absolute resource link points into another selected package', async () => {
    const other = path.join(fixture, '.qoder', 'skills', 'other');
    const otherDestination = path.join(fixture, '.agents', 'skills', 'other');
    await writeSkill(other, '# other\n');
    await fs.symlink(path.join(other, 'SKILL.md'), path.join(source, 'other-skill'));
    const plan = await planSkillRelocation([input(), { name: 'other', sourcePath: other, destinationPath: otherDestination }]);
    await expect(executeSkillRelocation(plan, { mode: 'move' })).rejects.toThrow('Move mode would break');
    expect((await fs.lstat(source)).isDirectory()).toBe(true);
    expect((await fs.lstat(other)).isDirectory()).toBe(true);
    expect(await fs.exists(destination)).toBe(false);
  });

  it('rejects source content changed after preview without creating a shared package', async () => {
    const plan = await planSkillRelocation([input()]);
    await fs.writeFile(path.join(source, 'SKILL.md'), '# changed after preview\n');
    await expect(executeSkillRelocation(plan, { mode: 'link' })).rejects.toThrow('source changed');
    expect(await fs.exists(destination)).toBe(false);
    expect((await fs.lstat(source)).isDirectory()).toBe(true);
  });

  it('rejects a source root symlink retargeted to an identical but different package', async () => {
    const aliasRoot = path.join(fixture, 'alias-root');
    await fs.symlink(path.dirname(source), aliasRoot);
    const alias = path.join(aliasRoot, 'demo');
    const plan = await planSkillRelocation([input(alias)]);
    const otherRoot = path.join(fixture, 'other-root');
    await writeSkill(path.join(otherRoot, 'demo'));
    await fs.unlink(aliasRoot);
    await fs.symlink(otherRoot, aliasRoot);
    await expect(executeSkillRelocation(plan, { mode: 'link' })).rejects.toThrow('source changed');
    expect(await fs.exists(destination)).toBe(false);
    expect((await fs.lstat(path.join(otherRoot, 'demo'))).isDirectory()).toBe(true);
  });

  it('rejects a destination created after preview without replacing it', async () => {
    const plan = await planSkillRelocation([input()]);
    await writeSkill(destination, '# competing destination\n');
    await expect(executeSkillRelocation(plan, { mode: 'link' })).rejects.toThrow('created after migration preview');
    expect(await fs.readFile(path.join(destination, 'SKILL.md'), 'utf8')).toBe('# competing destination\n');
    expect((await fs.lstat(source)).isDirectory()).toBe(true);
  });

  it('rejects an existing destination changed after preview without altering either package', async () => {
    await writeSkill(destination);
    const plan = await planSkillRelocation([input()]);
    await fs.writeFile(path.join(destination, 'SKILL.md'), '# edited after preview\n');
    await expect(executeSkillRelocation(plan, { mode: 'link' })).rejects.toThrow('destination changed');
    expect(await fs.readFile(path.join(destination, 'SKILL.md'), 'utf8')).toBe('# edited after preview\n');
    expect((await fs.lstat(source)).isDirectory()).toBe(true);
  });

  it('restores the source and removes its unchanged new shared copy if native link creation fails', async () => {
    const plan = await planSkillRelocation([input()]);
    const mock = spyOn(fs, 'symlink').mockImplementation(async () => { throw new Error('fixture link failure'); });
    try {
      await expect(executeSkillRelocation(plan, { mode: 'link' })).rejects.toThrow('fixture link failure');
    } finally { mock.mockRestore(); }
    expect((await fs.lstat(source)).isDirectory()).toBe(true);
    expect(await fs.readFile(path.join(source, 'SKILL.md'), 'utf8')).toBe('# demo\n');
    expect(await fs.exists(destination)).toBe(false);
  });

  it('serializes competing AP migrations without losing a successful destination', async () => {
    const plan = await planSkillRelocation([input()]);
    const results = await Promise.allSettled([
      executeSkillRelocation(plan, { mode: 'link' }), executeSkillRelocation(plan, { mode: 'link' }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(await fs.readFile(path.join(destination, 'SKILL.md'), 'utf8')).toBe('# demo\n');
    expect(await fs.realpath(source)).toBe(await fs.realpath(destination));
    expect(await fs.exists(destination + '.ap-migrate.lock')).toBe(false);
  });
});
