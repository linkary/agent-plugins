import { describe, expect, it } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { orderMultiSelectOptions } from '../src/ui/multi-select.js';
import type { MultiSelectOption } from '../src/ui/multi-select.js';

function valuesOf<T extends string>(options: MultiSelectOption<T>[]): T[] {
  return options.map((option) => option.value);
}

describe('orderMultiSelectOptions', () => {
  const options: MultiSelectOption<'a' | 'b' | 'c' | 'd'>[] = [
    { label: 'Alpha', value: 'a' },
    { label: 'Beta', value: 'b' },
    { label: 'Charlie', value: 'c' },
    { label: 'Delta', value: 'd' },
  ];

  it('keeps order unchanged when no defaults are provided', () => {
    expect(valuesOf(orderMultiSelectOptions(options, undefined, true))).toEqual(['a', 'b', 'c', 'd']);
  });

  it('moves default-selected options to the top while preserving within-group order', () => {
    expect(valuesOf(orderMultiSelectOptions(options, ['c', 'a'], true))).toEqual(['a', 'c', 'b', 'd']);
  });

  it('keeps order unchanged when defaultSelected is all', () => {
    expect(valuesOf(orderMultiSelectOptions(options, 'all', true))).toEqual(['a', 'b', 'c', 'd']);
  });

  it('ignores unknown default-selected values safely', () => {
    expect(valuesOf(orderMultiSelectOptions(options, ['z' as 'a'], true))).toEqual(['a', 'b', 'c', 'd']);
  });

  it('preserves selected-first display order after filtering', () => {
    const ordered = orderMultiSelectOptions(
      [
        { label: 'Bravo', value: 'b' },
        { label: 'Beta', value: 'c' },
        { label: 'Alpha', value: 'a' },
      ],
      ['c'],
      true,
    );
    const filtered = ordered.filter((option) => option.label.toLowerCase().includes('b'));
    expect(valuesOf(filtered)).toEqual(['c', 'b']);
  });

  it('does not reorder when the opt-in flag is disabled', () => {
    expect(valuesOf(orderMultiSelectOptions(options, ['c', 'a'], false))).toEqual(['a', 'b', 'c', 'd']);
  });
});

type InteractionProps = {
  options?: MultiSelectOption[];
  defaultSelected?: string[] | 'all';
  sortDefaultSelectedToTop?: boolean;
  selectFocusedOnEmpty?: boolean;
};

type KeyPress = {
  input?: string;
  key?: Partial<Record<'return' | 'upArrow' | 'downArrow' | 'ctrl' | 'escape' | 'backspace' | 'delete', boolean>>;
};

type Frame = {
  text: string;
  submissions: string[][];
};

const enter: KeyPress = { key: { return: true } };
const down: KeyPress = { key: { downArrow: true } };
const up: KeyPress = { key: { upArrow: true } };
const space: KeyPress = { input: ' ' };
const escape: KeyPress = { key: { escape: true } };
const ctrlA: KeyPress = { input: 'a', key: { ctrl: true } };

async function interact(props: InteractionProps, presses: KeyPress[]): Promise<Frame[]> {
  const componentProps = {
    message: 'Pick sources',
    options: [
      { label: 'Alpha', value: 'a' },
      { label: 'Beta', value: 'b' },
      { label: 'Charlie', value: 'c' },
      { label: 'Delta', value: 'd' },
    ],
    ...props,
  };

  // Isolate hook mocks because Bun module mocks survive mock.restore().
  const script = String.raw`
    import { mock } from 'bun:test';
    const React = (await import('react')).default;
    const hooks = [];
    let hookIndex = 0;
    let handleInput;
    const submissions = [];

    function useState(initial) {
      const index = hookIndex++;
      if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? initial() : initial;
      return [hooks[index], (update) => {
        hooks[index] = typeof update === 'function' ? update(hooks[index]) : update;
      }];
    }

    function useMemo(factory, deps) {
      const index = hookIndex++;
      const cached = hooks[index];
      if (!cached || deps.length !== cached.deps.length ||
          deps.some((value, i) => !Object.is(value, cached.deps[i]))) {
        hooks[index] = { value: factory(), deps };
      }
      return hooks[index].value;
    }

    mock.module('react', () => ({
      ...React,
      default: { ...React, useState, useMemo },
      useState,
      useMemo,
    }));
    mock.module('ink', () => ({
      Box: 'Box',
      Text: 'Text',
      useInput: (handler) => { handleInput = handler; },
    }));
    mock.module(${JSON.stringify(fileURLToPath(new URL('../src/ui/render.tsx', import.meta.url)))}, () => ({
      useResolve: () => (values) => { submissions.push([...values]); },
    }));
    const { MultiSelect } = await import(${JSON.stringify(fileURLToPath(new URL('../src/ui/multi-select.tsx', import.meta.url)))});
    const props = ${JSON.stringify(componentProps)};
    const presses = ${JSON.stringify(presses)};

    function textOf(node) {
      if (Array.isArray(node)) return node.map(textOf).join('');
      if (node == null || typeof node === 'boolean') return '';
      if (typeof node !== 'object') return String(node);
      return textOf(node.props.children) + (node.type === 'Box' ? '\n' : '');
    }

    function render() {
      hookIndex = 0;
      handleInput = undefined;
      const text = textOf(MultiSelect(props));
      if (!handleInput) throw new Error('MultiSelect did not register useInput');
      return { text, submissions: submissions.map((values) => [...values]) };
    }

    const frames = [render()];
    for (const { input = '', key = {} } of presses) {
      // A successful resolve unmounts the real prompt. Do not send it more keys.
      if (submissions.length) break;
      handleInput(input, key);
      frames.push(render());
    }
    process.stdout.write(JSON.stringify(frames));
  `;
  const child = Bun.spawn([process.execPath, '--eval', script], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const timeout = setTimeout(() => child.kill(), 4_000);
  try {
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    if (exitCode !== 0) {
      throw new Error(`MultiSelect subprocess exited with ${exitCode}:\n${stderr}\n${stdout}`);
    }
    return JSON.parse(stdout) as Frame[];
  } finally {
    clearTimeout(timeout);
  }
}

function expectPending(frame: Frame, count: number, hint: string) {
  expect(frame.submissions).toEqual([]);
  expect(frame.text).toContain(` ${count} selected `);
  expect(frame.text.match(/⏎[^\n]*/)?.[0].trim()).toBe(hint);
  if (count === 0) expect(frame.text).not.toContain('◉');
}

describe('MultiSelect selectFocusedOnEmpty', () => {
  it('submits the first focused option on Enter with no selections when enabled', async () => {
    const [initial, submitted] = await interact({ selectFocusedOnEmpty: true }, [enter]);

    expect(submitted.submissions).toEqual([['a']]);
    expectPending(initial, 0, '⏎ select current');
    expect(initial.text).toContain('>◯ Alpha');
  });

  it('moves focus without checking an option and submits the second option', async () => {
    const [initial, moved, submitted] = await interact({ selectFocusedOnEmpty: true }, [down, enter]);

    expect(submitted.submissions).toEqual([['b']]);
    expectPending(initial, 0, '⏎ select current');
    expectPending(moved, 0, '⏎ select current');
    expect(moved.text).toContain('>◯ Beta');
  });

  it.each([undefined, false])('keeps empty submission when the flag is %s', async (selectFocusedOnEmpty) => {
    const [initial, moved, submitted] = await interact({ selectFocusedOnEmpty }, [down, enter]);

    expectPending(initial, 0, '⏎ submit');
    expectPending(moved, 0, '⏎ submit');
    expect(moved.text).toContain('>◯ Beta');
    expect(submitted.submissions).toEqual([[]]);
  });

  it('submits checked options in original order without appending the focused option', async () => {
    // Check Charlie before Alpha, then leave the unchecked Beta focused.
    const frames = await interact({ selectFocusedOnEmpty: true }, [
      down, down, space, up, up, space, down, enter,
    ]);
    const focused = frames[7];

    expect(frames[8].submissions).toEqual([['a', 'c']]);
    expectPending(focused, 2, '⏎ submit selected');
    expect(focused.text).toContain('◉ Alpha');
    expect(focused.text).toContain('◉ Charlie');
    expect(focused.text).toContain('>◯ Beta');
  });

  it('resets focus for search and submits the focused filtered option', async () => {
    const frames = await interact({ selectFocusedOnEmpty: true }, [
      down, down, { input: 'l' }, down, enter,
    ]);

    expect(frames[5].submissions).toEqual([['c']]);
    expectPending(frames[3], 0, '⏎ select current');
    expect(frames[3].text).toContain('[search: "l"]');
    expect(frames[3].text).toContain('>◯ Alpha');
    expect(frames[3].text).not.toContain('Beta');
    expectPending(frames[4], 0, '⏎ select current');
    expect(frames[4].text).toContain('>◯ Charlie');
  });

  it.each([
    ['Escape', escape],
    ['Backspace', { key: { backspace: true } }],
    ['Delete', { key: { delete: true } }],
  ] satisfies [string, KeyPress][])('does not resolve on no matches and recovers after %s', async (_name, clearSearch) => {
    const frames = await interact({ selectFocusedOnEmpty: true }, [
      { input: 'z' }, enter, enter, clearSearch, down, enter,
    ]);

    // Distinguish an empty result from no resolve; repeated Enter must stay interactive.
    expect(frames[2].submissions).toEqual([]);
    expectPending(frames[1], 0, '⏎ no matches');
    expect(frames[1].text).toContain('(no matches)');
    expectPending(frames[2], 0, '⏎ no matches');
    expectPending(frames[3], 0, '⏎ no matches');
    expectPending(frames[4], 0, '⏎ select current');
    expect(frames[4].text).not.toContain('[search:');
    expect(frames[4].text).toContain('>◯ Alpha');
    expectPending(frames[5], 0, '⏎ select current');
    expect(frames[5].text).toContain('>◯ Beta');
    expect(frames[6].submissions).toEqual([['b']]);
  });

  it('stays interactive with no options', async () => {
    const frames = await interact({ options: [], selectFocusedOnEmpty: true }, [enter, enter]);

    expect(frames).toHaveLength(3);
    for (const frame of frames) expectPending(frame, 0, '⏎ no matches');
  });

  it.each(['b', 'z'])('submits hidden selections even when searching for %s', async (input) => {
    const [initial, checked, filtered, submitted] = await interact(
      { selectFocusedOnEmpty: true },
      [space, { input }, enter],
    );

    expect(submitted.submissions).toEqual([['a']]);
    expectPending(initial, 0, '⏎ select current');
    expectPending(checked, 1, '⏎ submit selected');
    expectPending(filtered, 1, '⏎ submit selected');
    expect(filtered.text).not.toContain('Alpha');
    if (input === 'b') expect(filtered.text).toContain('>◯ Beta');
    else expect(filtered.text).toContain('(no matches)');
  });

  it('falls back to focus after Space unchecks the last selection and updates the hint', async () => {
    const [initial, moved, checked, unchecked, submitted] = await interact(
      { selectFocusedOnEmpty: true },
      [down, space, space, enter],
    );

    expect(submitted.submissions).toEqual([['b']]);
    expectPending(initial, 0, '⏎ select current');
    expectPending(moved, 0, '⏎ select current');
    expectPending(checked, 1, '⏎ submit selected');
    expect(checked.text).toContain('>◉ Beta');
    expectPending(unchecked, 0, '⏎ select current');
    expect(unchecked.text).toContain('>◯ Beta');
  });

  it('falls back to focus after Ctrl+A selects and then clears all options', async () => {
    const frames = await interact({ selectFocusedOnEmpty: true }, [down, ctrlA, ctrlA, enter]);

    expect(frames[4].submissions).toEqual([['b']]);
    expectPending(frames[2], 4, '⏎ submit selected');
    expectPending(frames[3], 0, '⏎ select current');
    expect(frames[3].text).toContain('>◯ Beta');
  });

  it('counts initial defaults and submits them in original order despite sorted display and new focus', async () => {
    const [initial, moved, focused, submitted] = await interact({
      selectFocusedOnEmpty: true,
      defaultSelected: ['c', 'a'],
      sortDefaultSelectedToTop: true,
    }, [down, down, enter]);

    expect(submitted.submissions).toEqual([['a', 'c']]);
    expectPending(initial, 2, '⏎ submit selected');
    expect(initial.text).toContain('>◉ Alpha');
    expect(initial.text.indexOf('Charlie')).toBeLessThan(initial.text.indexOf('Beta'));
    expectPending(moved, 2, '⏎ submit selected');
    expect(moved.text).toContain('>◉ Charlie');
    expectPending(focused, 2, '⏎ submit selected');
    expect(focused.text).toContain('>◯ Beta');
  });

  it('uses the current sorted display focus after clearing default selections', async () => {
    const frames = await interact({
      selectFocusedOnEmpty: true,
      defaultSelected: ['c', 'b'],
      sortDefaultSelectedToTop: true,
    }, [down, ctrlA, ctrlA, enter]);

    expect(frames[4].submissions).toEqual([['c']]);
    expectPending(frames[0], 2, '⏎ submit selected');
    expect(frames[0].text).toContain('>◉ Beta');
    expectPending(frames[1], 2, '⏎ submit selected');
    expect(frames[1].text).toContain('>◉ Charlie');
    expectPending(frames[2], 4, '⏎ submit selected');
    expectPending(frames[3], 0, '⏎ select current');
    expect(frames[3].text).toContain('>◯ Charlie');
  });

  it('counts defaultSelected all and falls back after clearing it with Ctrl+A', async () => {
    const frames = await interact({
      selectFocusedOnEmpty: true,
      defaultSelected: 'all',
      sortDefaultSelectedToTop: true,
    }, [down, ctrlA, enter]);

    expect(frames[3].submissions).toEqual([['b']]);
    expectPending(frames[0], 4, '⏎ submit selected');
    expectPending(frames[1], 4, '⏎ submit selected');
    expectPending(frames[2], 0, '⏎ select current');
    expect(frames[2].text).toContain('>◯ Beta');
  });

  it('keeps the legacy hint across selection, filtering and clearing when disabled', async () => {
    const frames = await interact({ selectFocusedOnEmpty: false }, [
      space, { input: 'z' }, escape, space, { input: 'z' }, enter,
    ]);

    for (const [index, count] of [0, 1, 1, 1, 0, 0].entries()) {
      expectPending(frames[index], count, '⏎ submit');
    }
    expect(frames[2].text).toContain('(no matches)');
    expect(frames[5].text).toContain('(no matches)');
    expect(frames[6].submissions).toEqual([[]]);
  });
});
