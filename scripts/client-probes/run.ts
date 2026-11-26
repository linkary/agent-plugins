import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { FixtureTransaction } from './files.js';
import { inspectRecoveryLock } from './recovery.js';
import { runProcess, stopProbeProcesses, setProcessJournal, recoverProbeProcesses } from './process.js';
import { inventory, executable } from './inventory.js';
import { markdown, reportStatus, reportCoverage, type ClientResult, type ProbeReport } from './report.js';
import { resolveProbeNetwork } from './network.js';
import { validateCaseDefinitions, declareUnimplementedFamilies, type ProbeCaseDefinition } from './contracts.js';
import { describeNativeCases, bindNativeChecks } from './native-cases.js';
import { runProductProbes, describeProductProbes } from './product.js';
import { describeClaudeExtensions, runClaudeExtensions } from './drivers/claude-extensions.js';
import { describeQoderExtensions, runQoderExtensions } from './drivers/qoder-extensions.js';
import { describeCodexExtensions, runCodexExtensions } from './drivers/codex-extensions.js';
import { describeAgyExtensions, runAgyExtensions } from './drivers/agy-extensions.js';
import { describeIntegrations, observeProductArtifact } from './integration.js';
import { recoverClientUsage } from './usage.js';
import codex from './drivers/codex.js';
import claude from './drivers/claude.js';
import { qoderDriver as qoder } from './drivers/qoder.js';
import agy from './drivers/agy.js';
import { FAMILIES, type ClientDriver, type Family, type McpProbe, type ProbeContext, type Scope } from './types.js';

const drivers: ClientDriver[] = [codex, claude, qoder, agy];
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
class UsageError extends Error {}
const help = `Installed-client discovery probes (explicitly opt-in; normal bun test never launches clients).

  bun run test:clients --list
  bun run test:clients --plan
  bun run test:clients --target codex,claude,qodercli,agy --suite memory,rules,skills,mcp --scope project
  bun run test:clients --target codex --scope user,project --allow-user-fixtures
  bun run test:clients --recover /absolute/path/cleanup-journal.json

Options:
  --target <csv>          Installed CLI drivers to exercise; qoder aliases qodercli.
  --all                  Exercise every installed CLI for which a driver exists.
  --suite <csv>          ${FAMILIES.join(',')} (default all).
  --layer <csv>          native,product,integration (default native); integration also runs product.
  --proxy <mode/url>     system,environment,direct or proxy URL; agy defaults to system on macOS.
  --scope <csv>          project or user,project (default project).
  --allow-user-fixtures  Permit journaled temporary fixtures in real user roots.
  --output <directory>  Sanitized JSON/Markdown reports; default .client-probe-reports/.
  --list                 Inventory only; does not launch AI clients.
  --plan                 Print the coverage plan; no fixture/config changes.
  --recover <journal>    Restore a run interrupted before cleanup.
`;

function argument(argv: string[], name: string): string | undefined {
  const at = argv.indexOf(name); if (at < 0) return undefined;
  const value = argv[at + 1]; if (!value || value.startsWith('--')) throw new UsageError(`Missing value for ${name}`); return value;
}
const csv = (value: string) => [...new Set(value.split(',').map(v => v.trim()).filter(Boolean))];
async function binaryHash(file: string): Promise<string> {
  const h = createHash('sha256'); for await (const chunk of (await import('node:fs')).createReadStream(file)) h.update(chunk as Buffer); return h.digest('hex');
}
function safeError(error: unknown): string {
  // Native parsers and child protocols may include configuration values in messages.
  if (error instanceof UsageError) return error.message;
  if (!(error instanceof Error)) return 'Probe operation failed';
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'ACTIVE_PROBE_RUN') return 'Recovery refused: a live probe runner owns the lock. Stop that runner before recovery.';
  if (code === 'PROBE_INTERRUPTED') return 'Run interrupted';
  const names = ['Error', 'TypeError', 'SyntaxError', 'SystemError', 'RangeError', 'SQLiteError', 'AbortError'];
  const codes = ['ENOENT', 'EACCES', 'EPERM', 'ENOSPC', 'EIO', 'EBUSY', 'EEXIST', 'ETIMEDOUT', 'ECONNREFUSED', 'SQLITE_BUSY', 'SQLITE_ERROR'];
  const frame = error.stack?.split('\n').filter(line => /^\s+at /.test(line))
    .map(line => line.match(/scripts\/client-probes\/([A-Za-z0-9_./-]+\.(?:ts|js)):(\d+):(\d+)/))
    .find(Boolean);
  return `${names.includes(error.name) ? error.name : 'Error'}${typeof code === 'string' && codes.includes(code) ? ` (${code})` : ''}${frame ? ` at ${frame[1]}:${frame[2]}` : ''}; raw error text omitted`;
}
async function readVersion(command: string, env: Record<string, string | undefined> = {}): Promise<string> {
  const p = await runProcess(command, ['--version'], { env, timeoutMs: 15_000, maxOutputBytes: 8192 });
  if (p.code !== 0 || p.timedOut) throw new Error('Version query failed or timed out');
  return p.stdout.trim().split('\n')[0].slice(0, 200);
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  if (!argv.length || argv.includes('--help') || argv.includes('-h')) { console.log(help); return 0; }
  const allowed = new Set(['--target', '--suite', '--scope', '--layer', '--proxy', '--output', '--recover', '--all', '--allow-user-fixtures', '--list', '--plan']);
  for (let i = 0; i < argv.length; i++) {
    if (!allowed.has(argv[i])) throw new UsageError(`Unknown option: ${argv[i]}`);
    if (['--target', '--suite', '--scope', '--layer', '--proxy', '--output', '--recover'].includes(argv[i])) i++;
  }
  const recover = argument(argv, '--recover');
  if (recover) {
    const journal = path.resolve(recover);
    const lockFile = path.join(os.tmpdir(), `ap-client-probes-${process.getuid?.() ?? 'user'}.lock`);
    const owner = await inspectRecoveryLock(lockFile);
    const processJournal = path.join(path.dirname(journal), 'process-journal.json');
    try {
      await fs.access(processJournal);
      const processes = recoverProbeProcesses(processJournal);
      if (processes.conflicts.length) { console.log(JSON.stringify({ processCleanup: processes, filesRestored: false }, null, 2)); return 1; }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const tx = await FixtureTransaction.recover(journal);
    await recoverClientUsage(path.dirname(journal), tx.runId, os.homedir(), tx);
    const cleaned = await tx.cleanup();
    if (!cleaned.conflicts.length) {
      await fs.rm(path.dirname(journal), { recursive: true, force: true });
      if (owner && journal.startsWith(owner.root + path.sep)) {
        const remaining = await fs.readdir(owner.root);
        if (!remaining.length) { await fs.rmdir(owner.root); await fs.unlink(lockFile); }
      }
    }
    console.log(JSON.stringify(cleaned, null, 2)); return cleaned.conflicts.length ? 1 : 0;
  }
  const installed = await inventory();
  if (argv.includes('--list')) { console.log(JSON.stringify(installed, null, 2)); return 0; }
  const families = csv(argument(argv, '--suite') ?? FAMILIES.join(',')) as Family[];
  const layers = csv(argument(argv, '--layer') ?? 'native');
  if (!layers.length || layers.some(v => !['native', 'product', 'integration'].includes(v))) throw new UsageError('Invalid --layer');
  if (layers.includes('integration') && !layers.includes('product')) layers.push('product');
  const scopes = csv(argument(argv, '--scope') ?? 'project') as Scope[];
  if (!families.length || families.some(v => !FAMILIES.includes(v))) throw new UsageError('Invalid --suite');
  if (!scopes.length || scopes.some(v => !['project', 'user'].includes(v))) throw new UsageError('Invalid --scope');
  const requested = csv(argument(argv, '--target') ?? '').map(v => v === 'qoder' ? 'qodercli' : v);
  if (requested.some(target => !drivers.some(driver => driver.id === target))) throw new UsageError(`Unknown --target; available: ${drivers.map(driver => driver.id).join(', ')}`);
  const nativeTargets = argv.includes('--all') ? drivers.map(d => d.id) : requested;
  const targets = [...(layers.includes('native') ? nativeTargets : []), ...(layers.includes('product') ? ['ap'] : [])];
  const planTargets = argv.includes('--plan') && !targets.length ? drivers.map(d => d.id) : targets;
  const productConsumer = (name: string) => name === 'claude' ? 'claude-code' : name === 'agy' ? 'antigravity' : name;
  const integrationTargets = new Set(requested.map(productConsumer));
  const cases: ProbeCaseDefinition[] = planTargets.flatMap(target => target === 'ap' ? describeProductProbes(families) : [
    ...describeNativeCases(target, families, scopes).filter(c => target === 'agy'
      ? !(c.family === 'skills' && c.stage === 'activation' || c.family === 'mcp' && c.stage === 'execution' || c.family === 'rules' && /^(glob-(hit|miss)|task-selected-body)$/.test(c.scenario))
      : target !== 'codex' || !(c.family === 'skills' && c.stage === 'activation' || c.family === 'rules' && c.stage === 'execution')),
    ...(target === 'claude' ? describeClaudeExtensions(scopes) : target === 'qodercli' ? describeQoderExtensions(scopes) : target === 'codex' ? describeCodexExtensions(scopes) : target === 'agy' ? describeAgyExtensions(scopes) : []).filter(c => families.includes(c.family)),
  ]);
  if (layers.includes('integration')) cases.push(...describeIntegrations(families).filter(c => !integrationTargets.size || integrationTargets.has(c.consumer ?? c.target)));
  cases.push(...declareUnimplementedFamilies(planTargets.filter(target => target !== 'ap'), families, scopes, cases));
  validateCaseDefinitions(cases);
  if (argv.includes('--plan')) {
    console.log(JSON.stringify({ targets: planTargets, families, scopes, layers, cases, proxy: argument(argv, '--proxy') ? 'explicit selection (URL omitted)' : 'agy: macOS system proxy; other targets: environment', unsupportedCoverage: ['GUI surfaces require a separate UI observer; CLI results do not apply'], cleanup: 'journaled real-root fixtures; no HOME/CODEX_HOME overrides; serial user-scope runs' }, null, 2)); return 0;
  }
  if (!targets.length) throw new UsageError('Choose --target or --all; use --plan to inspect the test matrix');
  if (targets.some(id => id !== 'ap' && !drivers.some(d => d.id === id))) throw new UsageError(`Unknown driver; available: ${drivers.map(d => d.id).join(', ')}`);
  if (layers.includes('native') && scopes.includes('user') && !argv.includes('--allow-user-fixtures')) throw new UsageError('User-scope probes require --allow-user-fixtures. This creates temporary journaled files in real user directories.');

  const id = randomBytes(5).toString('hex');
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), `ap-client-probes-${id}-`)); await fs.chmod(temp, 0o700);
  const root = await fs.realpath(temp);
  const lockPath = path.join(os.tmpdir(), `ap-client-probes-${process.getuid?.() ?? 'user'}.lock`);
  let lock: fs.FileHandle;
  try { lock = await fs.open(lockPath, 'wx', 0o600); await lock.writeFile(JSON.stringify({ pid: process.pid, root, runId: id })); }
  catch { await fs.rm(root, { recursive: true, force: true }); throw new UsageError(`Another probe run or an interrupted run owns ${lockPath}. Inspect/recover it before retrying.`); }
  const output = path.resolve(argument(argv, '--output') ?? path.join(repo, '.client-probe-reports'));
  const report: ProbeReport = { schemaVersion: 2, cases, runId: id, startedAt: new Date().toISOString(), finishedAt: '', platform: `${process.platform}/${process.arch} ${os.release()}`, inventory: installed, families, scopes, requestedTargets: targets, clients: [], notRun: installed.filter(c => !c.driver).map(c => ({ target: `${c.id} (${c.surface})`, reason: c.surface === 'app' ? 'Separate GUI observer required; no CLI result is inferred for this app.' : 'No live driver implemented for this installed CLI.' })) };
  let interrupted = false;
  const retainedDirectories = new Set<string>();
  const interrupt = () => { interrupted = true; stopProbeProcesses(); };
  process.on('SIGINT', interrupt); process.on('SIGTERM', interrupt);
  try {
    for (const target of targets) {
      if (interrupted) { report.notRun.push({ target, reason: 'Run interrupted' }); continue; }
      const driver = drivers.find(d => d.id === target);
      const command = target === 'ap' ? process.execPath : await executable(driver!.commands[0]);
      if (!command) { report.notRun.push({ target, reason: 'Not installed' }); continue; }
      const directory = path.join(root, `${target}-${id}`); const work = path.join(directory, 'workspace'); await fs.mkdir(work, { recursive: true, mode: 0o700 });
      const tx = new FixtureTransaction(directory, id);
      retainedDirectories.add(directory);
      await tx.initialize();
      const processJournal = path.join(directory, 'process-journal.json');
      setProcessJournal(processJournal, id);
      const client: ClientResult = { target, version: '', versionAfter: '', executable: command, binaryBefore: '', binaryAfter: '', versionChanged: false, checks: [], notes: [], cleanup: { restored: [], removed: [], conflicts: [] } };
      const probes = new Map<string, McpProbe>();
      let networkEnv: Record<string, string | undefined> = {};
      const ctx: ProbeContext = {
        target, executable: command, version: '', home: os.homedir(), work, root: directory, runId: id, families, scopes,
        files: new Proxy(tx, { get(object, key) {
          const value = Reflect.get(object, key);
          if (typeof value !== 'function') return value;
          return (...args: unknown[]) => {
            if (interrupted && ['write', 'append', 'jsonEntry'].includes(String(key))) throw Object.assign(new Error('Probe interrupted'), { code: 'PROBE_INTERRUPTED' });
            return value.apply(object, args);
          };
        } }),
        run: (file, args, options = {}) => {
          if (interrupted) return Promise.reject(Object.assign(new Error('Probe interrupted'), { code: 'PROBE_INTERRUPTED' }));
          return runProcess(file, args, { cwd: work, ...options, env: { ...networkEnv, ...options.env } });
        },
        marker: label => `AP_${id.toUpperCase()}_${createHash('sha256').update(label).digest('hex').slice(0, 12).toUpperCase()}`,
        skillName: label => `ap-probe-${id}-${label.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 36)}`,
        mcp(label) {
          if (!probes.has(label)) {
            const name = 'p' + createHash('sha256').update(id + target + label).digest('hex').slice(0, 10);
            const nonce = randomBytes(18).toString('hex'); const eventsPath = path.join(directory, `${name}.jsonl`);
            probes.set(label, { name, nonce, eventsPath, config: { command: process.execPath, args: [path.join(here, 'fixtures/mcp-server.mjs'), eventsPath, name, nonce] } });
          }
          return probes.get(label)!;
        },
        hookRecorder: path.join(here, 'fixtures/hook-recorder.mjs'), node: process.execPath,
        note: detail => { client.notes.push(detail); },
      };
      console.log(`[${target}] starting ${families.join(',')} (${scopes.join(',')})`);
      try {
        const network = await resolveProbeNetwork(argument(argv, '--proxy') ?? (target === 'agy' && process.platform === 'darwin' ? 'system' : 'environment'), runProcess);
        networkEnv = { ...network.env, ...(target === 'agy' ? { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' } : {}) }; client.network = network.summary;
        if (target === 'agy') client.notes.push('AGY_CLI_DISABLE_AUTO_UPDATE=true applies only to probe subprocesses, including version checks; installed-client stability is still verified after the run.');
        const init = await ctx.run('git', ['init', '-q', work], { timeoutMs: 5000 }); if (init.code !== 0) throw new Error('Cannot initialize disposable Git workspace');
        client.binaryBefore = await binaryHash(await fs.realpath(command));
        client.version = await readVersion(command, networkEnv); ctx.version = client.version;
        console.log(`[${target}] ${client.version}`);
        if (!interrupted) {
          if (target === 'ap') client.checks = await runProductProbes({ ...ctx,
            ...(layers.includes('integration') ? {
              mcp: (consumer: string, name: string) => ctx.mcp(`product-${consumer}-${name}`),
              observeArtifact: async (artifact: Parameters<typeof observeProductArtifact>[1]) => {
                if (integrationTargets.size && artifact.target !== 'agents' && !integrationTargets.has(artifact.target)) return [];
                return observeProductArtifact(ctx, artifact, { proxy: argument(argv, '--proxy'), consumers: [...integrationTargets] });
              },
            } : {}),
          });
          else {
            const baseFamilies = families.filter(family => ['memory', 'rules', 'skills', 'mcp'].includes(family));
            if (baseFamilies.length) {
              const baseChecks = (await driver!.run({ ...ctx, families: baseFamilies })).filter(check => target !== 'agy' || !(check.family === 'mcp' && check.stage === 'execution' || /^agy\.rules\.glob\.(hit|miss)$/.test(check.id) || check.id === 'agy.rules.model_decision.activation'));
              client.checks.push(...bindNativeChecks(target, baseChecks, cases.filter(c => c.target === target)));
            }
            if (target === 'agy' && cases.some(c => c.id.startsWith('agy.ext.'))) client.checks.push(...await runAgyExtensions(ctx));
            if (target === 'codex' && cases.some(c => c.id.startsWith('codex.'))) client.checks.push(...await runCodexExtensions(ctx));
            const extensionFamilies = families.filter(family => !baseFamilies.includes(family));
            if (extensionFamilies.length) {
              const extended = { ...ctx, families: extensionFamilies };
              if (target === 'claude') client.checks.push(...await runClaudeExtensions(extended));
              if (target === 'qodercli') client.checks.push(...await runQoderExtensions(extended));
            }
          }
        }
      } catch (error) { client.error = safeError(error); }
      finally {
        stopProbeProcesses();
        const processes = recoverProbeProcesses(processJournal);
        if (processes.conflicts.length) {
          client.cleanup.conflicts.push(processJournal);
          client.notes.push(...processes.conflicts.map(c => `Process cleanup conflict (${c.pid}): ${c.reason}`));
        }
        try {
          if (!processes.conflicts.length) {
            const usage = await recoverClientUsage(directory, id, os.homedir(), tx);
            if (usage.snapshots) client.notes.push(`Recovered ${usage.removedCounters} pending usage counters from ${usage.snapshots} owned snapshots before fixture cleanup.`);
            client.cleanup = await tx.cleanup();
          }
        }
        catch (error) { client.cleanup.conflicts.push(tx.journalPath); client.error = `${client.error ? client.error + '; ' : ''}Cleanup failed: ${safeError(error)}`; }
        if (!interrupted) {
          try { client.versionAfter = await readVersion(command, networkEnv); client.binaryAfter = await binaryHash(await fs.realpath(command)); } catch { client.versionAfter = 'unavailable'; }
          client.versionChanged = Boolean(client.version && (client.version !== client.versionAfter || client.binaryBefore !== client.binaryAfter));
        } else { client.versionAfter = 'not checked after interruption'; client.notes.push('Post-run version check skipped after interruption.'); }
        stopProbeProcesses();
        const finalProcesses = recoverProbeProcesses(processJournal);
        if (finalProcesses.conflicts.length && !client.cleanup.conflicts.includes(processJournal)) {
          client.cleanup.conflicts.push(processJournal);
          client.notes.push(...finalProcesses.conflicts.map(c => `Process cleanup conflict (${c.pid}): ${c.reason}`));
        }
        setProcessJournal();
        if (client.cleanup.conflicts.length || client.notes.some(n => /cleanup failed/i.test(n))) client.retainedJournal = tx.journalPath;
        else { await fs.rm(directory, { recursive: true, force: true }); retainedDirectories.delete(directory); }
        report.clients.push(client);
        console.log(`[${target}] ${client.checks.length} checks; ${client.checks.filter(c => c.outcome === 'observed').length} observed; ${client.checks.filter(c => c.outcome === 'blocked' || c.outcome === 'inconclusive').length} unresolved; cleanup ${client.cleanup.conflicts.length ? 'CONFLICT' : 'complete'}${client.error ? '; error: ' + client.error : ''}`);
      }
    }
  } finally {
    process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt); stopProbeProcesses();
    try {
      report.coverage = reportCoverage(report);
      report.finishedAt = new Date().toISOString(); await fs.mkdir(output, { recursive: true, mode: 0o700 });
      const name = `${report.startedAt.replaceAll(':', '-').replace(/\.\d+Z$/, 'Z')}-${id}`;
      await fs.writeFile(path.join(output, name + '.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
      await fs.writeFile(path.join(output, name + '.md'), markdown(report), { mode: 0o600 });
      console.log(`Report: ${path.join(output, name + '.md')}`);
    } finally {
      if (!retainedDirectories.size) await fs.rm(root, { recursive: true, force: true });
      await lock.close();
      if (!retainedDirectories.size) await fs.unlink(lockPath);
    }
  }
  const status = reportStatus(report);
  return interrupted ? 130 : status === 'failed' ? 1 : status === 'unresolved' ? 2 : 0;
}

if (import.meta.main) main().then(code => { process.exitCode = code; }).catch(error => { console.error(safeError(error)); process.exitCode = 1; });
