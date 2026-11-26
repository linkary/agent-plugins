import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { cmdRulesSync } from '../src/commands/rules/sync.js';
import { cmdRulesCollect } from '../src/commands/rules/collect.js';
import { readCentralGlobalRuleItems, writeCentralGlobalRuleItems } from '../src/core/rule-store.js';
import { toRuleItem } from '../src/util/global-rules-store.js';

let fixture: string;
let previous: Record<string, string | undefined>;
beforeEach(async () => {
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-rules-isolation-'));
  previous = { HOME: process.env.HOME, APG_HOME: process.env.APG_HOME, AP_CURSOR_USER_RULES_FILE: process.env.AP_CURSOR_USER_RULES_FILE };
  process.env.HOME = path.join(fixture, 'home');
  process.env.APG_HOME = path.join(fixture, 'central');
  process.env.AP_CURSOR_USER_RULES_FILE = path.join(fixture, 'user-rules.txt');
  await fs.mkdir(path.join(fixture, 'project'), { recursive: true });
  await fs.writeFile(process.env.AP_CURSOR_USER_RULES_FILE, 'Global sentinel\n');
});
afterEach(async () => {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  await fs.rm(fixture, { recursive: true, force: true });
});

describe('rules scope and storage safety', () => {
  it('local sync never changes user rules', async () => {
    await writeCentralGlobalRuleItems([toRuleItem('Project guidance')]);
    const result = await cmdRulesSync([], { target: 'cursor', scope: 'local', force: true }, { cwd: path.join(fixture, 'project') });
    expect(result).toBe(0);
    expect(await fs.readFile(process.env.AP_CURSOR_USER_RULES_FILE!, 'utf8')).toBe('Global sentinel\n');
  });

  it('local collect reads project files without collecting user rules', async () => {
    const rulesDir = path.join(fixture, 'project', '.cursor', 'rules');
    await fs.mkdir(rulesDir, { recursive: true });
    await fs.writeFile(path.join(rulesDir, 'project.mdc'), '---\nglobs: src/**\n---\nProject rule\n');
    expect(await cmdRulesCollect([], { target: 'cursor', scope: 'local', force: true }, { cwd: path.join(fixture, 'project') })).toBe(0);
    expect((await readCentralGlobalRuleItems()).map((item) => item.content)).not.toContain('Global sentinel');
    expect(await fs.readFile(path.join(process.env.APG_HOME!, 'rules', 'project.md'), 'utf8')).toContain('Project rule');
  });

  it('interactive local rm lists project files and never removes global items', async () => {
    const rulesDir = path.join(fixture, 'project', '.cursor', 'rules');
    await fs.mkdir(rulesDir, { recursive: true });
    await fs.writeFile(path.join(rulesDir, 'project.mdc'), 'Project rule\n');
    const script = `
      import { mock } from 'bun:test';
      mock.module('./src/util/prompt.js', () => ({
        promptMultiSelect: async (params) => params.options.map((item) => item.value),
        promptReviewConfirm: async () => true,
        promptSelect: async (params) => params.options[0]?.value,
      }));
      Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
      Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
      const { cmdRulesRemove } = await import('./src/commands/rules/rm.ts');
      process.exitCode = await cmdRulesRemove([], { target: 'cursor', scope: 'local', cwd: process.env.TEST_PROJECT }, { cwd: process.env.TEST_PROJECT });
    `;
    const proc = Bun.spawn([process.execPath, '--eval', script], { cwd: process.cwd(), env: { ...process.env, TEST_PROJECT: path.join(fixture, 'project') }, stdout: 'pipe', stderr: 'pipe' });
    const [code, output, error] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    expect({ code, error }).toEqual({ code: 0, error: '' });
    expect(output).toContain('project.mdc');
    expect(await fs.readFile(process.env.AP_CURSOR_USER_RULES_FILE!, 'utf8')).toBe('Global sentinel\n');
    expect(await fs.stat(path.join(rulesDir, 'project.mdc')).catch(() => null)).toBeNull();
  });

  it('rejects corrupted central JSON without rewriting it', async () => {
    const file = path.join(process.env.APG_HOME!, 'rules', '_global.json');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, '{ broken');
    await expect(readCentralGlobalRuleItems()).rejects.toThrow();
    expect(await fs.readFile(file, 'utf8')).toBe('{ broken');
  });

  it('rejects a valid JSON document with an invalid rule schema', async () => {
    const file = path.join(process.env.APG_HOME!, 'rules', '_global.json');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, '[{"content":"Rule","hash":17}]');
    await expect(readCentralGlobalRuleItems()).rejects.toThrow('schema');
    expect(await fs.readFile(file, 'utf8')).toBe('[{"content":"Rule","hash":17}]');
  });

  it('dry-run reads legacy central rules without migrating or deleting them', async () => {
    const file = path.join(process.env.APG_HOME!, 'rules', '_global.md');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, 'Legacy project rule\n');
    await cmdRulesSync([], { target: 'qoder', scope: 'local', 'dry-run': true }, { cwd: path.join(fixture, 'project') });
    expect(await fs.readFile(file, 'utf8')).toBe('Legacy project rule\n');
    expect(await fs.stat(path.join(path.dirname(file), '_global.json')).catch(() => null)).toBeNull();
  });
});
