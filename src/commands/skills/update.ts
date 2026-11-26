import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import readline from 'node:readline';
import { Writable } from 'node:stream';
import { loadRegistry, saveRegistry, normalizeRepoUrl } from '../../core/registry.js';
import { getCentralSkillPath } from '../../core/skill-store.js';
import { getCentralSkillsDir } from '../../util/apg-paths.js';
import { assertSafeSkillDestination, assertSafeSkillReplacement } from '../../util/skill-transfer.js';
import { ensureDir, pathExists, removeDir } from '../../util/fs-utils.js';
import { copyDir } from '../../util/copy-dir.js';
import { detectSkillStatus } from '../../util/skill-compare.js';
import { promptMultiSelect } from '../../util/prompt.js';
import { runGitCapture, isSkillDir } from '../../util/git-utils.js';
import { ANSI } from '../../util/ansi.js';
import type { ParsedFlags } from '../../util/options.js';
import type { CliRunContext } from '../../runner/cli.js';

export async function cmdSkillsUpdate(positionals: string[], flags: ParsedFlags, _ctx: CliRunContext) {
  const dryRun = flags['dry-run'] === true;
  const force = flags.force === true || flags.overwrite === true;
  const all = flags.all === true;
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);

  const registry = await loadRegistry();

  // If specific skills provided, update just those
  if (positionals.length > 0) {
    return await updateSpecificSkills(positionals, registry, dryRun, force);
  }

  // Otherwise, update from all tracked repos
  const repos = registry.repos ?? {};
  const repoKeys = Object.keys(repos);

  if (repoKeys.length === 0) {
    process.stdout.write('(no repos tracked - use "ap skills add <repo>" to add skills from GitHub)\n');
    return 0;
  }
  const activeRepoKeys = repoKeys.filter((repoKey) =>
    repos[repoKey]!.skills.some((skillName) => isCurrentRepoSkill(registry, skillName, repoKey)),
  );

  if (activeRepoKeys.length === 0) {
    process.stdout.write('All skills up-to-date.\n');
    return 0;
  }

  let totalUpdated = 0;
  const tempDirs: string[] = [];
  const askpassScripts: string[] = [];

  type PendingUpdate = {
    skillName: string;
    srcDir: string;
    repoKey: string;
    status: 'update' | 'identical' | 'missing';
    repoUrl: string;
  };

  const allUpdates: PendingUpdate[] = [];
  let failedUpdates = 0;
  let missingDuringUpdate = 0;

  try {
    const preflight = await checkRepoCredentials(
      activeRepoKeys.map((repoKey) => ({ repoKey, url: repos[repoKey]!.url })),
    );
    const concurrency = Math.min(4, activeRepoKeys.length);
    if (!process.stdout.isTTY) {
      process.stdout.write(`Checking ${activeRepoKeys.length} repo(s)...\n`);
    }

    const progress = createProgress({ total: activeRepoKeys.length, label: 'repos', action: 'Checking', concurrency });
    const repoResults = await mapLimit(activeRepoKeys, concurrency, async (repoKey, _index, slot) => {
      const repo = repos[repoKey]!;
      progress.start(slot, repo.url);
      try {
        const skillNames = repo.skills.filter((skillName) => isCurrentRepoSkill(registry, skillName, repoKey));
        if (skillNames.length === 0) {
          progress.finishSlot(slot, 'checked', repo.url);
          return { updates: [] as PendingUpdate[] };
        }

        const preflightError = preflight.failures.get(repoKey);
        if (preflightError) {
          progress.finishSlot(slot, 'failed', repo.url, summarizeFailure(preflightError, repo.url));
          return {
            updates: [] as PendingUpdate[],
            error: preflightError,
          };
        }

        const tmpDir = path.join(os.tmpdir(), `apd-update-${Math.random().toString(36).slice(2, 8)}`);
        tempDirs.push(tmpDir); // Track for cleanup
        await ensureDir(tmpDir);
        const cloneDest = path.join(tmpDir, 'repo');

        const credential = preflight.credentials.get(repoKey);
        const gitEnv = credential ? await createCredentialGitEnv(credential, askpassScripts) : nonInteractiveGitEnv();
        const cloneResult = await runGitCapture(['clone', '--depth', '1', '--quiet', repo.url, cloneDest], { env: gitEnv });
        if (cloneResult.code !== 0) {
          const error = formatGitError(cloneResult.stderr);
          progress.finishSlot(slot, 'failed', repo.url, error);
          return {
            updates: [] as PendingUpdate[],
            error: `${ANSI.red}Failed to clone ${repo.url}: ${error}${ANSI.reset}`,
          };
        }

        if (repo.ref) {
          const fetchResult = await runGitCapture(['-C', cloneDest, 'fetch', '--depth', '1', '--quiet', 'origin', repo.ref], {
            env: gitEnv,
          });
          const checkoutCode =
            fetchResult.code === 0
              ? await runGitCapture(['-C', cloneDest, 'checkout', '--quiet', repo.ref], { env: gitEnv })
              : { code: 1, stdout: '', stderr: fetchResult.stderr };
          if (fetchResult.code !== 0 || checkoutCode.code !== 0) {
            const error = formatGitError(fetchResult.code !== 0 ? fetchResult.stderr : checkoutCode.stderr);
            progress.finishSlot(slot, 'failed', repo.url, error);
            return {
              updates: [] as PendingUpdate[],
              error: `${ANSI.red}Failed to checkout ${repo.ref} from ${repo.url}: ${error}${ANSI.reset}`,
            };
          }
        }

        let searchDir = cloneDest;
        const skillsSubdir = path.join(cloneDest, 'skills');
        if (await pathExists(skillsSubdir)) {
          const stat = await fs.stat(skillsSubdir);
          if (stat.isDirectory()) {
            searchDir = skillsSubdir;
          }
        }

        const updates: PendingUpdate[] = [];
        for (const skillName of skillNames) {
          const srcDir = path.join(searchDir, skillName);
          if (!(await pathExists(srcDir)) || !(await isSkillDir(srcDir))) {
            updates.push({ skillName, srcDir, repoKey, status: 'missing', repoUrl: repo.url });
            continue;
          }

          const destDir = getCentralSkillPath(skillName);
          await assertSafeSkillDestination(destDir, [getCentralSkillsDir()]);
          const { status } = await detectSkillStatus(srcDir, destDir);
          updates.push({
            skillName,
            srcDir,
            repoKey,
            status: status === 'new' ? 'update' : status as 'update' | 'identical',
            repoUrl: repo.url,
          });
        }
        progress.finishSlot(slot, 'checked', repo.url);
        return { updates };
      } catch (err) {
        progress.finishSlot(slot, 'failed', repo.url, String(err));
        return {
          updates: [] as PendingUpdate[],
          error: `${ANSI.red}Failed to check ${repo.url}: ${String(err)}${ANSI.reset}`,
        };
      }
    });
    progress.finish();

    let failedRepoCount = 0;
    for (const result of repoResults) {
      allUpdates.push(...result.updates);
      if (result.error) {
        failedRepoCount++;
        process.stderr.write(`${result.error}\n`);
      }
    }

    // Filter updates
    const updatesAvailable = allUpdates.filter((u) => u.status === 'update');
    const identicalCount = allUpdates.filter((u) => u.status === 'identical').length;
    const missingCount = allUpdates.filter((u) => u.status === 'missing').length;

    process.stdout.write(
      `Found ${allUpdates.length} scanned: ${ANSI.yellow}${updatesAvailable.length} update${ANSI.reset}, ${ANSI.dim}${identicalCount} identical${ANSI.reset}` +
        (missingCount > 0 ? `, ${ANSI.red}${missingCount} missing${ANSI.reset}` : '') +
        (failedRepoCount > 0 ? `, ${ANSI.red}${failedRepoCount} repo failed${ANSI.reset}` : '') +
        '\n',
    );

    if (updatesAvailable.length === 0) {
      process.stdout.write(
        failedRepoCount > 0 ? 'No updates found in repos checked successfully.\n' : 'All skills up-to-date.\n',
      );
      return allUpdates.length > 0 || failedRepoCount === 0 ? 0 : 1;
    }

    let toUpdate: PendingUpdate[] = [];
    if (interactive && !all) {
      const selectedIndices = await promptMultiSelect({
        message: 'Select skills to update:',
        options: updatesAvailable.map((u, i) => ({
          label: `${u.skillName} (${ANSI.dim}${u.repoUrl}${ANSI.reset})`,
          value: String(i),
        })),
        defaultSelected: 'all',
      });

      if (selectedIndices.length === 0) {
        process.stdout.write('Skipped.\n');
        return 0;
      }
      toUpdate = selectedIndices.map(i => updatesAvailable[Number(i)]!);
    } else {
      toUpdate = updatesAvailable;
    }

    // Execute updates
    const affectedRepos = new Set<string>();
    for (const update of toUpdate) {
      const { skillName, srcDir, repoKey } = update;
      const destDir = getCentralSkillPath(skillName);

      if (!(await pathExists(srcDir)) || !(await isSkillDir(srcDir))) {
        process.stderr.write(
          `${ANSI.red}Missing in repo (skipped): ${skillName}${ANSI.reset}\n`,
        );
        missingDuringUpdate++;
        continue;
      }

      if (dryRun) {
        process.stdout.write(`[dry-run] update ${skillName}\n`);
        totalUpdated++;
        continue;
      }

      try {
        await assertSafeSkillReplacement(srcDir, destDir, [getCentralSkillsDir()]);
        await removeDir(destDir);
        await copyDir(srcDir, destDir, { ignoreNames: ['.git'] });
      } catch (err) {
        process.stderr.write(
          `${ANSI.red}Failed to update ${skillName}: ${String(err)}${ANSI.reset}\n`,
        );
        failedUpdates++;
        continue;
      }

      if (registry.skills[skillName]) {
        registry.skills[skillName]!.updatedAt = new Date().toISOString();
      }

      affectedRepos.add(repoKey);
      process.stdout.write(`${ANSI.green}Updated: ${skillName}${ANSI.reset}\n`);
      totalUpdated++;
    }

    // Update timestamps for repos that had updates (or maybe all scanned repos?)
    // Traditionally we update timestamp if we successfully checked it.
    // But logic before was: if we updated a skill, we update repo timestamp.
    // Let's stick to updating timestamp if we successfully synced.
    
    // Actually, if we CHECKED and it was identical, we should also probably update the repo timestamp to show we checked.
    // But let's follow the previous logic roughly: update if we changed something.
    for (const key of affectedRepos) {
      if (registry.repos?.[key]) {
        registry.repos[key]!.updatedAt = new Date().toISOString();
      }
    }

  } finally {
    // Cleanup all temp dirs
    for (const dir of tempDirs) {
      await removeDir(dir);
    }
    for (const file of askpassScripts) {
      await fs.rm(file, { force: true });
    }
  }

  if (!dryRun && totalUpdated > 0) await saveRegistry(registry);
  process.stdout.write(`\n${totalUpdated} skill(s) updated.\n`);
  if (missingDuringUpdate > 0) {
    process.stdout.write(`${missingDuringUpdate} skill(s) missing in repo and skipped.\n`);
  }
  if (failedUpdates > 0) {
    process.stderr.write(`${failedUpdates} skill(s) failed to update.\n`);
  }
  return totalUpdated > 0 ? 0 : failedUpdates > 0 ? 1 : 0;
}

type GitCredential = {
  username: string;
  password: string;
};

function isCurrentRepoSkill(
  registry: Awaited<ReturnType<typeof loadRegistry>>,
  skillName: string,
  repoKey: string,
): boolean {
  const record = registry.skills[skillName];
  if (!record || record.source.type !== 'git') {
    return false;
  }

  return normalizeRepoUrl(record.source.url) === repoKey;
}

function nonInteractiveGitEnv(): NodeJS.ProcessEnv {
  return {
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
  };
}

type CredentialPreflight = {
  credentials: Map<string, GitCredential>;
  failures: Map<string, string>;
};

async function checkRepoCredentials(
  repos: { repoKey: string; url: string }[],
): Promise<CredentialPreflight> {
  const credentials = new Map<string, GitCredential>();
  const failures = new Map<string, string>();
  const httpsRepos = repos.filter((repo) => /^https?:\/\//.test(repo.url));

  if (httpsRepos.length === 0) {
    return { credentials, failures };
  }

  const preflight = await mapLimit(httpsRepos, Math.min(4, httpsRepos.length), async (repo) => {
    const result = await runGitCapture(['ls-remote', '--heads', repo.url], { env: nonInteractiveGitEnv() });
    let stderr = result.stderr;
    let needsCredential = result.code !== 0 && looksLikeCredentialFailure(result.stderr);
    if (needsCredential) {
      const githubStatus = await checkGitHubRepoStatus(repo.url);
      if (githubStatus === 'not-found') {
        needsCredential = false;
        stderr = 'GitHub repository not found';
      }
    }

    return {
      repo,
      code: result.code,
      stderr,
      needsCredential,
    };
  });

  for (const item of preflight) {
    if (item.code !== 0 && !item.needsCredential) {
      failures.set(item.repo.repoKey, `${ANSI.red}Failed to access ${item.repo.url}: ${formatGitError(item.stderr)}${ANSI.reset}`);
      continue;
    }
    if (!item.needsCredential) continue;

    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      process.stderr.write(
        `${ANSI.red}Cannot prompt for credentials in non-interactive mode: ${item.repo.url}${ANSI.reset}\n`,
      );
      failures.set(item.repo.repoKey, `${ANSI.red}Failed to access ${item.repo.url}: credentials required${ANSI.reset}`);
      continue;
    }

    const username = await promptLine(`Username for '${item.repo.url}': `);
    const password = await promptHidden(`Token/password for '${item.repo.url}': `);
    if (username.length === 0 || password.length === 0) {
      process.stderr.write(`${ANSI.red}Incomplete credentials for repo: ${item.repo.url}${ANSI.reset}\n`);
      failures.set(item.repo.repoKey, `${ANSI.red}Failed to access ${item.repo.url}: incomplete credentials${ANSI.reset}`);
      continue;
    }

    credentials.set(item.repo.repoKey, { username, password });
  }

  return { credentials, failures };
}

function looksLikeCredentialFailure(stderr: string): boolean {
  const text = stderr.toLowerCase();
  return (
    text.includes('could not read username') ||
    text.includes('authentication failed') ||
    text.includes('terminal prompts disabled') ||
    text.includes('authentication required')
  );
}

function formatGitError(stderr: string): string {
  const firstLine = stripAnsi(stderr)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return firstLine?.replace(/^remote:\s*/i, '') ?? 'unknown git error';
}

function summarizeFailure(error: string, repoUrl: string): string {
  const clean = stripAnsi(error).replace(repoUrl, '').replace(/^Failed to (access|clone|check)\s*:?\s*/i, '');
  return clean.replace(/^:\s*/, '').trim() || 'failed';
}

function stripAnsi(value: string): string {
  return value.replace(/\x1b\[[0-9;]*m/g, '');
}

type GitHubRepoStatus = 'exists' | 'not-found' | 'unknown';

async function checkGitHubRepoStatus(repoUrl: string): Promise<GitHubRepoStatus> {
  const apiUrl = getGitHubRepoApiUrl(repoUrl);
  if (!apiUrl || typeof fetch !== 'function') {
    return 'unknown';
  }

  try {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'agent-plugins',
    };
    const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const response = await fetch(apiUrl, { headers });
    if (response.status === 404) {
      return 'not-found';
    }
    if (response.ok) {
      return 'exists';
    }
  } catch {
    return 'unknown';
  }

  return 'unknown';
}

function getGitHubRepoApiUrl(repoUrl: string): string | null {
  try {
    const parsed = new URL(repoUrl);
    if (parsed.hostname.toLowerCase() !== 'github.com') {
      return null;
    }

    const [owner, repo] = parsed.pathname.replace(/^\/+|\/+$/g, '').split('/');
    if (!owner || !repo) {
      return null;
    }

    return `https://api.github.com/repos/${owner}/${repo.replace(/\.git$/i, '')}`;
  } catch {
    return null;
  }
}

async function createCredentialGitEnv(
  credential: GitCredential,
  askpassScripts: string[],
): Promise<NodeJS.ProcessEnv> {
  const askpassPath = path.join(os.tmpdir(), `apd-askpass-${Math.random().toString(36).slice(2, 8)}.sh`);
  await fs.writeFile(
    askpassPath,
    [
      '#!/bin/sh',
      'case "$1" in',
      '*Username*|*username*) printf "%s\\n" "$APG_GIT_USERNAME" ;;',
      '*) printf "%s\\n" "$APG_GIT_PASSWORD" ;;',
      'esac',
      '',
    ].join('\n'),
    { mode: 0o700 },
  );
  askpassScripts.push(askpassPath);

  return {
    ...nonInteractiveGitEnv(),
    GIT_ASKPASS: askpassPath,
    APG_GIT_USERNAME: credential.username,
    APG_GIT_PASSWORD: credential.password,
  };
}

async function promptLine(question: string): Promise<string> {
  return await new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

async function promptHidden(question: string): Promise<string> {
  return await new Promise((resolve) => {
    let muted = false;
    const output = new Writable({
      write(chunk, _encoding, callback) {
        if (!muted) {
          process.stdout.write(chunk);
        }
        callback();
      },
    });
    const rl = readline.createInterface({ input: process.stdin, output, terminal: true });

    process.stdout.write(question);
    muted = true;
    rl.question('', (answer) => {
      muted = false;
      process.stdout.write('\n');
      rl.close();
      resolve(answer.trim());
    });
  });
}

type ProgressStatus = 'checked' | 'failed';

function createProgress(params: { total: number; label: string; action: string; concurrency: number }) {
  type SlotState = {
    status: 'idle' | 'running';
    message: string;
  };
  type FinishedEntry = {
    status: ProgressStatus;
    message: string;
    detail?: string;
  };

  let done = 0;
  let failed = 0;
  let frame = 0;
  let rendered = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  const startedAt = Date.now();
  const enabled = Boolean(process.stdout.isTTY);
  const frames = ['-', '\\', '|', '/'];
  const slots: SlotState[] = Array.from({ length: params.concurrency }, () => ({ status: 'idle', message: '' }));
  const finishedEntries: FinishedEntry[] = [];
  const visibleRows = params.concurrency + 1;
  const lineCount = visibleRows + 2;

  const render = (final = false) => {
    if (!enabled) return;
    if (rendered) {
      process.stdout.write(`\x1b[${lineCount}A`);
    }

    const elapsed = formatElapsed(Date.now() - startedAt);
    if (final) {
      const failedText = failed > 0 ? ` (${failed} failed)` : '';
      const color = failed > 0 ? ANSI.yellow : ANSI.green;
      process.stdout.write(`\r\x1b[K${color}Checked${ANSI.reset} ${params.total} ${params.label} in ${elapsed}${failedText}\n`);
      for (const row of getVisibleRows(slots, finishedEntries, visibleRows)) {
        process.stdout.write(`\r\x1b[K  ${formatProgressRow(row, frame)}\n`);
      }
      process.stdout.write(`\r\x1b[K${formatProgressBar(done, params.total)} ${done}/${params.total}\n`);
      rendered = false;
      return;
    }

    const failedText = failed > 0 ? ` ${ANSI.red}failed ${failed}${ANSI.reset}` : '';
    const spinner = frames[frame % frames.length]!;
    frame++;

    process.stdout.write(
      `\r\x1b[K${spinner} ${params.action} ${params.label} ${done}/${params.total}${failedText} ${ANSI.dim}${elapsed}${ANSI.reset}\n`,
    );
    for (const row of getVisibleRows(slots, finishedEntries, visibleRows)) {
      process.stdout.write(`\r\x1b[K  ${formatProgressRow(row, frame)}\n`);
    }
    process.stdout.write(`\r\x1b[K${formatProgressBar(done, params.total)} ${done}/${params.total}\n`);
    rendered = true;
  };

  render();
  if (enabled) {
    timer = setInterval(() => render(), 120);
  }

  return {
    start(slot: number, message: string) {
      slots[slot] = { status: 'running', message };
      render();
    },
    finishSlot(slot: number, status: ProgressStatus, message?: string, detail?: string) {
      done++;
      if (status === 'failed') {
        failed++;
      }
      finishedEntries.push({ status, message: message ?? slots[slot]?.message ?? '', detail });
      slots[slot] = { status: 'idle', message: '' };
      render();
    },
    finish() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      render(true);
    },
  };
}

type ProgressRow = {
  status: 'idle' | 'running' | ProgressStatus;
  message: string;
  detail?: string;
};

function getVisibleRows(
  slots: { status: 'idle' | 'running'; message: string }[],
  finishedEntries: { status: ProgressStatus; message: string; detail?: string }[],
  visibleRows: number,
): ProgressRow[] {
  const running = slots.filter((slot) => slot.status === 'running');
  const failures = finishedEntries
    .filter((entry) => entry.status === 'failed')
    .slice(-Math.max(0, visibleRows - running.length));
  const remaining = Math.max(0, visibleRows - failures.length - running.length);
  const done = finishedEntries.filter((entry) => entry.status === 'checked').slice(-remaining);
  const rows: ProgressRow[] = [...failures, ...running, ...done];

  while (rows.length < visibleRows) {
    rows.push({ status: 'idle', message: '' });
  }

  return rows.slice(0, visibleRows);
}

function formatProgressRow(row: ProgressRow, frame: number): string {
  const repo = row.message ? truncateMiddle(row.message, 72) : 'waiting';
  if (row.status === 'running') {
    const frames = ['-', '\\', '|', '/'];
    return `${frames[frame % frames.length]!} ${formatIndeterminateBar(frame)} ${repo}`;
  }
  if (row.status === 'checked') {
    return `${ANSI.green}done${ANSI.reset} ${formatProgressBar(1, 1, 18)} ${repo}`;
  }
  if (row.status === 'failed') {
    const detail = row.detail ? `[${truncateMiddle(row.detail, 28)}] ` : '';
    return `${ANSI.red}fail${ANSI.reset} ${detail}${repo}`;
  }
  return `${ANSI.dim}- ${formatProgressBar(0, 1, 18)} waiting${ANSI.reset}`;
}

function formatProgressBar(done: number, total: number, width = 28): string {
  const filled = total === 0 ? width : Math.floor((done / total) * width);
  const hasRemaining = done < total;
  return (
    '[' +
    `${'='.repeat(filled)}` +
    `${hasRemaining ? '>' : ''}` +
    `${'-'.repeat(Math.max(0, width - filled - (hasRemaining ? 1 : 0)))}` +
    ']'
  );
}

function formatIndeterminateBar(frame: number): string {
  const width = 18;
  const segment = 5;
  const start = frame % (width + segment);
  let bar = '';

  for (let i = 0; i < width; i++) {
    const active = i >= start - segment && i < start;
    bar += active ? '=' : '-';
  }

  return `[${bar}]`;
}

function formatElapsed(ms: number): string {
  const seconds = ms / 1000;
  if (seconds < 10) {
    return `${seconds.toFixed(1)}s`;
  }
  return `${Math.round(seconds)}s`;
}

function truncateMiddle(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }
  const keep = Math.max(4, Math.floor((maxLength - 3) / 2));
  return `${value.slice(0, keep)}...${value.slice(-keep)}`;
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number, workerIndex: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));

  await Promise.all(
    Array.from({ length: workerCount }, async (_unused, workerIndex) => {
      while (true) {
        const index = next++;
        if (index >= items.length) break;
        results[index] = await fn(items[index]!, index, workerIndex);
      }
    }),
  );

  return results;
}

async function updateSpecificSkills(
  skillNames: string[],
  registry: Awaited<ReturnType<typeof loadRegistry>>,
  dryRun: boolean,
  force: boolean,
): Promise<number> {
  let updated = 0;

  for (const name of skillNames) {
    const record = registry.skills[name];
    const dest = getCentralSkillPath(name);
    await assertSafeSkillDestination(dest, [getCentralSkillsDir()]);

    if (!(await pathExists(dest))) {
      process.stderr.write(`Missing skill: ${name}\n`);
      continue;
    }

    if (!record) {
      process.stderr.write(`No registry entry for: ${name}\n`);
      continue;
    }

    if (record.source.type === 'local') {
      const srcPath = record.source.path;
      if (!(await pathExists(srcPath))) {
        process.stderr.write(`Local source missing: ${srcPath}\n`);
        continue;
      }
      if (!force) {
        process.stderr.write(`Use --force to overwrite local skill: ${name}\n`);
        continue;
      }
      await assertSafeSkillReplacement(srcPath, dest, [getCentralSkillsDir()]);
      if (dryRun) {
        process.stdout.write(`[dry-run] update ${name}\n`);
        updated++;
        continue;
      }
      await removeDir(dest);
      await copyDir(srcPath, dest, { ignoreNames: ['.git'] });
      record.updatedAt = new Date().toISOString();
      updated++;
      process.stdout.write(`Updated: ${name}\n`);
      continue;
    }

    if (record.source.type === 'git') {
      // Find which repo this skill belongs to
      const repoKey = normalizeRepoUrl(record.source.url);
      const repo = registry.repos?.[repoKey];
      if (!repo) {
        process.stderr.write(`Repo not tracked: ${record.source.url} (re-add with "ap skills add ${record.source.url}")\n`);
        continue;
      }
      process.stdout.write(`Run "ap skills update" without args to update from repos.\n`);
      continue;
    }

    process.stderr.write(`Cannot update collected skill: ${name}\n`);
  }

  if (!dryRun) await saveRegistry(registry);
  return updated > 0 ? 0 : 1;
}
