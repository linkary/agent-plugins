import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { cmdSkillsSync } from '../src/commands/skills/sync.js';
import { cmdSkillsCollect } from '../src/commands/skills/collect.js';
import { cmdSkillsRemove } from '../src/commands/skills/rm.js';
import { cmdSkillsShow } from '../src/commands/skills/show.js';
import { gatherTargetSkills, findSyncedCopies } from '../src/commands/skills/manage-utils.js';
import { resolveSkillDirectory } from '../src/commands/skills/path-utils.js';
import { getAdapters, resolveAdapter } from '../src/targets/adapters.js';
import type { ConfigV1 } from '../src/core/config.js';

let fixture: string;
let project: string;
let central: string;
let previousApgHome: string | undefined;
let previousLegacyHome: string | undefined;
let stdout = '';
let stderr = '';
let originalStdout: typeof process.stdout.write;
let originalStderr: typeof process.stderr.write;
const stdinTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
const stdoutTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');

async function writeSkill(root: string, body = '# demo\n') {
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(path.join(root, 'SKILL.md'), body);
}

async function exists(root: string) {
  return fs.access(root).then(() => true).catch(() => false);
}

beforeEach(async () => {
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-skills-shared-'));
  project = path.join(fixture, 'project');
  central = path.join(fixture, 'central');
  await fs.mkdir(project);
  await fs.mkdir(central);
  previousApgHome = process.env.APG_HOME;
  previousLegacyHome = process.env.AGENT_PLUGINS_HOME;
  process.env.APG_HOME = central;
  delete process.env.AGENT_PLUGINS_HOME;
  Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
  Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true });
  stdout = '';
  stderr = '';
  originalStdout = process.stdout.write;
  originalStderr = process.stderr.write;
  process.stdout.write = ((value: string | Uint8Array) => { stdout += String(value); return true; }) as typeof process.stdout.write;
  process.stderr.write = ((value: string | Uint8Array) => { stderr += String(value); return true; }) as typeof process.stderr.write;
});

afterEach(async () => {
  process.stdout.write = originalStdout;
  process.stderr.write = originalStderr;
  if (stdinTTY) Object.defineProperty(process.stdin, 'isTTY', stdinTTY);
  else delete (process.stdin as { isTTY?: boolean }).isTTY;
  if (stdoutTTY) Object.defineProperty(process.stdout, 'isTTY', stdoutTTY);
  else delete (process.stdout as { isTTY?: boolean }).isTTY;
  if (previousApgHome === undefined) delete process.env.APG_HOME;
  else process.env.APG_HOME = previousApgHome;
  if (previousLegacyHome === undefined) delete process.env.AGENT_PLUGINS_HOME;
  else process.env.AGENT_PLUGINS_HOME = previousLegacyHome;
  await fs.rm(fixture, { recursive: true, force: true });
});

describe('explicit shared skills access', () => {
  it('does not remove central contents when shared access omits the target', async () => {
    const centralPackage = path.join(central, 'skills', 'demo');
    await writeSkill(centralPackage, '# central\n');
    expect(await cmdSkillsRemove(['demo'], { shared: true, scope: 'local' }, { cwd: project })).toBe(1);
    expect(stderr).toContain('--target');
    expect(await fs.readFile(path.join(centralPackage, 'SKILL.md'), 'utf8')).toBe('# central\n');
    expect(await cmdSkillsShow([], { shared: true, scope: 'local' }, { cwd: project })).toBe(1);
    expect(stderr).toContain('--target for show');
  });

  it('resolves the injected user shared root and an explicit current native root', () => {
    const home = path.join(fixture, 'isolated-home');
    const opencode = resolveAdapter('opencode')!;
    expect(resolveSkillDirectory(opencode, { scope: 'global', homeDir: home, projectRoot: project }, { shared: true }))
      .toBe(path.join(home, '.agents', 'skills'));
    expect(resolveSkillDirectory(opencode, { scope: 'global', homeDir: home, projectRoot: project }, { native: true }))
      .toBe(path.join(home, '.config', 'opencode', 'skills'));
  });

  it('keeps ordinary Qoder sync on its native path', async () => {
    await writeSkill(path.join(central, 'skills', 'demo'));
    expect(await cmdSkillsSync(['demo'], { target: 'qoder', scope: 'local' }, { cwd: project })).toBe(0);
    expect(await exists(path.join(project, '.qoder', 'skills', 'demo', 'SKILL.md'))).toBe(true);
    expect(await exists(path.join(project, '.agents', 'skills', 'demo'))).toBe(false);
  });

  it('writes the shared path when OpenCode sync explicitly selects it', async () => {
    await writeSkill(path.join(central, 'skills', 'demo'));
    expect(await cmdSkillsSync(['demo'], { target: 'opencode', scope: 'local', shared: true }, { cwd: project })).toBe(0);
    expect(await fs.readFile(path.join(project, '.agents', 'skills', 'demo', 'SKILL.md'), 'utf8')).toBe('# demo\n');
    expect(await exists(path.join(project, '.opencode', 'skills', 'demo'))).toBe(false);
  });

  it('collects the shared OpenCode package while preserving a different native package', async () => {
    const native = path.join(project, '.opencode', 'skills', 'demo');
    await writeSkill(native, '# native\n');
    await writeSkill(path.join(project, '.agents', 'skills', 'demo'), '# shared\n');
    expect(await cmdSkillsCollect(['demo'], { target: 'opencode', scope: 'local', shared: true }, { cwd: project })).toBe(0);
    expect(await fs.readFile(path.join(central, 'skills', 'demo', 'SKILL.md'), 'utf8')).toBe('# shared\n');
    expect(await fs.readFile(path.join(native, 'SKILL.md'), 'utf8')).toBe('# native\n');
  });

  it('rejects a contradictory shared and legacy collection before writing', async () => {
    await writeSkill(path.join(project, '.codex', 'skills', 'demo'), '# legacy\n');
    expect(await cmdSkillsCollect(['demo'], { target: 'codex', scope: 'local', shared: true, legacy: true }, { cwd: project })).toBe(1);
    expect(stderr).toContain('--shared');
    expect(stderr).toContain('--legacy');
    expect(await exists(path.join(central, 'skills'))).toBe(false);
    expect(await exists(path.join(central, 'sync-state.json'))).toBe(false);
  });

  it('keeps a migrated native package link while ordinary Qoder sync updates the shared package', async () => {
    const shared = path.join(project, '.agents', 'skills', 'demo');
    const link = path.join(project, '.qoder', 'skills', 'demo');
    await writeSkill(shared, '# original\n');
    await writeSkill(path.join(central, 'skills', 'demo'), '# original\n');
    await fs.mkdir(path.dirname(link), { recursive: true });
    await fs.symlink(shared, link);
    expect(await cmdSkillsSync(['demo'], { target: 'qoder', scope: 'local' }, { cwd: project })).toBe(0);
    await writeSkill(path.join(central, 'skills', 'demo'), '# updated\n');
    expect(await cmdSkillsSync(['demo'], { target: 'qoder', scope: 'local' }, { cwd: project })).toBe(0);
    expect(await fs.readFile(path.join(shared, 'SKILL.md'), 'utf8')).toBe('# updated\n');
    expect(await fs.readlink(link)).toBe(shared);
  });

  it('deduplicates shared target aliases and retains normal sync and collect history', async () => {
    const flags = { target: 'cursor,codex,opencode,agents', scope: 'local', shared: true };
    const sharedFile = path.join(project, '.agents', 'skills', 'demo', 'SKILL.md');
    const centralSkill = path.join(central, 'skills', 'demo');
    await writeSkill(centralSkill);
    expect(await cmdSkillsSync(['demo'], flags, { cwd: project })).toBe(0);
    expect(stdout.match(/Synced: demo/g)).toHaveLength(1);
    await writeSkill(centralSkill, '# central edit\n');
    expect(await cmdSkillsSync(['demo'], flags, { cwd: project })).toBe(0);
    await fs.writeFile(sharedFile, '# target edit\n');
    expect(await cmdSkillsCollect(['demo'], flags, { cwd: project })).toBe(0);
    expect(await fs.readFile(path.join(centralSkill, 'SKILL.md'), 'utf8')).toBe('# target edit\n');
    expect(await exists(path.join(project, '.opencode', 'skills', 'demo'))).toBe(false);
  });

  it('removes only the explicitly shared package and retains the native copy', async () => {
    const native = path.join(project, '.opencode', 'skills', 'demo');
    const shared = path.join(project, '.agents', 'skills', 'demo');
    await writeSkill(native, '# native\n');
    await writeSkill(shared, '# shared\n');
    expect(await cmdSkillsRemove(['demo'], { target: 'opencode', scope: 'local', shared: true }, { cwd: project })).toBe(0);
    expect(await exists(shared)).toBe(false);
    expect(await fs.readFile(path.join(native, 'SKILL.md'), 'utf8')).toBe('# native\n');
  });

  it('browses the same explicit shared source that sync and collect use', async () => {
    const shared = path.join(project, '.agents', 'skills', 'shared-only');
    await writeSkill(path.join(project, '.opencode', 'skills', 'native-only'));
    await writeSkill(shared);
    const skills = await gatherTargetSkills({
      adapters: [resolveAdapter('opencode')!],
      config: { version: 1, targets: {} },
      scopeFlag: 'local', currentCwd: project, shared: true,
    });
    expect(skills.map((skill) => skill.name)).toEqual(['shared-only']);
    expect(skills[0]!.path).toBe(shared);
  });

  it('deduplicates the supported default shared paths when looking for cascade-removal copies', async () => {
    const shared = path.join(project, '.agents', 'skills', 'demo');
    await writeSkill(shared);
    await writeSkill(path.join(project, '.qoder', 'skills', 'demo'), '# native\n');
    // Every context is explicitly local, so this read-only scan never visits the user's home.
    const config: ConfigV1 = {
      version: 1,
      targets: Object.fromEntries(getAdapters().map((adapter) => [adapter.id, { defaultScope: 'local' }])),
    };
    const copies = await findSyncedCopies({ skillNames: ['demo'], config, currentCwd: project });
    expect(copies).toHaveLength(2);
    const sharedCopy = copies.find((copy) => copy.path === shared)!;
    expect(sharedCopy.bindings!.map((binding) => binding.adapterId).sort())
      .toEqual(['agents', 'antigravity', 'codex', 'cursor', 'opencode']);
    const nativeCopy = copies.find((copy) => copy.path !== shared)!;
    expect(nativeCopy.bindings!.map((binding) => binding.adapterId).sort()).toEqual(['qoder', 'qodercli']);
    const checkedCopies = await findSyncedCopies({
      skillNames: ['demo'], config, currentCwd: project, shared: true,
      adapters: ['agents', 'antigravity', 'codex', 'cursor', 'opencode'].map((target) => resolveAdapter(target)!),
    });
    expect(checkedCopies).toHaveLength(1);
    expect(checkedCopies[0]!.path).toBe(shared);
    expect(checkedCopies[0]!.bindings).toHaveLength(5);
    await expect(findSyncedCopies({ skillNames: ['demo'], config, currentCwd: project, shared: true }))
      .rejects.toThrow('unverified');
  });
});

describe('consistent skills locations', () => {
  for (const target of ['cursor', 'opencode']) {
    it(`uses one default shared location for ${target} sync, browsing and collection`, async () => {
      const centralPackage = path.join(central, 'skills', 'demo');
      const sharedPackage = path.join(project, '.agents', 'skills', 'demo');
      const nativePackage = path.join(project, `.${target}`, 'skills', 'demo');
      await writeSkill(centralPackage, '# central\n');
      await fs.mkdir(path.join(centralPackage, 'references'));
      await fs.writeFile(path.join(centralPackage, 'references', 'guide.md'), 'resource\n');
      await writeSkill(nativePackage, '# native retained\n');

      expect(await cmdSkillsSync(['demo'], { target, scope: 'local' }, { cwd: project })).toBe(0);
      expect(await fs.readFile(path.join(sharedPackage, 'SKILL.md'), 'utf8')).toBe('# central\n');
      expect(await fs.readFile(path.join(sharedPackage, 'references', 'guide.md'), 'utf8')).toBe('resource\n');
      const skills = await gatherTargetSkills({
        adapters: [resolveAdapter(target)!], config: { version: 1, targets: {} },
        scopeFlag: 'local', currentCwd: project,
      });
      expect(skills.map((skill) => skill.path)).toEqual([sharedPackage]);

      await fs.writeFile(path.join(sharedPackage, 'SKILL.md'), '# target edit\n');
      expect(await cmdSkillsCollect(['demo'], { target, scope: 'local' }, { cwd: project })).toBe(0);
      expect(await fs.readFile(path.join(centralPackage, 'SKILL.md'), 'utf8')).toBe('# target edit\n');
      expect(await fs.readFile(path.join(nativePackage, 'SKILL.md'), 'utf8')).toBe('# native retained\n');
    });
  }

  it('accepts --share as the same checked location for sync and collect', async () => {
    const centralPackage = path.join(central, 'skills', 'demo');
    const sharedPackage = path.join(project, '.agents', 'skills', 'demo');
    const flags = { target: 'opencode', scope: 'local', share: true };
    await writeSkill(centralPackage);
    expect(await cmdSkillsSync(['demo'], flags, { cwd: project })).toBe(0);
    await fs.writeFile(path.join(sharedPackage, 'SKILL.md'), '# alias edit\n');
    expect(await cmdSkillsCollect(['demo'], flags, { cwd: project })).toBe(0);
    expect(await fs.readFile(path.join(centralPackage, 'SKILL.md'), 'utf8')).toBe('# alias edit\n');
  });

  it('rejects an unverified target before writing any supported shared target', async () => {
    const centralPackage = path.join(central, 'skills', 'demo');
    await writeSkill(centralPackage);
    const flags = { target: 'opencode,qoder', scope: 'local', share: true, force: true };
    expect(await cmdSkillsSync(['demo'], flags, { cwd: project })).toBe(1);
    expect(stderr).toContain('Qoder');
    expect(stderr).toContain('unverified');
    expect(await exists(path.join(project, '.agents'))).toBe(false);
    expect(await exists(path.join(project, '.qoder'))).toBe(false);
    expect(await exists(path.join(central, 'sync-state.json'))).toBe(false);

    await fs.rm(path.join(central, 'skills'), { recursive: true });
    await writeSkill(path.join(project, '.agents', 'skills', 'demo'), '# shared\n');
    await writeSkill(path.join(project, '.qoder', 'skills', 'demo'), '# native\n');
    expect(await cmdSkillsCollect(['demo'], flags, { cwd: project })).toBe(1);
    expect(await exists(path.join(central, 'skills'))).toBe(false);
    expect(await exists(path.join(central, 'registry.json'))).toBe(false);
    expect(await exists(path.join(central, 'sync-state.json'))).toBe(false);
    expect(await cmdSkillsRemove(['demo'], { target: 'qoder', scope: 'local', shared: true }, { cwd: project })).toBe(1);
    expect(await fs.readFile(path.join(project, '.agents', 'skills', 'demo', 'SKILL.md'), 'utf8')).toBe('# shared\n');
    expect(await fs.readFile(path.join(project, '.qoder', 'skills', 'demo', 'SKILL.md'), 'utf8')).toBe('# native\n');
  });

  it('rejects conflicting switches before source scanning or deletion', async () => {
    const centralPackage = path.join(central, 'skills', 'demo');
    await writeSkill(centralPackage);
    const flags = { target: 'opencode', scope: 'local', share: true, native: true, force: true };
    expect(await cmdSkillsSync(['demo'], flags, { cwd: project })).toBe(1);
    expect(await cmdSkillsCollect(['demo'], flags, { cwd: project })).toBe(1);
    expect(await cmdSkillsRemove(['demo'], flags, { cwd: project })).toBe(1);
    expect(stderr).toContain('--shared');
    expect(stderr).toContain('--native');
    expect(await exists(path.join(project, '.agents'))).toBe(false);
    expect(await exists(path.join(central, 'sync-state.json'))).toBe(false);
    expect(await fs.readFile(path.join(centralPackage, 'SKILL.md'), 'utf8')).toBe('# demo\n');
  });

  it('requires a target for --native show and removal', async () => {
    const centralPackage = path.join(central, 'skills', 'demo');
    await writeSkill(centralPackage);
    expect(await cmdSkillsRemove(['demo'], { native: true, scope: 'local' }, { cwd: project })).toBe(1);
    expect(await cmdSkillsShow([], { native: true, scope: 'local' }, { cwd: project })).toBe(1);
    expect(stderr).toContain('--target');
    expect(await fs.readFile(path.join(centralPackage, 'SKILL.md'), 'utf8')).toBe('# demo\n');
  });
});

describe('skills collection source conflicts', () => {
  for (const force of [false, true]) {
    it(`rejects different same-named sources before collecting any skill (force=${force})`, async () => {
      await writeSkill(path.join(project, '.qoder', 'skills', 'a-safe'), '# safe\n');
      await writeSkill(path.join(project, '.qoder', 'skills', 'demo'), '# qoder\n');
      await writeSkill(path.join(project, '.cursor', 'skills', 'demo'), '# cursor\n');
      expect(await cmdSkillsCollect([], { target: 'qoder,cursor', scope: 'local', native: true, force }, { cwd: project })).toBe(1);
      expect(stderr).toContain('demo');
      expect(await exists(path.join(central, 'skills'))).toBe(false);
      expect(await exists(path.join(central, 'registry.json'))).toBe(false);
      expect(await exists(path.join(central, 'sync-state.json'))).toBe(false);
    });
  }

  it('rejects case-colliding logical names even when payloads match', async () => {
    await writeSkill(path.join(project, '.qoder', 'skills', 'demo'), '# same\n');
    await writeSkill(path.join(project, '.cursor', 'skills', 'Demo'), '# same\n');
    expect(await cmdSkillsCollect([], { target: 'qoder,cursor', scope: 'local', native: true, force: true }, { cwd: project })).toBe(1);
    expect(await exists(path.join(central, 'skills'))).toBe(false);
  });

  it('collects identical same-named sources once', async () => {
    await writeSkill(path.join(project, '.qoder', 'skills', 'demo'), '# same\n');
    await writeSkill(path.join(project, '.cursor', 'skills', 'demo'), '# same\n');
    expect(await cmdSkillsCollect([], { target: 'qoder,cursor', scope: 'local', native: true }, { cwd: project })).toBe(0);
    expect(stdout.match(/Collected: demo/g)).toHaveLength(1);
    expect(await fs.readFile(path.join(central, 'skills', 'demo', 'SKILL.md'), 'utf8')).toBe('# same\n');
    // Both identical sources keep their own baseline even though only one copy was imported.
    await writeSkill(path.join(project, '.cursor', 'skills', 'demo'), '# cursor edit\n');
    expect(await cmdSkillsCollect(['demo'], { target: 'cursor', scope: 'local', native: true }, { cwd: project })).toBe(0);
    expect(await fs.readFile(path.join(central, 'skills', 'demo', 'SKILL.md'), 'utf8')).toBe('# cursor edit\n');
  });
});
