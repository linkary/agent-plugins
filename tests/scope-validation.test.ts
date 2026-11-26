import { describe, expect, it } from 'bun:test';
import { resolveScope } from '../src/util/scope.js';
import { runCli } from '../src/runner/cli.js';

describe('scope validation', () => {
  it('never converts an invalid explicit scope into a global default', () => {
    expect(() => resolveScope('locla', 'global')).toThrow('scope');
    expect(() => resolveScope('', 'local')).toThrow('scope');
    expect(resolveScope(undefined, 'local')).toBe('local');
    expect(resolveScope('global', 'local')).toBe('global');
  });

  it('rejects missing and repeated scope arguments before dispatch', async () => {
    expect(await runCli(['commands', 'list', '--scope'], { cwd: '/tmp' })).toBe(1);
    expect(await runCli(['commands', 'list', '--scope', 'local', '--scope', 'global'], { cwd: '/tmp' })).toBe(1);
  });
});
