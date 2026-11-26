import crypto from 'node:crypto';
import path from 'node:path';
import { parseDocument } from 'yaml';
import type { TargetId } from '../targets/adapters.js';
import { normalizeRulePath } from './rule-utils.js';

export type RuleFrontmatterValue = string | boolean | string[];
export type RuleFormat = 'cursor-mdc' | 'claude-md' | 'qoder-md' | 'antigravity-md' | 'canonical-md';
export type RuleActivation = 'always_on' | 'model_decision' | 'glob' | 'manual';
export type RuleCapability =
  | { kind: 'prompt'; format: RuleFormat; extension: '.mdc' | '.md' }
  | { kind: 'exec'; extension: '.rules'; reason: string }
  | { kind: 'unsupported'; reason: string };

export type CanonicalRule = {
  id: string;
  body: string;
  description?: string;
  paths: string[];
  alwaysApply?: boolean;
  activation?: RuleActivation;
  extra: Record<string, RuleFrontmatterValue>;
};

type ParsedFrontmatter = {
  attrs: Record<string, RuleFrontmatterValue>;
  body: string;
};

const RULE_EXT_RE = /\.(md|mdc)$/i;

function stripQuotes(value: string): string {
  if (value.startsWith('"') && value.endsWith('"')) {
    try { return JSON.parse(value) as string; } catch { /* Accept legacy YAML scalars below. */ }
  }
  return value.replace(/^["']|["']$/g, '');
}

function splitCommaList(value: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let quote = '';
  let depth = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (quote) { if (ch === quote && value[i - 1] !== '\\') quote = ''; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '{' || ch === '[' || ch === '(') depth++;
    if (ch === '}' || ch === ']' || ch === ')') depth--;
    if (ch === ',' && depth === 0) { parts.push(value.slice(start, i)); start = i + 1; }
  }
  parts.push(value.slice(start));
  return parts.map((item) => stripQuotes(item.trim())).filter(Boolean);
}

function parseFrontmatter(content: string): ParsedFrontmatter {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { attrs: {}, body: content };
  const document = parseDocument(match[1]!);
  if (document.errors.length > 0) throw new Error(`Invalid rule YAML frontmatter: ${document.errors.map((error) => error.message).join('; ')}`);
  const values = document.toJSON() as unknown;
  if (values === null) return { attrs: {}, body: content.slice(match[0].length) };
  if (typeof values !== 'object' || Array.isArray(values)) throw new Error('Rule frontmatter must be a YAML mapping');
  const attrs: Record<string, RuleFrontmatterValue> = {};
  for (const [key, value] of Object.entries(values)) {
    if (typeof value === 'string' || typeof value === 'boolean' || (Array.isArray(value) && value.every((item) => typeof item === 'string'))) attrs[key] = value;
    else throw new Error(`Unsupported rule metadata ${key}: conversion requires string, boolean, or string-list values. Keep this rule in its native format.`);
  }
  return { attrs, body: content.slice(match[0].length) };
}

function formatYamlScalar(value: string | boolean): string {
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (value === '') return '""';
  if (/[:#[\]{}\n\r]|^[*!&@>|%`]|^\s|\s$|^(?:true|false|null|~|[-+]?\d)/i.test(value)) return JSON.stringify(value);
  return value;
}

function formatFrontmatter(attrs: Record<string, RuleFrontmatterValue>): string {
  const entries = Object.entries(attrs);
  if (entries.length === 0) return '';

  const lines: string[] = ['---'];
  for (const [key, value] of entries) {
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      lines.push(`${key}:`);
      for (const item of value) lines.push(`  - ${formatYamlScalar(item)}`);
      continue;
    }
    lines.push(`${key}: ${formatYamlScalar(value)}`);
  }
  lines.push('---', '');
  return lines.join('\n');
}

function asString(value: RuleFrontmatterValue | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asBoolean(value: RuleFrontmatterValue | undefined): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function asStringArray(value: RuleFrontmatterValue | undefined): string[] {
  if (Array.isArray(value)) return value.map((item) => item.trim()).filter(Boolean);
  if (typeof value === 'string' && value.trim()) return [value.trim()];
  return [];
}

export function canonicalRuleIdFromPath(rulePath: string): string {
  const normalized = normalizeRulePath(rulePath);
  return normalized.replace(RULE_EXT_RE, '');
}

export function getRuleCapability(target: TargetId): RuleCapability {
  switch (target) {
    case 'cursor':
      return { kind: 'prompt', format: 'cursor-mdc', extension: '.mdc' };
    case 'claude-code':
      return { kind: 'prompt', format: 'claude-md', extension: '.md' };
    case 'qoder':
    case 'qodercli':
      return { kind: 'prompt', format: 'qoder-md', extension: '.md' };
    case 'antigravity':
      return { kind: 'prompt', format: 'antigravity-md', extension: '.md' };
    case 'codex':
      return {
        kind: 'exec',
        extension: '.rules',
        reason: 'Codex rules are execution-policy rules, not prompt rules.',
      };
    default:
      return {
        kind: 'unsupported',
        reason: 'This target does not use a compatible rules directory format.',
      };
  }
}

export function parseRuleToCanonical(rulePath: string, content: string, target?: TargetId): CanonicalRule {
  const parsed = parseFrontmatter(content);
  const raw = { ...parsed.attrs };
  for (const key of ['ap_id', 'description', 'trigger', 'ap_activation']) {
    if (raw[key] !== undefined && typeof raw[key] !== 'string') throw new Error(`Rule metadata ${key} must be a string in ${rulePath}`);
  }
  if (raw.alwaysApply !== undefined && typeof raw.alwaysApply !== 'boolean') throw new Error(`Rule metadata alwaysApply must be a boolean in ${rulePath}`);
  for (const key of ['paths', 'globs', 'glob']) {
    if (raw[key] !== undefined && typeof raw[key] !== 'string' && !Array.isArray(raw[key])) throw new Error(`Rule metadata ${key} must be a string or string list in ${rulePath}`);
  }
  const apId = asString(raw.ap_id);
  delete raw.ap_id;

  const description = asString(raw.description);
  delete raw.description;

  const globValue = raw.globs ?? raw.glob;
  const globPaths = Array.isArray(globValue) ? asStringArray(globValue) : splitCommaList(asString(globValue) ?? '');
  delete raw.globs;
  delete raw.glob;
  const claudePaths = asStringArray(raw.paths);
  delete raw.paths;
  const paths = globPaths.length > 0 ? globPaths : claudePaths;

  const alwaysApply = asBoolean(raw.alwaysApply);
  delete raw.alwaysApply;

  const trigger = asString(raw.trigger);
  const explicitActivation = asString(raw.ap_activation);
  delete raw.trigger;
  delete raw.ap_activation;
  const validActivations: string[] = ['always_on', 'model_decision', 'glob', 'manual'];
  if ((trigger && !validActivations.includes(trigger)) || (target === 'antigravity' && !trigger)) {
    throw new Error(`Invalid or missing Antigravity trigger in ${rulePath}`);
  }
  if (explicitActivation && !validActivations.includes(explicitActivation)) throw new Error(`Invalid ap_activation in ${rulePath}`);
  const qoderNative = target === 'qoder' || target === 'qodercli';
  const cursorLike = target === 'cursor' || /\.mdc$/i.test(rulePath) || typeof alwaysApply === 'boolean';
  // Qoder's description does not select activation, and false means manual even
  // when the file retains patterns. Explicit trigger has priority in all cases.
  const inferredActivation: RuleActivation = qoderNative
    ? alwaysApply === true ? 'always_on' : alwaysApply === false ? 'manual' : claudePaths.length > 0 ? 'glob' : 'always_on'
    : alwaysApply === true ? 'always_on' : paths.length > 0 ? 'glob' : cursorLike ? description ? 'model_decision' : 'manual' : 'always_on';
  const activation = (explicitActivation ?? trigger ?? inferredActivation) as RuleActivation;
  if (activation === 'glob' && paths.length === 0) throw new Error(`Rule trigger glob requires globs or paths in ${rulePath}`);
  if (activation === 'model_decision' && !description) throw new Error(`Rule trigger model_decision requires description in ${rulePath}`);

  const id = canonicalRuleIdFromPath(apId ?? rulePath);
  const body = (parsed.body || '').replace(/\r\n/g, '\n').replace(/^\n/, '');

  // Keep unknown frontmatter keys for round-trip stability.
  const extra: Record<string, RuleFrontmatterValue> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string' || typeof value === 'boolean' || Array.isArray(value)) {
      extra[key] = value;
    }
  }

  return {
    id,
    body,
    description,
    paths,
    alwaysApply,
    activation,
    extra,
    // format intentionally inferred/consumed here to normalize content semantics
  };
}

export function serializeCanonicalRule(
  rule: CanonicalRule,
  targetFormat: RuleFormat,
): { relativePath: string; content: string; lossy: boolean; lossyReasons: string[] } {
  const attrs: Record<string, RuleFrontmatterValue> = {
    ap_id: rule.id,
    ...rule.extra,
  };

  delete attrs.trigger;
  delete attrs.glob;
  delete attrs.globs;
  delete attrs.paths;
  delete attrs.alwaysApply;
  delete attrs.ap_activation;
  const activation = rule.activation ?? (rule.alwaysApply === true ? 'always_on' : rule.paths.length > 0 ? 'glob' : 'always_on');
  const lossyReasons: string[] = [];
  if (rule.description) attrs.description = rule.description;
  if (targetFormat === 'antigravity-md') {
    attrs.trigger = activation;
    if (rule.paths.length > 0) attrs.globs = rule.paths.join(', ');
  } else if (targetFormat === 'qoder-md') {
    attrs.trigger = activation;
    if (rule.paths.length > 0) attrs.glob = [...rule.paths];
  } else if (targetFormat === 'cursor-mdc') {
    attrs.alwaysApply = activation === 'always_on';
    if (rule.paths.length > 0) attrs.globs = [...rule.paths];
    if (activation === 'manual' && rule.description) lossyReasons.push('Manual activation with description cannot be preserved by this rules format');
  } else if (targetFormat === 'claude-md') {
    if (activation === 'model_decision' || activation === 'manual') lossyReasons.push(`Claude rules cannot preserve ${activation} activation`);
    if (rule.paths.length > 0) attrs.paths = [...rule.paths];
    if (activation === 'always_on' && rule.paths.length > 0) lossyReasons.push('Claude paths would narrow an always-on rule');
  } else {
    attrs.ap_activation = activation;
    if (rule.paths.length > 0) attrs.paths = [...rule.paths];
    if (typeof rule.alwaysApply === 'boolean') attrs.alwaysApply = rule.alwaysApply;
  }
  if (activation === 'model_decision' && !rule.description) lossyReasons.push('model_decision activation requires description');
  if (activation === 'glob' && rule.paths.length === 0) lossyReasons.push('glob activation requires file patterns');
  if (targetFormat === 'antigravity-md' && rule.id.includes('/') && /@\[[^\]]*\]\((?!\/|~)[^)]+\)/.test(rule.body)) lossyReasons.push('Flattening a nested rule would change its relative file includes');

  const extension = targetFormat === 'cursor-mdc' ? '.mdc' : '.md';
  const relativePath = `${targetFormat === 'antigravity-md' ? encodeURIComponent(rule.id) : rule.id}${extension}`;
  let body = rule.body;
  if (!body.startsWith('\n')) body = `\n${body}`;
  const content = `${formatFrontmatter(attrs)}${body}`.replace(/\n+$/, '\n');
  return { relativePath, content, lossy: lossyReasons.length > 0, lossyReasons };
}

export function selectPreferredRulePathsForTarget(paths: string[], targetFormat: RuleFormat): string[] {
  const byId = new Map<string, string[]>();
  for (const candidate of paths) {
    const id = canonicalRuleIdFromPath(candidate);
    const list = byId.get(id);
    if (list) list.push(candidate);
    else byId.set(id, [candidate]);
  }

  const preferredExt = targetFormat === 'cursor-mdc' ? '.mdc' : '.md';
  const out: string[] = [];
  for (const items of byId.values()) {
    const sorted = [...items].sort((a, b) => {
      const aScore = path.extname(a).toLowerCase() === preferredExt ? 0 : 1;
      const bScore = path.extname(b).toLowerCase() === preferredExt ? 0 : 1;
      if (aScore !== bScore) return aScore - bScore;
      return a.localeCompare(b);
    });
    out.push(sorted[0]!);
  }
  return out.sort((a, b) => a.localeCompare(b));
}

export function computeRuleContentHash(content: string): string {
  return `sha256:${crypto.createHash('sha256').update(content).digest('hex')}`;
}

export function computeCanonicalRuleHash(rule: CanonicalRule): string {
  const normalized = {
    id: rule.id,
    body: rule.body,
    description: rule.description ?? '',
    paths: [...rule.paths].sort(),
    activation: rule.activation ?? (rule.alwaysApply === true ? 'always_on' : rule.paths.length > 0 ? 'glob' : 'always_on'),
    extra: Object.fromEntries(Object.entries(rule.extra).sort(([a], [b]) => a.localeCompare(b))),
  };
  return computeRuleContentHash(JSON.stringify(normalized));
}
