import path from 'node:path';
import { resolvePathIdentity } from './path-identity.js';

function containsPath(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

/** A package link must never turn a whole skills root into a replacement destination. */
export async function assertSafeSkillDestination(
  destinationPath: string,
  skillsRoots: string[],
  directoryKind = 'skills',
): Promise<void> {
  const [destination, roots] = await Promise.all([
    resolvePathIdentity(destinationPath),
    Promise.all(skillsRoots.map(resolvePathIdentity)),
  ]);
  if (roots.some((root) => containsPath(destination, root))) {
    throw new Error('Cannot replace a ' + directoryKind + ' directory or its ancestor: ' + destinationPath);
  }
}

/** Validate physical paths before deleting a package or copying into it. */
export async function assertSafeSkillReplacement(
  sourcePath: string,
  destinationPath: string,
  skillsRoots: string[],
  directoryKind = 'skills',
): Promise<void> {
  await assertSafeSkillDestination(destinationPath, skillsRoots, directoryKind);
  const [source, destination] = await Promise.all([
    resolvePathIdentity(sourcePath),
    resolvePathIdentity(destinationPath),
  ]);
  if (containsPath(source, destination) || containsPath(destination, source)) {
    throw new Error(directoryKind + ' source and destination overlap: ' + sourcePath + ' -> ' + destinationPath);
  }
}

export type SkillReplacement = { sourcePath: string; destinationPath: string };

/** Validate all replacements against every source before the first package changes. */
export async function assertSafeSkillReplacementBatch(
  replacements: SkillReplacement[],
  skillsRoots: string[],
  protectedSources: string[] = replacements.map((replacement) => replacement.sourcePath),
  directoryKind = 'skills',
): Promise<void> {
  const sources = [...new Set([...protectedSources, ...replacements.map((replacement) => replacement.sourcePath)])];
  const paths = [...new Set([...skillsRoots, ...sources, ...replacements.map((replacement) => replacement.destinationPath)])];
  const identities = new Map(await Promise.all(paths.map(async (filePath) => [filePath, await resolvePathIdentity(filePath)] as const)));
  for (const { destinationPath } of replacements) {
    const destination = identities.get(destinationPath)!;
    if (skillsRoots.some((root) => containsPath(destination, identities.get(root)!))) {
      throw new Error('Cannot replace a ' + directoryKind + ' directory or its ancestor: ' + destinationPath);
    }
    for (const sourcePath of sources) {
      const source = identities.get(sourcePath)!;
      if (containsPath(source, destination) || containsPath(destination, source)) {
        throw new Error(directoryKind + ' source and destination overlap: ' + sourcePath + ' -> ' + destinationPath);
      }
    }
  }
}
