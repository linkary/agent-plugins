import { describe, expect, test } from 'bun:test';
import path from 'node:path';
import { getAdapters } from '../src/targets/adapters.js';
import { selectTargetAdapters } from '../src/targets/select-targets.js';

describe('select-targets', () => {
  test('resolves only from provided adapter list', async () => {
    const all = getAdapters();
    const subset = all.filter((adapter) => adapter.id === 'codex');
    const selected = await selectTargetAdapters({
      adapters: subset,
      flags: { target: 'cursor' },
      interactive: false,
      mode: 'single',
      promptMessage: 'unused',
    });
    expect(selected).toEqual([]);
  });

  test('--target all resolves to installed targets only', async () => {
    const all = getAdapters();
    const installedOnly = all.filter((a) => a.id === 'codex' || a.id === 'claude-code');
    const selected = await selectTargetAdapters({
      adapters: all,
      flags: { target: 'all' },
      interactive: false,
      mode: 'multi',
      promptMessage: 'unused',
      filterInstalled: async () => installedOnly,
    });
    expect(selected.map((a) => a.id)).toEqual(['codex', 'claude-code']);
  });

  test('--target all with --all-targets resolves to every known target', async () => {
    const all = getAdapters();
    let filterCalled = false;
    const selected = await selectTargetAdapters({
      adapters: all,
      flags: { target: 'all', 'all-targets': true },
      interactive: false,
      mode: 'multi',
      promptMessage: 'unused',
      filterInstalled: async () => {
        filterCalled = true;
        return [];
      },
    });
    expect(filterCalled).toBe(false);
    expect(selected.map((a) => a.id)).toEqual(all.map((a) => a.id));
  });

  test('an explicitly named target resolves even when not installed', async () => {
    const all = getAdapters();
    const selected = await selectTargetAdapters({
      adapters: all,
      flags: { target: 'opencode' },
      interactive: false,
      mode: 'multi',
      promptMessage: 'unused',
      filterInstalled: async () => [], // detection says nothing is installed
    });
    expect(selected.map((a) => a.id)).toEqual(['opencode']);
  });

  test('auto-selects the only installed target without a prompt (non-interactive)', async () => {
    const adapters = getAdapters();
    const onlyCursor = adapters.filter((a) => a.id === 'cursor');
    const selected = await selectTargetAdapters({
      adapters,
      flags: {},
      interactive: false,
      mode: 'multi',
      promptMessage: 'unused',
      filterInstalled: async () => onlyCursor,
    });
    expect(selected.map((a) => a.id)).toEqual(['cursor']);
  });

  test('requires explicit target when multiple installed and non-interactive', async () => {
    const adapters = getAdapters();
    const twoInstalled = adapters.filter((a) => a.id === 'cursor' || a.id === 'codex');
    const selected = await selectTargetAdapters({
      adapters,
      flags: {},
      interactive: false,
      mode: 'multi',
      promptMessage: 'unused',
      filterInstalled: async () => twoInstalled,
    });
    expect(selected).toEqual([]);
  });

  test('--all-targets skips installed filtering (no auto-skip even with one installed)', async () => {
    const adapters = getAdapters();
    let filterCalled = false;
    const selected = await selectTargetAdapters({
      adapters,
      flags: { 'all-targets': true },
      interactive: false,
      mode: 'multi',
      promptMessage: 'unused',
      filterInstalled: async () => {
        filterCalled = true;
        return adapters.filter((a) => a.id === 'cursor');
      },
    });
    // allTargets bypasses the installed filter entirely; with >1 candidate and no TTY it cannot prompt.
    expect(filterCalled).toBe(false);
    expect(selected).toEqual([]);
  });

  test('falls back to all targets when nothing detected as installed', async () => {
    const adapters = getAdapters();
    // Nothing installed -> candidates = all -> >1 and non-interactive -> no auto-skip, cannot prompt.
    const selected = await selectTargetAdapters({
      adapters,
      flags: {},
      interactive: false,
      mode: 'multi',
      promptMessage: 'unused',
      filterInstalled: async () => [],
    });
    expect(selected).toEqual([]);
  });

  test('forwards the empty-selection opt-in through the target and prompt layers', async () => {
    const child = Bun.spawn([
      process.execPath,
      '-e',
      `
        import { mock } from 'bun:test';
        const original = await import('./src/ui/render.tsx');
        const calls = [];
        mock.module('./src/ui/render.tsx', () => ({
          ...original,
          runInk: async (element) => {
            calls.push(element.props);
            return ['codex'];
          },
        }));
        Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
        const { getAdapters } = await import('./src/targets/adapters.ts');
        const { selectTargetAdapters } = await import('./src/targets/select-targets.ts');
        const adapters = getAdapters().filter((a) => ['codex', 'claude-code'].includes(a.id));
        const selections = [];
        for (const selectFocusedOnEmpty of [undefined, false, true]) {
          const selected = await selectTargetAdapters({
            adapters,
            flags: {},
            interactive: true,
            mode: 'multi',
            promptMessage: 'Pick sources',
            filterInstalled: async () => adapters,
            selectFocusedOnEmpty,
          });
          selections.push(selected.map((a) => a.id));
        }
        console.log(JSON.stringify({ calls, selections }));
      `,
    ], { cwd: path.resolve(import.meta.dir, '..'), stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(stderr).toBe('');
    expect(code).toBe(0);
    const { calls, selections } = JSON.parse(stdout);
    expect(calls[0].selectFocusedOnEmpty).toBeUndefined();
    expect(calls[1].selectFocusedOnEmpty).toBe(false);
    expect(calls[2].selectFocusedOnEmpty).toBe(true);
    expect(calls.map((call: { defaultSelected: string[] }) => call.defaultSelected)).toEqual([[], [], []]);
    expect(selections).toEqual([['codex'], ['codex'], ['codex']]);
  });
});
