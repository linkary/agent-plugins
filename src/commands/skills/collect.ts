import path from 'node:path';
import { loadConfig } from '../../core/config.js';
import { loadRegistry, saveRegistry } from '../../core/registry.js';
import { ensureCentralStore, getCentralSkillPath } from '../../core/skill-store.js';
import { loadSyncState, makeBoundContextId, saveSyncState } from '../../core/sync-state.js';
import { resolvePathIdentity } from '../../util/path-identity.js';
import { assertSafeSkillDestination, assertSafeSkillReplacement, assertSafeSkillReplacementBatch } from '../../util/skill-transfer.js';
import { listSkillDirectoryNames, resolveSkillLocationSelection, resolveSkillSurface, resolveSkillTargetLocations } from './path-utils.js';
import { type Scope, getAdapters, getColoredLabel, type TargetAdapter } from '../../targets/adapters.js';
import { selectTargetAdapters } from '../../targets/select-targets.js';
import { getCentralSkillsDir } from '../../util/apg-paths.js';
import { ANSI } from '../../util/ansi.js';
import { copyDir } from '../../util/copy-dir.js';
import { ensureDir, listDirNames, pathExists, removeDirContents } from '../../util/fs-utils.js';
import { computeDirHash } from '../../util/hash-dir.js';
import { classifySyncStatus, isAutoApplyStatus, isGatedStatus, type SyncStatus } from '../../util/sync-status.js';
import { computeItemStats } from '../../util/item-utils.js';
import type { ParsedFlags } from '../../util/options.js';
import { promptChoice, promptMultiSelect } from '../../util/prompt.js';
import type { CliRunContext } from '../../runner/cli.js';
import { formatCollectReviewLine } from '../../util/review-display.js';
import {
  formatSize,
  formatSyncMetadata,
  formatSyncMetadataChange,
  type SyncItemMetadata,
} from '../../util/sync-preview.js';
import { removeGitSourceTracking } from '../../util/source-conflict.js';

const IGNORED_DIR_NAMES = ['.git'];

type SkillEntry = {
  name: string;
  srcDir: string;
  destDir: string;
  adapter: TargetAdapter;
  scope: Scope;
  projectRoot: string;
  bindingIds: string[];
};

export async function cmdSkillsCollect(positionals: string[], flags: ParsedFlags, ctx: CliRunContext) {
  const dryRun = flags['dry-run'] === true;
  const force = flags.force === true || flags.overwrite === true;
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const scopeFlag = typeof flags.scope === 'string' ? flags.scope : undefined;

  const cwdFlag = typeof flags.cwd === 'string' ? flags.cwd : undefined;
  let surface: ReturnType<typeof resolveSkillSurface>;
  let selection: ReturnType<typeof resolveSkillLocationSelection>;
  try {
    surface = resolveSkillSurface(flags);
    selection = resolveSkillLocationSelection(flags);
  } catch (error) {
    process.stderr.write((error as Error).message + '\n');
    return 1;
  }

  const adapters = getAdapters();
  const selectedAdapters = await selectTargetAdapters({
    adapters,
    flags,
    interactive,
    mode: 'multi',
    promptMessage: 'Select collect source(s):',
    selectFocusedOnEmpty: true,
  });
  if (selectedAdapters.length === 0) return 1;

  const config = await loadConfig();
  let targetLocations: Awaited<ReturnType<typeof resolveSkillTargetLocations>>;
  try {
    targetLocations = await resolveSkillTargetLocations({
      adapters: selectedAdapters, config, scopeFlag, cwdFlag, currentCwd: ctx.cwd,
      surface, selection, operation: 'collect',
    });
  } catch (error) {
    process.stderr.write((error as Error).message + '\n');
    return 1;
  }
  const syncState = await loadSyncState();
  const protectedSkillsRoots = [getCentralSkillsDir(), ...targetLocations.flatMap((location) => location.roots)];

  // Phase 1: Gather all available skills from all selected targets
  const allSkills: SkillEntry[] = [];
  const sourcePaths = new Map<string, SkillEntry>();
  for (const { adapter, scope, projectRoot, roots: sourceRoots } of targetLocations) {
    for (const sourceSkillsDir of sourceRoots) {
      const available = await listSkillDirectoryNames(sourceSkillsDir);
      if (available.length === 0) {
        process.stderr.write(`${ANSI.dim}(no skills found in ${getColoredLabel(adapter)} ${scope})${ANSI.reset}\n`);
        continue;
      }

      for (const name of available) {
        // Hidden skills are included only when explicitly named.
        if (name.startsWith('.') && !positionals.includes(name)) continue;
        if (positionals.length > 0 && !positionals.includes(name)) continue;

        const srcDir = path.join(sourceSkillsDir, name);
        const destDir = getCentralSkillPath(name);
        try {
          await assertSafeSkillDestination(destDir, protectedSkillsRoots);
        } catch (error) {
          process.stderr.write((error as Error).message + '\n');
          return 1;
        }
        const packageIdentity = await resolvePathIdentity(srcDir);
        const contextId = await makeBoundContextId({
          target: adapter.id,
          scope,
          projectRoot: scope === 'local' ? projectRoot : undefined,
          destination: packageIdentity,
        });
        const sourceIdentity = `${name}:${packageIdentity}`;
        const existing = sourcePaths.get(sourceIdentity);
        if (existing) {
          if (!existing.bindingIds.includes(contextId)) existing.bindingIds.push(contextId);
          continue;
        }
        const entry: SkillEntry = {
          name,
          srcDir,
          destDir,
          adapter,
          scope,
          projectRoot,
          bindingIds: [contextId],
        };
        sourcePaths.set(sourceIdentity, entry);
        allSkills.push(entry);
      }
    }
  }

  if (allSkills.length === 0) {
    process.stderr.write(`${ANSI.dim}No skills available to collect.${ANSI.reset}\n`);
    return 0;
  }

  // Phase 2: Detect status for each skill (skip selection — go directly to status analysis)
  // Status definitions (three-way against the last-synced baseline in sync-state):
  // - isDuplicate: name appeared in an earlier source (deduplicated)
  // - status: 'new' (no central), 'same' (identical), 'replace' (only target moved -> safe pull),
  //   'dest-ahead' (only central moved -> pulling discards hub edits), 'conflict' (both moved)
  type CollectStatus = SyncStatus;
  type SkillWithStatus = SkillEntry & {
    status: CollectStatus;
    isDuplicate: boolean;
    srcHash: string;
    destHash?: string;
    sourceMeta?: SyncItemMetadata | null;
    centralMeta?: SyncItemMetadata | null;
  };

  const seenSkillNames = new Set<string>();
  const skillsWithStatus: SkillWithStatus[] = [];
  // Resolve every source version before central writes or conflict resolution.
  // --force can overwrite the central copy, but cannot select among source versions.
  const selectedSkills: SkillEntry[] = [];
  const sourceHashes = new Map<SkillEntry, string>();
  const sourcesByName = new Map<string, { skill: SkillEntry; hash: string }>();
  for (const skill of allSkills) {
    const hash = await computeDirHash(skill.srcDir, { ignoreNames: IGNORED_DIR_NAMES });
    const key = skill.name.toLowerCase();
    const existing = sourcesByName.get(key);
    if (existing) {
      if (existing.skill.name !== skill.name || existing.hash !== hash) {
        process.stderr.write(`Conflicting collect sources for "${existing.skill.name}" and "${skill.name}": ${existing.skill.srcDir} and ${skill.srcDir}. Select one source with --target, --shared, or --legacy; --force cannot choose a source version.\n`);
        return 1;
      }
      for (const bindingId of skill.bindingIds) {
        if (!existing.skill.bindingIds.includes(bindingId)) existing.skill.bindingIds.push(bindingId);
      }
      continue;
    }
    sourcesByName.set(key, { skill, hash });
    sourceHashes.set(skill, hash);
    selectedSkills.push(skill);
  }

  process.stderr.write(`${ANSI.dim}Analyzing skills...${ANSI.reset}\n`);

  for (const s of selectedSkills) {
    const lowerName = s.name.toLowerCase();
    const isDuplicate = seenSkillNames.has(lowerName);
    seenSkillNames.add(lowerName);

    // Calculate hashes and classify against the last-synced baseline
    const srcHash = sourceHashes.get(s)!;
    const destExists = await pathExists(s.destDir);
    const destHash = destExists ? await computeDirHash(s.destDir, { ignoreNames: IGNORED_DIR_NAMES }) : undefined;
    const baselineHash = s.bindingIds.map((id) => syncState.contexts[id]?.skills?.[s.name]?.hash).find(Boolean);
    const status = classifySyncStatus({ destExists, srcHash, destHash, baselineHash });

    const sourceMeta = await computeItemStats(s.srcDir, { ignoreNames: IGNORED_DIR_NAMES });
    const centralMeta = destExists ? await computeItemStats(s.destDir, { ignoreNames: IGNORED_DIR_NAMES }) : null;

    skillsWithStatus.push({ ...s, status, isDuplicate, srcHash, destHash, sourceMeta, centralMeta });
  }

  const destBaseDir = getCentralSkillsDir();
  let finalSkills: SkillWithStatus[];

  const STATUS_LABELS: Record<CollectStatus, string> = {
    new: `${ANSI.green}new${ANSI.reset}`,
    same: `${ANSI.gray}same${ANSI.reset}`,
    replace: `${ANSI.yellow}replace${ANSI.reset}`,
    'dest-ahead': `${ANSI.red}central newer${ANSI.reset}`,
    conflict: `${ANSI.red}conflict${ANSI.reset}`,
  };

  // Count by status
  const newCount = skillsWithStatus.filter((s) => s.status === 'new' && !s.isDuplicate).length;
  const replaceCount = skillsWithStatus.filter((s) => s.status === 'replace').length;
  const destAheadCount = skillsWithStatus.filter((s) => s.status === 'dest-ahead').length;
  const conflictCount = skillsWithStatus.filter((s) => s.status === 'conflict').length;
  const sameCount = skillsWithStatus.filter((s) => s.status === 'same').length;
  const dedupCount = skillsWithStatus.filter((s) => s.isDuplicate).length;

  if (interactive && !force) {
    const previewParts: string[] = [];
    if (newCount) previewParts.push(`${ANSI.green}${newCount} new${ANSI.reset}`);
    if (replaceCount) previewParts.push(`${ANSI.yellow}${replaceCount} replace${ANSI.reset}`);
    if (destAheadCount) previewParts.push(`${ANSI.red}${destAheadCount} central-newer${ANSI.reset}`);
    if (conflictCount) previewParts.push(`${ANSI.red}${conflictCount} conflict${ANSI.reset}`);
    if (sameCount) previewParts.push(`${ANSI.gray}${sameCount} same${ANSI.reset}`);
    if (dedupCount) previewParts.push(`${ANSI.dim}${dedupCount} duplicates${ANSI.reset}`);
    if (previewParts.length === 0) previewParts.push(`${ANSI.dim}0 changes${ANSI.reset}`);
    process.stderr.write(`Preview: ${previewParts.join(', ')}\n`);
    if (destAheadCount > 0) {
      process.stderr.write(
        `${ANSI.dim}  ↳ "central newer": the hub changed since last sync; collecting overwrites it. Use "ap skills sync" to push instead.${ANSI.reset}\n`,
      );
    }

    // Default: select safe pulls only ('new' + 'replace'); leave central-newer / conflict / same unselected
    const defaultSelected = skillsWithStatus
      .map((s, i) => (!s.isDuplicate && isAutoApplyStatus(s.status) ? String(i) : null))
      .filter((v): v is string => v !== null);

    const selectedKeys = await promptMultiSelect({
      message: `Confirm skills to collect (target: ${destBaseDir}):`,
      options: skillsWithStatus.map((s, i) => {
        const statusLabel = s.isDuplicate ? `${ANSI.dim}dup${ANSI.reset}` : STATUS_LABELS[s.status];
        let meta = '';
        if (s.sourceMeta) {
          if (s.status === 'same') {
            meta = ` ${formatSize(s.sourceMeta.sizeBytes)}`;
          } else if (s.centralMeta) {
            meta = ` ${formatSyncMetadataChange(s.sourceMeta, s.centralMeta)}`;
          } else {
            meta = ` ${formatSyncMetadata(s.sourceMeta)}`;
          }
        }
        return {
          label: `${formatCollectReviewLine(s.name, getColoredLabel(s.adapter), s.scope)} [${statusLabel}]${meta}`,
          value: String(i),
        };
      }),
      defaultSelected,
      sortDefaultSelectedToTop: true,
    });

    if (selectedKeys.length === 0) {
      process.stdout.write('Cancelled.\n');
      return 0;
    }
    finalSkills = selectedKeys.map((i) => skillsWithStatus[Number(i)]!);
  } else {
    // Non-interactive: skip 'same' matches and duplicates; auto-apply new/replace, gate the rest
    const toCollect = skillsWithStatus.filter((s) => !s.isDuplicate && s.status !== 'same');

    process.stdout.write(`\nCollect ${toCollect.length} skill(s) to ${destBaseDir}:\n`);
    for (const s of toCollect) {
      process.stdout.write(
        `  ${formatCollectReviewLine(s.name, getColoredLabel(s.adapter), s.scope)} [${STATUS_LABELS[s.status]}]\n`,
      );
    }
    const skipped = skillsWithStatus.length - toCollect.length;
    if (skipped > 0) {
      process.stdout.write(`  ${ANSI.dim}(${skipped} skipped: same or duplicates)${ANSI.reset}\n`);
    }
    finalSkills = toCollect;
  }

  // Phase 5: Execution with batch conflict resolution
  if (!dryRun) await ensureCentralStore();

  const registry = await loadRegistry();
  const centralSkills = await listDirNames(getCentralSkillsDir());

  // Gated = needs confirmation: 'conflict' (both changed) or 'dest-ahead' (hub newer, overwrite loses edits)
  const conflicts = finalSkills.filter((s) => isGatedStatus(s.status));

  // 冲突解决策略映射（skill name → action）
  type Resolution = 'overwrite' | 'backup' | 'keep' | 'skip';
  const resolutions = new Map<string, Resolution>();

  // 非受限条目（new / replace / same）自动 overwrite/copy
  for (const s of finalSkills) {
    if (!isGatedStatus(s.status)) {
      resolutions.set(s.name, 'overwrite');
    }
  }

  // 处理需确认条目
  if (conflicts.length > 0 && interactive && !force) {
    process.stdout.write(
      `\n${ANSI.red}${conflicts.length} skill(s) need review (conflict or central-newer).${ANSI.reset}\n`,
    );

    const batchAction = await promptChoice({
      message: 'How would you like to resolve these conflicts?',
      options: [
        { key: 'o', label: 'Overwrite local (use source version)' },
        { key: 's', label: 'Skip all conflicts (keep local)' },
        { key: 'b', label: 'Backup local & overwrite' },
        { key: 'i', label: 'Inspect/Select individually' },
        { key: 'c', label: 'Cancel operation' },
      ],
    });

    if (batchAction === 'c') {
      process.stdout.write('Operation cancelled.\n');
      return 0;
    }

    const BATCH_KEY_TO_RESOLUTION: Record<string, Resolution> = { o: 'overwrite', s: 'skip', b: 'backup' };
    const batchResolution = BATCH_KEY_TO_RESOLUTION[batchAction];

    if (batchResolution) {
      conflicts.forEach((c) => resolutions.set(c.name, batchResolution));
    } else {
      // 逐个选择
      const INDIVIDUAL_KEY_TO_RESOLUTION: Record<string, Resolution> = {
        o: 'overwrite',
        b: 'backup',
        k: 'keep',
        s: 'skip',
      };
      for (const c of conflicts) {
        const action = await promptChoice({
          message: `Resolve conflict for ${c.name}:`,
          options: [
            { key: 'o', label: 'Overwrite' },
            { key: 'b', label: 'Backup & overwrite' },
            { key: 'k', label: 'Keep both (rename incoming)' },
            { key: 's', label: 'Skip' },
          ],
        });
        resolutions.set(c.name, INDIVIDUAL_KEY_TO_RESOLUTION[action] ?? 'skip');
      }
    }
  } else if (force) {
    conflicts.forEach((c) => resolutions.set(c.name, 'overwrite'));
  } else if (conflicts.length > 0) {
    // 非交互环境且未指定 --force，冲突时报错退出
    process.stderr.write(
      `${conflicts.length} skill(s) need review (conflict or central-newer). Re-run with --force or in an interactive terminal.\n`,
    );
    return 1;
  }

  // Validate the entire selected replacement batch before changing any package.
  try {
    await assertSafeSkillReplacementBatch(
      finalSkills.filter((skill) => {
        const action = resolutions.get(skill.name);
        return action === 'overwrite' || action === 'backup';
      }).map((skill) => ({ sourcePath: skill.srcDir, destinationPath: skill.destDir })),
      protectedSkillsRoots,
      allSkills.map((skill) => skill.srcDir),
    );
  } catch (error) {
    process.stderr.write((error as Error).message + '\n');
    return 1;
  }

  for (const skill of finalSkills) {
    const { name, srcDir, destDir, adapter, scope, projectRoot, srcHash } = skill;

    if (!(await pathExists(srcDir))) {
      process.stderr.write(`Missing source skill: ${name}\n`);
      continue;
    }

    const contexts = skill.bindingIds.map((id) => {
      const context = syncState.contexts[id] ?? { skills: {} };
      context.skills ??= {};
      syncState.contexts[id] = context;
      return context;
    });

    let targetDest = destDir;
    let targetName = name;

    const action = resolutions.get(name) ?? 'skip';

    if (action === 'skip') {
      process.stdout.write(`Skipped: ${name}\n`);
      continue;
    }

    if (dryRun) {
      const actionLabel = action === 'keep' ? `keep-both as ${targetName}` : action;
      process.stdout.write(`[dry-run] ${actionLabel} ${name} -> ${targetDest}\n`);
      continue;
    }

    if (action === 'keep') {
      let counter = 1;
      while (await pathExists(targetDest)) {
        targetName = `${name}_new${counter}`;
        targetDest = path.join(destBaseDir, targetName);
        counter++;
      }
      process.stdout.write(`Renaming incoming to ${targetName}\n`);
    }

    await assertSafeSkillReplacement(srcDir, targetDest, protectedSkillsRoots);

    if (action === 'backup') {
      const backupDir = `${destDir}.bak-${Date.now()}`;
      await ensureDir(path.dirname(backupDir));
      if (await pathExists(destDir)) {
        await copyDir(destDir, backupDir, { ignoreNames: IGNORED_DIR_NAMES });
        await removeDirContents(destDir, IGNORED_DIR_NAMES);
      }
    } else if (action === 'overwrite' && (await pathExists(destDir))) {
      await removeDirContents(destDir, IGNORED_DIR_NAMES);
    }

    await copyDir(srcDir, targetDest, { ignoreNames: IGNORED_DIR_NAMES });

    // Update registry/state
    const now = new Date().toISOString();
    if (targetName === name) {
      removeGitSourceTracking({
        registry,
        kind: 'skills',
        name: targetName,
        source: registry.skills[targetName]?.source,
      });
    }
    registry.skills[targetName] = {
      name: targetName,
      addedAt: registry.skills[targetName]?.addedAt ?? now,
      updatedAt: now,
      source: { type: 'collected', from: { target: adapter.id, scope, path: srcDir } },
    };
    for (const context of contexts) context.skills[name] = { hash: srcHash, syncedAt: now };

    process.stdout.write(`Collected: ${targetName}\n`);
    if (!centralSkills.includes(targetName)) centralSkills.push(targetName);
  }

  if (!dryRun) {
    await saveRegistry(registry);
    await saveSyncState(syncState);
  }

  return 0;
}
