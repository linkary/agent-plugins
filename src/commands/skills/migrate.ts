import path from 'node:path';
import type { ParsedFlags } from '../../util/options.js';
import type { CliRunContext } from '../../runner/cli.js';
import { getAdapters } from '../../targets/adapters.js';
import { selectTargetAdapters } from '../../targets/select-targets.js';
import { resolveTargetContext } from '../../util/scope.js';
import { listSkillDirectoryNames, resolveSkillSurface } from './path-utils.js';
import { planSkillRelocation, executeSkillRelocation } from '../../util/skill-relocation.js';
import { loadSyncState, saveSyncState } from '../../core/sync-state.js';
import { pathExists } from '../../util/fs-utils.js';
import { getSkillLocationPolicy, resolveSkillLocation, resolveSkillLocationSelection } from '../../util/skill-location-policy.js';
import { updateSkillMigrationBindings, type SkillMigrationBindingItem } from '../../util/skill-migration-bindings.js';

/** A path relocation is independent of collection and never chooses a central skill version. */
export async function cmdSkillsMigrate(positionals: string[], flags: ParsedFlags, ctx: CliRunContext): Promise<number> {
  const dryRun = flags['dry-run'] === true;
  const mode = flags.mode ?? 'link';
  if (mode !== 'link' && mode !== 'copy' && mode !== 'move') {
    process.stderr.write('--mode requires exactly one value: link, copy or move.\n');
    return 1;
  }
  if (flags.scope !== 'local' && flags.scope !== 'global') {
    process.stderr.write('Skills migration requires an explicit --scope local or --scope global.\n');
    return 1;
  }
  if (typeof flags.from !== 'string' && !Array.isArray(flags.from)) {
    process.stderr.write('Skills migration requires --from <tools>, for example --from codex,opencode.\n');
    return 1;
  }
  const sourceInputs = [flags.from].flat().flatMap((value) => String(value).split(/[,，]/)).map((value) => value.trim()).filter(Boolean);
  if (sourceInputs.length === 0) {
    process.stderr.write('--from requires at least one source tool name.\n');
    return 1;
  }
  if (flags.target !== undefined || flags.force !== undefined) {
    process.stderr.write('Use --from to select migration sources. Migration checks native and legacy roots and never force-selects conflicting copies.\n');
    return 1;
  }
  if (positionals.length === 0 && flags.all !== true && !dryRun) {
    process.stderr.write('Choose skill names or --all; use --dry-run to preview all selected source packages.\n');
    return 1;
  }
  const adapters = getAdapters();
  const selectedAdapters = await selectTargetAdapters({
    adapters,
    flags: { ...flags, target: sourceInputs },
    interactive: false,
    mode: 'multi',
    promptMessage: 'Select migration sources:',
  });
  if (selectedAdapters.length === 0) return 1;
  try {
    const selection = resolveSkillLocationSelection(flags);
    const surface = resolveSkillSurface(flags);
    const context = {
      ...await resolveTargetContext({
        scopeFlag: flags.scope,
        cwdFlag: typeof flags.cwd === 'string' ? flags.cwd : undefined,
        currentCwd: ctx.cwd,
      }),
      surface,
    };
    const policies = adapters.map((adapter) => getSkillLocationPolicy(adapter, context));
    // Resolve every destination before inspecting packages, so one invalid target cannot partially migrate a batch.
    const destinations = selectedAdapters.map((adapter) => {
      const policy = policies.find((candidate) => candidate.target === adapter.id)!;
      return { policy, root: resolveSkillLocation(policy, { selection, operation: 'migrate' }).roots[0]! };
    });
    const sources: SkillMigrationBindingItem[] = [];
    const sourcesByPath = new Map<string, SkillMigrationBindingItem>();
    const found = new Set<string>();
    for (const { policy, root: destinationRoot } of destinations) {
      const roots = new Set([policy.nativeRoot, ...policy.legacyRoots]);
      for (const root of roots) {
        // Sources are current vendor and legacy packages; shared packages are never implicitly moved away.
        if (path.resolve(root) === path.resolve(destinationRoot)) continue;
        for (const name of await listSkillDirectoryNames(root)) {
          if (name.startsWith('.') && !positionals.includes(name)) continue;
          if (positionals.length > 0 && !positionals.includes(name)) continue;
          const sourcePath = path.join(root, name);
          const destinationPath = path.join(destinationRoot, name);
          found.add(name);
          const key = sourcePath + '\0' + destinationPath;
          const existing = sourcesByPath.get(key);
          if (existing) {
            if (!existing.originTargets.includes(policy.target)) existing.originTargets.push(policy.target);
          } else {
            const item = { name, sourcePath, destinationPath, originTargets: [policy.target] };
            sourcesByPath.set(key, item);
            sources.push(item);
          }
        }
      }
    }
    const missing: string[] = [];
    for (const name of positionals) {
      if (found.has(name)) continue;
      let alreadyPresent = false;
      for (const { root } of destinations) {
        if (await pathExists(path.join(root, name, 'SKILL.md'))) {
          alreadyPresent = true;
          break;
        }
      }
      if (!alreadyPresent) missing.push(name);
    }
    if (missing.length) {
      process.stderr.write('Skill(s) not found in selected native/legacy roots or destinations: ' + missing.join(', ') + '\n');
      return 1;
    }
    if (sources.length === 0) {
      process.stdout.write('No native/legacy skill packages to migrate. Selected destinations:\n');
      for (const { policy, root } of destinations) process.stdout.write('  ' + policy.label + ': ' + root + '\n');
      return 0;
    }

    const plan = await planSkillRelocation(sources);
    process.stdout.write('Skills path migration (' + context.scope + ', mode: ' + mode + '):\n');
    for (const entry of plan.entries) {
      process.stdout.write('  ' + entry.name + ': ' + entry.sourcePath + ' -> ' + entry.destinationPath + '\n');
    }
    if (dryRun) {
      process.stdout.write('[dry-run] No files, links or sync state changed.\n');
      return 0;
    }

    const syncState = await loadSyncState();
    const result = await executeSkillRelocation(plan, { mode });
    for (const entry of result.entries) {
      process.stdout.write(entry.status + ': ' + entry.sourcePath + ' -> ' + entry.destinationPath + '\n');
      if (entry.backupPath) process.stdout.write('  Original backup: ' + entry.backupPath + '\n');
    }
    await updateSkillMigrationBindings(syncState, { policies, items: sources });
    await saveSyncState(syncState);
    return 0;
  } catch (error) {
    process.stderr.write('Skills migration failed: ' + (error as Error).message + '\n');
    return 1;
  }
}
