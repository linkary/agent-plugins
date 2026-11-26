import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { cmdSkillsSync } from '../src/commands/skills/sync.js';
import { cmdSkillsCollect } from '../src/commands/skills/collect.js';
import { cmdSkillsOrganize } from '../src/commands/skills/organize.js';
import { makeBoundContextId, makeContextId, clearSyncItemForContext, type SyncStateV1 } from '../src/core/sync-state.js';
import { resolveAdapter } from '../src/targets/adapters.js';

let fixture = '';
let home = '';
let project = '';
let central = '';
let output = '';
const originalHome = process.env.HOME;
const originalApgHome = process.env.APG_HOME;
const originalCodexHome = process.env.CODEX_HOME;
const stdinTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
const stdoutTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
let originalWrite: typeof process.stdout.write;

async function writeSkill(root: string, text = '# demo\n'): Promise<void> {
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(path.join(root, 'SKILL.md'), text);
}

beforeEach(async () => {
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-skill-bindings-'));
  home = path.join(fixture, 'home');
  project = path.join(fixture, 'project');
  central = path.join(fixture, 'central');
  await Promise.all([fs.mkdir(home), fs.mkdir(project), fs.mkdir(central)]);
  process.env.HOME = home;
  process.env.APG_HOME = central;
  delete process.env.CODEX_HOME;
  Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
  Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true });
  output = '';
  originalWrite = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { output += String(chunk); return true; }) as typeof process.stdout.write;
});

afterEach(async () => {
  process.stdout.write = originalWrite;
  if (stdinTTY) Object.defineProperty(process.stdin, 'isTTY', stdinTTY);
  else delete (process.stdin as { isTTY?: boolean }).isTTY;
  if (stdoutTTY) Object.defineProperty(process.stdout, 'isTTY', stdoutTTY);
  else delete (process.stdout as { isTTY?: boolean }).isTTY;
  if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome;
  if (originalApgHome === undefined) delete process.env.APG_HOME; else process.env.APG_HOME = originalApgHome;
  if (originalCodexHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = originalCodexHome;
  await fs.rm(fixture, { recursive: true, force: true });
});

describe('skills native bindings and shared destinations', () => {
  it('writes one physical shared skill and records every selected target binding', async () => {
    await writeSkill(path.join(central, 'skills', 'demo'));
    expect(await cmdSkillsSync(['demo'], { target: 'codex,agents,antigravity', scope: 'local', force: true }, { cwd: project })).toBe(0);
    expect(output.match(/Synced: demo/g)).toHaveLength(1);
    expect(await fs.readFile(path.join(project, '.agents', 'skills', 'demo', 'SKILL.md'), 'utf8')).toBe('# demo\n');
    const state = JSON.parse(await fs.readFile(path.join(central, 'sync-state.json'), 'utf8')) as SyncStateV1;
    expect(Object.values(state.contexts).filter((ctx) => ctx.skills?.demo)).toHaveLength(3);
    expect(await cmdSkillsOrganize([], { target: 'codex,agents,antigravity', scope: 'local', force: true }, { cwd: project })).toBe(0);
    expect(await fs.readFile(path.join(project, '.agents', 'skills', 'demo', 'SKILL.md'), 'utf8')).toBe('# demo\n');
  });

  it('imports old Codex skills only with the explicit legacy flag', async () => {
    const legacyRoot = path.join(project, '.codex', 'skills', 'demo');
    await writeSkill(legacyRoot, '# legacy\n');
    expect(await cmdSkillsCollect(['demo'], { target: 'codex', scope: 'local', force: true }, { cwd: project })).toBe(0);
    expect(await fs.access(path.join(central, 'skills', 'demo')).then(() => true).catch(() => false)).toBe(false);
    expect(await cmdSkillsCollect(['demo'], { target: 'codex', scope: 'local', legacy: true, force: true }, { cwd: project })).toBe(0);
    expect(await fs.readFile(path.join(central, 'skills', 'demo', 'SKILL.md'), 'utf8')).toBe('# legacy\n');
    expect(await fs.readFile(path.join(legacyRoot, 'SKILL.md'), 'utf8')).toBe('# legacy\n');
  });

  it('collects a symlinked package while keeping the original package intact', async () => {
    const actual = path.join(fixture, 'linked-skill');
    await writeSkill(actual, '# symlink\n');
    await fs.mkdir(path.join(project, '.cursor', 'skills'), { recursive: true });
    await fs.symlink(actual, path.join(project, '.cursor', 'skills', 'demo'));
    expect(await cmdSkillsCollect(['demo'], { target: 'cursor', scope: 'local', native: true, force: true }, { cwd: project })).toBe(0);
    expect(await fs.readFile(path.join(central, 'skills', 'demo', 'SKILL.md'), 'utf8')).toBe('# symlink\n');
    expect(await fs.readFile(path.join(actual, 'SKILL.md'), 'utf8')).toBe('# symlink\n');
  });

  it('deduplicates two symlinked target roots and keeps their shared destination', async () => {
    const actualRoot = path.join(fixture, 'shared-skills');
    await fs.mkdir(actualRoot);
    await fs.mkdir(path.join(project, '.agents'));
    await fs.mkdir(path.join(project, '.cursor'));
    await fs.symlink(actualRoot, path.join(project, '.agents', 'skills'));
    await fs.symlink(actualRoot, path.join(project, '.cursor', 'skills'));
    await writeSkill(path.join(central, 'skills', 'demo'));
    expect(await cmdSkillsSync(['demo'], { target: 'codex,cursor', scope: 'local', native: true, force: true }, { cwd: project })).toBe(0);
    expect(output.match(/Synced: demo/g)).toHaveLength(1);
    expect(await cmdSkillsOrganize([], { target: 'agents,codex,cursor', scope: 'local', native: true, force: true }, { cwd: project })).toBe(0);
    expect(await fs.readFile(path.join(actualRoot, 'demo', 'SKILL.md'), 'utf8')).toBe('# demo\n');
    expect((await fs.lstat(path.join(project, '.agents', 'skills'))).isSymbolicLink()).toBe(true);
    expect((await fs.lstat(path.join(project, '.cursor', 'skills'))).isSymbolicLink()).toBe(true);
  });

  it('does not overwrite a different central skill during legacy import without force', async () => {
    await writeSkill(path.join(project, '.codex', 'skills', 'demo'), '# legacy\n');
    await writeSkill(path.join(central, 'skills', 'demo'), '# central\n');
    expect(await cmdSkillsCollect(['demo'], { target: 'codex', scope: 'local', legacy: true }, { cwd: project })).toBe(1);
    expect(await fs.readFile(path.join(central, 'skills', 'demo', 'SKILL.md'), 'utf8')).toBe('# central\n');
    expect(await fs.readFile(path.join(project, '.codex', 'skills', 'demo', 'SKILL.md'), 'utf8')).toBe('# legacy\n');
  });

  it('updates one symlinked package without replacing either client link', async () => {
    const actualSkill = path.join(fixture, 'actual-package');
    await writeSkill(actualSkill, '# old\n');
    await writeSkill(path.join(central, 'skills', 'demo'), '# updated\n');
    await fs.mkdir(path.join(project, '.agents', 'skills'), { recursive: true });
    await fs.mkdir(path.join(project, '.cursor', 'skills'), { recursive: true });
    const sharedLink = path.join(project, '.agents', 'skills', 'demo');
    const cursorLink = path.join(project, '.cursor', 'skills', 'demo');
    await fs.symlink(actualSkill, sharedLink);
    await fs.symlink(actualSkill, cursorLink);
    expect(await cmdSkillsSync(['demo'], { target: 'codex,cursor', scope: 'local', native: true, force: true }, { cwd: project })).toBe(0);
    expect(output.match(/Synced: demo/g)).toHaveLength(1);
    expect(await fs.readFile(path.join(actualSkill, 'SKILL.md'), 'utf8')).toBe('# updated\n');
    expect((await fs.lstat(sharedLink)).isSymbolicLink()).toBe(true);
    expect((await fs.lstat(cursorLink)).isSymbolicLink()).toBe(true);
  });

  it('does not reuse a sync baseline after a package symlink is redirected', async () => {
    const original = path.join(fixture, 'original-package');
    const redirected = path.join(fixture, 'redirected-package');
    const centralSkill = path.join(central, 'skills', 'demo');
    await writeSkill(original, '# original\n');
    await writeSkill(redirected, '# original\n');
    await writeSkill(centralSkill, '# original\n');
    await fs.mkdir(path.join(project, '.cursor', 'skills'), { recursive: true });
    const link = path.join(project, '.cursor', 'skills', 'demo');
    await fs.symlink(original, link);
    const flags = { target: 'cursor', scope: 'local', native: true };
    expect(await cmdSkillsSync(['demo'], flags, { cwd: project })).toBe(0);
    const stateBefore = await fs.readFile(path.join(central, 'sync-state.json'), 'utf8');

    await fs.unlink(link);
    await fs.symlink(redirected, link);
    await writeSkill(centralSkill, '# central edit\n');

    expect(await cmdSkillsSync(['demo'], flags, { cwd: project })).toBe(1);
    expect(await fs.readFile(path.join(redirected, 'SKILL.md'), 'utf8')).toBe('# original\n');
    expect(await fs.readFile(path.join(original, 'SKILL.md'), 'utf8')).toBe('# original\n');
    expect(await fs.readFile(path.join(central, 'sync-state.json'), 'utf8')).toBe(stateBefore);
    expect(await fs.readlink(link)).toBe(redirected);
  });

  it('does not reuse a collect baseline after a package symlink is redirected', async () => {
    const original = path.join(fixture, 'original-package');
    const redirected = path.join(fixture, 'redirected-package');
    const centralSkill = path.join(central, 'skills', 'demo');
    await writeSkill(original, '# original\n');
    await writeSkill(redirected, '# redirected edit\n');
    await writeSkill(centralSkill, '# original\n');
    await fs.mkdir(path.join(project, '.cursor', 'skills'), { recursive: true });
    const link = path.join(project, '.cursor', 'skills', 'demo');
    await fs.symlink(original, link);
    const flags = { target: 'cursor', scope: 'local', native: true };
    expect(await cmdSkillsSync(['demo'], flags, { cwd: project })).toBe(0);
    const stateBefore = await fs.readFile(path.join(central, 'sync-state.json'), 'utf8');

    await fs.unlink(link);
    await fs.symlink(redirected, link);

    expect(await cmdSkillsCollect(['demo'], flags, { cwd: project })).toBe(1);
    expect(await fs.readFile(path.join(centralSkill, 'SKILL.md'), 'utf8')).toBe('# original\n');
    expect(await fs.readFile(path.join(original, 'SKILL.md'), 'utf8')).toBe('# original\n');
    expect(await fs.readFile(path.join(redirected, 'SKILL.md'), 'utf8')).toBe('# redirected edit\n');
    expect(await fs.readFile(path.join(central, 'sync-state.json'), 'utf8')).toBe(stateBefore);
    expect(await fs.readlink(link)).toBe(redirected);
  });

  it('shares a package baseline between sync and collect for normal one-sided edits', async () => {
    const actual = path.join(fixture, 'same-package');
    const centralSkill = path.join(central, 'skills', 'demo');
    await writeSkill(actual, '# original\n');
    await writeSkill(centralSkill, '# original\n');
    await fs.mkdir(path.join(project, '.cursor', 'skills'), { recursive: true });
    const link = path.join(project, '.cursor', 'skills', 'demo');
    await fs.symlink(actual, link);
    const flags = { target: 'cursor', scope: 'local', native: true };
    expect(await cmdSkillsSync(['demo'], flags, { cwd: project })).toBe(0);

    await writeSkill(centralSkill, '# central edit\n');
    expect(await cmdSkillsSync(['demo'], flags, { cwd: project })).toBe(0);
    expect(await fs.readFile(path.join(actual, 'SKILL.md'), 'utf8')).toBe('# central edit\n');

    await writeSkill(actual, '# target edit\n');
    expect(await cmdSkillsCollect(['demo'], flags, { cwd: project })).toBe(0);
    expect(await fs.readFile(path.join(centralSkill, 'SKILL.md'), 'utf8')).toBe('# target edit\n');
    expect(await fs.readlink(link)).toBe(actual);
    const state = JSON.parse(await fs.readFile(path.join(central, 'sync-state.json'), 'utf8')) as SyncStateV1;
    const packageContext = await makeBoundContextId({ target: 'cursor', scope: 'local', projectRoot: project, destination: actual });
    expect(Object.keys(state.contexts)).toEqual([packageContext]);
    expect(state.contexts[packageContext]?.skills.demo).toBeDefined();
  });

  for (const force of [false, true]) {
    it(`rejects different skill names sharing one physical destination before writing (force=${force})`, async () => {
      const actualSkill = path.join(fixture, 'colliding-package');
      await writeSkill(actualSkill, '# alpha\n');
      await writeSkill(path.join(central, 'skills', 'alpha'), '# alpha\n');
      await writeSkill(path.join(central, 'skills', 'beta'), '# beta\n');
      await fs.mkdir(path.join(project, '.cursor', 'skills'), { recursive: true });
      const alphaLink = path.join(project, '.cursor', 'skills', 'alpha');
      const betaLink = path.join(project, '.cursor', 'skills', 'beta');
      await fs.symlink(actualSkill, alphaLink);
      await fs.symlink(actualSkill, betaLink);

      expect(await cmdSkillsSync(['alpha', 'beta'], { target: 'cursor', scope: 'local', native: true, force }, { cwd: project })).toBe(1);
      expect(await fs.readFile(path.join(actualSkill, 'SKILL.md'), 'utf8')).toBe('# alpha\n');
      expect((await fs.lstat(alphaLink)).isSymbolicLink()).toBe(true);
      expect((await fs.lstat(betaLink)).isSymbolicLink()).toBe(true);
      expect(await fs.access(path.join(central, 'sync-state.json')).then(() => true).catch(() => false)).toBe(false);
    });
  }

  it('rejects destination collisions before a forced overwrite of an earlier entry', async () => {
    const actualSkill = path.join(fixture, 'colliding-package');
    await writeSkill(actualSkill, '# original\n');
    await writeSkill(path.join(central, 'skills', 'alpha'), '# alpha\n');
    await writeSkill(path.join(central, 'skills', 'beta'), '# alpha\n');
    await fs.mkdir(path.join(project, '.cursor', 'skills'), { recursive: true });
    await fs.symlink(actualSkill, path.join(project, '.cursor', 'skills', 'alpha'));
    await fs.symlink(actualSkill, path.join(project, '.cursor', 'skills', 'beta'));

    expect(await cmdSkillsSync(['alpha', 'beta'], { target: 'cursor', scope: 'local', native: true, force: true }, { cwd: project })).toBe(1);
    expect(await fs.readFile(path.join(actualSkill, 'SKILL.md'), 'utf8')).toBe('# original\n');
    expect(await fs.access(path.join(central, 'sync-state.json')).then(() => true).catch(() => false)).toBe(false);
  });

  it('binds history to the physical destination and binding version', async () => {
    const original = path.join(fixture, 'real-root');
    await fs.mkdir(original);
    const alias = path.join(fixture, 'alias');
    await fs.symlink(original, alias);
    const params = { target: 'codex', scope: 'global' };
    const first = await makeBoundContextId({ ...params, destination: path.join(original, 'skills') });
    expect(await makeBoundContextId({ ...params, destination: path.join(alias, 'skills') })).toBe(first);
    expect(await makeBoundContextId({ ...params, destination: path.join(fixture, 'another', 'skills') })).not.toBe(first);
    expect(await makeBoundContextId({ ...params, destination: path.join(original, 'skills'), bindingVersion: 2 })).not.toBe(first);
    expect(first).not.toBe(makeContextId(params));
    const state: SyncStateV1 = { version: 1, contexts: {
      [first]: { skills: { demo: { hash: 'old', syncedAt: 'yesterday' } } },
      [makeContextId(params)]: { skills: { demo: { hash: 'older', syncedAt: 'yesterday' } } },
      'cursor:global': { skills: { demo: { hash: 'keep', syncedAt: 'yesterday' } } },
    } };
    clearSyncItemForContext(state, { ...params, resource: 'skills', name: 'demo' });
    expect(state.contexts[first]!.skills.demo).toBeUndefined();
    expect(state.contexts[makeContextId(params)]!.skills.demo).toBeUndefined();
    expect(state.contexts['cursor:global']!.skills.demo?.hash).toBe('keep');
  });

  it('keeps Antigravity app and CLI user skill roots separate in sync and removal', async () => {
    // Bun caches os.homedir at process startup: isolate global operations in a child.
    const name = path.basename(fixture);
    await writeSkill(path.join(central, 'skills', name));
    const cliSkill = path.join(home, '.gemini', 'antigravity-cli', 'skills', name);
    const appSkill = path.join(home, '.gemini', 'config', 'skills', name);
    await writeSkill(appSkill, '# app\n');
    const result = spawnSync(process.execPath, ['-e', `
      import fs from 'node:fs/promises';
      import { cmdSkillsSync } from './src/commands/skills/sync.ts';
      import { cmdSkillsRemove } from './src/commands/skills/rm.ts';
      const flags = { target: 'antigravity', scope: 'global', surface: 'cli', force: true };
      const ctx = { cwd: ${JSON.stringify(project)} };
      if (await cmdSkillsSync([${JSON.stringify(name)}], flags, ctx) !== 0) throw new Error('sync failed');
      if (await fs.readFile(${JSON.stringify(path.join(cliSkill, 'SKILL.md'))}, 'utf8') !== '# demo\\n') throw new Error('CLI skill missing');
      if (await cmdSkillsRemove([${JSON.stringify(name)}], flags, ctx) !== 0) throw new Error('remove failed');
    `], { cwd: process.cwd(), env: { ...process.env, HOME: home, APG_HOME: central }, encoding: 'utf8' });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(await fs.access(cliSkill).then(() => true).catch(() => false)).toBe(false);
    expect(await fs.readFile(path.join(appSkill, 'SKILL.md'), 'utf8')).toBe('# app\n');
  });

  it('chooses an existing OpenCode JSONC file and exposes its actual binding path', async () => {
    await fs.writeFile(path.join(project, 'opencode.json'), '{}');
    await fs.writeFile(path.join(project, 'opencode.jsonc'), '{ /* comment */ }');
    const spec = resolveAdapter('opencode')!.resolveMcpConfig!({ scope: 'local', projectRoot: project, homeDir: home });
    expect(spec?.configPath).toBe(path.join(project, 'opencode.jsonc'));
    expect(spec?.format).toBe('jsonc');
  });
});
