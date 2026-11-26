import { getSyncStatePath } from '../util/apg-paths.js';
import { pathExists, readJsonFile, writeJsonFileAtomic } from '../util/fs-utils.js';
import { resolvePathIdentity } from '../util/path-identity.js';

export type SyncedItemRecord = { hash: string; syncedAt: string };

export type SyncStateV1 = {
  version: 1;
  contexts: Record<
    string,
    {
      skills: Record<string, SyncedItemRecord>;
      agents?: Record<string, SyncedItemRecord>;
      commands?: Record<string, SyncedItemRecord>;
      rules?: Record<string, SyncedItemRecord>;
      mcp?: Record<string, SyncedItemRecord>;
    }
  >;
};

function emptyState(): SyncStateV1 {
  return { version: 1, contexts: {} };
}

export function makeContextId(params: { target: string; scope: string; projectRoot?: string }): string {
  const base = `${params.target}:${params.scope}`;
  if (!params.projectRoot) return base;
  return `${base}:${encodeURIComponent(params.projectRoot)}`;
}

/** New bindings never borrow a baseline from a different physical destination. */
export async function makeBoundContextId(params: {
  target: string;
  scope: string;
  projectRoot?: string;
  destination: string;
  additionalDestinations?: string[];
  bindingVersion?: number;
}): Promise<string> {
  const identity = await resolvePathIdentity(params.destination);
  const relatedIdentities = params.additionalDestinations === undefined
    ? undefined
    : await Promise.all([...new Set(params.additionalDestinations)].sort().map(resolvePathIdentity));
  const binding = relatedIdentities === undefined ? identity : JSON.stringify([identity, ...relatedIdentities]);
  return `${makeContextId(params)}:binding-${params.bindingVersion ?? 1}:${encodeURIComponent(binding)}`;
}

/** Discard both pre-binding and bound histories when an item is removed. */
export function clearSyncItemForContext(state: SyncStateV1, params: {
  target: string;
  scope: string;
  projectRoot?: string;
  resource: 'skills' | 'agents' | 'commands' | 'rules' | 'mcp';
  name: string;
}): void {
  const base = makeContextId(params);
  for (const [key, context] of Object.entries(state.contexts)) {
    if (key === base || key.startsWith(`${base}:binding-`)) delete context[params.resource]?.[params.name];
  }
}

export async function loadSyncState(): Promise<SyncStateV1> {
  const filePath = getSyncStatePath();
  if (!(await pathExists(filePath))) return emptyState();
  try {
    const parsed = await readJsonFile<SyncStateV1>(filePath);
    if (parsed?.version === 1 && parsed.contexts) return parsed;
  } catch {
    // ignore
  }
  return emptyState();
}

export async function saveSyncState(state: SyncStateV1): Promise<void> {
  await writeJsonFileAtomic(getSyncStatePath(), state);
}
