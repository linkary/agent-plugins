import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { cmdAgentsSync } from '../src/commands/agents/sync.js';
import { cmdAgentsCollect } from '../src/commands/agents/collect.js';
import { readCentralAgentSpec, writeCentralAgentSpec } from '../src/core/agent-store.js';
import { loadSyncState, makeBoundContextId } from '../src/core/sync-state.js';
import { pathExists } from '../src/util/fs-utils.js';
import { scanFilesystemAgents } from '../src/util/agent-transform.js';

let fixture: string;
let project: string;
let centralFile: string;
let targetDir: string;
let previousHome: string | undefined;
let previousLegacyHome: string | undefined;
const flags = { target: 'cursor', scope: 'local' };
const agentContent = (version: string) => `---\nname: reviewer\ndescription: Review fixture\n---\nReview ${version}.\n`;

beforeEach(async () => {
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-agents-binding-'));
  previousHome = process.env.APG_HOME;
  previousLegacyHome = process.env.AGENT_PLUGINS_HOME;
  process.env.APG_HOME = path.join(fixture, 'central');
  delete process.env.AGENT_PLUGINS_HOME;
  project = path.join(fixture, 'project');
  targetDir = path.join(project, '.cursor', 'agents');
  centralFile = path.join(process.env.APG_HOME, 'agents', 'reviewer.md');
  await fs.mkdir(path.dirname(centralFile), { recursive: true });
  await fs.mkdir(targetDir, { recursive: true });
  await fs.writeFile(centralFile, agentContent('version one'));
});

afterEach(async () => {
  if (previousHome === undefined) delete process.env.APG_HOME;
  else process.env.APG_HOME = previousHome;
  if (previousLegacyHome === undefined) delete process.env.AGENT_PLUGINS_HOME;
  else process.env.AGENT_PLUGINS_HOME = previousLegacyHome;
  await fs.rm(fixture, { recursive: true, force: true });
});

const sync = () => cmdAgentsSync(['reviewer'], flags, { cwd: project });
const collect = () => cmdAgentsCollect(['reviewer'], flags, { cwd: project });
const boundId = (destination: string) => makeBoundContextId({ target: 'cursor', scope: 'local', projectRoot: project, destination });

describe('agent destination bindings', () => {
  it('does not borrow history after a single agent file link changes target', async () => {
    const first = path.join(fixture, 'first.md');
    const second = path.join(fixture, 'second.md');
    const link = path.join(targetDir, 'reviewer.md');
    await fs.writeFile(first, agentContent('version one'));
    await fs.writeFile(second, agentContent('version one'));
    await fs.symlink(first, link);
    expect(await sync()).toBe(0);
    await fs.writeFile(centralFile, agentContent('version two'));
    await fs.unlink(link);
    await fs.symlink(second, link);
    expect(await sync()).toBe(1);
    expect(await fs.readlink(link)).toBe(second);
    expect(await fs.readFile(second, 'utf8')).toBe(agentContent('version one'));
  });

  it('does not collect a retargeted agent file using another file baseline', async () => {
    const first = path.join(fixture, 'first.md');
    const second = path.join(fixture, 'second.md');
    const link = path.join(targetDir, 'reviewer.md');
    await fs.writeFile(first, agentContent('version one'));
    await fs.writeFile(second, agentContent('incoming version'));
    await fs.symlink(first, link);
    expect(await sync()).toBe(0);
    await fs.unlink(link);
    await fs.symlink(second, link);
    expect(await collect()).toBe(1);
    expect(await fs.readFile(centralFile, 'utf8')).toBe(agentContent('version one'));
    expect(await fs.readlink(link)).toBe(second);
  });

  it('does not borrow package history after the package link changes target', async () => {
    const first = path.join(fixture, 'first-package');
    const second = path.join(fixture, 'second-package');
    const link = path.join(targetDir, 'reviewer');
    for (const dir of [first, second]) {
      await fs.mkdir(dir);
      await fs.writeFile(path.join(dir, 'AGENT.md'), agentContent('version one'));
    }
    await fs.symlink(first, link);
    expect(await sync()).toBe(0);
    await fs.writeFile(centralFile, agentContent('version two'));
    await fs.unlink(link);
    await fs.symlink(second, link);
    expect(await sync()).toBe(1);
    expect(await fs.readlink(link)).toBe(second);
    expect(await fs.readFile(path.join(second, 'AGENT.md'), 'utf8')).toBe(agentContent('version one'));
  });

  it('does not collect a retargeted package using the previous package baseline', async () => {
    const first = path.join(fixture, 'first-package');
    const second = path.join(fixture, 'second-package');
    const link = path.join(targetDir, 'reviewer');
    await fs.mkdir(first);
    await fs.mkdir(second);
    await fs.writeFile(path.join(first, 'AGENT.md'), agentContent('version one'));
    await fs.writeFile(path.join(second, 'AGENT.md'), agentContent('incoming version'));
    await fs.symlink(first, link);
    expect(await sync()).toBe(0);
    await fs.unlink(link);
    await fs.symlink(second, link);
    expect(await collect()).toBe(1);
    expect(await fs.readFile(centralFile, 'utf8')).toBe(agentContent('version one'));
    expect(await fs.readlink(link)).toBe(second);
  });

  it('keeps normal file edits eligible for sync, collect, and a subsequent sync', async () => {
    const targetFile = path.join(targetDir, 'reviewer.md');
    expect(await sync()).toBe(0);
    await fs.writeFile(centralFile, agentContent('version two'));
    expect(await sync()).toBe(0);
    await fs.writeFile(targetFile, agentContent('version three'));
    expect(await collect()).toBe(0);
    expect((await readCentralAgentSpec('reviewer'))?.spec.prompt).toBe('Review version three.\n');
    await writeCentralAgentSpec({ name: 'reviewer', description: 'Review fixture', prompt: 'Review version four.\n' });
    expect(await sync()).toBe(0);
    expect(await fs.readFile(targetFile, 'utf8')).toContain('Review version four.\n');
  });

  it('records the newly written preferred file after replacing an alternate package', async () => {
    const alternate = path.join(targetDir, 'reviewer');
    const preferred = path.join(targetDir, 'reviewer.md');
    await fs.mkdir(alternate);
    await fs.writeFile(path.join(alternate, 'AGENT.md'), agentContent('version one'));
    expect(await sync()).toBe(0);
    const alternateId = await boundId(alternate);
    await fs.writeFile(centralFile, agentContent('version two'));
    expect(await sync()).toBe(0);
    expect(await pathExists(alternate)).toBe(false);
    const state = await loadSyncState();
    const preferredId = await boundId(preferred);
    expect(state.contexts[preferredId]?.agents?.reviewer).toBeDefined();
    expect(state.contexts[preferredId]?.agents?.reviewer?.hash).not.toBe(state.contexts[alternateId]?.agents?.reviewer?.hash);
    await fs.writeFile(centralFile, agentContent('version three'));
    expect(await sync()).toBe(0);
  });

  it('binds the preferred package after adding resources and preserves bidirectional package updates', async () => {
    const targetFile = path.join(targetDir, 'reviewer.md');
    const targetPackage = path.join(targetDir, 'reviewer');
    expect(await sync()).toBe(0);
    await writeCentralAgentSpec({ name: 'reviewer', description: 'Review fixture', prompt: 'Review version two.\n' });
    const centralPackage = path.join(process.env.APG_HOME!, 'agents', 'reviewer');
    const centralResource = path.join(centralPackage, 'resources', 'template.txt');
    await fs.mkdir(path.dirname(centralResource), { recursive: true });
    await fs.writeFile(centralResource, 'Review template.\n');
    expect(await sync()).toBe(0);
    expect(await pathExists(targetFile)).toBe(false);
    expect((await loadSyncState()).contexts[await boundId(targetPackage)]?.agents?.reviewer).toBeDefined();
    const targetPrompt = path.join(targetPackage, 'AGENT.md');
    await fs.writeFile(targetPrompt, agentContent('version three'));
    expect(await collect()).toBe(0);
    expect((await readCentralAgentSpec('reviewer'))?.spec.prompt).toBe('Review version three.\n');
    expect(await fs.readFile(centralResource, 'utf8')).toBe('Review template.\n');
    await fs.writeFile(path.join(centralPackage, 'prompt.md'), 'Review version four.\n');
    expect(await sync()).toBe(0);
    expect(await fs.readFile(targetPrompt, 'utf8')).toContain('Review version four.\n');
    expect(await fs.readFile(path.join(targetPackage, 'template.txt'), 'utf8')).toBe('Review template.\n');
  });

  it('does not apply an alternate package baseline to a separately created preferred file', async () => {
    const alternate = path.join(targetDir, 'reviewer');
    const preferred = path.join(targetDir, 'reviewer.md');
    await fs.mkdir(alternate);
    await fs.writeFile(path.join(alternate, 'AGENT.md'), agentContent('version one'));
    expect(await sync()).toBe(0);
    await fs.writeFile(preferred, agentContent('version one'));
    await fs.writeFile(centralFile, agentContent('version two'));
    expect(await sync()).toBe(1);
    expect(await fs.readFile(preferred, 'utf8')).toBe(agentContent('version one'));
    expect(await pathExists(alternate)).toBe(true);
  });

  it('records the physical file created after replacing a linked destination', async () => {
    const first = path.join(fixture, 'first.md');
    const link = path.join(targetDir, 'reviewer.md');
    await fs.writeFile(first, agentContent('version one'));
    await fs.symlink(first, link);
    expect(await sync()).toBe(0);
    const firstId = await boundId(link);
    await fs.writeFile(centralFile, agentContent('version two'));
    expect(await sync()).toBe(0);
    expect((await fs.lstat(link)).isSymbolicLink()).toBe(false);
    const actualId = await boundId(link);
    expect(actualId).not.toBe(firstId);
    const state = await loadSyncState();
    expect(state.contexts[actualId]?.agents?.reviewer).toBeDefined();
    expect(await fs.readFile(first, 'utf8')).toBe(agentContent('version one'));
    await fs.writeFile(centralFile, agentContent('version three'));
    expect(await sync()).toBe(0);
  });

  it('discovers linked Markdown, TOML, and package agents while skipping broken links', async () => {
    const markdown = path.join(fixture, 'external.md');
    const toml = path.join(fixture, 'external.toml');
    const directory = path.join(fixture, 'external-package');
    await fs.writeFile(markdown, agentContent('version one'));
    await fs.writeFile(toml, 'name = "toml-reviewer"\ndeveloper_instructions = "Review."\n');
    await fs.mkdir(directory);
    await fs.writeFile(path.join(directory, 'AGENT.md'), agentContent('version one'));
    await fs.symlink(markdown, path.join(targetDir, 'markdown-reviewer.md'));
    await fs.symlink(toml, path.join(targetDir, 'toml-reviewer.toml'));
    await fs.symlink(directory, path.join(targetDir, 'package-reviewer'));
    await fs.symlink(path.join(fixture, 'missing.md'), path.join(targetDir, 'broken.md'));
    await fs.symlink(markdown, path.join(targetDir, 'ignored.txt'));
    expect((await scanFilesystemAgents(targetDir)).map(({ name, form, storage }) => ({ name, form, storage }))).toEqual([
      { name: 'markdown-reviewer', form: 'file', storage: 'legacy-file' },
      { name: 'package-reviewer', form: 'directory', storage: 'legacy-directory' },
      { name: 'toml-reviewer', form: 'file', storage: 'codex-toml' },
    ]);
  });
});
