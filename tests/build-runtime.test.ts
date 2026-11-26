import { expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

it('starts the published Node CLI after applying the configured build arguments', async () => {
  const root = path.resolve(import.meta.dir, '..');
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-node-build-'));
  try {
    await fs.symlink(path.join(root, 'node_modules'), path.join(fixture, 'node_modules'));
    const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
    const args = pkg.scripts.build.split(' ').slice(1);
    const outputIndex = args.indexOf('--outfile') + 1;
    args[outputIndex] = path.join(fixture, 'cli.mjs');
    const build = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
    expect(build.status).toBe(0);
    const run = spawnSync('node', [args[outputIndex], '--version'], {
      cwd: fixture,
      encoding: 'utf8',
      env: { ...process.env, HOME: path.join(fixture, 'home'), APG_HOME: path.join(fixture, 'central') },
    });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('agent-plugins');
  } finally {
    await fs.rm(fixture, { recursive: true, force: true });
  }
});
