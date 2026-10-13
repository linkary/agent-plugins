import { listCentralSkills, getCentralSkillPath } from '../../core/skill-store.js';
import { ANSI } from '../../util/ansi.js';
import { getBooleanFlag, getPositiveIntFlag } from '../../util/flag-utils.js';
import { searchRemoteForGroup } from '../../util/remote-find.js';
import type { RemoteFindResponse } from '../../util/remote-find.js';
import { writeRemoteFindResultBlock } from '../../util/find-render.js';
import { readSkillDescription } from '../../util/skill-meta.js';
import type { ParsedFlags } from '../../util/options.js';
import type { CliRunContext } from '../../runner/cli.js';

export async function cmdSkillsFind(positionals: string[], flags: ParsedFlags, _ctx: CliRunContext) {
  const query = positionals.join(' ').trim();
  const needle = query.toLowerCase();
  const verbose = flags.verbose === true || flags.v === true;
  const offline = getBooleanFlag(flags, 'offline');
  const limit = getPositiveIntFlag(flags, 'limit', 8, { min: 1, max: 20 });
  const remotePromise: Promise<RemoteFindResponse> =
    needle && !offline
      ? searchRemoteForGroup('skills', query, { limit })
      : Promise.resolve({ results: [], error: undefined });

  const skills = await listCentralSkills();
  const localRows = await Promise.all(
    skills.map(async (name) => {
      const desc = await readSkillDescription(getCentralSkillPath(name));
      const haystack = `${name}\n${desc ?? ''}`.toLowerCase();
      return { name, desc, haystack };
    }),
  );

  let localMatched = 0;
  for (const row of localRows) {
    if (needle && !row.haystack.includes(needle)) continue;

    localMatched++;
    process.stdout.write(`${ANSI.cyan}${row.name}${ANSI.reset}\n`);
    if (verbose && row.desc) process.stdout.write(`  ${ANSI.dim}${row.desc}${ANSI.reset}\n`);
  }

  if (!needle) {
    if (skills.length === 0) {
      process.stdout.write('(no skills installed)\n');
      return 0;
    }
    process.stdout.write(`\n${ANSI.dim}${localMatched} local match(es)${ANSI.reset}\n`);
    return 0;
  }

  const remote = await remotePromise;
  if (verbose && remote.cached) {
    process.stdout.write(`${ANSI.dim}remote cache hit${ANSI.reset}\n`);
  }

  writeRemoteFindResultBlock(remote.results, { verbose, leadingBlank: localMatched > 0 });

  const total = localMatched + remote.results.length;
  if (total === 0) {
    process.stdout.write(`No matches for "${query}".\n`);
  }
  if (verbose && remote.error) {
    process.stdout.write(`${ANSI.dim}remote search unavailable: ${remote.error}${ANSI.reset}\n`);
  }

  const summary: string[] = [];
  if (localMatched > 0) summary.push(`${localMatched} local`);
  if (remote.results.length > 0) summary.push(`${remote.results.length} remote`);
  if (summary.length > 0) {
    process.stdout.write(`\n${ANSI.dim}${summary.join(', ')} match(es)${ANSI.reset}\n`);
  }
  return 0;
}
