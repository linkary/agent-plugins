import { describe, expect, it } from 'bun:test';
import {
  canonicalRuleIdFromPath,
  computeCanonicalRuleHash,
  computeRuleContentHash,
  getRuleCapability,
  parseRuleToCanonical,
  selectPreferredRulePathsForTarget,
  serializeCanonicalRule,
} from '../src/util/rule-transform.js';

describe('rule-transform', () => {
  it('maps target capabilities for rules', () => {
    expect(getRuleCapability('cursor')).toEqual({
      kind: 'prompt',
      format: 'cursor-mdc',
      extension: '.mdc',
    });
    expect(getRuleCapability('claude-code')).toEqual({
      kind: 'prompt',
      format: 'claude-md',
      extension: '.md',
    });
    expect(getRuleCapability('codex').kind).toBe('exec');
    expect(getRuleCapability('opencode').kind).toBe('unsupported');
  });

  it('converts cursor mdc rule to claude md shape', () => {
    const source = `---
description: TypeScript style guide
globs:
  - src/**/*.ts
alwaysApply: true
---
# TypeScript
Use strict mode.
`;
    const canonical = parseRuleToCanonical('coding/typescript.mdc', source);
    expect(canonical.id).toBe('coding/typescript');
    expect(canonical.paths).toEqual(['src/**/*.ts']);
    expect(canonical.alwaysApply).toBe(true);

    const out = serializeCanonicalRule(canonical, 'claude-md');
    expect(out.relativePath).toBe('coding/typescript.md');
    expect(out.content).toContain('ap_id: coding/typescript');
    expect(out.content).toContain('paths:');
    expect(out.content).not.toContain('globs:');
  });

  it('converts claude md rule to cursor mdc shape', () => {
    const source = `---
description: Web style guide
paths:
  - web/**
---
# Web
Prefer semantic HTML.
`;
    const canonical = parseRuleToCanonical('web/style.md', source);
    expect(canonical.id).toBe('web/style');
    expect(canonical.paths).toEqual(['web/**']);

    const out = serializeCanonicalRule(canonical, 'cursor-mdc');
    expect(out.relativePath).toBe('web/style.mdc');
    expect(out.content).toContain('globs:');
    expect(out.content).not.toContain('paths:');
  });

  it('emits Qoder native activation instead of Cursor metadata and round-trips glob arrays', () => {
    const source = parseRuleToCanonical('api/style.mdc', '---\ndescription: API conventions\nalwaysApply: false\nglobs:\n  - src/api/**\n  - "**/*.test.ts"\n---\nUse validation.\n', 'cursor');
    const output = serializeCanonicalRule(source, 'qoder-md');
    expect(output.content).toContain('trigger: glob\nglob:');
    expect(output.content).not.toContain('alwaysApply:');
    expect(output.content).not.toContain('globs:');
    expect(output.lossy).toBe(false);
    for (const target of ['qoder', 'qodercli'] as const) {
      const restored = parseRuleToCanonical(output.relativePath, output.content, target);
      expect(restored.activation).toBe('glob');
      expect(restored.paths).toEqual(['src/api/**', '**/*.test.ts']);
      expect(computeCanonicalRuleHash(restored)).toBe(computeCanonicalRuleHash(source));
    }
    const cursor = serializeCanonicalRule(source, 'cursor-mdc');
    expect(cursor.content).toContain('alwaysApply: false');
    expect(cursor.content).toContain('globs:');
    expect(cursor.content).not.toContain('trigger:');
  });

  it('parses native Qoder glob lists without splitting brace-pattern commas', () => {
    const rule = parseRuleToCanonical('native.md', '---\ntrigger: glob\nglob:\n  - "src/**/*.{ts,tsx}"\n  - "tests/**"\n---\nNative rule\n', 'qodercli');
    expect(rule.activation).toBe('glob');
    expect(rule.paths).toEqual(['src/**/*.{ts,tsx}', 'tests/**']);
    expect(rule.extra).toEqual({});
  });

  it('preserves explicit Qoder activation, including a manual rule with a description', () => {
    for (const activation of ['always_on', 'manual', 'model_decision'] as const) {
      const rule = parseRuleToCanonical('activation.md', `---\ntrigger: ${activation}\ndescription: A contextual explanation\n---\nRule body\n`, 'qodercli');
      const output = serializeCanonicalRule(rule, 'qoder-md');
      expect(output.content).toContain(`trigger: ${activation}`);
      expect(output.content).not.toContain('alwaysApply:');
      expect(output.lossy).toBe(false);
      expect(computeCanonicalRuleHash(parseRuleToCanonical(output.relativePath, output.content, 'qodercli'))).toBe(computeCanonicalRuleHash(rule));
    }
  });

  it('uses current Qoder native defaults and explicit activation priority independently of Cursor', () => {
    for (const target of ['qoder', 'qodercli'] as const) {
      expect(parseRuleToCanonical('note.md', '---\ndescription: A useful explanation\n---\nRule\n', target).activation).toBe('always_on');
      for (const field of ['paths', 'globs', 'glob']) {
        expect(parseRuleToCanonical('manual.md', `---\ndescription: Manual rule\nalwaysApply: false\n${field}: src/**\n---\nRule\n`, target).activation).toBe('manual');
      }
      expect(parseRuleToCanonical('paths.md', '---\npaths: src/**\n---\nRule\n', target).activation).toBe('glob');
      expect(parseRuleToCanonical('explicit.md', '---\ntrigger: glob\nalwaysApply: false\nglob: src/**\n---\nRule\n', target).activation).toBe('glob');
    }
    expect(parseRuleToCanonical('cursor.mdc', '---\nalwaysApply: false\nglobs: src/**\n---\nRule\n', 'cursor').activation).toBe('glob');
    expect(parseRuleToCanonical('cursor.mdc', '---\ndescription: Useful explanation\n---\nRule\n', 'cursor').activation).toBe('model_decision');
  });

  it('selects preferred extension by target format', () => {
    const names = [
      'coding/typescript.md',
      'coding/typescript.mdc',
      'web/react.md',
      'web/react.mdc',
      'ops/runbook.md',
    ];

    expect(selectPreferredRulePathsForTarget(names, 'cursor-mdc')).toEqual([
      'coding/typescript.mdc',
      'ops/runbook.md',
      'web/react.mdc',
    ]);

    expect(selectPreferredRulePathsForTarget(names, 'claude-md')).toEqual([
      'coding/typescript.md',
      'ops/runbook.md',
      'web/react.md',
    ]);
  });

  it('normalizes canonical ids and hashes transformed content', () => {
    expect(canonicalRuleIdFromPath('a/b/c.mdc')).toBe('a/b/c');
    expect(canonicalRuleIdFromPath('a\\b\\c.md')).toBe('a/b/c');
    const hashA = computeRuleContentHash('alpha');
    const hashB = computeRuleContentHash('alpha');
    const hashC = computeRuleContentHash('beta');
    expect(hashA).toBe(hashB);
    expect(hashA).not.toBe(hashC);
  });

  it('hashes canonical rules independent of path order', () => {
    const a = parseRuleToCanonical(
      'web/style.md',
      `---
paths:
  - web/**
  - src/**
---
body
`,
    );
    const b = parseRuleToCanonical(
      'web/style.mdc',
      `---
globs:
  - src/**
  - web/**
---
body
`,
    );
    expect(computeCanonicalRuleHash(a)).toBe(computeCanonicalRuleHash(b));
  });

  it('writes Antigravity activation and flat filenames without changing canonical ids', () => {
    const rule = parseRuleToCanonical('coding/typescript.mdc', '---\nglobs: "src/**/*.ts, tests/**/*.ts"\nalwaysApply: false\n---\nUse types\n');
    const out = serializeCanonicalRule(rule, 'antigravity-md');
    expect(out.lossy).toBe(false);
    expect(out.relativePath).toBe('coding%2Ftypescript.md');
    expect(out.content).toContain('trigger: glob');
    expect(out.content).toContain('globs:');
    expect(out.content).not.toContain('alwaysApply:');
    const restored = parseRuleToCanonical(out.relativePath, out.content, 'antigravity');
    expect(restored.id).toBe('coding/typescript');
    expect(restored.paths).toEqual(['src/**/*.ts', 'tests/**/*.ts']);
    expect(computeCanonicalRuleHash(restored)).toBe(computeCanonicalRuleHash(rule));
  });

  it('reports manual and model-decision conversion loss for Claude', () => {
    const manual = parseRuleToCanonical('manual.md', '---\ntrigger: manual\n---\nRelease checklist\n', 'antigravity');
    const out = serializeCanonicalRule(manual, 'claude-md');
    expect(out.lossy).toBe(true);
    expect(out.lossyReasons).toContain('Claude rules cannot preserve manual activation');
  });

  it('rejects invalid native Antigravity frontmatter', () => {
    expect(() => parseRuleToCanonical('wrong.md', '---\ntrigger: alwaysOn\n---\nRule\n', 'antigravity')).toThrow('trigger');
    expect(() => parseRuleToCanonical('wrong.md', '---\ntrigger: glob\n---\nRule\n', 'antigravity')).toThrow('globs');
  });

  it('preserves multiline YAML descriptions and quoted pattern lists', () => {
    const rule = parseRuleToCanonical('types.mdc', '---\ndescription: |\n  First line.\n  Second line.\nglobs: ["src/**/*.{ts,tsx}", "tests/**"]\nalwaysApply: false\n---\nRule\n');
    expect(rule.description).toBe('First line.\nSecond line.\n');
    expect(rule.paths).toEqual(['src/**/*.{ts,tsx}', 'tests/**']);
    const result = serializeCanonicalRule(rule, 'antigravity-md');
    const restored = parseRuleToCanonical(result.relativePath, result.content, 'antigravity');
    expect(restored.description).toBe(rule.description);
    expect(restored.paths).toEqual(rule.paths);
    expect(computeCanonicalRuleHash(restored)).toBe(computeCanonicalRuleHash(rule));
  });

  it('rejects complex metadata and duplicate YAML keys instead of dropping them', () => {
    expect(() => parseRuleToCanonical('complex.md', '---\ncustom:\n  nested: value\n---\nRule\n')).toThrow('metadata');
    expect(() => parseRuleToCanonical('duplicate.md', '---\ndescription: first\ndescription: second\n---\nRule\n')).toThrow('YAML');
  });
});
