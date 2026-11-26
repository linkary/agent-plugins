import path from 'node:path';
import fs from 'node:fs/promises';
import { ensureDir, writeJsonFileAtomic } from '../util/fs-utils.js';
import { getCentralRulesDir } from '../util/apg-paths.js';
import { scanRuleFiles, normalizeRulePath } from '../util/rule-utils.js';
import { toRuleItem, dedupeAndSortItems, type RuleItem } from '../util/global-rules-store.js';

// ---------------------------------------------------------------------------
// 中心全局规则 (_global.json)
// ---------------------------------------------------------------------------

/** 新格式: JSON 数组. */
function getCentralGlobalRulesJsonPath(): string {
  return path.join(getCentralRulesDir(), '_global.json');
}

/** 旧格式: 纯文本 markdown (行级). */
function getCentralGlobalRulesMdPath(): string {
  return path.join(getCentralRulesDir(), '_global.md');
}

export function getCentralGlobalRulesPath(): string {
  return getCentralGlobalRulesJsonPath();
}

/**
 * 只读旧 _global.md，每行 → 一个 RuleItem。
 * 写入命令可创建 JSON；读取和 dry-run 不修改或删除旧文件。
 */
async function readLegacyGlobalItems(): Promise<RuleItem[]> {
  const mdPath = getCentralGlobalRulesMdPath();
  let content: string;
  try {
    content = await fs.readFile(mdPath, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const items: RuleItem[] = [];
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (trimmed) items.push(toRuleItem(trimmed));
  }
  return dedupeAndSortItems(items);
}

/** 读取中心全局规则；格式错误必须报错，不能被后续收集覆盖为空。 */
export async function readCentralGlobalRuleItems(): Promise<RuleItem[]> {
  const jsonPath = getCentralGlobalRulesJsonPath();
  let raw: string;
  try {
    raw = await fs.readFile(jsonPath, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return await readLegacyGlobalItems();
    throw err;
  }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch {
    throw new Error(`Invalid central rules JSON: ${jsonPath}`);
  }
  if (!Array.isArray(parsed) || parsed.some((item) =>
    typeof item !== 'object' || item === null || typeof item.content !== 'string' || typeof item.hash !== 'string',
  )) throw new Error(`Invalid central rules schema: ${jsonPath}`);
  return dedupeAndSortItems(parsed.map((item) => toRuleItem(item.content)));
}

/** 写入中心全局规则文件 (sort by hash). */
export async function writeCentralGlobalRuleItems(items: RuleItem[]): Promise<void> {
  const jsonPath = getCentralGlobalRulesJsonPath();
  const sorted = dedupeAndSortItems(items);
  await writeJsonFileAtomic(jsonPath, sorted);
}

// ---------------------------------------------------------------------------
// 文件级规则 (不变)
// ---------------------------------------------------------------------------

export async function ensureCentralRuleStore(): Promise<void> {
  await ensureDir(getCentralRulesDir());
}

export function getCentralRulePath(relativePath: string): string {
  return path.join(getCentralRulesDir(), normalizeRulePath(relativePath));
}

export async function listCentralRules(): Promise<string[]> {
  return await scanRuleFiles(getCentralRulesDir());
}

export async function readCentralRule(relativePath: string): Promise<string | null> {
  const fullPath = getCentralRulePath(relativePath);
  try {
    return await fs.readFile(fullPath, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}
