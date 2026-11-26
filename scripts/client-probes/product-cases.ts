import type { ProbeCaseDefinition } from './contracts.js';
import type { Stage } from './types.js';

/** Product requirements, not execution results. Keep this separate from client discovery. */
export const PRODUCT_OPERATIONS = {
  skills: ['add', 'rm', 'update', 'sync', 'collect', 'migrate', 'find', 'list', 'show', 'organize'],
  agents: ['add', 'rm', 'update', 'sync', 'collect', 'find', 'list', 'show', 'organize'],
  commands: ['add', 'rm', 'update', 'sync', 'collect', 'migrate', 'find', 'list', 'show', 'organize'],
  rules: ['add', 'rm', 'sync', 'collect', 'find', 'list', 'show', 'validate', 'organize'],
  mcp: ['add', 'rm', 'update', 'sync', 'collect', 'find', 'list', 'show', 'organize'],
} as const;
export type ProductFamily = keyof typeof PRODUCT_OPERATIONS;
export type ProductTarget = 'cursor' | 'codex' | 'claude-code' | 'antigravity' | 'agents' | 'opencode' | 'qoder' | 'qodercli';

/** Independent expected project outputs: deliberately not computed by production adapters. */
export const PRODUCT_TARGETS: Record<ProductTarget, {
  skills: string; agents?: string; commands?: string; rules?: string;
  mcp?: { path: string; format: 'json' | 'jsonc' | 'toml'; key: string };
}> = {
  cursor: { skills: '.cursor/skills', agents: '.cursor/agents', commands: '.cursor/commands', rules: '.cursor/rules', mcp: { path: '.cursor/mcp.json', format: 'json', key: 'mcpServers' } },
  codex: { skills: '.agents/skills', agents: '.codex/agents', commands: '.codex/commands', mcp: { path: '.codex/config.toml', format: 'toml', key: 'mcp_servers' } },
  'claude-code': { skills: '.claude/skills', agents: '.claude/agents', commands: '.claude/commands', rules: '.claude/rules', mcp: { path: '.mcp.json', format: 'json', key: 'mcpServers' } },
  antigravity: { skills: '.agents/skills', rules: '.agents/rules', mcp: { path: '.agents/mcp_config.json', format: 'json', key: 'mcpServers' } },
  agents: { skills: '.agents/skills' },
  opencode: { skills: '.opencode/skills', agents: '.opencode/agents', commands: '.opencode/commands', mcp: { path: 'opencode.jsonc', format: 'jsonc', key: 'mcp' } },
  qoder: { skills: '.qoder/skills', agents: '.qoder/agents', commands: '.qoder/commands', rules: '.qoder/rules', mcp: { path: '.mcp.json', format: 'json', key: 'mcpServers' } },
  qodercli: { skills: '.qoder/skills', agents: '.qoder/agents', commands: '.qoder/commands', rules: '.qoder/rules', mcp: { path: '.mcp.json', format: 'json', key: 'mcpServers' } },
};

export const PRODUCT_REQUIREMENTS = Object.entries(PRODUCT_OPERATIONS).flatMap(([family, operations]) => operations.map(operation => ({
  id: `ap:${family}:${operation}`, family: family as ProductFamily, operation,
  requiredEvidence: 'Actual CLI invocation, exit status, and independent output/filesystem assertion.',
  existingTests: family === 'skills' ? ['tests/skills-bindings.test.ts', 'tests/skills-migrate.test.ts']
    : family === 'agents' ? ['tests/agents-collect-canonical.test.ts', 'tests/agents-bindings.test.ts']
      : family === 'commands' ? ['tests/commands-binding.test.ts', 'tests/commands-migrate.test.ts']
        : family === 'rules' ? ['tests/rules-files.test.ts', 'tests/rules-scope-safety.test.ts']
          : ['tests/mcp-native-sync.test.ts', 'tests/mcp-config-io.test.ts'],
  limits: operation === 'find' ? ['Offline local search is executed; live remote provider search is a separate network test.']
    : operation === 'organize' ? ['Report-only families must preserve files; skills may relocate duplicates.'] : [],
})));

export function productStage(operation: string): Stage {
  return operation === 'sync' || operation === 'add' || operation === 'rm' || operation === 'update' ? 'write'
    : operation === 'collect' ? 'collect' : operation === 'migrate' ? 'migrate' : 'validation';
}

/** Fixed denominator, declared without inspecting subprocess results or files. */
export function describeProductProbes(families?: readonly string[]): ProbeCaseDefinition[] {
  const selected = (Object.keys(PRODUCT_OPERATIONS) as ProductFamily[]).filter(family => !families || families.includes(family));
  if (!selected.length) return [];
  const definitions: ProbeCaseDefinition[] = [];
  const buildId = 'ap:skills:build:all:published-node-entry';
  function scenario(family: ProductFamily, operation: string, target: string, name: string) {
    const id = `ap:${family}:${operation}:${target}:${name}`;
    definitions.push({ id, target, surface: 'product', layer: 'product', family, scope: 'project', source: 'native',
      scenario: `product/${target}/${operation}/${name}`, stage: productStage(operation), origin: 'ap-output', implementation: 'implemented',
      observer: 'Built Node ap CLI subprocess and independent artifact/terminal assertions',
      expectedEvidence: ['Bounded subprocess receipt with executable, arguments and exit status', 'Scenario-specific format, content, preservation, rejection or terminal assertion'],
      ...(id === buildId ? {} : { prerequisites: [buildId] }),
    });
  }
  scenario('skills', 'build', 'all', 'published-node-entry');
  for (const family of selected) {
    // The CLI's 47 operations are first-class requirements, in addition to their
    // scenarios. Their rows summarize this run's scenario receipts, never files.
    for (const operation of PRODUCT_OPERATIONS[family]) definitions.push({
      id: `ap:${family}:${operation}`, target: 'ap', surface: 'product', layer: 'product', family,
      scope: 'project', source: 'combined', scenario: `product/operation/${family}/${operation}`,
      stage: productStage(operation), origin: 'ap-output', implementation: 'implemented',
      observer: 'Aggregate of executed scenario receipts from this product run',
      expectedEvidence: ['Referenced scenario check IDs and actual subprocess receipt count', 'No failed or blocked prerequisite is represented as a passed operation'], prerequisites: [buildId],
    });
    scenario(family, 'add', 'central', 'dry-run'); scenario(family, 'add', 'central', 'local-source');
    scenario(family, 'list', 'central', 'named-resource'); scenario(family, 'show', 'central', 'named-resource'); scenario(family, 'find', 'central', 'offline-local');
    if (family !== 'rules' && family !== 'mcp') scenario(family, 'update', 'central', 'changed-local-source');
    if (family === 'rules') {
      scenario(family, 'show', 'central', 'modular-displayed'); scenario(family, 'validate', 'central', 'valid-and-empty-rule');
    }
    for (const target of Object.keys(PRODUCT_TARGETS) as ProductTarget[]) {
      if (family === 'skills') scenario(family, 'sync', target, 'default-shared-policy');
      if (!PRODUCT_TARGETS[target][family]) { scenario(family, 'sync', target, 'unsupported-rejection'); continue; }
      for (const name of ['dry-run', 'native-format', 'idempotent']) scenario(family, 'sync', target, name);
      if (target === 'cursor') scenario(family, 'sync', target, 'target-edit-conflict');
      scenario(family, 'collect', target, 'roundtrip-source-preserved');
      if (family === 'mcp' && target === 'claude-code') scenario(family, 'update', target, 'collected-source-change');
      if (target === 'claude-code') scenario(family, 'organize', target, 'explicit-local-plan');
      scenario(family, 'rm', target, 'native-removal');
    }
    scenario(family, 'organize', 'cursor,claude-code', 'duplicate-plan-preserves-content');
    if (family === 'agents' || family === 'commands') for (const target of ['codex', 'claude-code']) scenario(family, 'sync', target, 'resource-bundle-roundtrip');
    if (family === 'commands') {
      scenario(family, 'migrate', 'codex', 'central-skill-original-preserved'); scenario(family, 'migrate', 'antigravity', 'legacy-workflow-to-skill');
    }
    if (family === 'skills') for (const mode of ['copy', 'link', 'move']) scenario(family, 'migrate', 'codex', mode);
    scenario(family, 'rm', 'central', 'remove-owned-resource');
  }
  return definitions;
}
