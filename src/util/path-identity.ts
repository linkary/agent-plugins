import fs from 'node:fs/promises';
import path from 'node:path';

/** Resolve aliases even when the final destination has not been created yet. */
export async function resolvePathIdentity(filePath: string): Promise<string> {
  const absolute = path.resolve(filePath);
  try {
    return await fs.realpath(absolute);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    // A dangling link is an invalid destination, not a new directory.
    let stat;
    try {
      stat = await fs.lstat(absolute);
    } catch (statError) {
      if ((statError as NodeJS.ErrnoException).code !== 'ENOENT') throw statError;
    }
    if (stat?.isSymbolicLink()) throw error;
    const parent = path.dirname(absolute);
    if (parent === absolute) return absolute;
    return path.join(await resolvePathIdentity(parent), path.basename(absolute));
  }
}
