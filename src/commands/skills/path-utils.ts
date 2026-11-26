import fs from 'node:fs/promises';
import path from 'node:path';
import type { ResolveParams, TargetAdapter } from '../../targets/adapter-base.js';
import type { ParsedFlags } from '../../util/options.js';
import type { ConfigV1 } from '../../core/config.js';
import { resolveTargetContext } from '../../util/scope.js';
import {
  getSkillLocationPolicy,
  resolveSkillLocation,
  resolveSkillLocationSelection,
  type SkillLocationContext,
  type SkillLocationOperation,
  type SkillLocationSelection,
} from '../../util/skill-location-policy.js';

export { resolveSkillLocationSelection } from '../../util/skill-location-policy.js';

export function resolveSkillSurface(flags: ParsedFlags): ResolveParams['surface'] {
  const surface = flags.surface;
  if (surface === undefined) return undefined;
  if (surface === 'app' || surface === 'ide' || surface === 'cli') return surface;
  throw new Error('Invalid --surface. Use app, ide, or cli.');
}

/** Compatibility wrapper for callers that need a single selected root. */
export function resolveSkillDirectory(
  adapter: TargetAdapter,
  params: SkillLocationContext,
  options: { shared?: boolean; native?: boolean; selection?: SkillLocationSelection; operation?: SkillLocationOperation } = {},
): string {
  const flagsSelection = resolveSkillLocationSelection({ shared: options.shared ?? false, native: options.native ?? false });
  if (options.selection !== undefined && flagsSelection !== 'auto' && options.selection !== flagsSelection) {
    throw new Error('Conflicting skills location selections.');
  }
  const selected = resolveSkillLocation(getSkillLocationPolicy(adapter, params), {
    selection: options.selection ?? flagsSelection,
    operation: options.operation ?? 'show',
  });
  if (selected.roots.length !== 1) throw new Error('This operation requires a single skills location.');
  return selected.roots[0]!;
}

export type SkillTargetLocation = SkillLocationContext & {
  adapter: TargetAdapter;
  roots: string[];
  location: 'native' | 'shared' | 'legacy';
};

/** Resolve every target before callers scan sources or mutate any destination. */
export async function resolveSkillTargetLocations(params: {
  adapters: TargetAdapter[];
  config: ConfigV1;
  scopeFlag?: string;
  cwdFlag?: string;
  currentCwd: string;
  surface?: ResolveParams['surface'];
  execution?: SkillLocationContext['execution'];
  selection: SkillLocationSelection;
  operation: SkillLocationOperation;
}): Promise<SkillTargetLocation[]> {
  const results = await Promise.allSettled(params.adapters.map(async (adapter) => {
    const context = await resolveTargetContext({
      scopeFlag: params.scopeFlag,
      cwdFlag: params.cwdFlag,
      defaultScope: params.config.targets[adapter.id]?.defaultScope,
      currentCwd: params.currentCwd,
    });
    const locationContext = { ...context, surface: params.surface, execution: params.execution };
    const selected = resolveSkillLocation(getSkillLocationPolicy(adapter, locationContext), params);
    return { ...locationContext, adapter, ...selected };
  }));
  const errors = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (errors.length) throw new Error(errors.map((result) => (result.reason as Error).message).join('\n'));
  return results.map((result) => (result as PromiseFulfilledResult<SkillTargetLocation>).value);
}

/** Include directory symlinks, which supported clients also discover. */
export async function listSkillDirectoryNames(root: string): Promise<string[]> {
  let entries;
  try { entries = await fs.readdir(root, { withFileTypes: true }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const names: string[] = [];
  for (const entry of entries) {
    if (entry.isDirectory()) names.push(entry.name);
    else if (entry.isSymbolicLink()) {
      try {
        if ((await fs.stat(path.join(root, entry.name))).isDirectory()) names.push(entry.name);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  }
  return names.sort();
}
