import { test, expect } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { recoverClientUsage, withClientUsageCleanup } from '../scripts/client-probes/usage.js';
import { FixtureTransaction } from '../scripts/client-probes/files.js';

async function harness(action: (ctx: { home: string; root: string; runId: string; files: FixtureTransaction; note: (value: string) => void }, notes: string[]) => Promise<void>) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-usage-unit-'));
  const tx = new FixtureTransaction(path.join(home, 'journal'), 'usageunit'); await tx.initialize();
  const notes: string[] = [];
  try { await action({ home, root: path.join(home, 'journal'), runId: 'usageunit', files: tx, note: value => notes.push(value) }, notes); }
  finally { expect((await tx.cleanup()).conflicts).toEqual([]); await fs.rm(home, { recursive: true, force: true }); }
}
const read = async (file: string) => JSON.parse(await fs.readFile(file, 'utf8'));

test('Claude removes newly created skill and plugin counters while preserving pre-existing and concurrently changed keys', async () => harness(async ctx => {
  const file = path.join(ctx.home, '.claude.json');
  const existing = 'ap-probe-usageunit-preexisting';
  await fs.writeFile(file, JSON.stringify({ skillUsage: { [existing]: { count: 1 }, user: { count: 2 } }, pluginUsage: { 'real@market': { count: 2 } }, preference: true }));
  await withClientUsageCleanup(ctx, 'claude', async () => {
    const value = await read(file);
    value.skillUsage[existing].count = 9;
    value.skillUsage.user.count = 8;
    value.skillUsage['ap-probe-usageunit-command'] = { count: 1 };
    value.skillUsage['ap-probe-usageunit-other:skill'] = { count: 1 };
    value.skillUsage['ap-probe-usageunit2-unrelated'] = { count: 1 };
    value.pluginUsage['ap-probe-usageunit-plugin@inline'] = { count: 1 };
    value.pluginUsage['real@market'].count = 7;
    value.concurrent = 'preserve';
    await fs.writeFile(file, JSON.stringify(value));
  });
  expect(await read(file)).toEqual({ skillUsage: { [existing]: { count: 9 }, user: { count: 8 }, 'ap-probe-usageunit2-unrelated': { count: 1 } }, pluginUsage: { 'real@market': { count: 7 } }, preference: true, concurrent: 'preserve' });
}));

test('Qoder cleans an exception path and restores absence only for a newly created empty usage document', async () => harness(async ctx => {
  const file = path.join(ctx.home, '.qoder/skill-usage.json'); await fs.mkdir(path.dirname(file));
  await expect(withClientUsageCleanup(ctx, 'qodercli', async () => {
    await fs.writeFile(file, JSON.stringify({ 'ap-probe-usageunit-command': { usageCount: 1 } }));
    throw new Error('Expected action failure');
  })).rejects.toThrow('Expected action failure');
  expect(await fs.access(file).then(() => true, () => false)).toBe(false);
}));

test('Qoder retains an original empty file and preserves concurrent entries in a newly created file', async () => harness(async ctx => {
  const file = path.join(ctx.home, '.qoder/skill-usage.json'); await fs.mkdir(path.dirname(file));
  await fs.writeFile(file, '{}');
  await withClientUsageCleanup(ctx, 'qodercli', async () => fs.writeFile(file, JSON.stringify({ 'ap-probe-usageunit-skill': {} })));
  expect(await read(file)).toEqual({});
  await fs.unlink(file);
  await withClientUsageCleanup(ctx, 'qodercli', async () => fs.writeFile(file, JSON.stringify({ 'ap-probe-usageunit-skill': {}, concurrent: {} })));
  expect(await read(file)).toEqual({ concurrent: {} });
}));

test('usage cleanup rejects malformed metadata before execution and preserves malformed concurrent data', async () => harness(async (ctx, notes) => {
  const file = path.join(ctx.home, '.claude.json');
  await fs.writeFile(file, '{"skillUsage": invalid}');
  let ran = false;
  await expect(withClientUsageCleanup(ctx, 'claude', async () => { ran = true; })).rejects.toThrow('not a JSON object');
  expect(ran).toBe(false);
  await fs.writeFile(file, '{}');
  await expect(withClientUsageCleanup(ctx, 'claude', async () => fs.writeFile(file, 'concurrent malformed secret'))).rejects.toThrow('not a JSON object');
  expect(await fs.readFile(file, 'utf8')).toBe('concurrent malformed secret');
  expect(notes.join(' ')).toContain('cleanup failed');
  expect(notes.join(' ')).not.toContain('secret');
}));

test('usage cleanup does not rewrite a document when no owned new counters exist', async () => harness(async ctx => {
  const file = path.join(ctx.home, '.claude.json'); const original = '// keep comment\n{ "skillUsage": {"real": {}}, }\n';
  await fs.writeFile(file, original);
  await withClientUsageCleanup(ctx, 'claude', async () => undefined);
  expect(await fs.readFile(file, 'utf8')).toBe(original);
  expect((await fs.readdir(ctx.root)).filter(name => name.startsWith('client-usage-'))).toEqual([]);
}));

async function killedClient(home: string, root: string, client: 'claude' | 'qodercli', payload: unknown): Promise<string> {
  const script = path.join(home, 'owned-runner.ts');
  await fs.writeFile(script, [
    `import fs from 'node:fs/promises';`,
    `import { FixtureTransaction } from ${JSON.stringify(path.resolve('scripts/client-probes/files.ts'))};`,
    `import { withClientUsageCleanup } from ${JSON.stringify(path.resolve('scripts/client-probes/usage.ts'))};`,
    `const files = new FixtureTransaction(${JSON.stringify(root)}, 'usageunit'); await files.initialize();`,
    `await withClientUsageCleanup({home:${JSON.stringify(home)},root:${JSON.stringify(root)},runId:'usageunit',files,note(){}},${JSON.stringify(client)},async()=>{`,
    `await fs.writeFile(${JSON.stringify(path.join(home, client === 'claude' ? '.claude.json' : '.qoder/skill-usage.json'))},${JSON.stringify(JSON.stringify(payload))});`,
    `process.kill(process.pid,'SIGKILL'); await new Promise(()=>{}); });`,
  ].join('\n'));
  const child = spawn(process.execPath, [script], { stdio: ['ignore', 'ignore', 'pipe'] });
  let diagnostic = ''; child.stderr.on('data', data => { diagnostic += data.toString(); });
  const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
  try {
    const signal = await new Promise<NodeJS.Signals | null>((resolve, reject) => { child.once('error', reject); child.once('close', (_code, signal) => resolve(signal)); });
    expect(signal).toBe('SIGKILL'); expect(diagnostic).toBe('');
  } finally { clearTimeout(timer); await fs.unlink(script); }
  return path.join(root, 'cleanup-journal.json');
}

test('SIGKILL recovery keeps original and concurrent Qoder counters and restores a new empty file to absence', async () => {
  for (const initiallyPresent of [true, false]) {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-usage-kill-'));
    const root = path.join(home, 'journal'), file = path.join(home, '.qoder/skill-usage.json');
    await fs.mkdir(path.dirname(file));
    const existing = 'ap-probe-usageunit-existing', created = 'ap-probe-usageunit-created';
    try {
      if (initiallyPresent) await fs.writeFile(file, JSON.stringify({ [existing]: { count: 1 }, privateUserName: { secret: 'not-in-snapshot' } }));
      const payload = initiallyPresent ? { [existing]: { count: 9 }, [created]: { count: 1 }, privateUserName: { secret: 'not-in-snapshot' } } : { [created]: { count: 1 } };
      const journal = await killedClient(home, root, 'qodercli', payload);
      const tx = await FixtureTransaction.recover(journal);
      expect(tx.runId).toBe('usageunit');
      const snapshots = await tx.readOwnedSnapshots(root, 'client-usage-usageunit-');
      expect(snapshots).toHaveLength(1);
      expect(snapshots[0].content).not.toContain('privateUserName'); expect(snapshots[0].content).not.toContain('not-in-snapshot');
      expect(JSON.parse(snapshots[0].content).beforeKeys).toEqual(initiallyPresent ? [[existing]] : [[]]);
      if (initiallyPresent) { const current = await read(file); current.concurrent = { count: 7 }; await fs.writeFile(file, JSON.stringify(current)); }
      expect(await recoverClientUsage(root, 'usageunit', home, tx)).toEqual({ snapshots: 1, removedCounters: 1 });
      if (initiallyPresent) expect(await read(file)).toEqual({ [existing]: { count: 9 }, privateUserName: { secret: 'not-in-snapshot' }, concurrent: { count: 7 } });
      else expect(await fs.access(file).then(() => true, () => false)).toBe(false);
      expect(await recoverClientUsage(root, 'usageunit', home, tx)).toEqual({ snapshots: 0, removedCounters: 0 });
      expect((await tx.cleanup()).conflicts).toEqual([]);
      expect((await fs.readdir(root)).filter(name => name.startsWith('client-usage-'))).toEqual([]);
    } finally { await fs.rm(home, { recursive: true, force: true }); }
  }
});

test('SIGKILL recovery removes both Claude usage families without saving unrelated keys or values', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-usage-kill-claude-'));
  const root = path.join(home, 'journal'), file = path.join(home, '.claude.json');
  const owned = 'ap-probe-usageunit-skill', plugin = 'ap-probe-usageunit-plugin@inline';
  try {
    await fs.writeFile(file, JSON.stringify({ preference: 'keep', pluginUsage: { real: { count: 8 } } }));
    const journal = await killedClient(home, root, 'claude', { preference: 'keep', skillUsage: { [owned]: {} }, pluginUsage: { real: { count: 9 }, [plugin]: {} } });
    const tx = await FixtureTransaction.recover(journal);
    expect(await recoverClientUsage(root, 'usageunit', home, tx)).toEqual({ snapshots: 1, removedCounters: 2 });
    expect(await read(file)).toEqual({ preference: 'keep', skillUsage: {}, pluginUsage: { real: { count: 9 } } });
    expect((await tx.cleanup()).conflicts).toEqual([]);
  } finally { await fs.rm(home, { recursive: true, force: true }); }
});

test('recovery ignores unregistered snapshots and refuses registered bytes changed after journaling', async () => harness(async ctx => {
  const file = path.join(ctx.home, '.qoder/skill-usage.json'); await fs.mkdir(path.dirname(file));
  const own = 'ap-probe-usageunit-created'; await fs.writeFile(file, JSON.stringify({ [own]: {} }));
  const content = JSON.stringify({ version: 1, client: 'qodercli', runId: ctx.runId, existed: true, beforeKeys: [[]] });
  const unregistered = path.join(ctx.root, 'client-usage-usageunit-unregistered.json'); await fs.writeFile(unregistered, content, { mode: 0o600 });
  expect(await recoverClientUsage(ctx.root, ctx.runId, ctx.home, ctx.files)).toEqual({ snapshots: 0, removedCounters: 0 });
  expect(await read(file)).toEqual({ [own]: {} });
  const registered = path.join(ctx.root, 'client-usage-usageunit-registered.json'); await ctx.files.write(registered, content);
  await fs.writeFile(registered, content + ' ');
  await expect(recoverClientUsage(ctx.root, ctx.runId, ctx.home, ctx.files)).rejects.toThrow('changed after journal');
  expect(await read(file)).toEqual({ [own]: {} });
  await fs.writeFile(registered, content); await ctx.files.restore(registered); await fs.unlink(unregistered);
}));

test('recovery rejects even journal-owned snapshots containing arbitrary paths or non-owned baseline keys', async () => harness(async ctx => {
  await expect(recoverClientUsage(ctx.root, 'different', ctx.home, ctx.files)).rejects.toThrow('does not match the fixture journal');
  for (const extra of [{ file: '/arbitrary' }, { beforeKeys: [['user-not-owned']] }, { runId: 'different' }]) {
    const file = path.join(ctx.root, `client-usage-usageunit-invalid-${Object.keys(extra)[0]}.json`);
    await ctx.files.write(file, JSON.stringify({ version: 1, client: 'qodercli', runId: ctx.runId, existed: true, beforeKeys: [[]], ...extra }));
    await expect(recoverClientUsage(ctx.root, ctx.runId, ctx.home, ctx.files)).rejects.toThrow('Invalid client usage recovery snapshot');
    await ctx.files.restore(file);
  }
}));

test('recovery completes an interrupted empty-file removal without deleting an originally existing file', async () => harness(async ctx => {
  const file = path.join(ctx.home, '.qoder/skill-usage.json'); await fs.mkdir(path.dirname(file));
  for (const existed of [true, false]) {
    await fs.writeFile(file, '{}');
    const snapshot = path.join(ctx.root, `client-usage-usageunit-empty-${existed}.json`);
    await ctx.files.write(snapshot, JSON.stringify({ version: 1, client: 'qodercli', runId: ctx.runId, existed, beforeKeys: [[]] }));
    expect(await recoverClientUsage(ctx.root, ctx.runId, ctx.home, ctx.files)).toEqual({ snapshots: 1, removedCounters: 0 });
    expect(await fs.access(file).then(() => true, () => false)).toBe(existed);
  }
}));
