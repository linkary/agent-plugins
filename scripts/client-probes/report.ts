import type { ProbeCheck } from './types.js';
import type { CleanupResult } from './files.js';
import type { InstalledClient } from './inventory.js';
import { evaluateCoverage, type ProbeCaseDefinition, type CoverageSummary } from './contracts.js';
import type { ProbeNetwork } from './network.js';

export interface ClientResult {
  target: string;
  version: string;
  versionAfter: string;
  executable: string;
  binaryBefore: string;
  binaryAfter: string;
  versionChanged: boolean;
  checks: ProbeCheck[];
  notes: string[];
  cleanup: CleanupResult;
  error?: string;
  retainedJournal?: string;
  network?: ProbeNetwork['summary'];
}
export interface ProbeReport {
  schemaVersion: 2;
  runId: string;
  startedAt: string;
  finishedAt: string;
  platform: string;
  inventory: InstalledClient[];
  families: string[];
  scopes: string[];
  requestedTargets: string[];
  clients: ClientResult[];
  cases: ProbeCaseDefinition[];
  coverage?: CoverageSummary;
  notRun: Array<{ target: string; reason: string }>;
}
const cell = (s: string) => s.replaceAll('|', '\\|').replaceAll('\n', ' ');
export function reportFailed(report: ProbeReport): boolean {
  return report.clients.some(c => c.error || c.versionChanged || c.cleanup.conflicts.length || c.checks.some(v => v.failure || v.outcome === 'error'));
}
/** Completion is measured against requirements declared before execution. */
export function reportStatus(report: ProbeReport): 'failed' | 'unresolved' | 'completed' {
  if (reportFailed(report)) return 'failed';
  const coverage = reportCoverage(report);
  if (coverage.counts.failed) return 'failed';
  return coverage.complete ? 'completed' : 'unresolved';
}
export function reportCoverage(report: ProbeReport): CoverageSummary {
  const absent = new Set(report.notRun.filter(row => row.reason === 'Not installed').map(row => row.target));
  return evaluateCoverage(report.cases, report.clients.flatMap(client => client.checks), absent);
}
export function markdown(report: ProbeReport): string {
  const coverage = reportCoverage(report);
  const lines = ['# Installed client probe report', '', `Run: ${report.runId}  `, `Date: ${report.startedAt}  `, `Platform: ${report.platform}`, '',
    `Execution status: **${reportStatus(report)}**. Declared: **${coverage.expected}**; implemented: **${coverage.implemented}**; executed: **${coverage.executed}**; resolved: **${coverage.resolved}**. Missing implementations and omitted observations remain in the denominator.`, '',
    'Observations are version- and launch-mode-specific. `not-observed` is not a product-wide unsupported claim. Discovery, context injection, activation and execution are separate stages. Blocked or inconclusive checks are not passes.', ''];
  lines.push('| Coverage state | Cases |', '|---|---:|');
  for (const [state, count] of Object.entries(coverage.counts)) lines.push(`| ${state} | ${count} |`);
  if (coverage.undeclaredChecks.length) lines.push('', `Undeclared observations: ${coverage.undeclaredChecks.map(cell).join(', ')}`);
  lines.push('');
  for (const client of report.clients) {
    lines.push(`## ${client.target} — ${client.target === 'ap' ? 'harness runtime ' : ''}${client.version}`, '', `Executable: \`${client.executable}\``, '',
      `Binary SHA-256: \`${client.binaryBefore}\``, '',
      `Version changed during run: **${client.versionChanged}**. Cleanup conflicts: **${client.cleanup.conflicts.length}**.`, '');
    if (client.target === 'ap') lines.push('The version and executable above identify the harness runtime. The build receipt records the published AP version and temporary Node entry separately.', '');
    if (client.error) lines.push(`Driver error: ${client.error}`, '');
    if (client.network) lines.push(`Process network: ${cell(JSON.stringify(client.network))}`, '');
    for (const note of client.notes) lines.push(`- ${note}`);
    lines.push('', '| Family | Scope | Source | Scenario | Stage | Observation | Evidence |', '|---|---|---|---|---|---|---|');
    for (const c of client.checks) lines.push(`| ${c.family} | ${c.scope} | ${c.source} | ${cell(c.scenario)} | ${c.stage} | ${c.outcome} | ${cell(c.evidence.map(e => `${e.kind}: ${e.detail}`).join('; ') + (c.reason ? ` (${c.reason})` : ''))} |`);
    if (client.retainedJournal) lines.push('', `Cleanup journal retained: \`${client.retainedJournal}\``);
    lines.push('');
  }
  const unresolved = coverage.cases.filter(c => !['observed', 'not-observed', 'not-applicable'].includes(c.state));
  if (unresolved.length) {
    lines.push('## Unresolved declared requirements', '', '| Case | Layer | State | Required observer |', '|---|---|---|---|');
    for (const row of unresolved) lines.push(`| ${cell(row.definition.id)} | ${row.definition.layer} | ${row.state} | ${cell(row.definition.observer)} |`);
    lines.push('');
  }
  if (report.notRun.length) {
    lines.push('## Not run', '', '| Target | Reason |', '|---|---|');
    for (const row of report.notRun) lines.push(`| ${cell(row.target)} | ${cell(row.reason)} |`);
  }
  lines.push('', 'Only sanitized observations are retained. Temporary fixtures, captured requests and original configuration backups are removed after successful cleanup.', '');
  return lines.join('\n');
}
