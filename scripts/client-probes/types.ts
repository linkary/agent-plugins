export const FAMILIES = ['memory', 'rules', 'skills', 'mcp', 'commands', 'agents', 'hooks', 'plugins', 'settings', 'workflows'] as const;
export type Family = typeof FAMILIES[number];
export type Scope = 'user' | 'project';
export type Source = 'native' | 'shared' | 'legacy' | 'combined';
export type Stage = 'discovery' | 'context' | 'activation' | 'execution' | 'refresh' | 'write' | 'collect' | 'migrate' | 'validation';
export type ProbeLayer = 'native' | 'product' | 'integration';
export type Outcome = 'observed' | 'not-observed' | 'inconclusive' | 'blocked' | 'error' | 'not-applicable';

export interface Evidence {
  kind: 'catalog' | 'context' | 'hook' | 'config' | 'mcp' | 'policy' | 'behavior' | 'ui' | 'diagnostic';
  detail: string;
  paths?: string[];
  data?: Record<string, unknown>;
}

export interface ProbeCheck {
  id: string;
  family: Family;
  scope: Scope;
  source: Source;
  scenario: string;
  stage: Stage;
  outcome: Outcome;
  evidence: Evidence[];
  reason?: string;
  /** Only an actual assertion failure, not a negative discovery result. */
  failure?: boolean;
  /** Stable declared requirement; unlike id, never includes the random run ID. */
  caseId?: string;
  layer?: ProbeLayer;
  origin?: 'handwritten-native' | 'ap-output';
  target?: string;
}

export interface ProcessOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  stdin?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
}
export interface ProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
}

export interface FixtureFiles {
  write(file: string, contents: string): Promise<void>;
  append(file: string, contents: string): Promise<void>;
  /** Restore one owned file now; useful for lifecycle probes. */
  restore(file: string): Promise<void>;
  /** Add a unique key to a JSON/JSONC object without replacing unrelated settings. */
  jsonEntry(file: string, objectPath: string[], key: string, value: unknown): Promise<void>;
  /** Remove client-generated metadata under exact run-owned names, preserving other keys. */
  pruneGeneratedJsonKeys(file: string, objectPath: string[], keys: string[], options?: { removeFileIfEmpty?: boolean }): Promise<void>;
  /** Remove only client-created artifacts under a specific test-owned path. */
  trackGenerated(file: string): Promise<void>;
}

export interface McpProbe {
  name: string;
  nonce: string;
  config: { command: string; args: string[] };
  eventsPath: string;
}

export interface ProbeContext {
  target: string;
  executable: string;
  version: string;
  home: string;
  /** Canonical real path, separate from the user's repository. */
  work: string;
  root: string;
  runId: string;
  families: Family[];
  scopes: Scope[];
  files: FixtureFiles;
  run(executable: string, args: string[], options?: ProcessOptions): Promise<ProcessResult>;
  marker(label: string): string;
  skillName(label: string): string;
  mcp(label: string): McpProbe;
  hookRecorder: string;
  node: string;
  /** Only pre-existing paths belonging to this run's workspace may be tracked. */
  note(detail: string): void;
}

export interface ClientDriver {
  id: string;
  commands: string[];
  description: string;
  run(ctx: ProbeContext): Promise<ProbeCheck[]>;
}
