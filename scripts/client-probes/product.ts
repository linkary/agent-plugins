import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { parse as parseToml } from 'smol-toml';
import { parse as parseJsonc, type ParseError } from 'jsonc-parser';
import type { ProbeContext, ProbeCheck, Evidence, ProcessResult, McpProbe } from './types.js';
import { PRODUCT_OPERATIONS, PRODUCT_TARGETS, describeProductProbes, productStage, type ProductFamily, type ProductTarget } from './product-cases.js';
export { PRODUCT_OPERATIONS, PRODUCT_REQUIREMENTS, PRODUCT_TARGETS, describeProductProbes } from './product-cases.js';
export type { ProductFamily, ProductTarget } from './product-cases.js';

export interface ProductArtifact {
  target: ProductTarget; family: ProductFamily; project: string; central: string;
  name: string; entry: string; marker: string; bodyMarker: string; files: Record<string, string>; mcp?: McpProbe;
}
export type ProductProbeContext = Pick<ProbeContext, 'root' | 'work' | 'runId' | 'run'> & {
  families?: readonly string[];
  /** Optional inert executable server input for each native target's sync artifact. */
  mcp?: (target: ProductTarget, suggestedName: string) => McpProbe;
  /** Runs before removal/cleanup. Observer must finish its client processes before returning. */
  observeArtifact?: (artifact: ProductArtifact) => Promise<ProbeCheck[]>;
};
const repository = fileURLToPath(new URL('../../', import.meta.url));
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
function assert(ok: unknown, message: string): asserts ok { if (!ok) throw new Error(message); }
const exists = async (file: string) => Boolean(await fs.lstat(file).catch(() => null));
const write = async (file: string, text: string) => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, text); };
const read = (file: string) => fs.readFile(file, 'utf8');

/** No symlink traversal: a destination link is an artifact, not permission to read elsewhere. */
export async function productSnapshot(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  async function walk(dir: string) {
    for (const entry of (await fs.readdir(dir, { withFileTypes: true }).catch(() => [])).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === '.git') continue;
      const file = path.join(dir, entry.name); const relative = path.relative(root, file);
      if (entry.isSymbolicLink()) result[relative] = `link:${await fs.readlink(file)}`;
      else if (entry.isDirectory()) await walk(file);
      else if (entry.isFile()) result[relative] = digest(await read(file));
    }
  }
  await walk(root); return result;
}
async function contains(root: string, marker: string): Promise<boolean> {
  for (const relative of Object.keys(await productSnapshot(root))) {
    const file = path.join(root, relative); const stat = await fs.lstat(file);
    if (stat.isFile() && (await read(file)).includes(marker)) return true;
  }
  return false;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function stage(operation: string): ProbeCheck['stage'] {
  return productStage(operation);
}
class ProcessBlocked extends Error {}

// A bounded PTY exercises Ink's real TTY-only show command. Input is sent only
// after the fixture name is rendered; the child remains in the owned process group.
const SHOW_PTY = `import os,pty,subprocess,select,time,sys,fcntl,termios,struct
master,slave=pty.openpty()
fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack('HHHH',40,160,0,0))
env=dict(os.environ); env['TERM']='xterm-256color'
child=subprocess.Popen(sys.argv[2:],stdin=slave,stdout=slave,stderr=slave,env=env)
os.close(slave); output=b''; deadline=time.monotonic()+15; sent=0.0
try:
 while time.monotonic()<deadline:
  ready,_,_=select.select([master],[],[],0.1)
  if ready:
   try: data=os.read(master,65536)
   except OSError: break
   if not data: break
   output+=data
  if sys.argv[1].encode() in output and time.monotonic()-sent>0.3:
   os.write(master,b'q'); sent=time.monotonic()
  if child.poll() is not None: break
 if child.poll() is None:
  try: child.wait(timeout=0.3)
  except subprocess.TimeoutExpired: pass
 if child.poll() is None:
  child.terminate()
  try: child.wait(timeout=2)
  except subprocess.TimeoutExpired: child.kill(); child.wait()
  sys.stdout.buffer.write(output); sys.exit(124)
 sys.stdout.buffer.write(output); sys.exit(child.returncode)
finally:
 os.close(master)
 if child.poll() is None: child.kill(); child.wait()
`;

/** All writes are beneath one fresh directory. No HOME/CODEX_HOME or global target override. */
export async function runProductProbes(ctx: ProductProbeContext): Promise<ProbeCheck[]> {
  const families = (Object.keys(PRODUCT_OPERATIONS) as ProductFamily[]).filter(f => !ctx.families || ctx.families.includes(f));
  if (!families.length) return [];
  const definitions = describeProductProbes(families);
  await fs.mkdir(ctx.root, { recursive: true });
  const base = await fs.mkdtemp(path.join(ctx.root, 'ap-product-'));
  const checks: ProbeCheck[] = []; let evidence: Evidence[] = [];
  const binary = path.join(base, 'cli.mjs');
  function finishChecks(): ProbeCheck[] {
    const byId = new Map(definitions.map(definition => [definition.id, definition]));
    for (const row of checks) {
      const definition = byId.get(row.caseId ?? row.id);
      if (definition) { row.caseId = definition.id; row.target = definition.target; row.layer = 'product'; row.origin = 'ap-output'; }
    }
    for (const definition of definitions.filter(d => d.target !== 'ap')) {
      if (checks.some(row => row.caseId === definition.id)) continue;
      checks.push({ id: `${definition.id}:prerequisite-blocked`, caseId: definition.id, target: definition.target,
        layer: 'product', origin: 'ap-output', family: definition.family, scope: definition.scope, source: definition.source,
        scenario: definition.scenario, stage: definition.stage, outcome: 'blocked',
        reason: 'A prerequisite failed before this predeclared scenario could execute.',
        evidence: [{ kind: 'diagnostic', detail: 'No subprocess or artifact assertion is claimed for this scenario.' }],
      });
    }
    for (const definition of definitions.filter(d => d.target === 'ap')) {
      const rows = checks.filter(row => row.caseId?.startsWith(definition.id + ':'));
      const failed = rows.some(row => row.failure || row.outcome === 'error');
      const blocked = rows.some(row => row.outcome === 'blocked');
      const receipts = rows.flatMap(row => row.evidence).filter(item => item.kind === 'diagnostic' && item.data && 'executable' in item.data);
      checks.push({ id: definition.id, caseId: definition.id, target: 'ap', layer: 'product', origin: 'ap-output',
        family: definition.family, scope: definition.scope, source: definition.source, scenario: definition.scenario, stage: definition.stage,
        outcome: failed ? 'error' : blocked || !receipts.length ? 'blocked' : rows.some(row => row.outcome === 'observed') ? 'observed' : 'not-observed',
        ...(failed ? { failure: true } : {}),
        evidence: [{ kind: 'diagnostic', detail: 'Operation summary references this run’s actual scenario results; the declaration and existing test files are not execution evidence.',
          data: { checkIds: rows.map(row => row.id), subprocessReceipts: receipts.length, failed, blocked } }],
      });
    }
    return checks;
  }
  async function localConfig(central: string) {
    const config = path.join(central, 'config.json');
    if (!await exists(config)) await write(config, JSON.stringify({ version: 1, targets: Object.fromEntries(Object.keys(PRODUCT_TARGETS).map(target => [target, { defaultScope: 'local' }])) }));
  }
  async function processCall(executable: string, args: string[], cwd: string, central?: string): Promise<ProcessResult> {
    // Only the central-store root is overridden. Explicit local scope controls all target writes.
    const result = await ctx.run(executable, args, { cwd, env: central ? { APG_HOME: central } : {}, timeoutMs: 30_000, maxOutputBytes: 32_768 });
    evidence.push({ kind: 'diagnostic', detail: 'Actual product CLI subprocess; this is not client discovery evidence.', data: {
      executable, args, cwd, central, code: result.code, timedOut: result.timedOut, truncated: result.truncated,
      stdout: result.stdout.slice(0, 6000), stderr: result.stderr.slice(0, 6000),
    } });
    if (result.timedOut || result.truncated || result.code === null) throw new ProcessBlocked('Product subprocess did not return a complete bounded result.');
    return result;
  }
  async function cli(central: string, project: string, args: string[]) { await localConfig(central); return processCall('node', [binary, ...args], project, central); }
  const ok = (r: ProcessResult) => assert(r.code === 0, `CLI exit ${r.code}: ${r.stderr || r.stdout}`);
  async function check(family: ProductFamily, operation: string, target: string, scenario: string, task: () => Promise<void>) {
    evidence = [];
    const id = `ap:${family}:${operation}:${target}:${scenario}`;
    const item: ProbeCheck = { id, caseId: id, target, layer: 'product', origin: 'ap-output', family: family as ProbeCheck['family'], scope: 'project', source: 'native', scenario: `product/${target}/${operation}/${scenario}`, stage: stage(operation), outcome: 'observed', evidence };
    try { await task(); }
    catch (error) { item.outcome = error instanceof ProcessBlocked ? 'blocked' : 'error'; item.failure = !(error instanceof ProcessBlocked); item.reason = String(error); }
    checks.push(item);
  }
  async function workspace(label: string) {
    const p = path.join(base, label); await fs.mkdir(p, { recursive: true });
    const initialized = await ctx.run('git', ['init', '-q', p], { cwd: p, timeoutMs: 5000, maxOutputBytes: 8192 });
    assert(initialized.code === 0 && !initialized.timedOut, 'Cannot initialize the isolated product workspace repository');
    return p;
  }
  function scoped(family: ProductFamily, op: string, name: string, target: ProductTarget, project: string, extra: string[] = []) {
    return [family, op, name, '--target', target, '--scope', 'local', '--cwd', project, ...(family === 'skills' ? ['--native'] : []), ...extra];
  }
  function artifactPath(family: ProductFamily, target: ProductTarget, project: string, name: string): string | undefined {
    const t = PRODUCT_TARGETS[target];
    if (family === 'mcp') return t.mcp && path.join(project, t.mcp.path);
    const root = t[family]; if (!root) return undefined;
    return path.join(project, root, family === 'skills' ? `${name}/SKILL.md` : family === 'agents' && target === 'codex' ? `${name}.toml` : `${name}${family === 'rules' && target === 'cursor' ? '.mdc' : '.md'}`);
  }
  async function mcpDocument(target: ProductTarget, file: string): Promise<Record<string, any>> {
    const spec = PRODUCT_TARGETS[target].mcp!; const text = await read(file);
    if (spec.format === 'toml') return parseToml(text) as Record<string, any>;
    if (spec.format === 'json') return JSON.parse(text);
    const errors: ParseError[] = []; const parsed = parseJsonc(text, errors, { allowTrailingComma: true });
    assert(errors.length === 0, 'Output must be valid JSONC'); return parsed;
  }
  async function assertArtifact(family: ProductFamily, target: ProductTarget, entry: string, name: string, marker: string) {
    assert(await exists(entry), `Expected native artifact: ${entry}`);
    const text = await read(entry); assert(text.includes(marker), 'Native artifact must contain source marker');
    if (family === 'mcp') {
      const doc = await mcpDocument(target, entry); const server = doc[PRODUCT_TARGETS[target].mcp!.key]?.[name];
      assert(server, 'MCP server must be at native schema key');
      assert(target === 'opencode' ? Array.isArray(server.command) && server.type === 'local' : typeof server.command === 'string', 'Native stdio MCP schema');
      assert(doc.ap_product_keep === true, 'Unowned configuration must survive');
      if (target === 'codex' || target === 'opencode') assert(text.includes('user comment'), 'TOML/JSONC comments must survive the native writer');
    }
    if (family === 'agents' && target === 'codex') {
      const agent = parseToml(text); assert(agent.name === name && typeof agent.developer_instructions === 'string', 'Codex standalone TOML must contain native agent fields');
    }
    if (family === 'rules') assert(text.includes(target === 'claude-code' ? 'paths:' : target === 'qoder' || target === 'qodercli' ? 'glob:' : 'globs:'), 'Rule path condition must survive native conversion');
    if (family === 'rules' && ['antigravity', 'qoder', 'qodercli'].includes(target)) assert(text.includes('trigger: glob'), 'Native trigger must remain conditional');
    evidence.push({ kind: 'config', detail: 'Native output path, marker and format independently asserted after successful CLI invocation.', paths: [entry], data: { sha256: digest(text) } });
  }
  try {
    // Build the published entry to a temporary output, never overwriting dist.
    await fs.symlink(path.join(repository, 'node_modules'), path.join(base, 'node_modules'), 'dir');
    await check('skills', 'build', 'all', 'published-node-entry', async () => {
      const pkg = JSON.parse(await read(path.join(repository, 'package.json')));
      const buildArgs: string[] = pkg.scripts.build.split(' ').slice(1); const output = buildArgs.indexOf('--outfile');
      assert(output >= 0, 'Build command must declare its output'); buildArgs[output + 1] = binary;
      ok(await processCall('bun', buildArgs, repository));
      const help = await cli(path.join(base, 'help-central'), base, ['--help']); ok(help);
      for (const family of Object.keys(PRODUCT_OPERATIONS)) assert(help.stdout.includes(family), `Help must expose ${family}`);
      const version = await cli(path.join(base, 'help-central'), base, ['--version']); ok(version); assert(version.stdout.includes(pkg.version), 'Published version must match package');
      evidence.push({ kind: 'config', detail: 'Published AP version and exact temporary Node entry used by this product run.', paths: [binary],
        data: { productVersion: pkg.version, entrySha256: digest(await read(binary)) } });
    });
    if (!await exists(binary)) {
      return finishChecks();
    }
    for (const family of families) {
      const safeRunId = ctx.runId.replace(/[^a-zA-Z0-9_-]/g, '-');
      const name = `ap-probe-${safeRunId}-product-${family}`; const marker = `AP_PRODUCT_${safeRunId}_${family.toUpperCase()}`;
      const bodyMarker = `${marker}_BODY`;
      const central = path.join(base, family, 'central'); const project = await workspace(`${family}/control`);
      await localConfig(central);
      const sourceRoot = path.join(base, family, 'source');
      const source = family === 'skills' || family === 'agents' ? path.join(sourceRoot, name) : path.join(sourceRoot, `${name}.md`);
      const sourceFile = family === 'skills' ? path.join(source, 'SKILL.md') : family === 'agents' ? path.join(source, 'AGENT.md') : source;
      const body = family === 'rules' ? `---\npaths:\n  - "src/**/*.ts"\n---\n${bodyMarker}\n`
        : `---\nname: ${name}\ndescription: ${marker}\n---\n${bodyMarker}\n`;
      if (family !== 'mcp') await write(sourceFile, body);
      const sourceBefore = await productSnapshot(sourceRoot);
      const addArgs = family === 'mcp' ? ['mcp', 'add', name, '--command', marker] : [family, 'add', source, '--name', name];
      await check(family, 'add', 'central', 'dry-run', async () => {
        const before = await productSnapshot(central); ok(await cli(central, project, [...addArgs, '--dry-run'])); assert(same(before, await productSnapshot(central)), 'add dry-run must not create files');
      });
      await check(family, 'add', 'central', 'local-source', async () => {
        ok(await cli(central, project, addArgs)); assert(await contains(path.join(central, family), marker), 'Added resource must contain source content');
        assert(same(sourceBefore, await productSnapshot(sourceRoot)), 'add must preserve source');
      });
      if (!await contains(path.join(central, family), marker)) continue;
      for (const op of ['list', 'show', 'find']) await check(family, op, 'central', op === 'find' ? 'offline-local' : 'named-resource', async () => {
        const args = [family, op, ...(op === 'list' ? [] : [name]), ...(op === 'find' ? ['--offline'] : [])];
        const renderedName = name.slice(0, 24);
        if (family === 'rules' && op === 'show') {
          const modular = await processCall('python3', ['-c', SHOW_PTY, renderedName, 'node', binary, ...args], project, central);
          ok(modular); assert(modular.stdout.includes(renderedName), 'The added modular rule must render in rules show');
          checks.push({ id: 'ap:rules:show:central:modular-displayed', caseId: 'ap:rules:show:central:modular-displayed', target: 'central', layer: 'product', origin: 'ap-output', family: 'rules', scope: 'project', source: 'native', scenario: 'product/central/show/modular-displayed', stage: stage('show'), outcome: 'observed', evidence: [...evidence] });
          const showCentral = path.join(base, 'rules-show-central'); const showWork = await workspace('rules-show-project');
          await write(path.join(showWork, '.qoder/rules/agent-plugins-global.md'), `---\ndescription: Synced from agent-plugins central global rules\nalwaysApply: true\n---\n\n# Project Rules\n\n## Rule 1\n\n${name} ${marker}\n`);
          ok(await cli(showCentral, showWork, ['rules', 'collect', '--target', 'qodercli', '--scope', 'local', '--cwd', showWork]));
          const before = await productSnapshot(showCentral);
          const shown = await processCall('python3', ['-c', SHOW_PTY, renderedName, 'node', binary, 'rules', 'show'], showWork, showCentral);
          if (shown.code === 124) throw new ProcessBlocked('Rules text-item TTY did not finish.');
          ok(shown); assert(shown.stdout.includes(renderedName), 'Collected global text item must render in rules show');
          assert(same(before, await productSnapshot(showCentral)), 'Rules show must preserve central items');
          return;
        }
        const before = await productSnapshot(central);
        const r = op === 'show'
          ? await processCall('python3', ['-c', SHOW_PTY, renderedName, 'node', binary, ...args], project, central)
          : await cli(central, project, args);
        if (r.code === 124) throw new ProcessBlocked('TTY show did not render the named fixture and exit within its deadline.');
        ok(r);
        assert((r.stdout + r.stderr).includes(op === 'show' ? renderedName : name), `${op} must identify the fixture`); assert(same(before, await productSnapshot(central)), `${op} must not modify central store`);
      });
      if (family !== 'rules' && family !== 'mcp') await check(family, 'update', 'central', 'changed-local-source', async () => {
        await fs.appendFile(sourceFile, `\n${marker}_UPDATED\n`);
        ok(await cli(central, project, [family, 'update', name, '--force']));
        assert(await contains(path.join(central, family), `${marker}_UPDATED`), 'update must copy changed original source');
      });
      if (family === 'rules') {
        await check(family, 'validate', 'central', 'valid-and-empty-rule', async () => {
          ok(await cli(central, project, ['rules', 'validate']));
          await write(path.join(central, 'rules', 'invalid-empty.md'), '');
          const bad = await cli(central, project, ['rules', 'validate']); assert(bad.code !== 0 && bad.stdout.includes('[empty]'), 'Empty rule must fail validation');
          await fs.rm(path.join(central, 'rules', 'invalid-empty.md'));
        });
      }
      const originalName = name; const originalMarker = marker; const originalCentral = central;
      for (const target of Object.keys(PRODUCT_TARGETS) as ProductTarget[]) {
        const probe = family === 'mcp' && PRODUCT_TARGETS[target].mcp && ctx.mcp ? ctx.mcp(target, originalName) : undefined;
        const name = probe?.name ?? originalName; const marker = probe?.name ?? originalMarker;
        const central = probe ? path.join(base, 'mcp', `${target}-executable-central`) : originalCentral;
        if (probe) {
          await localConfig(central);
          // The CLI's --args is whitespace-split, so use a central fixture input
          // to preserve exact argument boundaries. The native artifact is still
          // produced solely by the real ap sync operation below.
          await write(path.join(central, 'mcp', `${name}.json`), JSON.stringify({ type: 'stdio', ...probe.config }));
        }
        const work = await workspace(`${family}/${target}`); const entry = artifactPath(family, target, work, name);
        if (family === 'skills') await check(family, 'sync', target, 'default-shared-policy', async () => {
          const defaultWork = await workspace(`skills/${target}-default`);
          const shared = ['cursor', 'codex', 'opencode', 'antigravity', 'agents'].includes(target);
          const expected = path.join(defaultWork, shared ? '.agents/skills' : PRODUCT_TARGETS[target].skills, name, 'SKILL.md');
          ok(await cli(central, defaultWork, ['skills', 'sync', name, '--target', target, '--scope', 'local', '--cwd', defaultWork, '--force']));
          assert((await read(expected)).includes(marker), 'Default location must match the explicit product policy');
          const before = await productSnapshot(defaultWork);
          const explicit = await cli(central, defaultWork, ['skills', 'sync', name, '--target', target, '--scope', 'local', '--cwd', defaultWork, '--shared']);
          assert(shared ? explicit.code === 0 : explicit.code !== 0, 'Explicit shared selection must honor the product capability policy');
          assert(same(before, await productSnapshot(defaultWork)), 'Same shared destination or rejected shared selection must not mutate files');
        });
        if (!entry) {
          await check(family, 'sync', target, 'unsupported-rejection', async () => {
            const before = await productSnapshot(work); const r = await cli(central, work, scoped(family, 'sync', name, target, work, ['--force']));
            assert(r.code !== 0, 'Unsupported operation must return nonzero'); assert(same(before, await productSnapshot(work)), 'Rejected operation must not create native output');
          }); continue;
        }
        if (family === 'mcp') await write(entry, target === 'codex' ? '# user comment\nap_product_keep = true\n' : target === 'opencode' ? '// user comment\n{"ap_product_keep":true}\n' : '{"ap_product_keep":true}\n');
        await check(family, 'sync', target, 'dry-run', async () => {
          const before = await productSnapshot(work); ok(await cli(central, work, scoped(family, 'sync', name, target, work, ['--dry-run'])));
          assert(same(before, await productSnapshot(work)), 'sync dry-run must preserve project bytes');
        });
        await check(family, 'sync', target, 'native-format', async () => {
          ok(await cli(central, work, scoped(family, 'sync', name, target, work, ['--force']))); await assertArtifact(family, target, entry, name, marker);
        });
        if (checks.at(-1)?.outcome !== 'observed') continue;
        await check(family, 'sync', target, 'idempotent', async () => {
          const before = await productSnapshot(work); ok(await cli(central, work, scoped(family, 'sync', name, target, work)));
          assert(same(before, await productSnapshot(work)), 'Second sync must preserve native artifact bytes');
        });
        if (target === 'cursor') await check(family, 'sync', target, 'target-edit-conflict', async () => {
          const original = await read(entry);
          const changed = probe ? original.replace(JSON.stringify(probe.config.command), JSON.stringify(`${probe.config.command}-target-edit`)) : original.replaceAll(marker, `${marker}_TARGET_EDIT`);
          await write(entry, changed);
          const r = await cli(central, work, scoped(family, 'sync', name, target, work));
          assert(r.code === 0 || r.code === 1, 'Conflict must be handled without crashing');
          assert(await read(entry) === changed, 'Ordinary sync must not overwrite a target edit');
          assert(/skip|conflict|force|review|newer/i.test(r.stdout + r.stderr), 'Conflict handling must explain why target edits were preserved');
          ok(await cli(central, work, scoped(family, 'sync', name, target, work, ['--force'])));
          assert(await read(entry) === original, 'Explicit force must restore the central version');
        });
        if (ctx.observeArtifact) {
          try { checks.push(...await ctx.observeArtifact({ target, family, project: work, central, name, marker, bodyMarker: family === 'mcp' ? probe?.nonce ?? marker : bodyMarker, entry, files: await productSnapshot(work), ...(probe ? { mcp: probe } : {}) })); }
          catch {
            const secondStage: ProbeCheck['stage'] = family === 'mcp' || family === 'agents' && target === 'qodercli' ? 'execution' : family === 'agents' || family === 'rules' ? 'context' : 'activation';
            for (const observerStage of ['discovery', secondStage] as const) {
              const id = `integration:${target}:${family}:${observerStage}`;
              checks.push({ id, caseId: id, target, layer: 'integration', origin: 'ap-output', family, scope: 'project', source: 'combined',
                scenario: `ap-output/${observerStage}`, stage: observerStage, outcome: 'blocked',
                reason: 'The configured client observer failed before returning evidence. The product writer assertions are recorded independently.',
                evidence: [{ kind: 'diagnostic', detail: 'Observer failure; raw exception messages are intentionally omitted because they can contain credentials or private request data.', paths: [entry] }],
              });
            }
          }
        }
        const collected = path.join(base, family, `${target}-collected`);
        await check(family, 'collect', target, 'roundtrip-source-preserved', async () => {
          const before = await productSnapshot(work); ok(await cli(collected, work, scoped(family, 'collect', name, target, work, ['--force'])));
          assert(await contains(path.join(collected, family), marker), 'Collected central definition must contain native content');
          assert(same(before, await productSnapshot(work)), 'collect must preserve native source');
        });
        if (family === 'mcp' && target === 'claude-code') await check(family, 'update', target, 'collected-source-change', async () => {
          const updatedValue = probe ? `${probe.config.command}-updated` : `${marker}_UPDATED`;
          await write(entry, (await read(entry)).replace(probe ? JSON.stringify(probe.config.command) : marker, probe ? JSON.stringify(updatedValue) : updatedValue));
          ok(await cli(collected, work, ['mcp', 'update', name]));
          assert(await contains(path.join(collected, 'mcp'), updatedValue), 'MCP update must reread the recorded source');
        });
        if (target === 'claude-code') await check(family, 'organize', target, 'explicit-local-plan', async () => {
          const before = await productSnapshot(work); ok(await cli(central, work, scoped(family, 'organize', name, target, work, ['--dry-run'])));
          assert(same(before, await productSnapshot(work)), 'organize preview must preserve native files');
          ok(await cli(central, work, scoped(family, 'organize', name, target, work, ['--force'])));
          assert(await contains(work, marker), 'organize must retain a usable copy');
        });
        // Never let a successful rm claim rest only on its exit code.
        await check(family, 'rm', target, 'native-removal', async () => {
          const nativeName = family === 'rules' ? path.basename(entry) : name;
          ok(await cli(central, work, scoped(family, 'rm', nativeName, target, work)));
          if (family === 'mcp') { const doc = await mcpDocument(target, entry); assert(!doc[PRODUCT_TARGETS[target].mcp!.key]?.[name] && doc.ap_product_keep === true, 'Remove only owned MCP entry'); }
          else assert(!await exists(entry), 'Target removal must remove the native entry');
        });
      }
      await check(family, 'organize', 'cursor,claude-code', 'duplicate-plan-preserves-content', async () => {
        const work = await workspace(`${family}/duplicates`);
        // Each native copy is produced by ap, rather than hand-written as an expected output.
        for (const target of ['cursor', 'claude-code'] as const) ok(await cli(central, work, scoped(family, 'sync', name, target, work, ['--force'])));
        const args = [family, 'organize', name, '--target', 'cursor,claude-code', '--scope', 'local', '--cwd', work, ...(family === 'skills' ? ['--native'] : [])];
        const before = await productSnapshot(work); const preview = await cli(central, work, [...args, '--dry-run']); ok(preview);
        assert(same(before, await productSnapshot(work)), 'Duplicate preview must preserve all files');
        const applied = await cli(central, work, [...args, '--force']); ok(applied);
        assert(/report.only|duplicate|shared|non.organizable/i.test(preview.stdout + applied.stdout), 'Duplicate fixtures must appear in an actionable or report-only plan');
        assert(same(before, await productSnapshot(work)), 'These native targets have no shared owner selected: preserve both copies');
      });
      if (family === 'agents' || family === 'commands') for (const target of ['codex', 'claude-code'] as const) await check(family, 'sync', target, 'resource-bundle-roundtrip', async () => {
        const bundleName = `${name}-bundle`; const bundleSource = path.join(base, 'bundles', family, target, bundleName);
        const bundleBody = `---\nname: ${bundleName}\ndescription: Inert resource bundle\n---\nRead references/config.json. ${marker}_BUNDLE\n`;
        const resource = `${marker}_RESOURCE_CONTENT`;
        await write(path.join(bundleSource, family === 'agents' ? 'AGENT.md' : `${bundleName}.md`), bundleBody);
        await write(path.join(bundleSource, 'references', 'config.json'), JSON.stringify({ marker: resource }));
        const beforeSource = await productSnapshot(bundleSource);
        const bundleCentral = path.join(base, 'bundles', family, target, 'central'); const work = await workspace(`bundles/${family}/${target}/project`);
        // Commands add scans its source directory for named command packages;
        // agents add accepts the package itself.
        ok(await cli(bundleCentral, work, [family, 'add', family === 'commands' ? path.dirname(bundleSource) : bundleSource, '--name', bundleName]));
        ok(await cli(bundleCentral, work, scoped(family, 'sync', bundleName, target, work, ['--force'])));
        const nativeRoot = path.join(work, PRODUCT_TARGETS[target][family]!);
        const nativeFile = family === 'commands' ? path.join(nativeRoot, `${bundleName}.md`) : path.join(nativeRoot, bundleName, target === 'codex' ? 'agent.toml' : 'AGENT.md');
        assert((await read(nativeFile)).includes(`${marker}_BUNDLE`), 'Bundle entry must use the native file form');
        assert((await read(path.join(nativeRoot, bundleName, 'references', 'config.json'))).includes(resource), 'Bundle references must retain their relative paths and bytes');
        const beforeNative = await productSnapshot(work);
        const collected = path.join(base, 'bundles', family, target, 'collected');
        ok(await cli(collected, work, scoped(family, 'collect', bundleName, target, work, ['--force'])));
        assert(await contains(path.join(collected, family), resource), 'Bundle collect must preserve auxiliary resource content');
        assert(same(beforeSource, await productSnapshot(bundleSource)) && same(beforeNative, await productSnapshot(work)), 'Bundle import and collect must preserve their sources');
        evidence.push({ kind: 'config', detail: 'Native bundle entry and relative reference verified; client bundle discovery remains a separate observation.', paths: [nativeFile] });
      });
      if (family === 'commands') await check(family, 'migrate', 'codex', 'central-skill-original-preserved', async () => {
        const before = await productSnapshot(path.join(central, 'commands'));
        ok(await cli(central, project, ['commands', 'migrate', name, '--target', 'codex', '--dry-run']));
        assert(!await exists(path.join(central, 'skills', name)), 'Command migration preview must not create a skill');
        ok(await cli(central, project, ['commands', 'migrate', name, '--target', 'codex']));
        assert((await read(path.join(central, 'skills', name, 'SKILL.md'))).includes(marker), 'Migration must produce real skill');
        assert((await read(path.join(central, 'skills', name, 'agents', 'openai.yaml'))).includes('allow_implicit_invocation: false'), 'Codex explicit-only invocation must survive');
        assert(same(before, await productSnapshot(path.join(central, 'commands'))), 'Migration preserves original command');
      });
      if (family === 'commands') await check(family, 'migrate', 'antigravity', 'legacy-workflow-to-skill', async () => {
        const work = await workspace('legacy-workflow'); const legacy = path.join(work, '.agent/workflows', `${name}.md`);
        const migratedCentral = path.join(base, 'legacy-workflow-central');
        await write(legacy, body);
        ok(await cli(migratedCentral, work, scoped('commands', 'collect', name, 'antigravity', work)));
        ok(await cli(migratedCentral, work, ['commands', 'migrate', name, '--target', 'antigravity']));
        ok(await cli(migratedCentral, work, scoped('skills', 'sync', name, 'antigravity', work, ['--force'])));
        assert((await read(path.join(work, '.agents/skills', name, 'SKILL.md'))).includes(marker), 'Legacy command must become an actual synchronized skill');
        assert(await read(legacy) === body, 'Legacy workflow original must be preserved');
      });
      if (family === 'skills') for (const mode of ['copy', 'link', 'move']) await check(family, 'migrate', 'codex', mode, async () => {
        const work = await workspace(`migration-${mode}`); const original = path.join(work, '.codex/skills', name); const dest = path.join(work, '.agents/skills', name);
        await write(path.join(original, 'SKILL.md'), body);
        const args = ['skills', 'migrate', name, '--from', 'codex', '--scope', 'local', '--cwd', work, '--mode', mode];
        const before = await productSnapshot(work); ok(await cli(central, work, [...args, '--dry-run'])); assert(same(before, await productSnapshot(work)), 'Migration preview preserves all files');
        ok(await cli(central, work, args)); assert((await read(path.join(dest, 'SKILL.md'))).includes(marker), 'Migration destination retains source bytes');
        if (mode === 'copy') assert((await read(path.join(original, 'SKILL.md'))) === body, 'copy keeps original');
        if (mode === 'link') assert((await fs.lstat(original)).isSymbolicLink(), 'link mode leaves forwarding symlink');
        if (mode === 'move') assert(!await exists(original), 'move removes old location');
      });
      await check(family, 'rm', 'central', 'remove-owned-resource', async () => {
        const centralName = family === 'rules' ? `${name}.md` : name;
        ok(await cli(central, project, [family, 'rm', centralName]));
        assert(!await contains(path.join(central, family), marker), 'Central removal must remove fixture content');
      });
    }
  } finally {
    // The only recursive deletion is the directory returned by mkdtemp above.
    await fs.rm(base, { recursive: true, force: true });
  }
  return finishChecks();
}
