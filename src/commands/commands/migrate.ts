import fs from 'node:fs/promises';
import path from 'node:path';
import { parseDocument } from 'yaml';
import { listCentralCommands, type CommandEntry as CentralCommandEntry } from '../../core/command-store.js';
import { getCentralCommandsDir, getCentralSkillsDir } from '../../util/apg-paths.js';
import { parseCommandMetaFromContent } from '../../util/command-meta.js';
import { copyDir } from '../../util/copy-dir.js';
import { pathExists } from '../../util/fs-utils.js';
import { resolveAdapter, type TargetId } from '../../targets/adapters.js';
import type { ParsedFlags } from '../../util/options.js';
import type { CliRunContext } from '../../runner/cli.js';

const MIGRATION_TARGETS = new Set<TargetId>(['antigravity', 'cursor', 'codex', 'claude-code']);
const COMMON_METADATA = new Set(['name', 'description', 'resources', 'tags']);

function resourcePath(root: string, resource: string): string {
  if (path.isAbsolute(resource) || resource.split(/[\\/]/).includes('..')) {
    throw new Error(`Unsafe command resource path: ${resource}`);
  }
  const resolved = path.resolve(root, resource);
  if (resolved === root || !resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error(`Unsafe command resource path: ${resource}`);
  }
  return resolved;
}

type Migration = {
  command: CentralCommandEntry;
  name: string;
  content: string;
  resources: { source: string; relative: string }[];
  destination: string;
};

/** Convert central commands into genuine skill packages; original commands remain intact. */
export async function cmdCommandsMigrate(positionals: string[], flags: ParsedFlags, _ctx: CliRunContext): Promise<number> {
  const target = typeof flags.target === 'string' ? resolveAdapter(flags.target) : null;
  if (!target || !MIGRATION_TARGETS.has(target.id)) {
    process.stderr.write('Choose one migration metadata target with --target antigravity|cursor|codex|claude-code. Migration writes central skills; use skills sync afterwards.\n');
    return 1;
  }
  if (positionals.length === 0 && flags.all !== true) {
    process.stderr.write('Specify command names or --all to migrate central commands to skills.\n');
    return 1;
  }
  if (flags.name !== undefined && (typeof flags.name !== 'string' || positionals.length !== 1)) {
    process.stderr.write('--name requires exactly one command.\n');
    return 1;
  }
  try {
    await fs.stat(getCentralCommandsDir());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      process.stderr.write(`Cannot read central commands: ${(error as Error).message}\n`);
      return 1;
    }
    process.stderr.write(positionals.length ? `Central command(s) not found: ${positionals.join(', ')}\n` : 'No central commands to migrate.\n');
    return positionals.length ? 1 : 0;
  }
  const commands = await listCentralCommands();
  const selected = positionals.length ? commands.filter((command) => positionals.includes(command.name)) : commands;
  const missing = positionals.filter((name) => !commands.some((command) => command.name === name));
  if (missing.length) {
    process.stderr.write(`Central command(s) not found: ${missing.join(', ')}\n`);
    return 1;
  }
  const dryRun = flags['dry-run'] === true;
  const force = flags.force === true;
  const migrations: Migration[] = [];
  try {
    for (const command of selected) {
      const name = typeof flags.name === 'string' ? flags.name : command.name;
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || name.length > 64) {
        throw new Error(`Skill name must use lowercase letters, numbers and single hyphens (max 64): ${name}. Use --name for a single command.`);
      }
      const original = await fs.readFile(command.mdPath, 'utf8');
      const meta = parseCommandMetaFromContent(original);
      const frontmatter = original.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
      let metadata: Record<string, unknown> = {};
      if (frontmatter) {
        const document = parseDocument(frontmatter[1]!);
        if (document.errors.length) throw new Error(`Invalid YAML in ${command.name}: ${document.errors[0]!.message}`);
        const parsed = document.toJSON();
        if (parsed !== null && (typeof parsed !== 'object' || Array.isArray(parsed))) throw new Error(`Frontmatter must be a YAML mapping: ${command.name}`);
        metadata = parsed ?? {};
      } else if (original.startsWith('---\n') || original.startsWith('---\r\n')) {
        throw new Error(`Unclosed YAML frontmatter: ${command.name}`);
      }
      if (metadata.description !== undefined && typeof metadata.description !== 'string') throw new Error(`Skill description must be a string: ${command.name}`);
      if (metadata.resources !== undefined && (!Array.isArray(metadata.resources) || metadata.resources.some((resource: unknown) => typeof resource !== 'string'))) {
        throw new Error(`Command resources must be a list of relative paths: ${command.name}`);
      }
      const lost = Object.keys(metadata).filter((key) => !COMMON_METADATA.has(key));
      if (lost.length) {
        process.stderr.write(`Metadata not carried into ${target.id} skill ${name}: ${lost.join(', ')}.\n`);
        if (!force) throw new Error('Use --force only after reviewing the metadata loss.');
      }
      const destination = path.join(getCentralSkillsDir(), name);
      if (await pathExists(destination) && !force) throw new Error(`Skill already exists: ${name}. Use --force to replace it.`);
      const description = typeof metadata.description === 'string'
        ? metadata.description.trim() || `Run the ${name} workflow.`
        : meta.description?.trim() || `Run the ${name} workflow.`;
      const invocation = target.id === 'cursor' || target.id === 'claude-code' ? 'disable-model-invocation: true\n' : '';
      const body = original.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n)?/, '').trim();
      const content = `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n${invocation}---\n\n${body}\n`;
      const resources: Migration['resources'] = [];
      if (command.form === 'directory') {
        for (const entry of await fs.readdir(command.path, { withFileTypes: true })) {
          if (entry.name === path.basename(command.mdPath) || entry.name === '.git') continue;
          resources.push({ source: path.join(command.path, entry.name), relative: entry.name });
        }
      } else {
        const root = path.resolve(getCentralCommandsDir());
        for (const relative of (metadata.resources as string[] | undefined) ?? []) {
          if (relative.split(/[\\/]/).includes('.git')) continue;
          resources.push({ source: resourcePath(root, relative), relative });
        }
      }
      for (const resource of resources) {
        resourcePath(path.resolve(destination), resource.relative);
        if (resource.relative === 'SKILL.md' || (target.id === 'codex' && /^(agents|agents[\\/]openai\.yaml)$/.test(resource.relative))) {
          throw new Error(`Resource collides with generated skill metadata: ${resource.relative}`);
        }
        await fs.stat(resource.source);
      }
      migrations.push({ command, name, content, resources, destination });
    }
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    return 1;
  }
  for (const migration of migrations) {
    if (dryRun) {
      process.stdout.write(`[dry-run] migrate ${migration.command.name} -> ${migration.destination} (${target.id} metadata)\n`);
      continue;
    }
    await fs.mkdir(getCentralSkillsDir(), { recursive: true });
    const staging = await fs.mkdtemp(path.join(getCentralSkillsDir(), '.migrate-'));
    const backup = `${staging}.previous`;
    let backedUp = false;
    try {
      await fs.writeFile(path.join(staging, 'SKILL.md'), migration.content);
      for (const resource of migration.resources) {
        const destination = path.join(staging, resource.relative);
        const stat = await fs.stat(resource.source);
        if (stat.isDirectory()) await copyDir(resource.source, destination, { ignoreNames: ['.git'] });
        else {
          await fs.mkdir(path.dirname(destination), { recursive: true });
          await fs.copyFile(resource.source, destination);
        }
      }
      if (target.id === 'codex') {
        await fs.mkdir(path.join(staging, 'agents'), { recursive: true });
        await fs.writeFile(path.join(staging, 'agents', 'openai.yaml'), 'policy:\n  allow_implicit_invocation: false\n');
      }
      if (await pathExists(migration.destination)) {
        await fs.rename(migration.destination, backup);
        backedUp = true;
      }
      await fs.rename(staging, migration.destination);
      if (backedUp) await fs.rm(backup, { recursive: true, force: true });
      process.stdout.write(`Migrated: ${migration.command.name} -> central skill ${migration.name} (original retained)\n`);
    } catch (error) {
      if (backedUp && !(await pathExists(migration.destination))) await fs.rename(backup, migration.destination);
      process.stderr.write(`Migration failed for ${migration.name}: ${(error as Error).message}\n`);
      return 1;
    } finally {
      await fs.rm(staging, { recursive: true, force: true });
    }
  }
  return 0;
}
