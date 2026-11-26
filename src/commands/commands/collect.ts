/**
 * 命令收集：从目标 (flat-form) 收集到中央存储 (directory/file-form)。
 */
import path from 'node:path';
import fs from 'node:fs/promises';
import { loadConfig } from '../../core/config.js';
import { loadRegistry, saveRegistry } from '../../core/registry.js';
import {
  ensureCentralCommandStore,
  getCentralCommandDir,
  getCentralCommandFile,
  detectCommandForm,
} from '../../core/command-store.js';
import { getCentralCommandsDir } from '../../util/apg-paths.js';
import { loadSyncState, saveSyncState } from '../../core/sync-state.js';
import { makeCommandContextId } from '../../util/command-binding.js';
import {
  type Scope,
  filterCommandAdapters,
  getAdapters,
  getColoredLabel,
  type TargetAdapter,
} from '../../targets/adapters.js';
import { selectTargetAdapters } from '../../targets/select-targets.js';
import { ANSI } from '../../util/ansi.js';
import { resolveTargetContext } from '../../util/scope.js';
import { ensureDir, pathExists, removeDirContents } from '../../util/fs-utils.js';
import { computeCommandHash, computeItemStats } from '../../util/item-utils.js';
import { classifySyncStatus, isAutoApplyStatus, isGatedStatus, type SyncStatus } from '../../util/sync-status.js';
import { detectTargetCommands, collectToDirectory, collectToFile } from '../../util/command-transform.js';
import { copyDir } from '../../util/copy-dir.js';
import type { ParsedFlags } from '../../util/options.js';
import { promptChoice, promptMultiSelect } from '../../util/prompt.js';
import type { CliRunContext } from '../../runner/cli.js';
import { parseCommandMeta } from '../../util/command-meta.js';
import { formatCollectReviewLine } from '../../util/review-display.js';
import {
  formatSize,
  formatSyncMetadata,
  formatSyncMetadataChange,
  type SyncItemMetadata,
} from '../../util/sync-preview.js';
import { removeGitSourceTracking } from '../../util/source-conflict.js';

const IGNORED_DIR_NAMES = ['.git'];

type CommandEntry = {
  name: string;
  sourceCommandsDir: string;
  mdPath: string;
  resourceDirPath?: string;
  destDir: string;
  destMdPath: string;
  adapter: TargetAdapter;
  scope: Scope;
  projectRoot: string;
};

function mergeResourceRefs(...lists: (string[] | undefined)[]): string[] | undefined {
  const merged = new Set<string>();
  for (const list of lists) {
    if (!list) continue;
    for (const item of list) {
      if (item.trim()) merged.add(item.trim());
    }
  }
  return merged.size > 0 ? [...merged] : undefined;
}

export async function cmdCommandsCollect(
  _positionals: string[],
  _flags: ParsedFlags,
  _ctx: CliRunContext,
): Promise<number> {
  const positionals = _positionals;
  const flags = _flags;
  const ctx = _ctx;

  const dryRun = flags['dry-run'] === true;
  const force = flags.force === true || flags.overwrite === true;
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const scopeFlag = typeof flags.scope === 'string' ? flags.scope : undefined;
  const cwdFlag = typeof flags.cwd === 'string' ? flags.cwd : undefined;

  const adapters = filterCommandAdapters(getAdapters());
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
  const centralRoot = getCentralCommandsDir();
  const syncState = await loadSyncState();

  // Phase 1: 从所有选中的目标收集可用命令
  const allCommands: CommandEntry[] = [];
  for (const adapter of selectedAdapters) {
    const targetConfig = config.targets[adapter.id];
    const { scope, projectRoot, homeDir } = await resolveTargetContext({
      scopeFlag,
      cwdFlag,
      defaultScope: targetConfig?.defaultScope,
      currentCwd: ctx.cwd,
    });
    const sourceDir = adapter.resolveCommandsDir({ scope, projectRoot, homeDir });

    const targets = await detectTargetCommands(sourceDir);
    if (targets.length === 0) {
      process.stderr.write(`${ANSI.dim}(no commands found in ${getColoredLabel(adapter)} ${scope})${ANSI.reset}\n`);
      continue;
    }

    for (const t of targets) {
      if (t.name.startsWith('.') && !positionals.includes(t.name)) continue;
      if (positionals.length > 0 && !positionals.includes(t.name)) continue;

      const form = t.resourceDirPath ? 'directory' : 'file';
      const destDir = form === 'directory' ? getCentralCommandDir(t.name) : centralRoot;
      const destMdPath = form === 'directory' ? path.join(destDir, `${t.name}.md`) : getCentralCommandFile(t.name);

      allCommands.push({
        name: t.name,
        sourceCommandsDir: sourceDir,
        mdPath: t.mdPath,
        resourceDirPath: t.resourceDirPath,
        destDir,
        destMdPath,
        adapter,
        scope,
        projectRoot,
      });
    }
  }

  if (allCommands.length === 0) {
    process.stderr.write(`${ANSI.dim}No commands available to collect.${ANSI.reset}\n`);
    return 0;
  }

  // Phase 2: 检测每个命令的状态（三方比较，基线来自 sync-state）
  type CollectStatus = SyncStatus;
  type CommandWithStatus = CommandEntry & {
    status: CollectStatus;
    isDuplicate: boolean;
    srcHash: string;
    destHash?: string;
    form: 'directory' | 'file';
    sourceMeta?: SyncItemMetadata | null;
    centralMeta?: SyncItemMetadata | null;
  };

  const seenNames = new Set<string>();
  const commandsWithStatus: CommandWithStatus[] = [];
  const selectedCommands = allCommands;

  process.stderr.write(`${ANSI.dim}Analyzing commands...${ANSI.reset}\n`);

  for (const c of selectedCommands) {
    const lowerName = c.name.toLowerCase();
    const isDuplicate = seenNames.has(lowerName);
    seenNames.add(lowerName);

    const srcMeta = await parseCommandMeta(c.mdPath);
    const srcSharedResources = mergeResourceRefs(srcMeta.resources, c.resourceDirPath ? [c.name] : undefined);
    const srcHash = await computeCommandHash({
      commandName: c.name,
      commandsDir: c.sourceCommandsDir,
      form: 'file',
      sharedResources: srcSharedResources,
    });
    let destHash: string | undefined;
    const form = c.resourceDirPath ? 'directory' : 'file';

    const existingForm = await detectCommandForm(c.name);
    if (existingForm === 'directory') {
      destHash = await computeCommandHash({
        commandName: c.name,
        commandsDir: centralRoot,
        form: 'directory',
      });
    } else if (existingForm === 'file') {
      const centralMdPath = getCentralCommandFile(c.name);
      const centralMeta = await parseCommandMeta(centralMdPath);
      const centralSharedResources = mergeResourceRefs(
        centralMeta.resources,
        (await pathExists(path.join(centralRoot, c.name))) ? [c.name] : undefined,
      );
      destHash = await computeCommandHash({
        commandName: c.name,
        commandsDir: centralRoot,
        form: 'file',
        sharedResources: centralSharedResources,
      });
    }

    const contextId = await makeCommandContextId({
      target: c.adapter.id,
      scope: c.scope,
      projectRoot: c.scope === 'local' ? c.projectRoot : undefined,
      commandsDir: c.sourceCommandsDir,
      name: c.name,
    });
    const baselineHash = syncState.contexts[contextId]?.commands?.[c.name]?.hash;
    const status = classifySyncStatus({ destExists: existingForm !== null, srcHash, destHash, baselineHash });

    commandsWithStatus.push({
      ...c,
      status,
      isDuplicate,
      srcHash,
      destHash,
      form,
      sourceMeta: await computeItemStats(c.mdPath),
      centralMeta: existingForm !== null ? await computeItemStats(getCentralCommandFile(c.name)) : null,
    });
  }

  const destBaseDir = centralRoot;
  let finalCommands: CommandWithStatus[];

  const STATUS_LABELS: Record<CollectStatus, string> = {
    new: `${ANSI.green}new${ANSI.reset}`,
    same: `${ANSI.gray}same${ANSI.reset}`,
    replace: `${ANSI.yellow}replace${ANSI.reset}`,
    'dest-ahead': `${ANSI.red}central newer${ANSI.reset}`,
    conflict: `${ANSI.red}conflict${ANSI.reset}`,
  };

  const newCount = commandsWithStatus.filter((c) => c.status === 'new' && !c.isDuplicate).length;
  const replaceCount = commandsWithStatus.filter((c) => c.status === 'replace').length;
  const destAheadCount = commandsWithStatus.filter((c) => c.status === 'dest-ahead').length;
  const conflictCount = commandsWithStatus.filter((c) => c.status === 'conflict').length;
  const sameCount = commandsWithStatus.filter((c) => c.status === 'same').length;
  const dedupCount = commandsWithStatus.filter((c) => c.isDuplicate).length;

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
        `${ANSI.dim}  ↳ "central newer": the hub changed since last sync; collecting overwrites it. Use "ap commands sync" to push instead.${ANSI.reset}\n`,
      );
    }

    // Default: select safe pulls only ('new' + 'replace')
    const defaultSelected = commandsWithStatus
      .map((c, i) => (!c.isDuplicate && isAutoApplyStatus(c.status) ? String(i) : null))
      .filter((v): v is string => v !== null);

    const selectedKeys = await promptMultiSelect({
      message: `Confirm commands to collect (target: ${destBaseDir}):`,
      options: commandsWithStatus.map((c, i) => {
        const statusLabel = c.isDuplicate ? `${ANSI.dim}dup${ANSI.reset}` : STATUS_LABELS[c.status];
        let meta = '';
        if (c.sourceMeta) {
          if (c.status === 'same') {
            meta = ` ${formatSize(c.sourceMeta.sizeBytes)}`;
          } else if (c.centralMeta) {
            meta = ` ${formatSyncMetadataChange(c.sourceMeta, c.centralMeta)}`;
          } else {
            meta = ` ${formatSyncMetadata(c.sourceMeta)}`;
          }
        }
        return {
          label: `${formatCollectReviewLine(c.name, getColoredLabel(c.adapter), c.scope)} [${statusLabel}]${meta}`,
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
    finalCommands = selectedKeys.map((i) => commandsWithStatus[Number(i)]!);
  } else {
    const toCollect = commandsWithStatus.filter((c) => !c.isDuplicate && c.status !== 'same');
    process.stdout.write(`\nCollect ${toCollect.length} command(s) to ${destBaseDir}:\n`);
    for (const c of toCollect) {
      process.stdout.write(
        `  ${formatCollectReviewLine(c.name, getColoredLabel(c.adapter), c.scope)} [${STATUS_LABELS[c.status]}]\n`,
      );
    }
    const skipped = commandsWithStatus.length - toCollect.length;
    if (skipped > 0) {
      process.stdout.write(`  ${ANSI.dim}(${skipped} skipped: same or duplicates)${ANSI.reset}\n`);
    }
    finalCommands = toCollect;
  }

  const commandsToExecute = finalCommands;

  // Phase 4: 需确认（conflict / central-newer）解决策略
  if (!dryRun) await ensureCentralCommandStore();

  const registry = await loadRegistry();
  registry.commands ??= {};

  const conflicts = commandsToExecute.filter((c) => isGatedStatus(c.status));
  const resolutions = new Map<string, 'overwrite' | 'backup' | 'keep' | 'skip'>();

  for (const c of commandsToExecute) {
    if (!isGatedStatus(c.status)) {
      resolutions.set(c.name, 'overwrite');
    }
  }

  if (conflicts.length > 0 && interactive && !force) {
    process.stdout.write(
      `\n${ANSI.red}${conflicts.length} command(s) need review (conflict or central-newer).${ANSI.reset}\n`,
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

    if (batchAction === 'o') {
      conflicts.forEach((c) => resolutions.set(c.name, 'overwrite'));
    } else if (batchAction === 's') {
      conflicts.forEach((c) => resolutions.set(c.name, 'skip'));
    } else if (batchAction === 'b') {
      conflicts.forEach((c) => resolutions.set(c.name, 'backup'));
    } else if (batchAction === 'i') {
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
        const keyToAction: Record<string, 'overwrite' | 'backup' | 'keep' | 'skip'> = {
          o: 'overwrite',
          b: 'backup',
          k: 'keep',
          s: 'skip',
        };
        resolutions.set(c.name, keyToAction[action] ?? 'skip');
      }
    }
  } else if (force) {
    conflicts.forEach((c) => resolutions.set(c.name, 'overwrite'));
  } else if (conflicts.length > 0) {
    process.stderr.write(
      `${conflicts.length} command(s) need review (conflict or central-newer). Re-run with --force or in an interactive terminal.\n`,
    );
    return 1;
  }

  // Phase 5: 执行收集
  for (const cmd of commandsToExecute) {
    const { name, mdPath, resourceDirPath, destDir, destMdPath, adapter, scope, projectRoot, srcHash, form } = cmd;

    if (!(await pathExists(mdPath))) {
      process.stderr.write(`Missing source command: ${name}\n`);
      continue;
    }

    const contextId = await makeCommandContextId({
      target: adapter.id,
      scope,
      projectRoot: scope === 'local' ? projectRoot : undefined,
      commandsDir: cmd.sourceCommandsDir,
      name,
    });
    const context =
      syncState.contexts[contextId] ??
      ({} as { skills?: Record<string, unknown>; commands?: Record<string, { hash: string; syncedAt: string }> });
    syncState.contexts[contextId] = context;
    context.commands ??= {};

    const action = resolutions.get(name) ?? 'skip';

    if (action === 'skip') {
      process.stdout.write(`Skipped: ${name}\n`);
      continue;
    }

    let targetDest = destDir;
    let targetMd = destMdPath;
    let targetName = name;

    if (action === 'keep') {
      let counter = 1;
      while (await pathExists(targetMd)) {
        targetName = `${name}_new${counter}`;
        targetDest = form === 'directory' ? getCentralCommandDir(targetName) : centralRoot;
        targetMd = form === 'directory' ? path.join(targetDest, `${targetName}.md`) : getCentralCommandFile(targetName);
        counter++;
      }
      process.stdout.write(`Renaming incoming to ${targetName}\n`);
    }

    if (dryRun) {
      const actionLabel = action === 'keep' ? `keep-both as ${targetName}` : action;
      process.stdout.write(`[dry-run] ${actionLabel} ${name} -> ${targetDest}\n`);
      continue;
    }

    if (action === 'backup') {
      if (form === 'directory' && (await pathExists(targetDest))) {
        const backupDir = `${targetDest}.bak-${Date.now()}`;
        await ensureDir(path.dirname(backupDir));
        await copyDir(targetDest, backupDir, { ignoreNames: IGNORED_DIR_NAMES });
        await removeDirContents(targetDest, IGNORED_DIR_NAMES);
      } else if (form === 'file' && (await pathExists(targetMd))) {
        const backupPath = `${targetMd}.bak-${Date.now()}`;
        await fs.copyFile(targetMd, backupPath);
      }
    } else if (action === 'overwrite') {
      if (form === 'directory' && (await pathExists(targetDest))) {
        await removeDirContents(targetDest, IGNORED_DIR_NAMES);
      } else if (form === 'file' && (await pathExists(targetMd))) {
        await fs.rm(targetMd, { force: true });
      }
    }

    if (form === 'directory') {
      await collectToDirectory({
        mdFilePath: mdPath,
        resourceDirPath,
        destDir: targetDest,
        commandName: targetName,
      });
    } else {
      await collectToFile({
        mdFilePath: mdPath,
        destMdPath: targetMd,
      });
    }

    const now = new Date().toISOString();
    const existingRecord = registry.commands[targetName];
    removeGitSourceTracking({
      registry,
      kind: 'commands',
      name: targetName,
      source: existingRecord?.source,
    });
    registry.commands[targetName] = {
      name: targetName,
      form,
      addedAt: existingRecord?.addedAt ?? now,
      updatedAt: now,
      source: { type: 'collected', from: { target: adapter.id, scope, path: mdPath } },
    };
    context.commands[targetName] = { hash: srcHash, syncedAt: now };

    process.stdout.write(`Collected: ${targetName}\n`);
  }

  if (!dryRun) {
    await saveRegistry(registry);
    await saveSyncState(syncState);
  }

  return 0;
}
