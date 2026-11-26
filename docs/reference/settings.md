# Settings Reference

Reviewed: 2026-11-06

Settings locations are client-specific. The checked sources do not establish a default `~/.agents/settings.json` or `~/.agents/config.*` loader. Shared skill or plugin compatibility does not define a shared settings root.

Generic settings synchronization is unsupported by this repo. Use the native files/UI below and the [support definitions](./index.md#support-labels). MCP and rule adapters edit particular resources; those operations are not complete settings synchronization.

| Target / primary source | Feature support | Shared config discovery | Repo Support | Format | Alternative / limits | Reliability |
| --- | --- | --- | --- | --- | --- | --- |
| [Cursor rules/settings UI](https://cursor.com/docs/rules) | supported (UI) | unverified | unsupported (no settings sync) | — | Use Cursor Settings for preferences and User Rules; use the separately documented rules/MCP/hooks files for those resources | Medium for a general file layout |
| [Gemini CLI](https://geminicli.com/docs/reference/configuration/) | supported | unverified | unsupported (no settings sync) | json | Edit native `.gemini/settings.json` / `~/.gemini/settings.json`, preserving other settings | High |
| [Codex](https://learn.chatgpt.com/docs/config-file/config-basic) | supported; project effective layer reproduced | unverified (project candidate not observed; user observer missing) | unsupported (no settings sync) | toml | Edit trusted project `.codex/config.toml` / user `~/.codex/config.toml`; [tested key and limits](#agent-reproduced-observations) | High for native contract |
| [Claude Code](https://code.claude.com/docs/en/settings) | supported; native environment and precedence reproduced | unverified (tested project/user candidates not observed) | unsupported (no settings sync) | json | Edit `.claude/settings.json`, private `.claude/settings.local.json`, or `~/.claude/settings.json`; [tested subset](#agent-reproduced-observations) | High for native contract |
| [Antigravity](https://antigravity.google/docs/settings/) | supported (CLI preferences / App UI); session override reproduced | unverified (no settings-file discovery test) | unsupported (no settings sync) | json | Use App/IDE Settings UI; CLI preferences use `~/.gemini/antigravity-cli/settings.json`, separate from customization files; [session-only test](#agent-reproduced-observations) | High for CLI preferences |
| Agentskills (`agents` target) | not applicable | unsupported by this writer | unsupported (no settings sync) | — | Configure the actual client through its native file or UI; this skills writer has no settings operation | Low |
| [OpenCode](https://opencode.ai/docs/config/) | supported | unverified | unsupported (no settings sync) | json | Edit project `opencode.json` / `opencode.jsonc` or `~/.config/opencode/opencode.json[c]` using OpenCode's schema | High |
| [Qoder IDE automation settings](https://docs.qoder.com/extensions/hooks) | partial (hook file contract only) | unverified | unsupported (no settings sync) | json | For hooks use `.qoder/settings.json` / `settings.local.json` / `~/.qoder/settings.json`; general IDE preferences use Settings UI | High for documented hook config |
| [Qoder CLI](https://docs.qoder.com/cli/settings) | supported; project agent selection/precedence reproduced | unverified (project candidate not observed; user blocked) | unsupported (no settings sync) | json | Edit native `.qoder/settings.json`, private `settings.local.json`, or `~/.qoder/settings.json`; project loading requires trust; [tested subset](#agent-reproduced-observations) | High for native contract |

## Agent-reproduced observations

The **2026-11-06** tests measured particular effective values or effects, not complete schema support. `<project>` is the isolated project root and `~` the unchanged real home; no directory alias was created for the fixtures. The public [validation record](./validation.md#settings) records the method and run provenance. All temporary edits were restored. Shared-path negatives below remain bounded observations, not vendor exclusions.

| Client / version | Scope and input | Evidence | Boundary |
| --- | --- | --- | --- |
| Codex CLI 0.167.0 | Trusted project `<project>/.codex/config.toml`; candidate `<project>/.agents/config.toml` | `config/read` attributed the native layer and its `tool_output_token_limit` value; the shared file was absent from the layers and did not replace that value | Effective configuration only; token truncation behavior was not exercised. Native/shared user configuration observers are **missing**. |
| Claude Code 2.1.318 | `~/.claude/settings.json`, `<project>/.claude/settings.json`, `<project>/.claude/settings.local.json`, explicit `--settings` | A real Bash tool returned only the owned environment value selected by each source. Fresh-process refresh, source disabling, project-over-user, local-over-project and flag precedence succeeded | `~/.agents/settings.json` and `<project>/.agents/settings.json` values were not observed, with native controls successful. These results cover the tested environment fields; they do not bypass the separate user-hook blocker. |
| Qoder CLI 1.1.81 | `<project>/.qoder/settings.json` and `<project>/.qoder/settings.local.json`; candidate `<project>/.agents/settings.json` | The native `agent` key selected a Read-only profile; the local override selected Read+Write. The shared candidate did not select its profile | Project/local sources only. User tests were blocked by existing startup hooks. This uses Qoder's documented [agent setting](https://docs.qoder.com/cli/settings-reference), not Claude's `env` schema. |
| agy 1.5.1 | Explicit session `--settings` with `disableSlashCommands: true` | The enabled control expanded a known skill body; the disabled run omitted that body for the native user and both tested project skill locations | This is **not** a filesystem-settings discovery test. Scope/source labels describe the skill fixture, not a settings file. The shared-user skill did not supply an enabled control, so that comparison remained inconclusive. |

None of these observations creates an `ap settings` operation. Use the native configuration files below; [MCP](./mcp.md) support covers only the adapter's MCP fields.

## Gemini CLI

- Shared .agents support: `unverified` for settings.
- Format: json
- Reliability: High
- Evidence status: `official`
- Sources: [Gemini CLI configuration](https://geminicli.com/docs/reference/configuration/).

<a id="gemini-settings-local"></a>
### Local path

- `<project>/.gemini/settings.json`.

<a id="gemini-settings-global"></a>
### Global path

- `~/.gemini/settings.json`.
- These settings can contain MCP and hooks. Gemini CLI is not registered as a current repo target.

### Alternatives and limits

- Native settings are supported, while shared generic settings discovery is unverified and `ap` settings sync is unsupported.
- Edit the appropriate native JSON settings file or use Gemini's settings interface. Existing MCP/hook keys and ordinary preferences share that file and must be preserved.

## Codex

- Shared .agents support: `unverified` for settings.
- Format: toml
- Reliability: High
- Evidence status: `official`; project effective-value attribution also `agent-reproduced` on CLI 0.167.0. User observers remain missing.
- Sources: [OpenAI configuration layers](https://learn.chatgpt.com/docs/config-file/config-basic).

<a id="codex-settings-local"></a>
### Local path

- Project `.codex/config.toml` files, loaded only for trusted projects.

<a id="codex-settings-global"></a>
### Global path

- Official default: `~/.codex/config.toml`; the repo MCP adapter uses `$CODEX_HOME/config.toml`.
- Profile, system, and managed layers are additional documented mechanisms. This is separate from native `~/.agents/skills` discovery.

### Alternatives and limits

- Use native TOML settings in trusted project or user configuration layers. Shared skills do not establish a shared config reader.
- `ap mcp` only manages its MCP subset; other configuration fields need native edits or Codex's settings interface.

## Claude Code

- Shared .agents support: `unverified` for settings.
- Format: json
- Reliability: High
- Evidence status: `official`; the selected environment/source-precedence cases are also `agent-reproduced` on 2.1.318.
- Sources: [Claude Code settings files](https://code.claude.com/docs/en/settings).

<a id="claude-code-settings-local"></a>
### Local path

- Shared project: `<project>/.claude/settings.json`.
- Private project overrides: `<project>/.claude/settings.local.json`.

<a id="claude-code-settings-global"></a>
### Global path

- User settings: `~/.claude/settings.json`.
- `~/.claude.json` stores other state and MCP configuration; `.mcp.json` is a project MCP file. The previous settings reference incorrectly used these MCP/state files as the general settings locations.
- `CLAUDE_CONFIG_DIR` can relocate the native user configuration directory.

### Alternatives and limits

- Use `.claude/settings.json` / `settings.local.json` / `~/.claude/settings.json` for preferences, permissions, and hooks in Claude's schema.
- `.mcp.json` and `~/.claude.json` are separate resources. `ap` does not synchronize the complete settings files.

## OpenCode

- Shared .agents support: `unverified` for settings.
- Format: json
- Reliability: High
- Evidence status: `official`
- Sources: [OpenCode configuration](https://opencode.ai/docs/config/).

<a id="opencode-settings-local"></a>
### Local path

- `<project>/opencode.json` or `opencode.jsonc`.

<a id="opencode-settings-global"></a>
### Global path

- `~/.config/opencode/opencode.json` or `opencode.jsonc`.
- `.opencode/` and `~/.config/opencode/` component directories are not themselves settings files. The repo's legacy MCP file paths differ; see [MCP](./mcp.md#opencode).

### Alternatives and limits

- Use `opencode.json` / `opencode.jsonc` at project or native user scope. Follow OpenCode's setting names rather than copying another client's JSON.
- Current repo MCP writes are not settings synchronization and do not produce the documented native config layout.

## Qoder IDE and CLI

- Shared .agents support: `unverified` for settings.
- Format: json
- Reliability: High for the documented configuration files.
- Evidence status: `official`; the project CLI `agent` setting/override is also `agent-reproduced` on 1.1.81. User cases were blocked; no IDE setting effect was reproduced.
- Sources: [Qoder CLI configuration hierarchy](https://docs.qoder.com/cli/settings); [IDE hook settings equivalence](https://docs.qoder.com/extensions/hooks).

<a id="qoder-settings-local"></a>
### Local path

- Shared project: `<project>/.qoder/settings.json`.
- Private project overrides: `<project>/.qoder/settings.local.json`.
- The CLI applies project settings only in trusted workspaces.

<a id="qoder-settings-global"></a>
### Global path

- `~/.qoder/settings.json`; CLI user configuration can be relocated with `QODER_CONFIG_DIR`.
- The IDE hooks page explicitly documents the same files as CLI. This does not establish equivalence for every IDE internal preference or cache.
- MCP scope-specific files are documented separately in [MCP](./mcp.md#qodercli-mcp-local).

### Alternatives and limits

- CLI file locations are supported, subject to trust and the native hierarchy. Edit the appropriate `.qoder/settings*.json` file or use the CLI `/config` interface.
- IDE file equivalence is partial evidence: the hooks page establishes hook configuration, not all internal preferences. Use the IDE Settings UI for general preferences; use the documented files only for their documented configuration keys.

## Antigravity and the synthetic target

[Antigravity CLI](https://antigravity.google/docs/settings/) stores preferences in `~/.gemini/antigravity-cli/settings.json`, while standalone hooks and MCP use `~/.gemini/config/hooks.json` and `~/.gemini/config/mcp_config.json`. Project customizations can live under `.agents`; that does not establish shared user settings.

The synthetic `agents` target has no settings capability. Its `~/.agents/skills` destination does not represent a settings directory. Configure the consuming client through its native file/UI; for Antigravity CLI keep preferences in its settings file and MCP/hooks in the separate `.gemini/config` resources.
