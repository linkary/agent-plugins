import { describe, expect, it } from 'bun:test';
import path from 'node:path';

async function capturePromptProps(params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const child = Bun.spawn([
    process.execPath,
    '-e',
    `
      import { mock } from 'bun:test';
      const original = await import('./src/ui/render.tsx');
      let props;
      mock.module('./src/ui/render.tsx', () => ({
        ...original,
        runInk: async (element) => {
          props = element.props;
          return [];
        },
      }));
      Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
      const { promptMultiSelect } = await import('./src/util/prompt.ts');
      await promptMultiSelect(${JSON.stringify(params)});
      console.log(JSON.stringify(props));
    `,
  ], { cwd: path.resolve(import.meta.dir, '..'), stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect(stderr).toBe('');
  expect(code).toBe(0);
  return JSON.parse(stdout);
}

const options = [
  { label: 'A', value: 'a' },
  { label: 'B', value: 'b' },
];

describe('promptMultiSelect', () => {
  it('forwards sortDefaultSelectedToTop when enabled', async () => {
    const props = await capturePromptProps({
      message: 'Pick items',
      options,
      defaultSelected: ['b'],
      sortDefaultSelectedToTop: true,
    });

    expect(props.sortDefaultSelectedToTop).toBe(true);
    expect(props.defaultSelected).toEqual(['b']);
  });

  it('preserves previous behavior when optional flags are omitted', async () => {
    const props = await capturePromptProps({
      message: 'Pick items',
      options,
      defaultSelected: ['b'],
    });

    expect(props.sortDefaultSelectedToTop).toBeUndefined();
    expect(props.selectFocusedOnEmpty).toBeUndefined();
    expect(props.defaultSelected).toEqual(['b']);
  });

  it.each([true, false])('forwards selectFocusedOnEmpty=%s', async (selectFocusedOnEmpty) => {
    const props = await capturePromptProps({
      message: 'Pick a source',
      options,
      selectFocusedOnEmpty,
    });

    expect(props.selectFocusedOnEmpty).toBe(selectFocusedOnEmpty);
  });
});
