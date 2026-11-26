import path from 'node:path';
import { makeBoundContextId } from '../core/sync-state.js';
import { parseCommandMeta } from './command-meta.js';

/** Bind a native command's Markdown and resource paths, including paths not created yet. */
export async function makeCommandContextId(params: {
  target: string;
  scope: string;
  projectRoot?: string;
  commandsDir: string;
  name: string;
}): Promise<string> {
  const mdPath = path.join(params.commandsDir, `${params.name}.md`);
  const resources = (await parseCommandMeta(mdPath)).resources ?? [];
  const resourcePaths = [params.name, ...resources]
    .map((resource) => path.normalize(resource))
    .filter((resource) => !resource.split(path.sep).includes('.git'))
    .map((resource) => path.join(params.commandsDir, resource));
  return makeBoundContextId({
    ...params,
    destination: mdPath,
    additionalDestinations: resourcePaths,
    bindingVersion: 2,
  });
}
