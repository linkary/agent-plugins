import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ensureDir, writeJsonFileAtomic } from '../../util/fs-utils.js';
import { dedupeAndSortItems, toRuleItem, type RuleItem } from '../../util/global-rules-store.js';
import { computeRuleContentHash } from '../../util/rule-transform.js';
import type { TargetId } from '../../targets/adapters.js';

export const MANAGED_RULE_STATE_FILE = '.agent-plugins-global.json';
export const MANAGED_RULE_ID = 'agent-plugins-global';

export function managedRuleFile(target: TargetId): string {
  return `${MANAGED_RULE_ID}${target === 'cursor' ? '.mdc' : '.md'}`;
}

function renderManagedRule(items: RuleItem[], target: TargetId): string {
  const lines = ['---', 'description: Synced from agent-plugins central global rules'];
  if (target === 'antigravity') lines.push('trigger: always_on');
  else if (target !== 'claude-code') lines.push('alwaysApply: true');
  lines.push('---', '', '# Project Rules', '');
  for (const [index, item] of items.entries()) lines.push(`## Rule ${index + 1}`, '', item.content.trim(), '');
  return `${lines.join('\n').replace(/\n+$/, '\n')}\n`;
}

export function parseManagedRule(content: string): RuleItem[] {
  const body = content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/u, '').trim().replace(/^# Project Rules\r?\n?/u, '').trim();
  if (!body) return [];
  const matches = [...body.matchAll(/^## Rule \d+\s*$/gmu)];
  if (matches.length === 0) return [toRuleItem(body)];
  return dedupeAndSortItems(matches.flatMap((match, i) => {
    const block = body.slice((match.index ?? 0) + match[0].length, matches[i + 1]?.index ?? body.length).trim();
    return block ? [toRuleItem(block)] : [];
  }));
}

export async function readManagedRuleItems(rulesDir: string, target: TargetId): Promise<RuleItem[]> {
  let content: string;
  try { content = await fs.readFile(path.join(rulesDir, managedRuleFile(target)), 'utf8'); }
  catch (err) { if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []; throw err; }
  if (!content.includes('description: Synced from agent-plugins central global rules') || !/^# Project Rules\s*$/mu.test(content)) {
    throw new Error(`Rule file ${path.join(rulesDir, managedRuleFile(target))} conflicts with the managed global-items filename. Rename the native file before syncing global items.`);
  }

  // A cache is usable only when it describes the Markdown currently on disk.
  // Deleted or hand-edited files must never be hidden by a stale sidecar.
  try {
    const state = JSON.parse(await fs.readFile(path.join(rulesDir, MANAGED_RULE_STATE_FILE), 'utf8')) as { items?: unknown; documentHash?: string };
    if (typeof state === 'object' && state !== null && Array.isArray(state.items) && state.items.every((item) => typeof item?.content === 'string')) {
      const items = dedupeAndSortItems(state.items.map((item) => toRuleItem(item.content)));
      if (state.documentHash === computeRuleContentHash(content) || (!state.documentHash && content === renderManagedRule(items, target))) return items;
    }
  } catch (err) {
    // This is a derived cache, never the source of truth. Syntax failures can be
    // repaired from Markdown; I/O failures other than absence still abort.
    if (!(err instanceof SyntaxError) && (err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  return parseManagedRule(content);
}

export async function writeManagedRuleItems(rulesDir: string, items: RuleItem[], target: TargetId): Promise<void> {
  const sorted = dedupeAndSortItems(items);
  const content = renderManagedRule(sorted, target);
  await ensureDir(rulesDir);
  const destination = path.join(rulesDir, managedRuleFile(target));
  const temporary = `${destination}.tmp-${process.pid}-${randomUUID()}`;
  try { await fs.writeFile(temporary, content, { encoding: 'utf8', flag: 'wx' }); await fs.rename(temporary, destination); }
  finally { await fs.rm(temporary, { force: true }); }
  await writeJsonFileAtomic(path.join(rulesDir, MANAGED_RULE_STATE_FILE), { version: 2, documentHash: computeRuleContentHash(content), items: sorted });
}

export async function removeManagedRuleState(rulesDir: string, fileName: string, target: TargetId): Promise<void> {
  if (fileName === managedRuleFile(target)) await fs.rm(path.join(rulesDir, MANAGED_RULE_STATE_FILE), { force: true });
}
