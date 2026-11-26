import path from 'node:path';
import type { TargetId } from '../targets/adapter-base.js';
import { clearSyncItemForContext, makeBoundContextId, type SyncStateV1 } from '../core/sync-state.js';
import { getCentralSkillPath } from '../core/skill-store.js';
import { pathExists } from './fs-utils.js';
import { computeDirHash } from './hash-dir.js';
import { resolvePathIdentity } from './path-identity.js';
import type { SkillLocationPolicy } from './skill-location-policy.js';
import type { SkillRelocationInput } from './skill-relocation.js';

export type SkillMigrationBindingItem = SkillRelocationInput & { originTargets: TargetId[] };

/** Bind all affected readers by their physical package, without inferring central overwrite permission. */
export async function updateSkillMigrationBindings(state: SyncStateV1, params: {
  policies: SkillLocationPolicy[];
  items: SkillMigrationBindingItem[];
}): Promise<void> {
  const affected = new Map<string, { policy: SkillLocationPolicy; name: string; paths: Set<string> }>();
  function add(policy: SkillLocationPolicy, name: string, packagePaths: string[]) {
    const key = JSON.stringify([policy.target, policy.context.scope, policy.context.projectRoot, name]);
    let binding = affected.get(key);
    if (!binding) {
      binding = { policy, name, paths: new Set() };
      affected.set(key, binding);
    }
    for (const packagePath of packagePaths) binding.paths.add(packagePath);
  }
  for (const item of params.items) {
    const destinationIdentity = await resolvePathIdentity(item.destinationPath);
    for (const policy of params.policies) {
      const roots = new Set([policy.nativeRoot, ...(policy.sharedDiscovery.status === 'supported' ? [policy.sharedRoot] : [])]);
      for (const root of roots) {
        const packagePath = path.join(root, item.name);
        if (await pathExists(packagePath) && await resolvePathIdentity(packagePath) === destinationIdentity) {
          add(policy, item.name, [packagePath]);
        }
      }
      if (item.originTargets.includes(policy.target)) {
        add(policy, item.name, [item.destinationPath, item.sourcePath]);
      }
    }
  }
  const hashes = new Map<string, string>();
  async function hash(packagePath: string): Promise<string> {
    const identity = await resolvePathIdentity(packagePath);
    let value = hashes.get(identity);
    if (value === undefined) {
      value = await computeDirHash(packagePath, { ignoreNames: ['.git'] });
      hashes.set(identity, value);
    }
    return value;
  }
  const syncedAt = new Date().toISOString();
  for (const { policy, name, paths } of affected.values()) {
    const context = {
      target: policy.target,
      scope: policy.context.scope,
      projectRoot: policy.context.scope === 'local' ? policy.context.projectRoot : undefined,
    };
    // Clear once per target/name: multiple aliases must not erase the baseline seeded by an earlier item.
    clearSyncItemForContext(state, { ...context, resource: 'skills', name });
    const centralPath = getCentralSkillPath(name);
    if (!(await pathExists(centralPath))) continue;
    const centralHash = await hash(centralPath);
    for (const packagePath of paths) {
      if (!(await pathExists(packagePath))) continue;
      const packageHash = await hash(packagePath);
      if (packageHash !== centralHash) continue;
      const id = await makeBoundContextId({ ...context, destination: packagePath });
      const history = state.contexts[id] ?? { skills: {} };
      history.skills[name] = { hash: packageHash, syncedAt };
      state.contexts[id] = history;
    }
  }
}
