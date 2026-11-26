/**
 * rules sync — 将中心全局规则同步到目标工具 (additive).
 *
 * item 级管理: 读取中心规则 → 与目标已有 items 做 diff →
 * 用户选择要添加的 items → 合并写入目标.
 *
 * sync 只增不减 — 目标中已有但中心没有的 items 会保留.
 */
import path from 'node:path';
import { filterRuleAdapters, getAdapters, getColoredLabel, isQoderFamily } from '../../targets/adapters.js';
import { selectTargetAdapters } from '../../targets/select-targets.js';
import { ANSI } from '../../util/ansi.js';
import {
  getGlobalRulesStore,
  diffItems,
  mergeItems,
  shortHash,
  displayItem,
  type RuleItem,
} from '../../util/global-rules-store.js';
import { readCentralGlobalRuleItems } from '../../core/rule-store.js';
import { loadConfig } from '../../core/config.js';
import { resolveTargetContext } from '../../util/scope.js';
import { getRuleCapability } from '../../util/rule-transform.js';
import { centralRuleFiles, promptRuleAlternative, syncRuleFiles } from './file-operations.js';
import { managedRuleFile, readManagedRuleItems, writeManagedRuleItems } from './local-store.js';
import { promptMultiSelect } from '../../util/prompt.js';
import type { ParsedFlags } from '../../util/options.js';
import type { CliRunContext } from '../../runner/cli.js';

type SyncStatus = 'new' | 'identical' | 'preserved';
const STATUS_LABELS: Record<SyncStatus, string> = {
  new: `${ANSI.green}new${ANSI.reset}`,
  identical: `${ANSI.dim}identical${ANSI.reset}`,
  preserved: `${ANSI.dim}preserved${ANSI.reset}`,
};

function buildSyncPreview(centralItems: RuleItem[], targetItems: RuleItem[]) {
  const { onlyInA: toAdd, common: alreadyIn } = diffItems(centralItems, targetItems);
  const onlyInTarget = diffItems(targetItems, centralItems).onlyInA;

  const allItems: Array<RuleItem & { status: SyncStatus }> = [
    ...toAdd.map((item) => ({ ...item, status: 'new' as const })),
    ...alreadyIn.map((item) => ({ ...item, status: 'identical' as const })),
    ...onlyInTarget.map((item) => ({ ...item, status: 'preserved' as const })),
  ];

  return { toAdd, alreadyIn, onlyInTarget, allItems };
}

async function selectItemsToAdd(params: {
  adapterLabel: string;
  interactive: boolean;
  force: boolean;
  allItems: Array<RuleItem & { status: SyncStatus }>;
  toAdd: RuleItem[];
}): Promise<RuleItem[] | null> {
  const { adapterLabel, interactive, force, allItems, toAdd } = params;
  if (!interactive || force) return toAdd;

  const defaultSelected = allItems
    .map((item, i) => (item.status === 'new' ? String(i) : null))
    .filter((v): v is string => v !== null);

  const chosen = await promptMultiSelect({
    message: `Confirm rules to sync to ${adapterLabel}:`,
    options: allItems.map((item, i) => ({
      label: `[${shortHash(item.hash)}] ${displayItem(item)} [${STATUS_LABELS[item.status]}]`,
      value: String(i),
    })),
    defaultSelected,
    sortDefaultSelectedToTop: true,
    searchable: allItems.length > 10,
  });

  if (chosen.length === 0) return null;

  const chosenIndices = new Set(chosen.map(Number));
  return allItems.filter((item, i) => chosenIndices.has(i) && item.status === 'new');
}

export async function cmdRulesSync(
  positionals: string[],
  flags: ParsedFlags,
  ctx: CliRunContext,
): Promise<number> {
  if (flags.scope !== undefined && flags.scope !== 'local' && flags.scope !== 'global') {
    process.stderr.write('Invalid rules scope. Use --scope local or --scope global.\n');
    return 1;
  }
  const dryRun = !!flags['dry-run'];
  const force = !!flags.force || !!flags.overwrite;
  const interactive = process.stdin.isTTY ?? false;
  const scopeFlag = typeof flags.scope === 'string' ? flags.scope : undefined;
  const cwdFlag = typeof flags.cwd === 'string' ? flags.cwd : undefined;

  const allCentralItems = await readCentralGlobalRuleItems();
  const centralItems = positionals.length === 0 || positionals.some((name) => name === '_global' || name === '_global.md' || name === '_global.json' || name === 'agent-plugins-global') ? allCentralItems : [];
  const files = await centralRuleFiles();
  if (centralItems.length === 0 && files.length === 0) {
    process.stderr.write(
      `${ANSI.red}No central global rules found.${ANSI.reset}\n` +
        `Run ${ANSI.bold}ap rules collect${ANSI.reset} first to collect rules from a target.\n`,
    );
    return 1;
  }

  process.stdout.write(`\n${ANSI.bold}Central global rules: ${centralItems.length} items${ANSI.reset}\n\n`);

  const adapters = filterRuleAdapters(getAdapters());
  const selected = await selectTargetAdapters({
    adapters,
    flags,
    interactive,
    mode: 'multi',
    promptMessage: 'Select sync target(s):',
  });
  const config = await loadConfig();

  let synced = 0;
  let skipped = 0;
  let failed = 0;
  const visited = new Set<string>();

  for (const adapter of selected) {
    const targetConfig = config.targets[adapter.id];
    const defaultScope = scopeFlag ? targetConfig?.defaultScope : isQoderFamily(adapter.id) ? 'local' : targetConfig?.defaultScope;
    const { scope, projectRoot, homeDir } = await resolveTargetContext({
      scopeFlag,
      cwdFlag,
      defaultScope,
      currentCwd: ctx.cwd,
    });
    const capability = getRuleCapability(adapter.id);
    if (capability.kind !== 'prompt' || (isQoderFamily(adapter.id) && scope === 'global')) {
      process.stderr.write(`Unsupported rules sync for ${adapter.label} (${scope}). ${promptRuleAlternative(adapter.id)}\n`);
      failed++;
      continue;
    }
    const rulesDir = adapter.resolveRulesDir({ scope, projectRoot, homeDir });
    const destinationId = scope === 'local' || rulesDir ? `${scope}:${rulesDir}` : `${scope}:${adapter.id}`;
    if (visited.has(destinationId)) { skipped++; continue; }
    visited.add(destinationId);
    if (scope === 'local' && !rulesDir) {
      process.stderr.write(`Unsupported local rules destination for ${adapter.label}. ${promptRuleAlternative(adapter.id)}\n`);
      failed++;
      continue;
    }
    const targetLocalItems = scope === 'local' && centralItems.length > 0 ? await readManagedRuleItems(rulesDir, adapter.id) : [];
    const fileResult = await syncRuleFiles({ adapter, rulesDir, names: positionals, dryRun, force, interactive, includeRules: targetConfig?.includeRules, reservedManaged: scope === 'local' && centralItems.length > 0 });
    synced += fileResult.count;
    if (fileResult.failed) failed++;
    if (centralItems.length === 0) {
      if (fileResult.count === 0) { process.stderr.write(`No matching modular rules for ${adapter.label} (${scope}). ${promptRuleAlternative(adapter.id)}\n`); failed++; }
      continue;
    }

    if (scope === 'local') {
      const targetPath = path.join(rulesDir, managedRuleFile(adapter.id));
      const targetItems = targetLocalItems;
      const { toAdd, alreadyIn, onlyInTarget, allItems } = buildSyncPreview(centralItems, targetItems);

      process.stdout.write(`\n${getColoredLabel(adapter)} (${targetPath}):\n`);

      if (toAdd.length === 0) {
        process.stdout.write(`  ${ANSI.dim}Already in sync (${alreadyIn.length} items)${ANSI.reset}\n`);
        skipped++;
        continue;
      }

      process.stdout.write(
        `  Preview: ${ANSI.green}${toAdd.length} new${ANSI.reset}, ` +
          `${ANSI.dim}${alreadyIn.length} identical${ANSI.reset}` +
          (onlyInTarget.length > 0 ? `, ${ANSI.dim}${onlyInTarget.length} preserved${ANSI.reset}` : '') +
          '\n',
      );

      const selectedToAdd = await selectItemsToAdd({
        adapterLabel: getColoredLabel(adapter),
        interactive,
        force,
        allItems,
        toAdd,
      });
      if (selectedToAdd === null) {
        process.stdout.write(`  ${ANSI.dim}Skipped (nothing selected)${ANSI.reset}\n`);
        skipped++;
        continue;
      }
      if (selectedToAdd.length === 0) {
        process.stdout.write(`  ${ANSI.dim}No new rules selected${ANSI.reset}\n`);
        skipped++;
        continue;
      }

      if (dryRun) {
        process.stdout.write(`  ${ANSI.dim}[dry-run]${ANSI.reset} Would add ${selectedToAdd.length} rules\n`);
        synced++;
        continue;
      }

      const merged = mergeItems(targetItems, selectedToAdd);
      await writeManagedRuleItems(rulesDir, merged, adapter.id);
      process.stdout.write(
        `  ${ANSI.green}Synced${ANSI.reset} +${selectedToAdd.length} rules (target now ${merged.length} items)\n`,
      );
      synced++;
      continue;
    }

    const store = getGlobalRulesStore(adapter.id, homeDir);
    if (!store) {
      process.stderr.write(`${ANSI.dim}Skipped ${getColoredLabel(adapter)}: no global rules store${ANSI.reset}\n`);
      failed++;
      continue;
    }

    const targetItems = await store.readItems();
    const { toAdd, alreadyIn, onlyInTarget, allItems } = buildSyncPreview(centralItems, targetItems);

    process.stdout.write(`\n${getColoredLabel(adapter)} (${store.sourceLabel}):\n`);

    if (toAdd.length === 0) {
      process.stdout.write(`  ${ANSI.dim}Already in sync (${alreadyIn.length} items)${ANSI.reset}\n`);
      skipped++;
      continue;
    }

    // 统计摘要
    process.stdout.write(
      `  Preview: ${ANSI.green}${toAdd.length} new${ANSI.reset}, ` +
        `${ANSI.dim}${alreadyIn.length} identical${ANSI.reset}` +
        (onlyInTarget.length > 0 ? `, ${ANSI.dim}${onlyInTarget.length} preserved${ANSI.reset}` : '') +
        '\n',
    );

    const selectedToAdd = await selectItemsToAdd({
      adapterLabel: getColoredLabel(adapter),
      interactive,
      force,
      allItems,
      toAdd,
    });
    if (selectedToAdd === null) {
      process.stdout.write(`  ${ANSI.dim}Skipped (nothing selected)${ANSI.reset}\n`);
      skipped++;
      continue;
    }
    if (selectedToAdd.length === 0) {
      process.stdout.write(`  ${ANSI.dim}No new rules selected${ANSI.reset}\n`);
      skipped++;
      continue;
    }

    if (dryRun) {
      process.stdout.write(`  ${ANSI.dim}[dry-run]${ANSI.reset} Would add ${selectedToAdd.length} rules\n`);
      synced++;
      continue;
    }

    const merged = mergeItems(targetItems, selectedToAdd);
    await store.writeItems(merged);
    process.stdout.write(`  ${ANSI.green}Synced${ANSI.reset} +${selectedToAdd.length} rules (target now ${merged.length} items)\n`);
    synced++;
  }

  process.stdout.write(
    `\n${ANSI.dim}Summary:${ANSI.reset} ${synced} synced${skipped > 0 ? `, ${skipped} skipped` : ''}${failed > 0 ? `, ${failed} unsupported/conflicted` : ''}\n`,
  );
  return failed > 0 || selected.length === 0 ? 1 : 0;
}
