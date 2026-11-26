import path from 'node:path';
import { getColoredLabel, getAdapters, type TargetAdapter, type Scope } from '../../targets/adapters.js';
import { pathExists } from '../../util/fs-utils.js';
import { listSkillDirectoryNames, resolveSkillLocationSelection, resolveSkillTargetLocations } from './path-utils.js';
import { resolvePathIdentity } from '../../util/path-identity.js';
import type { ResolveParams } from '../../targets/adapter-base.js';
import type { ConfigV1 } from '../../core/config.js';
import type { SkillLocationContext, SkillLocationSelection } from '../../util/skill-location-policy.js';

type LocationOptions = {
  shared?: boolean;
  native?: boolean;
  selection?: SkillLocationSelection;
  execution?: SkillLocationContext['execution'];
};

function managementSelection(options: LocationOptions): SkillLocationSelection {
  const flagSelection = resolveSkillLocationSelection({ shared: options.shared ?? false, native: options.native ?? false });
  if (options.selection !== undefined && flagSelection !== 'auto' && options.selection !== flagSelection) {
    throw new Error('Conflicting skills location selections.');
  }
  return options.selection ?? flagSelection;
}

// ─── Target skill browsing ─────────────────────────────────────────────

export type TargetSkill = {
  name: string;
  path: string;
  adapterId: string;
  adapterLabel: string;
  scope: Scope;
  projectRoot?: string;
  bindings?: Array<{ adapterId: string; scope: Scope; projectRoot?: string }>;
};

/**
 * 收集指定适配器和 scope 下的所有目标 skill。
 */
export async function gatherTargetSkills(params: {
  adapters: TargetAdapter[];
  config: ConfigV1;
  scopeFlag?: string;
  cwdFlag?: string;
  currentCwd: string;
  surface?: ResolveParams['surface'];
  operation?: 'show' | 'rm';
} & LocationOptions): Promise<TargetSkill[]> {
  const locations = await resolveSkillTargetLocations({
    ...params,
    selection: managementSelection(params),
    operation: params.operation ?? 'show',
  });
  const allSkills: TargetSkill[] = [];
  const seenPaths = new Map<string, TargetSkill>();

  for (const { adapter, scope, projectRoot, roots } of locations) {
    const skillsDir = roots[0]!;
    const skills = await listSkillDirectoryNames(skillsDir);

    for (const name of skills) {
      const skillPath = path.join(skillsDir, name);
      const identity = `${name}:${await resolvePathIdentity(skillPath)}`;
      const binding = { adapterId: adapter.id, scope, projectRoot: scope === 'local' ? projectRoot : undefined };
      const existing = seenPaths.get(identity);
      if (existing) {
        existing.bindings!.push(binding);
        existing.adapterLabel += ` / ${getColoredLabel(adapter)}`;
        continue;
      }
      const entry: TargetSkill = {
        name,
        path: skillPath,
        adapterId: adapter.id,
        adapterLabel: getColoredLabel(adapter),
        scope,
        projectRoot: scope === 'local' ? projectRoot : undefined,
        bindings: [binding],
      };
      seenPaths.set(identity, entry);
      allSkills.push(entry);
    }
  }

  return allSkills;
}

// ─── Cascade deletion scanning ──────────────────────────────────────────

export type SyncedCopy = {
  skillName: string;
  path: string;
  adapterId: string;
  adapterLabel: string;
  scope: Scope;
  projectRoot?: string;
  bindings?: Array<{ adapterId: string; scope: Scope; projectRoot?: string }>;
};

/**
 * 扫描所有目标工具，找出指定 skill 的已同步副本。
 * 通过文件系统检查（而非 sync-state），确保结果准确。
 */
export async function findSyncedCopies(params: {
  skillNames: string[];
  config: ConfigV1;
  currentCwd: string;
  surface?: ResolveParams['surface'];
  adapters?: TargetAdapter[];
} & LocationOptions): Promise<SyncedCopy[]> {
  const { skillNames } = params;
  const locations = await resolveSkillTargetLocations({
    ...params,
    adapters: params.adapters ?? getAdapters(),
    selection: managementSelection(params),
    operation: 'rm',
  });
  const copies: SyncedCopy[] = [];
  const seenPaths = new Map<string, SyncedCopy>();

  for (const { adapter, scope, projectRoot, roots } of locations) {
    const skillsDir = roots[0]!;

    for (const name of skillNames) {
      const skillPath = path.join(skillsDir, name);
      if (await pathExists(skillPath)) {
        const identity = `${name}:${await resolvePathIdentity(skillPath)}`;
        const binding = { adapterId: adapter.id, scope, projectRoot: scope === 'local' ? projectRoot : undefined };
        const existing = seenPaths.get(identity);
        if (existing) {
          existing.bindings!.push(binding);
          existing.adapterLabel += ` / ${getColoredLabel(adapter)}`;
          continue;
        }
        const copy: SyncedCopy = {
          skillName: name,
          path: skillPath,
          adapterId: adapter.id,
          adapterLabel: getColoredLabel(adapter),
          scope,
          projectRoot: scope === 'local' ? projectRoot : undefined,
          bindings: [binding],
        };
        seenPaths.set(identity, copy);
        copies.push(copy);
      }
    }
  }

  return copies;
}
