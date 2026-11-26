import { describe, expect, it } from 'bun:test';
import path from 'node:path';
import { resolveAdapter } from '../src/targets/adapters.js';
import type { Scope, TargetId } from '../src/targets/adapter-base.js';
import {
  getSkillLocationPolicy,
  resolveSkillLocation,
  resolveSkillLocationSelection,
  type SkillLocationContext,
  type SkillLocationOperation,
} from '../src/util/skill-location-policy.js';
import { resolveSkillDirectory, resolveSkillTargetLocations } from '../src/commands/skills/path-utils.js';
import { parseOptions } from '../src/util/options.js';

const projectRoot = '/skill-policy-project';
const homeDir = '/skill-policy-home';
const context = (scope: Scope, extra: Partial<SkillLocationContext> = {}): SkillLocationContext => ({
  scope, projectRoot, homeDir, ...extra,
});
const policy = (target: TargetId, scope: Scope, extra: Partial<SkillLocationContext> = {}) =>
  getSkillLocationPolicy(resolveAdapter(target)!, context(scope, extra));

describe('skills location discovery policy', () => {
  const targets: Array<{ target: TargetId; local: 'supported' | 'unknown'; global: 'supported' | 'unknown' }> = [
    { target: 'agents', local: 'supported', global: 'supported' },
    { target: 'codex', local: 'supported', global: 'supported' },
    { target: 'cursor', local: 'supported', global: 'supported' },
    { target: 'opencode', local: 'supported', global: 'supported' },
    { target: 'antigravity', local: 'supported', global: 'unknown' },
    { target: 'claude-code', local: 'unknown', global: 'unknown' },
    { target: 'qoder', local: 'unknown', global: 'unknown' },
    { target: 'qodercli', local: 'unknown', global: 'unknown' },
  ];

  for (const target of targets) {
    for (const scope of ['local', 'global'] as const) {
      it(`uses the confirmed discovery policy for ${target.target} ${scope}`, () => {
        const result = policy(target.target, scope);
        expect(result.sharedDiscovery.status).toBe(target[scope]);
        expect(result.defaultLocation).toBe(target[scope] === 'supported' ? 'shared' : 'native');
        expect(result.sharedRoot).toBe(path.join(scope === 'global' ? homeDir : projectRoot, '.agents', 'skills'));
        const synced = resolveSkillLocation(result, { selection: 'auto', operation: 'sync' });
        const collected = resolveSkillLocation(result, { selection: 'auto', operation: 'collect' });
        expect(synced).toEqual(collected);
        expect(synced.roots).toEqual([result.defaultLocation === 'shared' ? result.sharedRoot : result.nativeRoot]);
        if (target[scope] === 'unknown') {
          expect(() => resolveSkillLocation(result, { selection: 'shared', operation: 'sync' })).toThrow('unverified');
        } else {
          expect(resolveSkillLocation(result, { selection: 'shared', operation: 'sync' }).roots).toEqual([result.sharedRoot]);
        }
      });
    }
  }

  it('keeps a shared writer distinct from evidence of client consumption', () => {
    expect(policy('agents', 'local').sharedDiscovery.evidence).toBe('writer');
    expect(policy('agents', 'local').sharedDiscovery.reason).toContain('does not establish');
    expect(policy('qoder', 'local').sharedDiscovery.evidence).toBe('user-reported');
  });

  it('honors current native roots for a client that also supports shared skills', () => {
    for (const scope of ['local', 'global'] as const) {
      const adapter = resolveAdapter('opencode')!;
      const result = getSkillLocationPolicy(adapter, context(scope));
      expect(resolveSkillLocation(result, { selection: 'native', operation: 'sync' }).roots)
        .toEqual([adapter.resolveSkillsDir(context(scope))]);
      expect(result.nativeRoot).not.toBe(result.sharedRoot);
      expect(resolveSkillDirectory(adapter, context(scope), { native: true })).toBe(result.nativeRoot);
    }
  });

  it('never resurrects the Codex legacy root for native sync', () => {
    for (const scope of ['local', 'global'] as const) {
      const result = policy('codex', scope);
      expect(result.nativeRoot).toBe(result.sharedRoot);
      expect(resolveSkillLocation(result, { selection: 'native', operation: 'sync' }).roots).toEqual([result.sharedRoot]);
      expect(result.legacyRoots).not.toContain(result.nativeRoot);
    }
  });

  it('selects the current Antigravity user root for each product surface', () => {
    for (const surface of ['app', 'ide', 'cli'] as const) {
      const result = policy('antigravity', 'global', { surface });
      const expectedRoot = path.join(homeDir, '.gemini', surface === 'cli' ? 'antigravity-cli' : 'config', 'skills');
      expect(resolveSkillLocation(result, { selection: 'auto', operation: 'sync' }).roots).toEqual([expectedRoot]);
      expect(resolveSkillLocation(result, { selection: 'native', operation: 'collect' }).roots).toEqual([expectedRoot]);
      expect(() => resolveSkillLocation(result, { selection: 'shared', operation: 'sync' })).toThrow('unverified');
    }
  });

  it('limits Cursor personal shared discovery to local execution', () => {
    const local = policy('cursor', 'global', { execution: 'local' });
    const cloud = policy('cursor', 'global', { execution: 'cloud' });
    expect(local.sharedDiscovery.status).toBe('supported');
    expect(cloud.sharedDiscovery.status).toBe('unsupported');
    expect(resolveSkillLocation(cloud, { selection: 'auto', operation: 'sync' }).roots).toEqual([cloud.nativeRoot]);
    expect(() => resolveSkillLocation(cloud, { selection: 'shared', operation: 'sync' })).toThrow('unsupported');
    expect(policy('cursor', 'local', { execution: 'cloud' }).sharedDiscovery.status).toBe('supported');
  });

  it('rejects conflicting programmatic location options', () => {
    expect(() => resolveSkillDirectory(resolveAdapter('opencode')!, context('local'), { shared: true, selection: 'native' }))
      .toThrow('Conflicting');
  });
});

describe('legacy skills locations', () => {
  it('exposes an explicit legacy import root to collect', () => {
    const result = policy('codex', 'local');
    expect(resolveSkillLocation(result, { selection: 'legacy', operation: 'collect' }))
      .toEqual({ roots: [path.join(projectRoot, '.codex', 'skills')], location: 'legacy' });
  });

  for (const operation of ['sync', 'show', 'rm', 'organize', 'migrate'] satisfies SkillLocationOperation[]) {
    it(`rejects legacy as the ${operation} location`, () => {
      expect(() => resolveSkillLocation(policy('codex', 'local'), { selection: 'legacy', operation }))
        .toThrow('import sources only');
    });
  }

  it('rejects legacy collect when the target has no legacy import roots', () => {
    expect(() => resolveSkillLocation(policy('cursor', 'local'), { selection: 'legacy', operation: 'collect' }))
      .toThrow('No legacy skills import root');
  });
});

describe('skills location flag selection', () => {
  it('uses auto by default and accepts shared aliases consistently', () => {
    expect(resolveSkillLocationSelection({})).toBe('auto');
    expect(resolveSkillLocationSelection({ shared: false, native: false, legacy: false })).toBe('auto');
    for (const flag of ['shared', 'share', 'native', 'legacy']) {
      expect(resolveSkillLocationSelection(parseOptions(['--' + flag]).flags)).toBe(flag === 'share' ? 'shared' : flag);
    }
    expect(resolveSkillLocationSelection({ shared: true, share: true })).toBe('shared');
  });

  for (const flags of [
    { shared: true, native: true },
    { share: true, native: true },
    { shared: true, legacy: true },
    { share: true, legacy: true },
    { native: true, legacy: true },
  ]) {
    it(`rejects mutually exclusive flags ${Object.keys(flags).join(', ')}`, () => {
      expect(() => resolveSkillLocationSelection(flags)).toThrow('choose exactly one');
    });
  }

  for (const flag of ['shared', 'share', 'native', 'legacy']) {
    it(`rejects repeated or valued --${flag} switches`, () => {
      expect(() => resolveSkillLocationSelection(parseOptions(['--' + flag, '--' + flag]).flags)).toThrow('boolean switch');
      expect(() => resolveSkillLocationSelection(parseOptions(['--' + flag + '=false']).flags)).toThrow('boolean switch');
    });
  }
});

describe('skills target location preflight', () => {
  it('rejects every unknown selection before returning any target locations', async () => {
    const pending = resolveSkillTargetLocations({
      adapters: [resolveAdapter('codex')!, resolveAdapter('qoder')!, resolveAdapter('claude-code')!],
      config: { version: 1, targets: {} }, currentCwd: projectRoot, scopeFlag: 'global',
      selection: 'shared', operation: 'sync',
    });
    await expect(pending).rejects.toThrow('Qoder');
    await expect(pending).rejects.toThrow('Claude Code');
  });

  it('preflights scope validation for all selected targets', async () => {
    await expect(resolveSkillTargetLocations({
      adapters: [resolveAdapter('codex')!, resolveAdapter('opencode')!],
      config: { version: 1, targets: {} }, currentCwd: projectRoot, scopeFlag: 'typo',
      selection: 'auto', operation: 'collect',
    })).rejects.toThrow('Invalid scope');
  });

  it('passes the execution condition through target context resolution', async () => {
    await expect(resolveSkillTargetLocations({
      adapters: [resolveAdapter('cursor')!],
      config: { version: 1, targets: {} }, currentCwd: projectRoot, scopeFlag: 'global',
      execution: 'cloud', selection: 'shared', operation: 'sync',
    })).rejects.toThrow('unsupported');
  });
});
