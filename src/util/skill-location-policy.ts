import path from 'node:path';
import type { ResolveParams, TargetAdapter, TargetId } from '../targets/adapter-base.js';
import type { ParsedFlags } from './options.js';

export type SkillLocationSelection = 'auto' | 'native' | 'shared' | 'legacy';
export type SkillLocationOperation = 'sync' | 'collect' | 'show' | 'rm' | 'organize' | 'migrate';
export type SkillLocationContext = ResolveParams & { execution?: 'local' | 'cloud' };
export type SharedSkillDiscovery = {
  status: 'supported' | 'unknown' | 'unsupported';
  evidence: 'official' | 'user-reported' | 'writer';
  reason?: string;
  conditions?: string[];
};
export type SkillLocationPolicy = {
  target: TargetId;
  label: string;
  context: SkillLocationContext;
  nativeRoot: string;
  sharedRoot: string;
  legacyRoots: string[];
  sharedDiscovery: SharedSkillDiscovery;
  defaultLocation: 'native' | 'shared';
};
export type ResolvedSkillLocation = { roots: string[]; location: 'native' | 'shared' | 'legacy' };

/** Discovery evidence is bounded to the named client, scope and execution surface. */
function sharedDiscovery(target: TargetId, context: SkillLocationContext): SharedSkillDiscovery {
  switch (target) {
    case 'agents':
      return { status: 'supported', evidence: 'writer', reason: 'Shared skills writer; this does not establish a consuming client\'s discovery.' };
    case 'codex':
    case 'opencode':
      return { status: 'supported', evidence: 'official' };
    case 'cursor':
      if (context.scope === 'global' && context.execution === 'cloud') {
        return { status: 'unsupported', evidence: 'official', reason: 'Cursor Cloud personal skill upload uses the native user directory.' };
      }
      return { status: 'supported', evidence: 'official', conditions: ['Shared user skills are local; Cursor Cloud personal uploads use the native user root.'] };
    case 'antigravity':
      return context.scope === 'local'
        ? { status: 'supported', evidence: 'official' }
        : { status: 'unknown', evidence: 'official', reason: 'Shared user discovery is unverified; use the selected App/IDE or CLI native user root.' };
    case 'qoder':
    case 'qodercli':
      return { status: 'unknown', evidence: 'user-reported', reason: 'Shared skill loading was reported, but its project/user scope and version have not been recorded.' };
    case 'claude-code':
      return { status: 'unknown', evidence: 'official', reason: 'Current Claude Code documentation does not establish automatic shared-directory discovery.' };
  }
}

/** Native means the current official root; for Codex and Antigravity projects it is already shared. */
export function getSkillLocationPolicy(adapter: TargetAdapter, context: SkillLocationContext): SkillLocationPolicy {
  const discovery = sharedDiscovery(adapter.id, context);
  return {
    target: adapter.id,
    label: adapter.label,
    context,
    nativeRoot: adapter.resolveSkillsDir(context),
    sharedRoot: path.join(context.scope === 'global' ? context.homeDir : context.projectRoot, '.agents', 'skills'),
    legacyRoots: [...new Set(adapter.resolveLegacySkillsDirs?.(context) ?? [])],
    sharedDiscovery: discovery,
    defaultLocation: discovery.status === 'supported' ? 'shared' : 'native',
  };
}

export function resolveSkillLocation(
  policy: SkillLocationPolicy,
  options: { selection: SkillLocationSelection; operation: SkillLocationOperation },
): ResolvedSkillLocation {
  if (options.selection === 'legacy') {
    if (options.operation !== 'collect') {
      throw new Error('Legacy skills directories are import sources only. Use collect --legacy or migrate; ' + options.operation + ' cannot select a legacy destination.');
    }
    if (policy.legacyRoots.length === 0) {
      throw new Error('No legacy skills import root for ' + policy.label + ' (' + policy.context.scope + '); collect without --legacy to read the current location.');
    }
    return { roots: policy.legacyRoots, location: 'legacy' };
  }
  const location = options.selection === 'auto' ? policy.defaultLocation : options.selection;
  if (location !== 'native' && location !== 'shared') throw new Error('Invalid skills location selection: ' + location);
  if (location === 'shared' && policy.sharedDiscovery.status !== 'supported') {
    throw new Error('Shared skills discovery is ' + (policy.sharedDiscovery.status === 'unknown' ? 'unverified' : 'unsupported') + ' for ' + policy.label + ' (' + policy.context.scope + '). ' + (policy.sharedDiscovery.reason ?? '') + ' Select --native to use its current supported directory.');
  }
  return { roots: [location === 'shared' ? policy.sharedRoot : policy.nativeRoot], location };
}

/** CLI flags map to one selection, so commands cannot give conflicting switches precedence. */
export function resolveSkillLocationSelection(flags: ParsedFlags): SkillLocationSelection {
  for (const key of ['shared', 'share', 'native', 'legacy'] as const) {
    if (flags[key] !== undefined && flags[key] !== true && flags[key] !== false) {
      throw new Error('--' + key + ' is a boolean switch and cannot be repeated or assigned a value.');
    }
  }
  const shared = flags.shared === true || flags.share === true;
  const selected: SkillLocationSelection[] = [
    ...(shared ? ['shared' as const] : []),
    ...(flags.native === true ? ['native' as const] : []),
    ...(flags.legacy === true ? ['legacy' as const] : []),
  ];
  if (selected.length > 1) throw new Error('--shared, --native and --legacy select different skills locations; choose exactly one.');
  return selected[0] ?? 'auto';
}
