import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { resolvePathIdentity } from './path-identity.js';

export type SkillRelocationInput = { name: string; sourcePath: string; destinationPath: string };
export type SkillRelocationMode = 'link' | 'copy' | 'move';

type PackageSnapshot = {
  identity: string;
  hash: string;
  device: number;
  inode: number;
  rootLink?: string;
  internalAbsoluteLinks: string[];
  absoluteLinkTargets: string[];
};

export type SkillRelocationEntry = SkillRelocationInput & {
  source: PackageSnapshot;
  destinationIdentity: string;
  destination?: PackageSnapshot;
};

export type SkillRelocationPlan = { entries: SkillRelocationEntry[] };
export type SkillRelocationResult = {
  entries: Array<SkillRelocationInput & {
    status: 'migrated' | 'already-shared' | 'copied';
    backupPath?: string;
  }>;
};

async function lstatIfPresent(filePath: string) {
  try { return await fs.lstat(filePath); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function containsPath(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

/** Hash the complete package without following nested links or excluding metadata directories. */
async function snapshotPackage(packagePath: string): Promise<PackageSnapshot> {
  const rootEntry = await fs.lstat(packagePath);
  const identity = await fs.realpath(packagePath);
  const rootStat = await fs.stat(identity);
  if (!rootStat.isDirectory()) throw new Error('Skill package must be a directory: ' + packagePath);
  const skillFile = await fs.stat(path.join(identity, 'SKILL.md')).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  });
  if (!skillFile?.isFile()) throw new Error('Skill package requires a readable SKILL.md file: ' + packagePath);

  const hash = crypto.createHash('sha256');
  const internalAbsoluteLinks: string[] = [];
  const absoluteLinkTargets: string[] = [];
  const add = (...parts: string[]) => hash.update(JSON.stringify(parts) + '\n');
  async function visit(entryPath: string, relative: string): Promise<void> {
    const stat = await fs.lstat(entryPath);
    if (stat.isSymbolicLink()) {
      const target = await fs.readlink(entryPath);
      const resolved = path.resolve(path.dirname(entryPath), target);
      if (!path.isAbsolute(target) && !containsPath(identity, resolved)) {
        throw new Error('Relative resource symlink leaves its skill package and cannot be relocated safely: ' + entryPath);
      }
      if (path.isAbsolute(target)) {
        absoluteLinkTargets.push(resolved);
        let physicalTarget = resolved;
        try { physicalTarget = await resolvePathIdentity(resolved); }
        catch (error) {
          // A link can be dangling or circular; relocation preserves the link itself.
          if (!['ENOENT', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
        }
        absoluteLinkTargets.push(physicalTarget);
        if (containsPath(identity, physicalTarget) || containsPath(path.resolve(packagePath), resolved)) internalAbsoluteLinks.push(relative);
      }
      add('link', relative, target);
    } else if (stat.isDirectory()) {
      add('directory', relative, String(stat.mode & 0o777));
      const children = (await fs.readdir(entryPath)).sort();
      for (const child of children) await visit(path.join(entryPath, child), path.join(relative, child));
    } else if (stat.isFile()) {
      add('file', relative, String(stat.mode & 0o777), crypto.createHash('sha256').update(await fs.readFile(entryPath)).digest('hex'));
    } else {
      throw new Error('Unsupported special file in skill package: ' + entryPath);
    }
  }
  await visit(identity, '');
  return {
    identity,
    hash: 'sha256:' + hash.digest('hex'),
    device: rootStat.dev,
    inode: rootStat.ino,
    rootLink: rootEntry.isSymbolicLink() ? await fs.readlink(packagePath) : undefined,
    internalAbsoluteLinks,
    absoluteLinkTargets,
  };
}

export async function planSkillRelocation(inputs: SkillRelocationInput[]): Promise<SkillRelocationPlan> {
  const entries: SkillRelocationEntry[] = [];
  const physicalSources = new Map<string, SkillRelocationEntry>();
  const destinations = new Map<string, SkillRelocationEntry>();
  for (const input of inputs) {
    if (!input.name || input.name === '.' || input.name === '..' || /[/\\]/.test(input.name)) {
      throw new Error('Invalid skill relocation name: ' + input.name);
    }
    const sourcePath = path.resolve(input.sourcePath);
    const destinationPath = path.resolve(input.destinationPath);
    const source = await snapshotPackage(sourcePath);
    const destinationIdentity = await resolvePathIdentity(destinationPath);
    if (source.identity !== destinationIdentity && (
      containsPath(source.identity, destinationIdentity) || containsPath(destinationIdentity, source.identity)
    )) throw new Error('Skill source and destination overlap: ' + sourcePath + ' -> ' + destinationPath);
    const destinationEntry = await lstatIfPresent(destinationPath);
    const destination = destinationEntry ? await snapshotPackage(destinationPath) : undefined;
    if (destination && destination.hash !== source.hash) {
      throw new Error('Shared skill already exists with different content: ' + destinationPath);
    }
    const entry: SkillRelocationEntry = { name: input.name, sourcePath, destinationPath, source, destinationIdentity, destination };
    const previousDestination = destinations.get(destinationIdentity);
    if (previousDestination && (previousDestination.name !== input.name || previousDestination.source.hash !== source.hash)) {
      throw new Error('Different skill packages share a relocation destination: ' + previousDestination.sourcePath + ' and ' + sourcePath);
    }
    const sourceKey = source.identity + '\0' + destinationIdentity;
    const previousSource = physicalSources.get(sourceKey);
    if (previousSource) {
      if (previousSource.name !== input.name) throw new Error('Different skill names refer to the same package: ' + sourcePath);
      continue;
    }
    for (const previous of entries) {
      if (previous.source.identity !== source.identity && (
        containsPath(previous.source.identity, source.identity) || containsPath(source.identity, previous.source.identity)
      )) throw new Error('Selected skill sources overlap: ' + previous.sourcePath + ' and ' + sourcePath);
      if (previous.source.identity === source.identity && previous.destinationIdentity !== destinationIdentity) {
        throw new Error('One skill package has multiple relocation destinations: ' + sourcePath);
      }
      if (previous.destinationIdentity !== destinationIdentity && (
        containsPath(previous.destinationIdentity, destinationIdentity) || containsPath(destinationIdentity, previous.destinationIdentity)
      )) throw new Error('Selected skill destinations overlap: ' + previous.destinationPath + ' and ' + destinationPath);
    }
    physicalSources.set(sourceKey, entry);
    destinations.set(destinationIdentity, entry);
    entries.push(entry);
  }
  return { entries };
}

function sameSnapshot(previous: PackageSnapshot, current: PackageSnapshot): boolean {
  return previous.identity === current.identity && previous.hash === current.hash &&
    previous.device === current.device && previous.inode === current.inode && previous.rootLink === current.rootLink;
}

async function verifyPlan(plan: SkillRelocationPlan): Promise<void> {
  for (const entry of plan.entries) {
    if (!sameSnapshot(entry.source, await snapshotPackage(entry.sourcePath))) {
      throw new Error('Skill source changed after migration preview: ' + entry.sourcePath);
    }
    if (await resolvePathIdentity(entry.destinationPath) !== entry.destinationIdentity) {
      throw new Error('Shared destination changed after migration preview: ' + entry.destinationPath);
    }
    const exists = await lstatIfPresent(entry.destinationPath);
    if (entry.destination) {
      if (!exists || !sameSnapshot(entry.destination, await snapshotPackage(entry.destinationPath))) {
        throw new Error('Shared destination changed after migration preview: ' + entry.destinationPath);
      }
    } else if (exists) throw new Error('Shared destination was created after migration preview: ' + entry.destinationPath);
  }
}

type AcquiredLock = { filePath: string; handle: Awaited<ReturnType<typeof fs.open>> };
async function acquireLocks(plan: SkillRelocationPlan): Promise<AcquiredLock[]> {
  const paths = [...new Set(plan.entries.flatMap((entry) => [entry.source.identity, entry.destinationIdentity]))].sort();
  const locks: AcquiredLock[] = [];
  try {
    for (const identity of paths) {
      await fs.mkdir(path.dirname(identity), { recursive: true });
      const filePath = identity + '.ap-migrate.lock';
      let handle;
      try { handle = await fs.open(filePath, 'wx', 0o600); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          throw new Error('Skill relocation is already running. Lock file: ' + filePath + '. After an abnormal exit, confirm no migration is running before removing it.', { cause: error });
        }
        throw error;
      }
      locks.push({ filePath, handle });
      await handle.writeFile(String(process.pid) + '\n');
    }
    return locks;
  } catch (error) {
    await releaseLocks(locks);
    throw error;
  }
}

async function releaseLocks(locks: AcquiredLock[]): Promise<void> {
  for (const lock of locks.reverse()) {
    await lock.handle.close();
    await fs.rm(lock.filePath, { force: true });
  }
}

type SourceReplacement = { sourcePath: string; backupPath: string; linkTarget?: string; originalRootLink?: string };

/** AP migrations are serialized; native clients do not participate in these locks. */
export async function executeSkillRelocation(
  plan: SkillRelocationPlan,
  options: { mode: SkillRelocationMode },
): Promise<SkillRelocationResult> {
  if (!['link', 'copy', 'move'].includes(options.mode)) throw new Error('Invalid skill relocation mode: ' + options.mode);
  await verifyPlan(plan);
  if (options.mode === 'move') {
    const removedRoots = plan.entries.filter((entry) => entry.source.identity !== entry.destinationIdentity)
      .flatMap((entry) => [entry.sourcePath, ...entry.source.rootLink === undefined ? [entry.source.identity] : []]);
    const unsafe = plan.entries.find((entry) => entry.source.absoluteLinkTargets.some((target) => removedRoots.some((root) => containsPath(root, target))));
    if (unsafe) throw new Error('Move mode would break an absolute resource symlink inside the source package: ' + unsafe.sourcePath);
  }
  const locks = await acquireLocks(plan);
  const stages = new Map<string, { root: string; packagePath: string }>();
  const committed = new Map<string, PackageSnapshot>();
  const replacements: SourceReplacement[] = [];
  const results: SkillRelocationResult['entries'] = [];
  try {
    await verifyPlan(plan);
    for (const entry of plan.entries) {
      if (entry.destination || stages.has(entry.destinationIdentity)) continue;
      const root = await fs.mkdtemp(path.join(path.dirname(entry.destinationIdentity), '.' + path.basename(entry.destinationIdentity) + '.ap-migrate-stage-'));
      const packagePath = path.join(root, 'package');
      stages.set(entry.destinationIdentity, { root, packagePath });
      await fs.cp(entry.source.identity, packagePath, {
        recursive: true, dereference: false, verbatimSymlinks: true, preserveTimestamps: true,
        force: false, errorOnExist: true,
      });
      if ((await snapshotPackage(packagePath)).hash !== entry.source.hash) {
        throw new Error('Skill package verification failed after copy: ' + entry.sourcePath);
      }
    }
    await verifyPlan(plan);
    for (const [identity, stage] of stages) {
      if (await lstatIfPresent(identity)) throw new Error('Shared destination was created while migrating: ' + identity);
      // rename is atomic under the AP lock; there is no portable directory CAS against unrelated clients.
      await fs.rename(stage.packagePath, identity);
      committed.set(identity, await snapshotPackage(identity));
    }
    for (const entry of plan.entries) {
      if (entry.source.identity === entry.destinationIdentity) {
        results.push({ name: entry.name, sourcePath: entry.sourcePath, destinationPath: entry.destinationPath, status: 'already-shared' });
        continue;
      }
      if (!sameSnapshot(entry.source, await snapshotPackage(entry.sourcePath))) {
        throw new Error('Skill source changed while migrating: ' + entry.sourcePath);
      }
      if ((await snapshotPackage(entry.destinationPath)).hash !== entry.source.hash) {
        throw new Error('Shared destination changed while migrating: ' + entry.destinationPath);
      }
      if (options.mode === 'copy') {
        results.push({ name: entry.name, sourcePath: entry.sourcePath, destinationPath: entry.destinationPath, status: 'copied' });
        continue;
      }
      const backupsRoot = path.join(path.dirname(entry.sourcePath), '.ap-migrate-backups');
      await fs.mkdir(backupsRoot, { recursive: true });
      const backupDirectory = await fs.mkdtemp(path.join(backupsRoot, 'backup-'));
      const backupPath = path.join(backupDirectory, path.basename(entry.sourcePath));
      await fs.rename(entry.sourcePath, backupPath);
      const replacement: SourceReplacement = { sourcePath: entry.sourcePath, backupPath, originalRootLink: entry.source.rootLink };
      replacements.push(replacement);
      if (entry.source.rootLink !== undefined && !path.isAbsolute(entry.source.rootLink)) {
        // Moving a relative root link deeper into the backup tree changes its base.
        // Preserve readable backup access while retaining the original spelling for rollback.
        const temporaryLink = backupPath + '.link-' + crypto.randomUUID();
        try {
          await fs.symlink(path.relative(await fs.realpath(backupDirectory), entry.source.identity), temporaryLink, 'dir');
          await fs.rename(temporaryLink, backupPath);
        } finally { await fs.rm(temporaryLink, { force: true }); }
      }
      if (options.mode === 'link') {
        const linkTarget = path.relative(await fs.realpath(path.dirname(entry.sourcePath)), entry.destinationIdentity);
        await fs.symlink(linkTarget, entry.sourcePath, 'dir');
        replacement.linkTarget = linkTarget;
      }
      results.push({ name: entry.name, sourcePath: entry.sourcePath, destinationPath: entry.destinationPath, status: 'migrated', backupPath });
    }
    return { entries: results };
  } catch (error) {
    const rollbackErrors: string[] = [];
    for (const replacement of replacements.reverse()) {
      try {
        const current = await lstatIfPresent(replacement.sourcePath);
        if (current) {
          if (!current.isSymbolicLink() || replacement.linkTarget === undefined || await fs.readlink(replacement.sourcePath) !== replacement.linkTarget) {
            throw new Error('Source path is occupied; original retained at ' + replacement.backupPath);
          }
          await fs.unlink(replacement.sourcePath);
        }
        if (replacement.originalRootLink !== undefined) {
          await fs.symlink(replacement.originalRootLink, replacement.sourcePath, 'dir');
          await fs.unlink(replacement.backupPath);
        } else {
          await fs.rename(replacement.backupPath, replacement.sourcePath);
        }
      } catch (rollbackError) { rollbackErrors.push((rollbackError as Error).message); }
    }
    if (rollbackErrors.length === 0) {
      for (const [identity, snapshot] of committed) {
        try {
          if (sameSnapshot(snapshot, await snapshotPackage(identity))) await fs.rm(identity, { recursive: true });
        } catch { /* An externally changed shared copy is retained. */ }
      }
    }
    if (rollbackErrors.length) {
      throw new Error((error as Error).message + '; recovery required: ' + rollbackErrors.join('; '), { cause: error });
    }
    throw error;
  } finally {
    for (const stage of stages.values()) await fs.rm(stage.root, { recursive: true, force: true });
    await releaseLocks(locks);
  }
}
