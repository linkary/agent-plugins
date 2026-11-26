import { test, expect } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadRuleShowEntries } from '../src/commands/rules/show.js';
import { toRuleItem } from '../src/util/global-rules-store.js';

test('rules show includes modular files and global text without changing either store', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-rules-show-'));
  const previous = process.env.APG_HOME; process.env.APG_HOME = root;
  try {
    await fs.mkdir(path.join(root, 'rules', 'nested'), { recursive: true });
    const body = '---\npaths: ["src/**"]\n---\nModular rule body\n';
    await fs.writeFile(path.join(root, 'rules', 'nested', 'example.md'), body);
    const global = toRuleItem('Global text rule');
    await fs.writeFile(path.join(root, 'rules', '_global.json'), JSON.stringify([global]));
    const result = await loadRuleShowEntries();
    expect(result.entries).toHaveLength(2);
    expect(result.entries.find(entry => entry.name === 'nested/example.md')?.path).toBe(path.join(root, 'rules', 'nested', 'example.md'));
    expect(result.contentByName.get('nested/example.md')).toBe(body);
    expect([...result.contentByName.values()]).toContain(global.content);
    expect(await fs.readFile(path.join(root, 'rules', 'nested', 'example.md'), 'utf8')).toBe(body);
    expect(JSON.parse(await fs.readFile(path.join(root, 'rules', '_global.json'), 'utf8'))).toEqual([global]);
  } finally {
    if (previous === undefined) delete process.env.APG_HOME; else process.env.APG_HOME = previous;
    await fs.rm(root, { recursive: true, force: true });
  }
});
