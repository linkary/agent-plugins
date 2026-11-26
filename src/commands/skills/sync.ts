import type { ParsedFlags } from '../../util/options.js';
import type { CliRunContext } from '../../runner/cli.js';
import path from 'node:path';
import { listCentralSkills, getCentralSkillPath } from '../../core/skill-store.js';
import { ANSI } from '../../util/ansi.js';
import { ensureDir, pathExists, removeDir } from '../../util/fs-utils.js';
import { computeDirHash } from '../../util/hash-dir.js';
import { promptMultiSelect } from '../../util/prompt.js';
import { createConflictResolver } from '../../util/sync-conflict.js';
import { classifySyncStatus, isGatedStatus, type SyncStatus } from '../../util/sync-status.js';
import { getAdapters, getColoredLabel, type Scope, type TargetAdapter } from '../../targets/adapters.js';
import { selectTargetAdapters } from '../../targets/select-targets.js';
import { getCentralSkillsDir } from '../../util/apg-paths.js';
import { loadSyncState, makeBoundContextId, saveSyncState } from '../../core/sync-state.js';
import { resolvePathIdentity } from '../../util/path-identity.js';
import { assertSafeSkillDestination, assertSafeSkillReplacement, assertSafeSkillReplacementBatch } from '../../util/skill-transfer.js';
import { resolveSkillLocationSelection, resolveSkillSurface, resolveSkillTargetLocations } from './path-utils.js';
import { loadConfig } from '../../core/config.js';
import { copyDir } from '../../util/copy-dir.js';
import { computeItemStats } from '../../util/item-utils.js';
import { formatTargetReviewLine, formatTargetScopeLabel } from '../../util/review-display.js';
import { fsRenameOrCopy, timestampId } from '../../util/sync-utils.js';
import {
  countByStatus,
  formatCountSummary,
  formatSyncPromptOption,
  formatScopeTitle,
  formatStatusLabel,
  groupEntriesByName,
  type StatusStyle,
} from '../../util/sync-preview.js';

type SyncEntry = {
  name: string;
  srcDir: string;
  destDir: string;
  adapter: TargetAdapter;
  scope: Scope;
  projectRoot: string;
  bindingIds: string[];
};

type EntryStatus = SyncStatus;
const ENTRY_STATUS_ORDER = ['new', 'replace', 'dest-ahead', 'conflict', 'same'] as const;
const ENTRY_STATUS_STYLES: StatusStyle<EntryStatus> = {
  new: { color: 'green' },
  replace: { color: 'yellow' },
  'dest-ahead': { color: 'red', label: 'target newer' },
  conflict: { color: 'red' },
  same: { color: 'dim' },
};

export async function cmdSkillsSync(_positionals: string[], _flags: ParsedFlags, _ctx: CliRunContext) {
  const positionals = _positionals;
  const flags = _flags;
  const ctx = _ctx;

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
    promptMessage: 'Select sync target(s):',
  });
  if (selectedAdapters.length === 0) return 1;

  const config = await loadConfig();
  let targetLocations: Awaited<ReturnType<typeof resolveSkillTargetLocations>>;
  try {
    targetLocations = await resolveSkillTargetLocations({
      adapters: selectedAdapters, config, scopeFlag, cwdFlag, currentCwd: ctx.cwd,
      surface, selection, operation: 'sync',
    });
  } catch (error) {
    process.stderr.write((error as Error).message + '\n');
    return 1;
  }
  const syncState = await loadSyncState();
  const protectedSkillsRoots = [getCentralSkillsDir(), ...targetLocations.flatMap((location) => location.roots)];

  const availableSkills = await listCentralSkills();
  if (availableSkills.length === 0) {
    process.stdout.write('(no skills to sync)\n');
    return 0;
  }

  // Phase 1: Gather all sync entries (skill + target combinations)
  const allEntries: SyncEntry[] = [];
  const destinations = new Map<string, SyncEntry>();
  for (const { adapter, scope, projectRoot, roots } of targetLocations) {
    const targetConfig = config.targets[adapter.id];
    const destSkillsDir = roots[0]!;

    // Determine which skills to sync for this target
    const defaultSkills =
      targetConfig?.include && !targetConfig.include.includes('*')
        ? targetConfig.include.filter((s) => availableSkills.includes(s))
        : availableSkills;

    for (const name of defaultSkills) {
      // Skip hidden skills (starting with .) unless explicitly specified
      if (name.startsWith('.') && !positionals.includes(name)) continue;
      // Filter by positionals if provided
      if (positionals.length > 0 && !positionals.includes(name)) continue;

      const destDir = path.join(destSkillsDir, name);
      const srcDir = getCentralSkillPath(name);
      try {
        await assertSafeSkillDestination(destDir, protectedSkillsRoots);
      } catch (error) {
        process.stderr.write((error as Error).message + '\n');
        return 1;
      }
      const identity = await resolvePathIdentity(destDir);
      const contextId = await makeBoundContextId({ target: adapter.id, scope, projectRoot: scope === 'local' ? projectRoot : undefined, destination: identity });
      const existing = destinations.get(identity);
      if (existing) {
        if (existing.name !== name || existing.srcDir !== srcDir) {
          process.stderr.write(`Cannot sync different skills "${existing.name}" and "${name}" to the same physical destination: ${identity}. Use separate package destinations; --force cannot resolve this collision.\n`);
          return 1;
        }
        if (!existing.bindingIds.includes(contextId)) existing.bindingIds.push(contextId);
        continue;
      }
      const entry: SyncEntry = {
        name,
        srcDir,
        // Update the shared package itself rather than replacing just one link.
        destDir: identity,
        adapter: adapter,
        scope,
        projectRoot,
        bindingIds: [contextId],
      };
      destinations.set(identity, entry);
      allEntries.push(entry);
    }
  }

  if (allEntries.length === 0) {
    process.stdout.write('No skills available to sync.\n');
    return 0;
  }
  const scopeTitle = formatScopeTitle(allEntries.map((entry) => entry.scope));

  // Phase 2: Check overwrite status and show multi-select preview
  type EntryWithStatus = SyncEntry & {
    status: EntryStatus;
    sourceMeta?: Awaited<ReturnType<typeof computeItemStats>>;
    targetMeta?: Awaited<ReturnType<typeof computeItemStats>>;
  };
  const sourceStatsCache = new Map<string, Promise<Awaited<ReturnType<typeof computeItemStats>>>>();
  const getSourceMeta = (srcDir: string) => {
    let cached = sourceStatsCache.get(srcDir);
    if (!cached) {
      cached = computeItemStats(srcDir, { ignoreNames: ['.git'] });
      sourceStatsCache.set(srcDir, cached);
    }
    return cached;
  };
  const entriesWithStatus: EntryWithStatus[] = await Promise.all(
    allEntries.map(async (s) => {
      const destExists = await pathExists(s.destDir);
      if (!destExists) {
        return {
          ...s,
          status: 'new' as const,
          sourceMeta: await getSourceMeta(s.srcDir),
        };
      }
      const [srcHash, destHash] = await Promise.all([
        computeDirHash(s.srcDir, { ignoreNames: ['.git'] }),
        computeDirHash(s.destDir, { ignoreNames: ['.git'] }),
      ]);
      if (destHash === srcHash) return { ...s, status: 'same' as const };

      const lastSync = s.bindingIds.map((id) => syncState.contexts[id]?.skills?.[s.name]).find(Boolean);
      const status = classifySyncStatus({ destExists: true, srcHash, destHash, baselineHash: lastSync?.hash });

      const [sourceMeta, targetMeta] = await Promise.all([
        getSourceMeta(s.srcDir),
        computeItemStats(s.destDir, { ignoreNames: ['.git'] }),
      ]);
      return { ...s, status, sourceMeta, targetMeta };
    }),
  );

  const srcBaseDir = getCentralSkillsDir();
  let finalEntries: EntryWithStatus[];

  if (positionals.length > 0) {
    finalEntries = entriesWithStatus;
  } else if (interactive && !force) {
    const previewCounts = countByStatus(entriesWithStatus, ENTRY_STATUS_ORDER);
    process.stdout.write(`\nPreview: ${formatCountSummary(previewCounts, ENTRY_STATUS_ORDER, ENTRY_STATUS_STYLES)}\n`);
    if (entriesWithStatus.some((e) => e.status === 'dest-ahead')) {
      process.stdout.write(
        `${ANSI.dim}  ↳ "target newer": the target changed since last sync; syncing overwrites it. Use "ap skills collect" to pull those edits instead.${ANSI.reset}\n`,
      );
    }

    const grouped = groupEntriesByName(entriesWithStatus);
    const groupedItems = Array.from(grouped.entries()).sort(([a], [b]) => a.localeCompare(b));
    const selectedNames = await promptMultiSelect({
      message: `Confirm skills to sync (${scopeTitle}, source: ${srcBaseDir}):`,
      options: groupedItems.map(([name, entries]) => {
        const promptOption = formatSyncPromptOption({
          name,
          entries: entries.map((entry) => ({
            targetLabel: formatTargetScopeLabel(getColoredLabel(entry.adapter), entry.scope),
            status: entry.status,
            sourceMeta: entry.sourceMeta,
            targetMeta: entry.targetMeta,
          })),
          orderedStatuses: ENTRY_STATUS_ORDER,
          styles: ENTRY_STATUS_STYLES,
          unchangedStatus: 'same',
        });
        return {
          label: promptOption.label,
          detailLines: promptOption.detailLines,
          value: name,
        };
      }),
      defaultSelected: groupedItems
        .filter(([, entries]) => entries.some((e) => e.status === 'replace'))
        .map(([name]) => name),
      sortDefaultSelectedToTop: true,
      searchable: true,
    });

    if (selectedNames.length === 0) {
      process.stdout.write('Cancelled.\n');
      return 0;
    }
    const selectedNameSet = new Set(selectedNames);
    finalEntries = entriesWithStatus.filter((entry) => selectedNameSet.has(entry.name));
  } else {
    // Non-interactive: show preview
    process.stdout.write(`\nSync ${entriesWithStatus.length} skill(s) from ${srcBaseDir} (${scopeTitle}):\n`);
    for (const s of entriesWithStatus) {
      const status = formatStatusLabel(s.status, ENTRY_STATUS_STYLES);
      process.stdout.write(`  ${formatTargetReviewLine(s.name, getColoredLabel(s.adapter), s.scope)} [${status}]\n`);
    }
    finalEntries = entriesWithStatus;
  }

  const entriesToExecute = finalEntries;
  try {
    await assertSafeSkillReplacementBatch(
      entriesToExecute.filter((entry) => entry.status !== 'same').map((entry) => ({ sourcePath: entry.srcDir, destinationPath: entry.destDir })),
      protectedSkillsRoots,
      availableSkills.map(getCentralSkillPath),
    );
  } catch (error) {
    process.stderr.write((error as Error).message + '\n');
    return 1;
  }

  // Phase 4: Execute sync
  const conflictResolver = createConflictResolver({
    interactive,
    force,
    conflictCount: entriesToExecute.filter((e) => isGatedStatus(e.status)).length,
  });

  // Ensure all destination directories exist
  const destDirs = new Set(entriesToExecute.map((e) => path.dirname(e.destDir)));
  if (!dryRun) {
    for (const dir of destDirs) {
      await ensureDir(dir);
    }
  }

  for (const entry of entriesToExecute) {
    const { name, srcDir, destDir, adapter, scope, projectRoot } = entry;

    if (!(await pathExists(srcDir))) {
      process.stderr.write(`Missing central skill: ${name}\n`);
      continue;
    }

    const contexts = entry.bindingIds.map((id) => {
      const context = syncState.contexts[id] ?? { skills: {} };
      context.skills ??= {};
      syncState.contexts[id] = context;
      return context;
    });
    const recordSync = (hash: string, unchanged = false) => {
      const now = new Date().toISOString();
      for (const boundContext of contexts) boundContext.skills[name] = {
        hash,
        syncedAt: unchanged ? boundContext.skills[name]?.syncedAt ?? now : now,
      };
    };

    const srcHash = await computeDirHash(srcDir, { ignoreNames: ['.git'] });
    const destExists = await pathExists(destDir);

    if (!destExists) {
      if (dryRun) {
        process.stdout.write(`[dry-run] copy ${name} -> ${destDir}\n`);
        continue;
      }
      await assertSafeSkillReplacement(srcDir, destDir, protectedSkillsRoots);
      await copyDir(srcDir, destDir, { ignoreNames: ['.git'] });
      recordSync(srcHash);
      process.stdout.write(`Synced: ${name} -> ${getColoredLabel(adapter)}\n`);
      continue;
    }

    const destHash = await computeDirHash(destDir, { ignoreNames: ['.git'] });
    if (destHash === srcHash) {
      recordSync(srcHash, true);
      process.stdout.write(`Up-to-date: ${name} (${getColoredLabel(adapter)})\n`);
      continue;
    }

    const last = contexts.map((item) => item.skills[name]).find(Boolean);
    const action = await conflictResolver.resolve(name, adapter, last?.hash, destHash);
    if (action === 'quit') return 1;

    if (action === 'skip') {
      process.stdout.write(`Skipped: ${name}\n`);
      continue;
    }

    if (dryRun) {
      process.stdout.write(`[dry-run] ${action} ${name} -> ${destDir}\n`);
      continue;
    }

    await assertSafeSkillReplacement(srcDir, destDir, protectedSkillsRoots);
    if (action === 'backup') {
      const backupDir = path.join(path.dirname(destDir), `${name}.bak-${timestampId()}`);
      await fsRenameOrCopy(destDir, backupDir);
    } else {
      await removeDir(destDir);
    }

    await copyDir(srcDir, destDir, { ignoreNames: ['.git'] });
    recordSync(srcHash);
    process.stdout.write(`Synced: ${name} -> ${getColoredLabel(adapter)}\n`);
  }

  if (!dryRun) await saveSyncState(syncState);

  return 0;
}
