import { ANSI } from './ansi.js';
import type { RemoteFindResult } from './remote-find.js';

/**
 * 渲染 `find` 的「Remote results」区块(5 个 group 共用同一套输出)。
 * 关键点:`add:` 是唯一可直接执行的命令,所以高亮;`url:` 只是浏览页,
 * 标注清楚且弱化,避免用户误把它当成 add 的参数。
 */
export function writeRemoteFindResultBlock(
  results: RemoteFindResult[],
  opts: { verbose: boolean; leadingBlank: boolean },
): void {
  if (results.length === 0) return;
  if (opts.leadingBlank) process.stdout.write('\n');
  process.stdout.write(`${ANSI.bold}Remote results${ANSI.reset}\n`);
  for (const item of results) {
    process.stdout.write(`${ANSI.magenta}${item.name}${ANSI.reset}`);
    if (item.badge) process.stdout.write(` ${ANSI.yellow}${item.badge}${ANSI.reset}`);
    process.stdout.write('\n');
    if (item.source) process.stdout.write(`  ${ANSI.dim}source:${ANSI.reset} ${item.source}\n`);
    if (item.addHint)
      process.stdout.write(`  ${ANSI.green}add:${ANSI.reset} ${ANSI.bold}${item.addHint}${ANSI.reset}\n`);
    if (item.url) {
      process.stdout.write(`  ${ANSI.dim}web (browse only):${ANSI.reset} ${ANSI.dim}${item.url}${ANSI.reset}\n`);
    }
    if (opts.verbose && item.description) {
      process.stdout.write(`  ${ANSI.dim}${item.description}${ANSI.reset}\n`);
    }
  }
}
