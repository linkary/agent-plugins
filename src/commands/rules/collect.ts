/**
 * rules collect — 从目标工具收集全局规则到中心存储 (additive merge).
 *
 * Phased workflow (mirrors skills/collect.ts):
 *   Phase 1: Gather — read rules from all selected targets
 *   Phase 2: Status — diff each item against central store
 *   Phase 3: Preview + Select — aggregated summary, unified multi-select
 *   Phase 4: Write — merge selected items into central store
 */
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
import {
  readCentralGlobalRuleItems,
  writeCentralGlobalRuleItems,
  getCentralGlobalRulesPath,
} from '../../core/rule-store.js';
import { promptMultiSelect } from '../../util/prompt.js';
import { loadConfig } from '../../core/config.js';
import { resolveTargetContext } from '../../util/scope.js';
import { getRuleCapability } from '../../util/rule-transform.js';
import { planCollectedRuleFiles, writeCollectedRuleFiles, promptRuleAlternative, type RuleFileCollection } from './file-operations.js';
import { readManagedRuleItems } from './local-store.js';
import type { ParsedFlags } from '../../util/options.js';
import type { CliRunContext } from '../../runner/cli.js';

type CollectStatus = 'new' | 'identical' | 'duplicate';

type RuleWithStatus = RuleItem & {
  source: string;
  status: CollectStatus;
};

export async function cmdRulesCollect(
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

  const adapters = filterRuleAdapters(getAdapters());
  const selected = await selectTargetAdapters({
    adapters,
    flags,
    interactive,
    mode: 'multi',
    promptMessage: 'Select collect target(s):',
    selectFocusedOnEmpty: true,
  });

  if (selected.length === 0) return 0;

  // ── Phase 1: Gather all items from all targets ────────────────────────
  const centralItems = await readCentralGlobalRuleItems();
  const centralSet = new Set(centralItems.map((i) => i.content));
  const seenContents = new Set<string>();

  const allItems: RuleWithStatus[] = [];
  const config = await loadConfig();
  let failed = 0;
  let filesCollected = 0;
  const fileCollections: RuleFileCollection[] = [];
  const visited = new Set<string>();

  for (const adapter of selected) {
    const { scope, projectRoot, homeDir } = await resolveTargetContext({ scopeFlag, cwdFlag, defaultScope: !scopeFlag && isQoderFamily(adapter.id) ? 'local' : config.targets[adapter.id]?.defaultScope, currentCwd: ctx.cwd });
    const capability = getRuleCapability(adapter.id);
    if (capability.kind !== 'prompt' || (isQoderFamily(adapter.id) && scope === 'global')) {
      process.stderr.write(`Unsupported rules collect for ${adapter.label} (${scope}). ${promptRuleAlternative(adapter.id)}\n`);
      failed++;
      continue;
    }
    const rulesDir = adapter.resolveRulesDir({ scope, projectRoot, homeDir });
    const destinationId = scope === 'local' || rulesDir ? `${scope}:${rulesDir}` : `${scope}:${adapter.id}`;
    if (visited.has(destinationId)) continue;
    visited.add(destinationId);
    if (scope === 'local' && !rulesDir) {
      process.stderr.write(`Unsupported local rules destination for ${adapter.label}. ${promptRuleAlternative(adapter.id)}\n`);
      failed++;
      continue;
    }
    fileCollections.push(await planCollectedRuleFiles({ adapter, rulesDir, names: positionals, dryRun, force, interactive }));
    if (positionals.length > 0 && !positionals.some((name) => name === '_global' || name === '_global.md' || name === '_global.json' || name === 'agent-plugins-global')) continue;
    let targetItems: RuleItem[];
    if (scope === 'local') targetItems = await readManagedRuleItems(rulesDir, adapter.id);
    else {
      const store = getGlobalRulesStore(adapter.id, homeDir);
      if (!store) { process.stderr.write(`Unsupported global text rules for ${adapter.label}. ${promptRuleAlternative(adapter.id)}\n`); failed++; continue; }
      targetItems = await store.readItems();
    }
    if (targetItems.length === 0) {
      process.stderr.write(`${ANSI.dim}${getColoredLabel(adapter)}: (empty)${ANSI.reset}\n`);
      continue;
    }

    // ── Phase 2: Determine status for each item ───────────────────────
    for (const item of targetItems) {
      const isDuplicate = seenContents.has(item.content);
      seenContents.add(item.content);

      let status: CollectStatus;
      if (isDuplicate) {
        status = 'duplicate';
      } else if (centralSet.has(item.content)) {
        status = 'identical';
      } else {
        status = 'new';
      }

      allItems.push({ ...item, source: getColoredLabel(adapter), status });
    }
  }

  const fileResult = await writeCollectedRuleFiles(fileCollections);
  if (fileResult.failed) failed++;
  filesCollected += fileResult.count;

  if (allItems.length === 0) {
    if (filesCollected === 0) process.stderr.write(`${ANSI.dim}No rules found from selected targets.${ANSI.reset}\n`);
    return failed > 0 || (positionals.length > 0 && filesCollected === 0) ? 1 : 0;
  }

  // ── Phase 3: Preview + Select ─────────────────────────────────────────
  const newCount = allItems.filter((i) => i.status === 'new').length;
  const identicalCount = allItems.filter((i) => i.status === 'identical').length;
  const dupCount = allItems.filter((i) => i.status === 'duplicate').length;

  if (newCount === 0 && !interactive) {
    process.stderr.write(
      `${ANSI.dim}No new rules to collect. Central has ${centralItems.length} items.${ANSI.reset}\n`,
    );
    return failed > 0 ? 1 : 0;
  }

  const STATUS_LABELS: Record<CollectStatus, string> = {
    new: `${ANSI.green}new${ANSI.reset}`,
    identical: `${ANSI.gray}identical${ANSI.reset}`,
    duplicate: `${ANSI.dim}dup${ANSI.reset}`,
  };

  let selectedItems: RuleWithStatus[];

  if (interactive && !force) {
    // Preview line (on stderr to avoid Ink re-display)
    process.stderr.write(
      `Preview: ${ANSI.green}${newCount} new${ANSI.reset}, ${ANSI.gray}${identicalCount} identical${ANSI.reset}` +
        (dupCount > 0 ? `, ${ANSI.dim}${dupCount} duplicates${ANSI.reset}` : '') +
        '\n',
    );

    // Default: only 'new' items pre-selected
    const defaultSelected = allItems
      .map((item, i) => (item.status === 'new' ? String(i) : null))
      .filter((v): v is string => v !== null);

    const centralStorePath = getCentralGlobalRulesPath();
    const chosen = await promptMultiSelect({
      message: `Select rules to collect (${centralStorePath}):`,
      options: allItems.map((item, i) => ({
        label: `[${shortHash(item.hash)}] ${displayItem(item)} (${item.source}) [${STATUS_LABELS[item.status]}]`,
        value: String(i),
      })),
      defaultSelected,
      sortDefaultSelectedToTop: true,
      searchable: allItems.length > 10,
    });

    if (chosen.length === 0) {
      process.stdout.write('Cancelled.\n');
      return failed > 0 ? 1 : 0;
    }

    const chosenSet = new Set(chosen);
    selectedItems = allItems.filter((_, i) => chosenSet.has(String(i)));
  } else {
    // Non-interactive or --force: collect only 'new' items
    selectedItems = allItems.filter((item) => item.status === 'new');
  }

  if (selectedItems.length === 0) {
    process.stderr.write(
      `${ANSI.dim}No new rules to collect. Central has ${centralItems.length} items.${ANSI.reset}\n`,
    );
    return failed > 0 ? 1 : 0;
  }

  // ── Phase 4: Write ────────────────────────────────────────────────────
  if (dryRun) {
    process.stdout.write(
      `${ANSI.dim}[dry-run]${ANSI.reset} Would collect ${selectedItems.length} new rules (total ${centralItems.length + selectedItems.length})\n`,
    );
    return failed > 0 ? 1 : 0;
  }

  const merged = mergeItems(centralItems, selectedItems);
  await writeCentralGlobalRuleItems(merged);
  process.stdout.write(
    `${ANSI.green}Collected${ANSI.reset} +${selectedItems.length} new rules (total ${merged.length})\n`,
  );
  return failed > 0 ? 1 : 0;
}
