/** Artifact names identify one directory entry, never a path. */
export function assertArtifactName(name: string, kind: string): void {
  if (!name.trim() || name === '.' || name === '..' || /[/\\\0]/.test(name)) {
    throw new Error(`Invalid ${kind} name: ${JSON.stringify(name)}. Use a single directory name.`);
  }
}
