import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { cmdSkillsMigrate } from '../src/commands/skills/migrate.js';
import { cmdSkillsSync } from '../src/commands/skills/sync.js';
import { cmdSkillsCollect } from '../src/commands/skills/collect.js';
import { runCli } from '../src/runner/cli.js';

let fixture: string;
let project: string;
let central: string;
let previousApgHome: string | undefined;
let previousLegacyHome: string | undefined;
const content = '---\nname: demo\ndescription: Fixture\n---\nVersion one.\n';

beforeEach(async () => {
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-skills-migrate-'));
  project = path.join(fixture, 'project');
  central = path.join(fixture, 'central');
  await fs.mkdir(project);
  previousApgHome = process.env.APG_HOME;
  previousLegacyHome = process.env.AGENT_PLUGINS_HOME;
  process.env.APG_HOME = central;
  delete process.env.AGENT_PLUGINS_HOME;
});

afterEach(async () => {
  if (previousApgHome === undefined) delete process.env.APG_HOME;
  else process.env.APG_HOME = previousApgHome;
  if (previousLegacyHome === undefined) delete process.env.AGENT_PLUGINS_HOME;
  else process.env.AGENT_PLUGINS_HOME = previousLegacyHome;
  await fs.rm(fixture, { recursive: true, force: true });
});

async function packageAt(root: string, text = content) {
  const pkg = path.join(root, 'demo');
  await fs.mkdir(pkg, { recursive: true });
  await fs.writeFile(path.join(pkg, 'SKILL.md'), text);
  return pkg;
}

describe('skills path migration CLI', () => {
  it('previews Codex legacy packages without changing files or creating central storage', async () => {
    const source = await packageAt(path.join(project, '.codex', 'skills'));
    await fs.mkdir(path.join(source, 'references'));
    await fs.writeFile(path.join(source, 'references', 'example.txt'), 'resource');
    expect(await runCli(['skills', 'migrate', '--from', 'codex', '--scope', 'local', '--dry-run'], { cwd: project })).toBe(0);
    expect((await fs.lstat(source)).isDirectory()).toBe(true);
    expect(await fs.exists(path.join(project, '.agents'))).toBe(false);
    expect(await fs.exists(central)).toBe(false);
    expect(await fs.exists(path.join(project, '.codex', 'skills', '.ap-migrate-backups'))).toBe(false);
  });

  it('migrates a full Codex package and retains the original through a backup and native link', async () => {
    const source = await packageAt(path.join(project, '.codex', 'skills'));
    await fs.mkdir(path.join(source, '.git'));
    await fs.writeFile(path.join(source, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    await fs.mkdir(path.join(source, 'empty'));
    await fs.mkdir(path.join(source, 'references'));
    await fs.writeFile(path.join(source, 'references', 'example.txt'), 'resource');
    expect(await cmdSkillsMigrate(['demo'], { from: 'codex', scope: 'local' }, { cwd: project })).toBe(0);
    const destination = path.join(project, '.agents', 'skills', 'demo');
    expect((await fs.lstat(source)).isSymbolicLink()).toBe(true);
    expect(await fs.realpath(source)).toBe(await fs.realpath(destination));
    expect(await fs.readFile(path.join(destination, '.git', 'HEAD'), 'utf8')).toBe('ref: refs/heads/main\n');
    expect((await fs.stat(path.join(destination, 'empty'))).isDirectory()).toBe(true);
    expect(await fs.readFile(path.join(destination, 'references', 'example.txt'), 'utf8')).toBe('resource');
    expect(await fs.exists(path.join(central, 'skills'))).toBe(false);
    expect(await cmdSkillsMigrate(['demo'], { from: 'codex', scope: 'local' }, { cwd: project })).toBe(0);
  });

  it('preserves OpenCode default sync/collect through the shared migration destination', async () => {
    const source = await packageAt(path.join(project, '.opencode', 'skills'));
    const centralPackage = await packageAt(path.join(central, 'skills'));
    const flags = { target: 'opencode', scope: 'local' };
    expect(await cmdSkillsMigrate(['demo'], { from: 'opencode', scope: 'local' }, { cwd: project })).toBe(0);
    await fs.writeFile(path.join(centralPackage, 'SKILL.md'), content.replace('one', 'two'));
    expect(await cmdSkillsSync(['demo'], flags, { cwd: project })).toBe(0);
    expect((await fs.lstat(source)).isSymbolicLink()).toBe(true);
    const sharedFile = path.join(project, '.agents', 'skills', 'demo', 'SKILL.md');
    expect(await fs.readFile(sharedFile, 'utf8')).toContain('Version two');
    await fs.writeFile(sharedFile, content.replace('one', 'three'));
    expect(await cmdSkillsCollect(['demo'], flags, { cwd: project })).toBe(0);
    expect(await fs.readFile(path.join(centralPackage, 'SKILL.md'), 'utf8')).toContain('Version three');
  });

  it('does not treat a differing central version as an overwrite baseline after migration', async () => {
    await packageAt(path.join(project, '.codex', 'skills'));
    const centralPackage = await packageAt(path.join(central, 'skills'), content.replace('one', 'central'));
    await fs.writeFile(path.join(central, 'sync-state.json'), JSON.stringify({ version: 1, contexts: { 'codex:local': { skills: { demo: { hash: 'obsolete', syncedAt: 'previous' } } } } }));
    expect(await cmdSkillsMigrate(['demo'], { from: 'codex', scope: 'local' }, { cwd: project })).toBe(0);
    expect(await cmdSkillsSync(['demo'], { target: 'codex', scope: 'local' }, { cwd: project })).toBe(1);
    expect(await fs.readFile(path.join(project, '.agents', 'skills', 'demo', 'SKILL.md'), 'utf8')).toBe(content);
    expect(await fs.readFile(path.join(centralPackage, 'SKILL.md'), 'utf8')).toContain('Version central');
  });

  it('rejects different same-name native copies before creating a shared package', async () => {
    const codex = await packageAt(path.join(project, '.codex', 'skills'));
    const opencode = await packageAt(path.join(project, '.opencode', 'skills'), content.replace('one', 'opencode'));
    expect(await cmdSkillsMigrate([], { from: 'codex,opencode', scope: 'local', all: true }, { cwd: project })).toBe(1);
    expect(await fs.exists(path.join(project, '.agents'))).toBe(false);
    expect((await fs.lstat(codex)).isDirectory()).toBe(true);
    expect((await fs.lstat(opencode)).isDirectory()).toBe(true);
  });

  it('keeps native-only defaults in place and rejects unverified shared destinations', async () => {
    const qoder = await packageAt(path.join(project, '.qoder', 'skills'));
    expect(await cmdSkillsMigrate(['demo'], { from: 'qoder', scope: 'local' }, { cwd: project })).toBe(0);
    expect(await cmdSkillsMigrate(['demo'], { from: 'qoder', scope: 'local', shared: true }, { cwd: project })).toBe(1);
    expect((await fs.lstat(qoder)).isDirectory()).toBe(true);
    expect(await fs.exists(path.join(project, '.agents'))).toBe(false);
    expect(await fs.exists(central)).toBe(false);
  });

  it('preflights every explicit shared target before mutating a valid source', async () => {
    const codex = await packageAt(path.join(project, '.codex', 'skills'));
    const claude = await packageAt(path.join(project, '.claude', 'skills'));
    expect(await cmdSkillsMigrate([], { from: 'codex,claude-code', scope: 'local', shared: true, all: true }, { cwd: project })).toBe(1);
    expect((await fs.lstat(codex)).isDirectory()).toBe(true);
    expect((await fs.lstat(claude)).isDirectory()).toBe(true);
    expect(await fs.exists(path.join(project, '.agents'))).toBe(false);
    expect(await fs.exists(central)).toBe(false);
  });

  it('accepts --share as the shared location alias and rejects legacy destinations', async () => {
    const source = await packageAt(path.join(project, '.cursor', 'skills'));
    expect(await cmdSkillsMigrate(['demo'], { from: 'cursor', scope: 'local', legacy: true }, { cwd: project })).toBe(1);
    expect(await cmdSkillsMigrate(['demo'], { from: 'cursor', scope: 'local', native: true, share: true }, { cwd: project })).toBe(1);
    expect((await fs.lstat(source)).isDirectory()).toBe(true);
    expect(await runCli(['skills', 'migrate', 'demo', '--from', 'cursor', '--scope', 'local', '--share'], { cwd: project })).toBe(0);
    expect((await fs.lstat(source)).isSymbolicLink()).toBe(true);
  });

  it('treats a named package already at its selected destination as a no-op', async () => {
    const destination = await packageAt(path.join(project, '.agents', 'skills'));
    expect(await cmdSkillsMigrate(['demo'], { from: 'codex', scope: 'local' }, { cwd: project })).toBe(0);
    expect((await fs.lstat(destination)).isDirectory()).toBe(true);
    expect(await fs.exists(path.join(project, '.codex'))).toBe(false);
    expect(await fs.exists(central)).toBe(false);
  });

  it('seeds matching shared reader bindings without client-specific target cases', async () => {
    await packageAt(path.join(project, '.codex', 'skills'));
    const centralPackage = await packageAt(path.join(central, 'skills'));
    expect(await cmdSkillsMigrate(['demo'], { from: 'codex', scope: 'local' }, { cwd: project })).toBe(0);
    await fs.writeFile(path.join(centralPackage, 'SKILL.md'), content.replace('one', 'two'));
    expect(await cmdSkillsSync(['demo'], { target: 'cursor', scope: 'local' }, { cwd: project })).toBe(0);
    const sharedFile = path.join(project, '.agents', 'skills', 'demo', 'SKILL.md');
    expect(await fs.readFile(sharedFile, 'utf8')).toContain('Version two');
    await fs.writeFile(sharedFile, content.replace('one', 'three'));
    expect(await cmdSkillsCollect(['demo'], { target: 'cursor', scope: 'local' }, { cwd: project })).toBe(0);
    expect(await fs.readFile(path.join(centralPackage, 'SKILL.md'), 'utf8')).toContain('Version three');
  });

  it('seeds a matching baseline for a shared reader that did not originate the migration', async () => {
    await packageAt(path.join(project, '.opencode', 'skills'));
    const centralPackage = await packageAt(path.join(central, 'skills'));
    expect(await cmdSkillsMigrate(['demo'], { from: 'opencode', scope: 'local' }, { cwd: project })).toBe(0);
    await fs.writeFile(path.join(project, '.agents', 'skills', 'demo', 'SKILL.md'), content.replace('one', 'three'));
    expect(await cmdSkillsCollect(['demo'], { target: 'antigravity', scope: 'local' }, { cwd: project })).toBe(0);
    expect(await fs.readFile(path.join(centralPackage, 'SKILL.md'), 'utf8')).toContain('Version three');
  });

  it('requires explicit sources, scope and batch selection', async () => {
    const source = await packageAt(path.join(project, '.codex', 'skills'));
    expect(await cmdSkillsMigrate(['demo'], { from: 'codex' }, { cwd: project })).toBe(1);
    expect(await cmdSkillsMigrate(['demo'], { scope: 'local' }, { cwd: project })).toBe(1);
    expect(await cmdSkillsMigrate(['demo'], { from: ', ', scope: 'local' }, { cwd: project })).toBe(1);
    expect(await cmdSkillsMigrate([], { from: 'codex', scope: 'local' }, { cwd: project })).toBe(1);
    expect(await cmdSkillsMigrate(['demo'], { from: 'codex', scope: 'local', mode: 'invalid' }, { cwd: project })).toBe(1);
    expect(await fs.exists(path.join(project, '.agents'))).toBe(false);
    expect((await fs.lstat(source)).isDirectory()).toBe(true);
  });

  it('migrates global Codex legacy skills in a process with an isolated startup home', async () => {
    const home = path.join(fixture, 'home');
    const codexHome = path.join(home, 'custom-codex');
    const source = await packageAt(path.join(codexHome, 'skills'));
    const cliPath = path.resolve(import.meta.dir, '../src/cli.ts');
    const result = spawnSync(process.execPath, ['run', cliPath, 'skills', 'migrate', 'demo', '--from', 'codex', '--scope', 'global'], {
      cwd: project,
      env: { ...process.env, HOME: home, CODEX_HOME: codexHome, APG_HOME: central },
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);
    expect((await fs.lstat(source)).isSymbolicLink()).toBe(true);
    expect(await fs.readFile(path.join(home, '.agents', 'skills', 'demo', 'SKILL.md'), 'utf8')).toBe(content);
  });

  it('migrates OpenCode legacy packages to the native root with --native', async () => {
    const home = path.join(fixture, 'home');
    const source = await packageAt(path.join(home, '.opencode', 'skills'));
    const cliPath = path.resolve(import.meta.dir, '../src/cli.ts');
    const result = spawnSync(process.execPath, ['run', cliPath, 'skills', 'migrate', 'demo', '--from', 'opencode', '--scope', 'global', '--native'], {
      cwd: project,
      env: { ...process.env, HOME: home, CODEX_HOME: path.join(home, '.codex'), APG_HOME: central },
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);
    expect((await fs.lstat(source)).isSymbolicLink()).toBe(true);
    expect(await fs.readFile(path.join(home, '.config', 'opencode', 'skills', 'demo', 'SKILL.md'), 'utf8')).toBe(content);
    expect(await fs.exists(path.join(home, '.agents'))).toBe(false);
  });

  for (const surface of ['app', 'ide', 'cli'] as const) {
    it('migrates Antigravity global legacy packages to its ' + surface + ' native root', async () => {
      const home = path.join(fixture, 'home');
      const source = await packageAt(path.join(home, '.gemini', 'antigravity', 'skills'));
      const cliPath = path.resolve(import.meta.dir, '../src/cli.ts');
      const result = spawnSync(process.execPath, ['run', cliPath, 'skills', 'migrate', 'demo', '--from', 'antigravity', '--scope', 'global', '--surface', surface], {
        cwd: project,
        env: { ...process.env, HOME: home, CODEX_HOME: path.join(home, '.codex'), APG_HOME: central },
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);
      expect((await fs.lstat(source)).isSymbolicLink()).toBe(true);
      const vendor = surface === 'cli' ? 'antigravity-cli' : 'config';
      expect(await fs.readFile(path.join(home, '.gemini', vendor, 'skills', 'demo', 'SKILL.md'), 'utf8')).toBe(content);
      expect(await fs.exists(path.join(home, '.agents'))).toBe(false);
    });
  }

  it('rejects mixed global explicit shared migrations before changing sources', async () => {
    const home = path.join(fixture, 'home');
    const codex = await packageAt(path.join(home, '.codex', 'skills'));
    const antigravity = await packageAt(path.join(home, '.gemini', 'antigravity', 'skills'));
    const cliPath = path.resolve(import.meta.dir, '../src/cli.ts');
    const result = spawnSync(process.execPath, ['run', cliPath, 'skills', 'migrate', '--from', 'codex,antigravity', '--scope', 'global', '--shared', '--all'], {
      cwd: project,
      env: { ...process.env, HOME: home, CODEX_HOME: path.join(home, '.codex'), APG_HOME: central },
      encoding: 'utf8',
    });
    expect(result.status).toBe(1);
    expect((await fs.lstat(codex)).isDirectory()).toBe(true);
    expect((await fs.lstat(antigravity)).isDirectory()).toBe(true);
    expect(await fs.exists(path.join(home, '.agents'))).toBe(false);
    expect(await fs.exists(central)).toBe(false);
  });

  it('global all-source migration derives each destination from its supported scope policy', async () => {
    const home = path.join(fixture, 'home');
    const native = await packageAt(path.join(home, '.codex', 'skills'));
    const antigravity = await packageAt(path.join(home, '.gemini', 'config', 'skills'), content.replace('one', 'Antigravity'));
    const antigravityLegacy = await packageAt(path.join(home, '.gemini', 'antigravity', 'skills'), content.replace('one', 'Antigravity'));
    const claude = await packageAt(path.join(home, '.claude', 'skills'), content.replace('one', 'Claude'));
    const cliPath = path.resolve(import.meta.dir, '../src/cli.ts');
    const result = spawnSync(process.execPath, ['run', cliPath, 'skills', 'migrate', '--from', 'all', '--all-targets', '--scope', 'global', '--all'], {
      cwd: project,
      env: { ...process.env, HOME: home, CODEX_HOME: path.join(home, '.codex'), APG_HOME: central },
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);
    expect((await fs.lstat(native)).isSymbolicLink()).toBe(true);
    expect((await fs.lstat(antigravity)).isDirectory()).toBe(true);
    expect((await fs.lstat(antigravityLegacy)).isSymbolicLink()).toBe(true);
    expect((await fs.lstat(claude)).isDirectory()).toBe(true);
    expect(await fs.readFile(path.join(antigravity, 'SKILL.md'), 'utf8')).toContain('Antigravity');
  });
});
