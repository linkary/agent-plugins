| Target | [skills](./skills.md) | [mcp](./mcp.md) | [AGENTS.md](./memory.md) | [rules](./rules.md) | [subagents](./agents.md) | [plugins](./plugins.md) | [hooks](./hooks.md) | [commands](./commands.md) | [workflow](./workflows.md) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| User path under `~/.agents/` | `skills/<name>/SKILL.md` | `mcp*` / `config.toml` | `AGENTS.md` | `rules/` | `agents/<name>.md` | `plugins/` | `hooks.json` | `commands/` | `workflows/` |
| [Cursor](https://cursor.com/docs/skills) | ◐<br/>local clients only<br/>also `~/.cursor/skills` | ? | ✘ | ? | ? | ? | ? | ? | ? |
| [Codex](https://learn.chatgpt.com/docs/build-skills) | ✔︎<br/>0.174.0 catalog and body reproduced<br/>also `~/.codex/skills` | ?<br/>`config.toml` not discovered in 0.174.0 | ✘ | ?<br/>shared policy not enforced in 0.174.0; discovery observer blocked | ?<br/>shared TOML agent not discovered in 0.174.0 | ◐<br/>`marketplace.json` catalog only; install/enable separately<br/>0.174.0 user observer unavailable | ?<br/>0.174.0 user observer unavailable | ?<br/>0.174.0 TUI observer version-blocked | ? |
| [Claude Code](https://code.claude.com/docs/en/skills) | ?<br/>not discovered in 2.1.336<br/>use `~/.claude/skills` | ?<br/>four shared config candidates not discovered in 2.1.336 | ✘ | ?<br/>always-on and matching Read not observed in 2.1.336 | ?<br/>not discovered in 2.1.336 | ?<br/>explicit plugin-dir tests do not establish shared-root discovery | ?<br/>2.1.336 user test blocked by existing hooks | ?<br/>not discovered in 2.1.336 | ? |
| [Google Antigravity App / IDE](https://antigravity.google/docs/skills) | ?<br/>project `.agents/skills` supported<br/>user: `~/.gemini/config/skills` | ?<br/>shared project path supported separately | ✘ | ?<br/>shared project path supported separately | ?<br/>shared project path supported separately | ? | ?<br/>shared project path supported separately | ? | ?<br/>legacy workflows retired |
| [Google Antigravity CLI](https://antigravity.google/docs/skills) | ?<br/>not observed in 1.5.1; 1.5.23 startup blocked<br/>use `~/.gemini/antigravity-cli/skills` | ?<br/>earlier user candidate not observed; 1.5.23 blocked | ✘ | ?<br/>1.5.23 startup blocked | ?<br/>1.5.23 startup blocked | ?<br/>not observed in 1.5.2; 1.5.23 blocked | ?<br/>1.5.23 blocked by existing hooks | ?<br/>1.5.23 startup blocked | ?<br/>legacy workflows retired |
| [OpenCode](https://opencode.ai/docs/skills/) | ✔︎<br/>also `~/.config/opencode/skills` | ? | ? | ? | ? | ? | ? | ? | ? |
| [Qoder IDE](https://docs.qoder.com/extensions/skills) | ?<br/>positive user report; user/project scope unresolved<br/>native: `~/.qoder/skills` | ? | ? | ? | ? | ? | ? | ? | ? |
| [Qoder CLI](https://docs.qoder.com/cli/Skills) | ✔︎<br/>1.1.98 user catalog reproduced; body observer version-blocked<br/>also `~/.qoder/skills` | ?<br/>four shared config candidates not discovered in 1.1.98 | ✘ | ?<br/>1.1.98 context/activation blocked | ?<br/>1.1.98 observer version-blocked | ?<br/>1.1.98 observer version-blocked | ?<br/>1.1.98 observer version-blocked | ?<br/>1.1.98 observer version-blocked | ? |
| [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-skills) | ✔︎<br/>also `~/.copilot/skills` | ? | ? | ? | ? | ? | ? | ? | ? |
| [Cline VS Code / CLI / SDK](https://docs.cline.bot/getting-started/config) | ✔︎<br/>documented; old CLI 1.0.4 local test blocked<br/>also `~/.cline/skills` | ? | ✔︎<br/>documented; old CLI local test unverified | ? | ? | ?<br/>CLI/SDK shared package root has source-only evidence | ? | ? | ? |
| [Roo Code](https://roocodeinc.github.io/Roo-Code/features/skills/) | ✔︎<br/>also `~/.roo/skills` | ? | ? | ? | ? | ? | ? | ? | ? |
| [Kilo Code](https://kilo.ai/docs/customize/skills) | ✔︎<br/>also `~/.kilo/skills` | ? | ? | ? | ? | ? | ? | ? | ? |
| [Amp](https://ampcode.com/docs/customize/skills) | ✔︎<br/>global shared loading must be enabled<br/>also `~/.config/amp/skills`, `~/.config/agents/skills` | ? | ? | ? | ? | ? | ? | ? | ? |
| [Kimi Code CLI](https://www.kimi.com/code/docs/en/kimi-code-cli/customization/skills.html) | ✔︎<br/>also `$KIMI_CODE_HOME/skills` (default `~/.kimi-code/skills`) | ? | ✔︎ | ? | ✔︎<br/>client-specific Markdown/frontmatter | ? | ? | ? | ? |
| [Pi coding agent](https://github.com/earendil-works/pi/blob/0441483926f283e42ca44eb7b4a46552e9469d6f/packages/coding-agent/docs/skills.md) | ✔︎<br/>also `~/.pi/agent/skills` by default | ? | ? | ? | ? | ? | ? | ? | ? |
| [Zed built-in Agent](https://zed.dev/docs/ai/skills) | ✔︎<br/>direct-child folders only; external agents excluded | ? | ? | ? | ? | ? | ? | ? | ? |
| [Warp](https://docs.warp.dev/agents/capabilities/skills) | ✔︎<br/>also `~/.warp/skills` | ? | ? | ? | ? | ? | ? | ? | ? |
| [Augment IDE / JetBrains](https://docs.augmentcode.com/using-augment/skills) | ✔︎<br/>also `~/.augment/skills`, `~/.claude/skills` | ? | ? | ? | ? | ? | ? | ? | ? |
| [OpenClaw](https://docs.openclaw.ai/tools/skills) | ◐<br/>default state directory only<br/>native: `<state-dir>/skills`, default `~/.openclaw/skills` | ? | ? | ? | ? | ? | ? | ? | ? |

| Scope / symbol | Meaning |
| --- | --- |
| Scope | Automatic discovery from user `~/.agents/`, not general feature support or project `<repo>/.agents/`. Native skill alternatives are shown explicitly. |
| ✔︎ | Shared-user discovery established by the cited references; cell notes retain loading restrictions. |
| ◐ | Partial discovery; only the stated behavior is established. |
| ✘ | Negative classification in this matrix; blocked or unrun tests do not independently verify rejection. |
| ? | Unverified shared-user discovery. A missing or bounded-negative observation does not establish universal rejection. |
| Evidence | Official-reference snapshot: 2026-11-06. [Real-user CLI tests](./validation.md#shared-user-rerun-2026-12-06): 2026-12-06; [additional isolated tests](./validation.md#additional-installed-cli-checks-2026-12-07): 2026-12-07. Versioned observations cover only the tested configuration. Other products retain cited-reference evidence. |

## Local test coverage

The 2026-12-06 run tested user discovery with the original installed Codex `0.174.0`, Claude Code `2.1.336`, and Qoder CLI `1.1.98`. Antigravity CLI `1.5.23` passed version queries but startup was blocked by existing hooks. The run retained blocked/missing cases and one native Codex policy failure; it was not a fully passing support test. See [results, controls, reproduction, and cleanup](./validation.md#shared-user-rerun-2026-12-06).

[Additional installed CLI checks](./validation.md#additional-installed-cli-checks-2026-12-07) recorded a blocked Cline `1.0.4` test and an unexpected global auto-update to `3.0.76`. Testing stopped, and the user chose to keep `3.0.76`; its discovery was not tested. Qoder IDE and VS Code/Copilot were inventoried but not exercised.

A checkmark based on official documentation does not mean that product was exercised locally. CLI observations do not establish IDE/SDK behavior, and an explicit config or plugin-directory argument does not establish automatic shared-root discovery. New `AGENTS.md` absence observations apply to Codex and Claude Code only; Qoder CLI and Antigravity CLI tests were blocked.
