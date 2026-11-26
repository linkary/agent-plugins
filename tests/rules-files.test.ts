import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { computeCanonicalRuleHash, parseRuleToCanonical } from '../src/util/rule-transform.js';
import { toRuleItem } from '../src/util/global-rules-store.js';

let fixture: string;
let project: string;
let central: string;
let home: string;

beforeEach(async () => {
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-rules-files-'));
  project = path.join(fixture, 'project');
  central = path.join(fixture, 'central');
  home = path.join(fixture, 'home');
  await Promise.all([project, home, path.join(central, 'rules')].map((dir) => fs.mkdir(dir, { recursive: true })));
});
afterEach(async () => { await fs.rm(fixture, { recursive: true, force: true }); });

async function run(operation: 'sync' | 'collect' | 'rm', names: string[], flags: Record<string, unknown>) {
  const exports = { sync: 'cmdRulesSync', collect: 'cmdRulesCollect', rm: 'cmdRulesRemove' };
  const file = operation === 'rm' ? 'rm' : operation;
  const script = `const { ${exports[operation]}: command } = await import('./src/commands/rules/${file}.ts'); process.exitCode = await command(${JSON.stringify(names)}, ${JSON.stringify(flags)}, { cwd: process.env.TEST_PROJECT });`;
  const proc = Bun.spawn([process.execPath, '--eval', script], { cwd: process.cwd(), env: { ...process.env, HOME: home, APG_HOME: central, TEST_PROJECT: project, AP_CURSOR_USER_RULES_FILE: path.join(home, 'cursor-user.txt') }, stdout: 'pipe', stderr: 'pipe' });
  const [code, output, error] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code, output, error };
}

async function write(relative: string, content: string) {
  await fs.mkdir(path.dirname(relative), { recursive: true });
  await fs.writeFile(relative, content);
}

describe('native modular rule operations', () => {
  it('syncs path conditions to native Cursor, Claude and flat Antigravity files', async () => {
    const source = '---\npaths:\n  - "src/**/*.ts"\n---\nTyped source rule\n';
    await write(path.join(central, 'rules', 'web', 'types.md'), source);
    const cases = [
      { target: 'cursor', relative: '.cursor/rules/web/types.mdc', field: 'globs:' },
      { target: 'claude-code', relative: '.claude/rules/web/types.md', field: 'paths:' },
      { target: 'antigravity', relative: '.agents/rules/web%2Ftypes.md', field: 'trigger: glob' },
    ];
    for (const { target, relative, field } of cases) {
      const result = await run('sync', ['web/types'], { target, scope: 'local', force: true });
      expect(result.code).toBe(0);
      const actual = await fs.readFile(path.join(project, relative), 'utf8');
      expect(actual).toContain(field);
      expect(computeCanonicalRuleHash(parseRuleToCanonical(relative, actual, target as 'cursor' | 'claude-code' | 'antigravity'))).toBe(computeCanonicalRuleHash(parseRuleToCanonical('web/types.md', source)));
    }
  });

  it('collects and re-syncs Qoder manual rules without turning retained paths into automatic activation', async () => {
    const native = path.join(project, '.qoder/rules/team/style.md');
    await write(native, '---\ndescription: Manual release checklist\nalwaysApply: false\nglobs: "src/**"\n---\nScoped rule\n');
    expect((await run('collect', [], { target: 'qoder', force: true })).code).toBe(0);
    const actual = await fs.readFile(path.join(central, 'rules/team/style.md'), 'utf8');
    expect(actual).toContain('ap_activation: manual');
    expect(parseRuleToCanonical('team/style.md', actual).paths).toEqual(['src/**']);
    await fs.rm(native);
    expect((await run('sync', ['team/style'], { target: 'qodercli', scope: 'local', force: true })).code).toBe(0);
    const synced = await fs.readFile(native, 'utf8');
    expect(synced).toContain('trigger: manual');
    expect(synced).not.toContain('alwaysApply:');
    expect(parseRuleToCanonical('team/style.md', synced, 'qodercli').activation).toBe('manual');
    expect((await run('collect', [], { target: 'qodercli', scope: 'local', force: true })).code).toBe(0);
    expect(parseRuleToCanonical('team/style.md', await fs.readFile(path.join(central, 'rules/team/style.md'), 'utf8')).activation).toBe('manual');
  });

  it('rejects conversion that would make a manual rule automatic even with force', async () => {
    await write(path.join(central, 'rules/release.md'), '---\nap_activation: manual\n---\nRelease checklist\n');
    const result = await run('sync', ['release'], { target: 'claude-code', scope: 'local', force: true });
    expect(result.code).toBe(1);
    expect(result.error).toContain('manual activation');
    expect(await fs.stat(path.join(project, '.claude/rules/release.md')).catch(() => null)).toBeNull();
  });

  it('preserves changed native rules until explicit force and reports the conflict', async () => {
    await write(path.join(central, 'rules/demo.md'), 'Central rule\n');
    await write(path.join(project, '.claude/rules/demo.md'), 'User edits\n');
    expect((await run('sync', ['demo'], { target: 'claude-code', scope: 'local' })).code).toBe(1);
    expect(await fs.readFile(path.join(project, '.claude/rules/demo.md'), 'utf8')).toBe('User edits\n');
    expect((await run('sync', ['demo'], { target: 'claude-code', scope: 'local', force: true })).code).toBe(0);
    expect(await fs.readFile(path.join(project, '.claude/rules/demo.md'), 'utf8')).toContain('Central rule');
  });

  it('rejects conflicting sources before collecting anything even with force', async () => {
    await write(path.join(project, '.cursor/rules/demo.mdc'), '---\nalwaysApply: true\n---\nCursor source\n');
    await write(path.join(project, '.claude/rules/demo.md'), 'Claude source\n');
    await write(path.join(project, '.cursor/rules/another.mdc'), '---\nalwaysApply: true\n---\nAnother rule\n');
    const result = await run('collect', [], { target: 'cursor,claude-code', scope: 'local', force: true });
    expect(result.code).toBe(1);
    expect(result.error).toContain('Conflicting collected rule');
    expect(await fs.stat(path.join(central, 'rules/demo.md')).catch(() => null)).toBeNull();
    expect(await fs.stat(path.join(central, 'rules/another.md')).catch(() => null)).toBeNull();
  });

  it('dry-run does not create central or native files', async () => {
    await write(path.join(central, 'rules/demo.md'), 'Rule\n');
    expect((await run('sync', [], { target: 'claude-code', scope: 'local', 'dry-run': true, force: true })).code).toBe(0);
    expect(await fs.stat(path.join(project, '.claude')).catch(() => null)).toBeNull();
    await write(path.join(project, '.qoder/rules/team.md'), 'Qoder rule\n');
    expect((await run('collect', [], { target: 'qoder', 'dry-run': true, force: true })).code).toBe(0);
    expect(await fs.stat(path.join(central, 'rules/team.md')).catch(() => null)).toBeNull();
  });

  it('keeps global text and modular rules in their own native files', async () => {
    await write(path.join(central, 'rules/demo.md'), 'Modular rule\n');
    await write(path.join(central, 'rules/_global.json'), JSON.stringify([toRuleItem('Global item')]));
    expect((await run('sync', [], { target: 'claude-code', scope: 'global', force: true })).code).toBe(0);
    expect(await fs.readFile(path.join(home, '.claude/rules/demo.md'), 'utf8')).toContain('Modular rule');
    expect(await fs.readFile(path.join(home, '.claude/CLAUDE.md'), 'utf8')).toContain('Global item');
    const before = await fs.readFile(path.join(home, '.claude/CLAUDE.md'), 'utf8');
    expect((await run('rm', ['demo.md'], { target: 'claude-code', scope: 'global' })).code).toBe(0);
    expect(await fs.readFile(path.join(home, '.claude/CLAUDE.md'), 'utf8')).toBe(before);
  });

  it('returns nonzero and a native alternative for unsupported targets and scopes', async () => {
    await write(path.join(central, 'rules/_global.json'), JSON.stringify([toRuleItem('Rule')]));
    for (const operation of ['sync', 'collect'] as const) {
      const codex = await run(operation, [], { target: 'codex', scope: 'local', force: true });
      expect(codex.code).toBe(1);
      expect(codex.error).toContain('AGENTS.md');
      expect((await run(operation, [], { target: 'qoder', scope: 'global', force: true })).code).toBe(1);
    }
  });
});

describe('managed Qoder rule lifecycle', () => {
  it('reads user edits from Markdown instead of a stale sidecar', async () => {
    await write(path.join(central, 'rules/_global.json'), JSON.stringify([toRuleItem('Old rule')]));
    expect((await run('sync', [], { target: 'qoder', force: true })).code).toBe(0);
    const file = path.join(project, '.qoder/rules/agent-plugins-global.md');
    await fs.writeFile(file, (await fs.readFile(file, 'utf8')).replace('Old rule', 'Edited rule'));
    await write(path.join(central, 'rules/_global.json'), JSON.stringify([toRuleItem('New rule')]));
    expect((await run('sync', [], { target: 'qoder', force: true })).code).toBe(0);
    const actual = await fs.readFile(file, 'utf8');
    expect(actual).toContain('Edited rule');
    expect(actual).toContain('New rule');
    expect(actual).not.toContain('Old rule');
  });

  it('deleting the managed Markdown also deletes its state and does not restore stale items', async () => {
    await write(path.join(central, 'rules/_global.json'), JSON.stringify([toRuleItem('Old rule')]));
    expect((await run('sync', [], { target: 'qoder', force: true })).code).toBe(0);
    expect((await run('rm', ['agent-plugins-global.md'], { target: 'qoder' })).code).toBe(0);
    expect(await fs.stat(path.join(project, '.qoder/rules/.agent-plugins-global.json')).catch(() => null)).toBeNull();
    await write(path.join(central, 'rules/_global.json'), JSON.stringify([toRuleItem('New rule')]));
    expect((await run('sync', [], { target: 'qoder,qodercli', force: true })).code).toBe(0);
    const actual = await fs.readFile(path.join(project, '.qoder/rules/agent-plugins-global.md'), 'utf8');
    expect(actual).toContain('New rule');
    expect(actual).not.toContain('Old rule');
  });

  it('local collect recovers the actual managed items', async () => {
    await write(path.join(central, 'rules/_global.json'), JSON.stringify([toRuleItem('Old rule')]));
    expect((await run('sync', [], { target: 'qoder', force: true })).code).toBe(0);
    const file = path.join(project, '.qoder/rules/agent-plugins-global.md');
    await fs.writeFile(file, (await fs.readFile(file, 'utf8')).replace('Old rule', 'Actual edited rule'));
    await fs.rm(path.join(central, 'rules/_global.json'));
    expect((await run('collect', [], { target: 'qoder', force: true })).code).toBe(0);
    const items = JSON.parse(await fs.readFile(path.join(central, 'rules/_global.json'), 'utf8'));
    expect(items.map((item: { content: string }) => item.content)).toEqual(['Actual edited rule']);
  });

  it('ignores a corrupt derived cache while retaining the actual Markdown items', async () => {
    await write(path.join(central, 'rules/_global.json'), JSON.stringify([toRuleItem('Actual rule')]));
    expect((await run('sync', [], { target: 'qoder', force: true })).code).toBe(0);
    await fs.writeFile(path.join(project, '.qoder/rules/.agent-plugins-global.json'), 'null');
    await fs.rm(path.join(central, 'rules/_global.json'));
    expect((await run('collect', [], { target: 'qoder', force: true })).code).toBe(0);
    const items = JSON.parse(await fs.readFile(path.join(central, 'rules/_global.json'), 'utf8'));
    expect(items.map((item: { content: string }) => item.content)).toEqual(['Actual rule']);
  });

  it('rejects a central file that collides with managed global items before writing', async () => {
    await write(path.join(central, 'rules/_global.json'), JSON.stringify([toRuleItem('Global rule')]));
    await write(path.join(central, 'rules/agent-plugins-global.md'), 'Modular rule\n');
    expect((await run('sync', [], { target: 'qoder', force: true })).code).toBe(1);
    expect(await fs.stat(path.join(project, '.qoder')).catch(() => null)).toBeNull();
  });
});
