/**
 * rules rm — item 级规则移除.
 *
 * rm 是唯一能删除规则的操作 (collect/sync 只增不减).
 *
 * 路由:
 *   1. 无参数 + TTY → 交互式选择 (中心或目标)
 *   2. 参数是 repo URL → 按 repo 移除文件 (不变)
 *   3. --target → 从目标的全局规则中移除匹配 items
 *   4. 参数匹配中心规则文件 → 删除文件 (不变)
 *   5. 参数匹配中心 _global.json items → 移除 items
 */
import path from 'node:path';
import { loadRegistry, saveRegistry, normalizeRepoUrl, removeRuleFromRepo } from '../../core/registry.js';
import { listCentralRules, getCentralRulePath, readCentralGlobalRuleItems, writeCentralGlobalRuleItems } from '../../core/rule-store.js';
import { getCentralRulesDir } from '../../util/apg-paths.js';
import { pathExists } from '../../util/fs-utils.js';
import {
  filterRuleAdapters,
  getAdapters,
  getColoredLabel,
  isQoderFamily,
  resolveAdapter,
} from '../../targets/adapters.js';
import { resolveTargetContext } from '../../util/scope.js';
import { promptMultiSelect, promptReviewConfirm } from '../../util/prompt.js';
import { isGitHubShorthand, isProbablyGitUrl } from '../../util/git-utils.js';
import { ANSI } from '../../util/ansi.js';
import { selectTargetAdapters } from '../../targets/select-targets.js';
import { resolveCandidateAdapters } from '../../targets/installed-targets.js';
import { InvalidRulePathError, normalizeRulePath, removeFileAndEmptyParents, scanRuleFileEntries } from '../../util/rule-utils.js';
import {
  getGlobalRulesStore,
  shortHash,
  displayItem,
  type RuleItem,
} from '../../util/global-rules-store.js';
import { loadConfig } from '../../core/config.js';
import type { ParsedFlags } from '../../util/options.js';
import type { CliRunContext } from '../../runner/cli.js';
import { formatTargetReviewLine, formatTargetSummaryLines } from '../../util/review-display.js';
import { getRuleCapability } from '../../util/rule-transform.js';
import { promptRuleAlternative } from './file-operations.js';
import { removeManagedRuleState } from './local-store.js';

const CENTRAL_VALUE = '__central__';

// ---------------------------------------------------------------------------
// Item 匹配: 精确内容 / hash 前缀 / 首行子串
// ---------------------------------------------------------------------------

function matchesItem(arg: string, item: RuleItem): boolean {
  if (item.content === arg) return true;
  const sh = shortHash(item.hash);
  if (arg === sh || item.hash === arg) return true;
  const hex = item.hash.indexOf(':') >= 0 ? item.hash.slice(item.hash.indexOf(':') + 1) : item.hash;
  if (arg.length >= 4 && hex.startsWith(arg)) return true;
  // 首行子串匹配 (方便匹配多行 rule)
  const firstLine = item.content.split('\n')[0] ?? '';
  return firstLine.includes(arg);
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

export async function cmdRulesRemove(positionals: string[], flags: ParsedFlags, ctx: CliRunContext) {
  if (flags.scope !== undefined && flags.scope !== 'local' && flags.scope !== 'global') {
    process.stderr.write('Invalid rules scope. Use --scope local or --scope global.\n');
    return 1;
  }
  const args = positionals;
  const dryRun = flags['dry-run'] === true;
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);

  if (args.length === 0 && !flags.target && interactive) {
    return await interactiveRemove(flags, ctx, dryRun);
  }
  if (args.length === 0 && flags.target && interactive) {
    return await interactiveRemoveFromTarget(flags, ctx, dryRun);
  }
  if (args.length === 0) {
    process.stderr.write('Usage: ap rules rm <rule|hash|repo>...\n');
    return 1;
  }

  const targetRaw = flags.target;
  const targetFlag =
    typeof targetRaw === 'string' ? targetRaw : Array.isArray(targetRaw) ? targetRaw[0] : undefined;
  if (Array.isArray(targetRaw) && targetRaw.length > 1) {
    process.stderr.write('rm only supports a single --target. Use separate commands for multiple targets.\n');
    return 1;
  }

  // repo URL → 文件级移除 (不变)
  const firstArg = args[0]!;
  const isRepo = isGitHubShorthand(firstArg) || isProbablyGitUrl(firstArg);
  if (isRepo && !targetFlag) {
    const registry = await loadRegistry();
    registry.rules ??= {};
    registry.ruleRepos ??= {};
    return await removeByRepo(firstArg, registry, dryRun, interactive);
  }

  // --target → 从目标全局规则中移除 items
  if (targetFlag) {
    return await removeFromTarget(args, targetFlag, flags, ctx, dryRun);
  }

  // 无 target: 先尝试文件路径, 再尝试全局 item 匹配
  return await removeFromCentral(args, dryRun);
}

// ---------------------------------------------------------------------------
// 中心移除: 文件路径 → 全局 items
// ---------------------------------------------------------------------------

async function removeFromCentral(args: string[], dryRun: boolean): Promise<number> {
  const registry = await loadRegistry();
  registry.rules ??= {};
  registry.ruleRepos ??= {};

  let centralItems: RuleItem[] | null = null;
  let centralDirty = false;
  let removed = 0;

  for (const raw of args) {
    // 尝试文件路径
    let matchedFile = false;
    try {
      const name = normalizeRulePath(raw);
      const fullPath = getCentralRulePath(name);
      if (await pathExists(fullPath)) {
        if (dryRun) {
          process.stdout.write(`${ANSI.dim}[dry-run]${ANSI.reset} rm ${name} (${fullPath})\n`);
        } else {
          await removeFileAndEmptyParents(fullPath, getCentralRulesDir());
          delete registry.rules[name];
          removeRuleFromRepo(registry, name);
          process.stdout.write(`Removed file: ${name}\n`);
        }
        removed++;
        matchedFile = true;
      }
    } catch (err) {
      if (!(err instanceof InvalidRulePathError)) throw err;
    }
    if (matchedFile) continue;

    // 尝试全局 item 匹配
    centralItems ??= await readCentralGlobalRuleItems();
    const before = centralItems.length;
    centralItems = centralItems.filter((item) => !matchesItem(raw, item));
    const delta = before - centralItems.length;
    if (delta === 0) {
      process.stderr.write(`Not found: ${raw}\n`);
      continue;
    }
    removed += delta;
    centralDirty = true;
    if (dryRun) {
      process.stdout.write(`${ANSI.dim}[dry-run]${ANSI.reset} rm ${delta} rule(s) matching: ${raw}\n`);
    } else {
      process.stdout.write(`Removed ${delta} rule(s) matching: ${raw}\n`);
    }
  }

  if (!dryRun) {
    if (centralDirty && centralItems) await writeCentralGlobalRuleItems(centralItems);
    await saveRegistry(registry);
  }

  if (removed > 0) {
    process.stdout.write('\nCentral removal does not delete target copies. Use ap rules rm <rule> --target <target> --scope <local|global> to remove those copies.\n');
  }
  return removed > 0 ? 0 : 1;
}

// ---------------------------------------------------------------------------
// 目标移除: 全局 item 级
// ---------------------------------------------------------------------------

async function removeFromTarget(
  args: string[],
  targetFlag: string,
  flags: ParsedFlags,
  ctx: CliRunContext,
  dryRun: boolean,
): Promise<number> {
  const adapters = filterRuleAdapters(getAdapters());
  const resolved = resolveAdapter(targetFlag);
  const adapter = resolved && adapters.find((c) => c.id === resolved.id);
  if (!adapter) {
    process.stderr.write(`Unknown target: ${targetFlag}\n`);
    process.stderr.write(`Known targets: ${adapters.map((a) => a.id).join(', ')}\n`);
    return 1;
  }

  const capability = getRuleCapability(adapter.id);
  if (capability.kind !== 'prompt') {
    process.stderr.write(`Unsupported prompt-rule removal for ${adapter.label}. ${promptRuleAlternative(adapter.id)}\n`);
    return 1;
  }
  const config = await loadConfig();
  const targetConfig = config.targets[adapter.id];
  const { scope, projectRoot, homeDir } = await resolveTargetContext({
    scopeFlag: typeof flags.scope === 'string' ? flags.scope : undefined,
    cwdFlag: typeof flags.cwd === 'string' ? flags.cwd : undefined,
    defaultScope: !flags.scope && isQoderFamily(adapter.id) ? 'local' : targetConfig?.defaultScope,
    currentCwd: ctx.cwd,
  });

  // 全局 → item 级移除
  if (scope === 'global') {
    if (isQoderFamily(adapter.id)) {
      process.stderr.write('Qoder global rules are not supported. Use --scope local.\n');
      return 1;
    }

    const store = getGlobalRulesStore(adapter.id, homeDir);
    if (!store) {
      process.stderr.write(`${adapter.label} has no global rules store.\n`);
      return 1;
    }

    let items = await store.readItems();
    let removed = 0;
    let itemsChanged = false;
    const modularDir = adapter.resolveRulesDir({ scope, projectRoot, homeDir });

    for (const raw of args) {
      if (modularDir) {
        let name: string | null = null;
        try { name = normalizeRulePath(raw); } catch (err) { if (!(err instanceof InvalidRulePathError)) throw err; }
        const file = name ? path.join(modularDir, name) : null;
        if (file && await pathExists(file)) {
          if (!dryRun) await removeFileAndEmptyParents(file, modularDir);
          process.stdout.write(`${dryRun ? '[dry-run] ' : ''}Removed file: ${name} (${adapter.label}, global)\n`);
          removed++;
          continue;
        }
      }
      const before = items.length;
      items = items.filter((item) => !matchesItem(raw, item));
      const delta = before - items.length;
      if (delta === 0) {
        process.stderr.write(`Not found in ${adapter.label}: ${raw}\n`);
        continue;
      }
      removed += delta;
      itemsChanged = true;
      if (dryRun) {
        process.stdout.write(`${ANSI.dim}[dry-run]${ANSI.reset} rm ${delta} rule(s): ${raw}\n`);
      } else {
        process.stdout.write(`Removed ${delta} rule(s) from ${adapter.label}: ${raw}\n`);
      }
    }

    if (!dryRun && itemsChanged) await store.writeItems(items);
    return removed > 0 ? 0 : 1;
  }

  // 本地 → 文件级移除 (不变)
  const rulesDir = adapter.resolveRulesDir({ scope, projectRoot, homeDir });
  if (!rulesDir) {
    process.stderr.write(`Unsupported local rules destination for ${adapter.label}. ${promptRuleAlternative(adapter.id)}\n`);
    return 1;
  }
  let removed = 0;
  for (const raw of args) {
    let name: string;
    try {
      name = normalizeRulePath(raw);
    } catch (err) {
      if (err instanceof InvalidRulePathError) {
        process.stderr.write(`${err.message}\n`);
        continue;
      }
      throw err;
    }

    const targetPath = path.join(rulesDir, name);
    if (!(await pathExists(targetPath))) {
      process.stderr.write(`Not found in ${adapter.label}: ${name}\n`);
      continue;
    }

    if (dryRun) {
      process.stdout.write(`${ANSI.dim}[dry-run]${ANSI.reset} rm ${name} (${targetPath})\n`);
      removed++;
      continue;
    }

    await removeFileAndEmptyParents(targetPath, rulesDir);
    await removeManagedRuleState(rulesDir, name, adapter.id);
    removed++;
    process.stdout.write(`Removed: ${name} (${adapter.label})\n`);
  }

  return removed > 0 ? 0 : 1;
}

// ---------------------------------------------------------------------------
// 交互式: 中心 / 目标选择
// ---------------------------------------------------------------------------

async function interactiveRemove(flags: ParsedFlags, ctx: CliRunContext, dryRun: boolean): Promise<number> {
  // 默认只列出已安装目标(--all-targets/-A 列出全部);Central 始终可选。
  const { candidates: adapters, source } = await resolveCandidateAdapters(filterRuleAdapters(getAdapters()), {
    allTargets: flags['all-targets'] === true,
  });
  if (source === 'fallback-empty') {
    process.stderr.write('No installed targets detected; showing all targets.\n');
  }
  const options = [
    { label: 'Central (rules and _global.json)', value: CENTRAL_VALUE },
    ...adapters.map((a) => ({ label: getColoredLabel(a), value: a.id })),
  ];

  const selectedTargets = await promptMultiSelect({
    message: 'Select where to remove from:',
    options,
  });
  if (selectedTargets.length === 0) {
    process.stdout.write('Cancelled.\n');
    return 0;
  }

  const hasCentral = selectedTargets.includes(CENTRAL_VALUE);
  const toolIds = selectedTargets.filter((t) => t !== CENTRAL_VALUE);

  let failed = false;
  if (hasCentral) await interactiveRemoveCentralItems(dryRun);
  if (toolIds.length > 0) {
    for (const id of toolIds) {
      if (await interactiveRemoveTargetItems(id, flags, ctx, dryRun) !== 0) failed = true;
    }
  }
  return failed ? 1 : 0;
}

async function interactiveRemoveCentralItems(dryRun: boolean): Promise<void> {
  const items = await readCentralGlobalRuleItems();
  const files = (await listCentralRules()).filter((name) => name !== '_global.md');
  if (items.length === 0 && files.length === 0) {
    process.stdout.write('(no central rules)\n');
    return;
  }

  const selected = await promptMultiSelect({
    message: `Select rules to remove (${items.length + files.length} available):`,
    options: [...items.map((item) => ({
      label: `[${shortHash(item.hash)}] ${displayItem(item)}`,
      value: item.hash,
    })), ...files.map((file) => ({ label: `File: ${file}`, value: `file:${file}` }))],
  });
  if (selected.length === 0) return;

  const selectedItems = items.filter((item) => selected.includes(item.hash));
  const selectedFiles = files.filter((file) => selected.includes(`file:${file}`));
  const confirmed = await promptReviewConfirm({
    message: `Remove ${selected.length} rule(s) from central?`,
    summaryLines: ['Source: central global rules', `Selected: ${selected.length}`],
    detailLines: [...selectedItems.map((item) => `[${shortHash(item.hash)}] ${displayItem(item)}`), ...selectedFiles.map((file) => getCentralRulePath(file))],
    default: false,
  });
  if (!confirmed) return;

  const toRemove = new Set(selected);
  const remaining = items.filter((item) => !toRemove.has(item.hash));
  if (!dryRun && selectedItems.length > 0) await writeCentralGlobalRuleItems(remaining);
  if (selectedFiles.length > 0) await removeFromCentral(selectedFiles, dryRun);

  const removedItems = items.filter((item) => toRemove.has(item.hash));
  const prefix = dryRun ? `${ANSI.dim}[dry-run]${ANSI.reset} ` : '';
  for (const item of removedItems) {
    process.stdout.write(`${prefix}Removed: ${displayItem(item)}\n`);
  }
  process.stdout.write('\nCentral removal does not delete target copies. Use ap rules rm <rule> --target <target> --scope <local|global> to remove those copies.\n');
}

async function interactiveRemoveFromTarget(flags: ParsedFlags, ctx: CliRunContext, dryRun: boolean): Promise<number> {
  const adapters = filterRuleAdapters(getAdapters());
  const selected = await selectTargetAdapters({
    adapters,
    flags,
    interactive: true,
    mode: 'multi',
    promptMessage: 'Select target(s):',
  });
  if (selected.length === 0) return 1;

  let failed = false;
  for (const adapter of selected) {
    if (await interactiveRemoveTargetItems(adapter.id, flags, ctx, dryRun) !== 0) failed = true;
  }
  return failed ? 1 : 0;
}

async function interactiveRemoveTargetItems(targetId: string, flags: ParsedFlags, ctx: CliRunContext, dryRun: boolean): Promise<number> {
  const adapter = resolveAdapter(targetId);
  if (!adapter || getRuleCapability(adapter.id).kind !== 'prompt') {
    process.stderr.write(`Unsupported prompt-rule removal for ${targetId}. ${promptRuleAlternative(targetId)}\n`);
    return 1;
  }
  const config = await loadConfig();
  const { scope, projectRoot, homeDir } = await resolveTargetContext({
    scopeFlag: typeof flags.scope === 'string' ? flags.scope : undefined,
    cwdFlag: typeof flags.cwd === 'string' ? flags.cwd : undefined,
    defaultScope: !flags.scope && isQoderFamily(adapter.id) ? 'local' : config.targets[adapter.id]?.defaultScope,
    currentCwd: ctx.cwd,
  });
  if (scope === 'local') {
    const rulesDir = adapter.resolveRulesDir({ scope, projectRoot, homeDir });
    if (!rulesDir) { process.stderr.write(`Unsupported local rules destination for ${targetId}. ${promptRuleAlternative(targetId)}\n`); return 1; }
    const files = await scanRuleFileEntries(rulesDir);
    if (files.length === 0) { process.stdout.write(`(${targetId}, local: empty)\n`); return 0; }
    const selected = await promptMultiSelect({
      message: `[${targetId}, local] Select rule files to remove:`,
      options: files.map((file) => ({ label: file.relativePath, value: file.relativePath })),
    });
    const selectedFiles = files.filter((file) => selected.includes(file.relativePath));
    if (selectedFiles.length === 0) return 0;
    if (!(await promptReviewConfirm({ message: `Remove ${selectedFiles.length} local rule file(s) from ${targetId}?`, summaryLines: [`Scope: local`, `Directory: ${rulesDir}`], detailLines: selectedFiles.map((file) => file.absolutePath), default: false }))) return 0;
    for (const file of selectedFiles) {
      if (!dryRun) { await removeFileAndEmptyParents(file.absolutePath, rulesDir); await removeManagedRuleState(rulesDir, file.relativePath, adapter.id); }
      process.stdout.write(`${dryRun ? '[dry-run] ' : ''}Removed from ${targetId} (local): ${file.relativePath}\n`);
    }
    return 0;
  }
  if (isQoderFamily(adapter.id)) { process.stderr.write(`Unsupported global rules for ${targetId}. ${promptRuleAlternative(targetId)}\n`); return 1; }
  const store = getGlobalRulesStore(adapter.id, homeDir);
  if (!store) {
    process.stdout.write(`${ANSI.dim}Skipped ${targetId}: no global rules store${ANSI.reset}\n`);
    return 1;
  }

  const items = await store.readItems();
  const rulesDir = adapter.resolveRulesDir({ scope, projectRoot, homeDir });
  const files = rulesDir ? await scanRuleFileEntries(rulesDir) : [];
  if (items.length === 0 && files.length === 0) {
    process.stdout.write(`(${targetId}: empty)\n`);
    return 0;
  }

  const selected = await promptMultiSelect({
    message: `[${targetId}] Select rules to remove (${items.length + files.length} available):`,
    options: [...items.map((item) => ({
      label: `[${shortHash(item.hash)}] ${displayItem(item)}`,
      value: item.hash,
    })), ...files.map((file) => ({ label: `File: ${file.relativePath}`, value: `file:${file.relativePath}` }))],
  });
  if (selected.length === 0) return 0;

  const selectedItems = items.filter((item) => selected.includes(item.hash));
  const selectedFiles = files.filter((file) => selected.includes(`file:${file.relativePath}`));
  const confirmed = await promptReviewConfirm({
    message: `Remove ${selectedItems.length + selectedFiles.length} rule(s) from ${targetId}?`,
    summaryLines: [
      `Selected: ${selectedItems.length + selectedFiles.length}`,
      ...formatTargetSummaryLines([{ targetLabel: targetId, scope: 'global' }]),
    ],
    detailLines: [...selectedItems.map((item) =>
      formatTargetReviewLine(`[${shortHash(item.hash)}] ${displayItem(item)}`, targetId, 'global'),
    ), ...selectedFiles.map((file) => formatTargetReviewLine(file.absolutePath, targetId, 'global'))],
    default: false,
  });
  if (!confirmed) return 0;

  const toRemove = new Set(selected);
  const remaining = items.filter((item) => !toRemove.has(item.hash));
  if (!dryRun && selectedItems.length > 0) await store.writeItems(remaining);
  for (const file of selectedFiles) {
    if (!dryRun) await removeFileAndEmptyParents(file.absolutePath, rulesDir);
    process.stdout.write(`${dryRun ? '[dry-run] ' : ''}Removed file from ${targetId} (global): ${file.relativePath}\n`);
  }

  const prefix = dryRun ? `${ANSI.dim}[dry-run]${ANSI.reset} ` : '';
  const removedItems = items.filter((item) => toRemove.has(item.hash));
  for (const item of removedItems) {
    process.stdout.write(`${prefix}Removed from ${targetId}: ${displayItem(item)}\n`);
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Repo 移除 (文件级, 不变)
// ---------------------------------------------------------------------------

async function removeByRepo(
  firstArg: string,
  registry: Awaited<ReturnType<typeof loadRegistry>>,
  dryRun: boolean,
  interactive: boolean,
): Promise<number> {
  const repoUrl = isGitHubShorthand(firstArg) ? `https://github.com/${firstArg}` : firstArg;
  const repoKey = normalizeRepoUrl(repoUrl);
  const repoRecord = registry.ruleRepos?.[repoKey];

  if (!repoRecord) {
    process.stderr.write(`Repo not found in registry: ${firstArg}\n`);
    return 1;
  }

  const rules = repoRecord.skills;
  if (rules.length === 0) {
    process.stderr.write(`No rules found for repo: ${firstArg}\n`);
    delete registry.ruleRepos![repoKey];
    if (!dryRun) await saveRegistry(registry);
    return 0;
  }

  let rulesToRemove: string[];
  if (interactive) {
    process.stdout.write(`\nRepo: ${repoRecord.url}\n`);
    process.stdout.write(`Rules from this repo: ${rules.length}\n`);
    rulesToRemove = await promptMultiSelect({
      message: 'Select rules to remove:',
      options: rules.map((name) => ({ label: name, value: name })),
      defaultSelected: 'all',
    });
    if (rulesToRemove.length === 0) {
      process.stdout.write('Cancelled.\n');
      return 0;
    }
  } else {
    rulesToRemove = rules;
  }

  let removed = 0;
  for (const name of rulesToRemove) {
    const fullPath = getCentralRulePath(name);
    if (!(await pathExists(fullPath))) {
      process.stderr.write(`Not found: ${name}\n`);
      continue;
    }
    if (dryRun) {
      process.stdout.write(`${ANSI.dim}[dry-run]${ANSI.reset} rm ${name} (${fullPath})\n`);
      removed++;
      continue;
    }
    await removeFileAndEmptyParents(fullPath, getCentralRulesDir());
    delete registry.rules?.[name];
    removed++;
    process.stdout.write(`Removed: ${name}\n`);
  }

  if (!dryRun) {
    const remaining = rules.filter((name) => !rulesToRemove.includes(name));
    if (remaining.length === 0) {
      delete registry.ruleRepos![repoKey];
      process.stdout.write(`Removed repo record: ${repoRecord.url}\n`);
    } else {
      repoRecord.skills = remaining;
    }
    await saveRegistry(registry);
  }

  return removed > 0 ? 0 : 1;
}
