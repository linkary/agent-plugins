import path from 'node:path';
import { ANSI } from '../../util/ansi.js';
import type { TargetAdapter } from '../adapter-base.js';
import { guiApp } from '../builders/detection.js';

export const antigravityAdapter: TargetAdapter = {
  id: 'antigravity',
  label: 'Google Antigravity',
  color: ANSI.skyBlue,
  aliases: ['antigravity', 'anti-gravity'],
  // GUI IDE 应用本体,或 agy CLI;不使用应用数据目录(卸载后残留)。
  detectInstall: guiApp({
    macApps: ['Antigravity.app', 'Antigravity IDE.app'],
    winExe: ['Antigravity', 'Antigravity.exe'],
    cliBin: 'agy',
  }),
  resolveSkillsDir: ({ scope, projectRoot, homeDir, surface }) =>
    scope === 'global'
      ? path.join(homeDir, '.gemini', surface === 'cli' ? 'antigravity-cli' : 'config', 'skills')
      : path.join(projectRoot, '.agents', 'skills'),
  resolveLegacySkillsDirs: ({ scope, projectRoot, homeDir }) => [
    scope === 'global' ? path.join(homeDir, '.gemini', 'antigravity', 'skills') : path.join(projectRoot, '.agent', 'skills'),
  ],
  // Antigravity 不支持 agents 同步
  resolveAgentsDir: () => '',
  // Antigravity 的 commands 对应 workflows
  resolveCommandsDir: ({ scope, projectRoot, homeDir }) =>
    scope === 'global'
      ? path.join(homeDir, '.gemini', 'antigravity', 'global_workflows')
      : path.join(projectRoot, '.agent', 'workflows'),
  resolveRulesDir: ({ scope, projectRoot, homeDir }) =>
    scope === 'global' ? path.join(homeDir, '.gemini', 'config', 'rules') : path.join(projectRoot, '.agents', 'rules'),
  resolveMcpConfig: ({ scope, projectRoot, homeDir }) => ({
    configPath: scope === 'global' ? path.join(homeDir, '.gemini', 'config', 'mcp_config.json') : path.join(projectRoot, '.agents', 'mcp_config.json'),
    format: 'json',
    serversKey: 'mcpServers',
    target: 'antigravity',
  }),
  resolveLegacyMcpConfigs: ({ scope, homeDir }) => scope === 'global' ? [{
    configPath: path.join(homeDir, '.gemini', 'antigravity', 'mcp_config.json'), format: 'json', serversKey: 'mcpServers',
  }] : [],
};
