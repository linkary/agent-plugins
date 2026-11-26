import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { getCentralRulesDir } from '../../util/apg-paths.js';
import { ensureDir } from '../../util/fs-utils.js';
import { scanRuleFileEntries } from '../../util/rule-utils.js';
import { canonicalRuleIdFromPath, computeCanonicalRuleHash, getRuleCapability, parseRuleToCanonical, serializeCanonicalRule, type CanonicalRule } from '../../util/rule-transform.js';
import { promptReviewConfirm } from '../../util/prompt.js';
import type { TargetAdapter } from '../../targets/adapters.js';
import { MANAGED_RULE_ID, managedRuleFile } from './local-store.js';

type OperationOptions = {
  adapter: TargetAdapter;
  rulesDir: string;
  names: string[];
  dryRun: boolean;
  force: boolean;
  interactive: boolean;
  includeRules?: string[];
  reservedManaged?: boolean;
};

function selected(rule: CanonicalRule, relativePath: string, names: string[], includeRules?: string[]): boolean {
  if (names.length > 0 && !names.some((name) => name === relativePath || canonicalRuleIdFromPath(name) === rule.id)) return false;
  return !includeRules || includeRules.includes('*') || includeRules.some((name) => name === relativePath || canonicalRuleIdFromPath(name) === rule.id);
}

export async function centralRuleFiles(): Promise<string[]> {
  return (await scanRuleFileEntries(getCentralRulesDir())).map((entry) => entry.relativePath).filter((name) => name !== '_global.md');
}

async function readOptional(file: string): Promise<string | null> {
  try { return await fs.readFile(file, 'utf8'); }
  catch (err) { if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null; throw err; }
}

async function writeTextAtomic(file: string, content: string): Promise<void> {
  await ensureDir(path.dirname(file));
  const temporary = `${file}.tmp-${process.pid}-${randomUUID()}`;
  try { await fs.writeFile(temporary, content, { encoding: 'utf8', flag: 'wx' }); await fs.rename(temporary, file); }
  finally { await fs.rm(temporary, { force: true }); }
}

async function confirmOverwrite(params: OperationOptions, file: string): Promise<boolean> {
  if (params.force) return true;
  if (!params.interactive) {
    process.stderr.write(`Rule conflict: ${file}. Collect the target edits first, or use --force to replace it.\n`);
    return false;
  }
  return await promptReviewConfirm({ message: `Replace rule ${file}?`, summaryLines: [`Target: ${params.adapter.label}`], detailLines: [file], default: false });
}

export async function syncRuleFiles(params: OperationOptions): Promise<{ count: number; failed: boolean }> {
  const capability = getRuleCapability(params.adapter.id);
  if (capability.kind !== 'prompt' || !params.rulesDir) return { count: 0, failed: false };
  const byId = new Map<string, CanonicalRule>();
  for (const name of await centralRuleFiles()) {
    const content = await fs.readFile(path.join(getCentralRulesDir(), name), 'utf8');
    const canonical = parseRuleToCanonical(name, content);
    if (!selected(canonical, name, params.names, params.includeRules)) continue;
    if (params.reservedManaged && canonical.id === MANAGED_RULE_ID) throw new Error(`Central rule ${name} collides with the managed global-items file ${managedRuleFile(params.adapter.id)}`);
    const previous = byId.get(canonical.id);
    if (previous && computeCanonicalRuleHash(previous) !== computeCanonicalRuleHash(canonical)) throw new Error(`Conflicting central rule definitions for ${canonical.id}`);
    byId.set(canonical.id, canonical);
  }

  // Validate every conversion before touching the target.
  const plans = [...byId.values()].map((canonical) => {
    const result = serializeCanonicalRule(canonical, capability.format);
    if (result.lossy) throw new Error(`Cannot sync rule ${canonical.id} to ${params.adapter.label}: ${result.lossyReasons.join('; ')}. Use native rules with equivalent activation.`);
    return { canonical, ...result };
  });
  let count = 0;
  let failed = false;
  for (const plan of plans) {
    const destination = path.join(params.rulesDir, plan.relativePath);
    const existing = await readOptional(destination);
    if (existing !== null) {
      const current = parseRuleToCanonical(plan.relativePath, existing, params.adapter.id);
      if (computeCanonicalRuleHash(current) === computeCanonicalRuleHash(plan.canonical)) { count++; continue; }
      if (!(await confirmOverwrite(params, destination))) { failed = true; continue; }
    }
    if (!params.dryRun) await writeTextAtomic(destination, plan.content);
    process.stdout.write(`${params.dryRun ? '[dry-run] ' : ''}Synced rule: ${plan.canonical.id} -> ${destination}\n`);
    if (params.adapter.id === 'antigravity' && plan.canonical.activation === 'manual') process.stdout.write('Antigravity manual rules require an App/IDE @-mention; CLI rule mentions are unavailable.\n');
    count++;
  }
  return { count, failed };
}

type CollectedFilePlan = {
  canonical: CanonicalRule;
  source: string;
  relativePath: string;
  content: string;
};

export type RuleFileCollection = { params: OperationOptions; plans: CollectedFilePlan[] };

export async function planCollectedRuleFiles(params: OperationOptions): Promise<RuleFileCollection> {
  const capability = getRuleCapability(params.adapter.id);
  if (capability.kind !== 'prompt' || !params.rulesDir) return { params, plans: [] };
  const entries = (await scanRuleFileEntries(params.rulesDir)).filter((entry) => {
    if (!entry.relativePath.endsWith(capability.extension)) return false;
    if (entry.relativePath === managedRuleFile(params.adapter.id)) return false;
    if (params.adapter.id === 'antigravity' && (entry.relativePath.includes('/') || !entry.relativePath.endsWith('.md'))) return false;
    return true;
  });
  const plans = entries.map(async (entry) => {
    const canonical = parseRuleToCanonical(entry.relativePath, await fs.readFile(entry.absolutePath, 'utf8'), params.adapter.id);
    return { canonical, source: entry.relativePath, ...serializeCanonicalRule(canonical, 'canonical-md') };
  });
  const resolved = (await Promise.all(plans)).filter((plan) => selected(plan.canonical, plan.source, params.names));
  const byId = new Map<string, typeof resolved[number]>();
  for (const plan of resolved) {
    const previous = byId.get(plan.canonical.id);
    if (previous && computeCanonicalRuleHash(previous.canonical) !== computeCanonicalRuleHash(plan.canonical)) throw new Error(`Conflicting ${params.adapter.label} rule definitions for ${plan.canonical.id}`);
    byId.set(plan.canonical.id, plan);
  }
  return { params, plans: [...byId.values()] };
}

export async function writeCollectedRuleFiles(collections: RuleFileCollection[]): Promise<{ count: number; failed: boolean }> {
  const byId = new Map<string, { params: OperationOptions; plan: CollectedFilePlan }>();
  // Preflight the complete selection. --force may replace a central copy, but
  // must never choose an arbitrary winner between disagreeing native sources.
  for (const { params, plans } of collections) for (const plan of plans) {
    const previous = byId.get(plan.canonical.id);
    if (previous && computeCanonicalRuleHash(previous.plan.canonical) !== computeCanonicalRuleHash(plan.canonical)) {
      throw new Error(`Conflicting collected rule ${plan.canonical.id} from ${previous.params.adapter.label} and ${params.adapter.label}. Collect one source explicitly.`);
    }
    if (!previous) byId.set(plan.canonical.id, { params, plan });
  }
  let count = 0;
  let failed = false;
  for (const { params, plan } of byId.values()) {
    const destination = path.join(getCentralRulesDir(), plan.relativePath);
    const existing = await readOptional(destination);
    if (existing !== null) {
      const current = parseRuleToCanonical(plan.relativePath, existing);
      if (computeCanonicalRuleHash(current) === computeCanonicalRuleHash(plan.canonical)) { count++; continue; }
      if (!(await confirmOverwrite(params, destination))) { failed = true; continue; }
    }
    if (!params.dryRun) await writeTextAtomic(destination, plan.content);
    process.stdout.write(`${params.dryRun ? '[dry-run] ' : ''}Collected rule: ${plan.canonical.id} -> ${destination}\n`);
    count++;
  }
  return { count, failed };
}

export function promptRuleAlternative(target: string): string {
  if (target === 'codex') return 'Use AGENTS.md for prompt guidance, or native .codex/rules/*.rules for execution policy.';
  if (target === 'opencode') return 'Use AGENTS.md, ~/.config/opencode/AGENTS.md, or native opencode.json[c] instructions.';
  if (target === 'qoder' || target === 'qodercli') return 'Use --scope local for .qoder/rules, or ~/.qoder/AGENTS.md for user guidance.';
  if (target === 'cursor') return 'Use --scope local for .cursor/rules/*.mdc; global User Rules are text items in Cursor Settings.';
  if (target === 'claude-code') return 'Use .claude/rules/**/*.md or ~/.claude/rules/**/*.md; explicit workflows can use native .claude/skills.';
  if (target === 'antigravity') return 'Use .agents/rules/*.md or ~/.gemini/config/rules/*.md with a native trigger.';
  return 'Use a supported native rules directory or the client instruction file.';
}
