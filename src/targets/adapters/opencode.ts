import path from 'node:path';
import { statSync } from 'node:fs';
import { ANSI } from '../../util/ansi.js';
import type { TargetAdapter } from '../adapter-base.js';
import { cliBin } from '../builders/detection.js';
import { dotRules } from '../builders/paths.js';

const resourceDir = (kind: string) => ({ scope, projectRoot, homeDir }: Parameters<TargetAdapter['resolveSkillsDir']>[0]) =>
  scope === 'global' ? path.join(homeDir, '.config', 'opencode', kind) : path.join(projectRoot, '.opencode', kind);

export const opencodeAdapter: TargetAdapter = {
  id: 'opencode',
  label: 'OpenCode',
  color: ANSI.teal,
  aliases: ['opencode', 'open-code'],
  agentFormat: 'filesystem-markdown',
  // CLI:PATH 可执行文件,或安装脚本放置的实际二进制 ~/.opencode/bin/opencode。
  // 不使用 ~/.local/share/opencode 或 ~/.config/opencode(数据/配置,卸载后残留)。
  detectInstall: cliBin('opencode', (ctx) => path.join(ctx.homeDir, '.opencode', 'bin', 'opencode')),
  resolveSkillsDir: resourceDir('skills'),
  resolveLegacySkillsDirs: ({ scope, homeDir }) => scope === 'global' ? [path.join(homeDir, '.opencode', 'skills')] : [],
  resolveAgentsDir: resourceDir('agents'),
  resolveCommandsDir: resourceDir('commands'),
  resolveRulesDir: dotRules('.opencode'),
  resolveMcpConfig: ({ scope, projectRoot, homeDir }) => {
    const root = scope === 'global' ? path.join(homeDir, '.config', 'opencode') : projectRoot;
    const jsoncPath = path.join(root, 'opencode.jsonc');
    let hasJsonc = false;
    try { statSync(jsoncPath); hasJsonc = true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    return {
      configPath: hasJsonc ? jsoncPath : path.join(root, 'opencode.json'),
      format: hasJsonc ? 'jsonc' : 'json',
      serversKey: 'mcp',
      target: 'opencode',
    };
  },
  resolveLegacyMcpConfigs: ({ scope, projectRoot, homeDir }) => [{
    configPath: path.join(scope === 'global' ? homeDir : projectRoot, '.opencode', 'mcp.json'),
    format: 'json', serversKey: 'mcpServers',
  }],
};
