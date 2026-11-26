# Hooks Reference

Reviewed: 2026-11-06

Hooks are client lifecycle configuration, not a universal `~/.agents/hooks` directory. Antigravity documents project `.agents/hooks.json`; its user config remains under `.gemini`. The checked sources do not establish a default user `~/.agents/hooks.json` loader.

Hook synchronization is unsupported by this repo. The alternatives below are native configuration or installed-plugin operations; use the [support definitions](./index.md#support-labels). A plugin's hook configuration is separate from standalone user/project hooks.

| Target / primary source | Feature support | Shared discovery (project / user) | Repo Support | Format | Alternative / limits | Reliability |
| --- | --- | --- | --- | --- | --- | --- |
| [Cursor](https://cursor.com/docs/hooks) | supported | unverified | unsupported (no hook sync) | json | Author `.cursor/hooks.json` / `~/.cursor/hooks.json` using Cursor's hook schema; Cloud sessions need their own available files | High |
| [Gemini CLI](https://geminicli.com/docs/hooks/) | supported | unverified | unsupported (no hook sync) | json | Configure `hooks` in `.gemini/settings.json` / `~/.gemini/settings.json` | High |
| [Codex](https://learn.chatgpt.com/docs/hooks) | supported; project execution reproduced | unverified (project candidate not observed; user observer missing) | unsupported (no hook sync) | json | Author trusted `.codex/hooks.json` / `~/.codex/hooks.json` or native `[hooks]` TOML; client hook review/trust requirements apply; [test conditions](#agent-reproduced-observations) | High for native contract |
| [Claude Code](https://code.claude.com/docs/en/hooks) | supported; project matcher/deny reproduced | unverified (project candidate not observed; user blocked) | unsupported (no hook sync) | json | Configure native hooks in `.claude/settings.json`, private `settings.local.json`, or `~/.claude/settings.json`; [test limits](#agent-reproduced-observations) | High for native contract |
| [Antigravity](https://antigravity.google/docs/hooks) | supported; CLI lifecycle events reproduced | partial (project supported; user candidate not observed) | unsupported (no hook sync) | json | Author `.agents/hooks.json` / `~/.gemini/config/hooks.json`; CLI preferences settings do not load hooks; [tested legacy project path](#agent-reproduced-observations) | High for documented paths |
| Agentskills (`agents` target) | not applicable | unsupported by this writer | unsupported (no hook sync) | — | Configure the consuming client's native hooks or installed plugin; this target cannot sync hooks | Low |
| [OpenCode](https://opencode.ai/docs/plugins/) | supported (plugin callbacks) | unverified | unsupported (no hook sync) | package | Write lifecycle callbacks in JS/TS plugins under `.opencode/plugins` / `~/.config/opencode/plugins` | High for plugin mechanism |
| [Qoder IDE](https://docs.qoder.com/extensions/hooks) | supported | unverified | unsupported (no hook sync) | json | Configure native hooks in `.qoder/settings.json`, `settings.local.json`, or `~/.qoder/settings.json`; restart the IDE after changes | High |
| [Qoder CLI](https://docs.qoder.com/cli/hooks) | supported; project matcher/deny reproduced | unverified (project settings candidate not observed; user blocked) | unsupported (no hook sync) | json | Configure native hooks in `.qoder/settings.json`, `settings.local.json`, or `~/.qoder/settings.json`; [test limits](#agent-reproduced-observations) | High for native contract |

## Agent-reproduced observations

These observations were recorded on **2026-11-06** using temporary files, independent event recorders and tool-result controls. `<project>` denotes each client's isolated project root; `~` is the unchanged real user home. Test fixtures were regular files, with no test-created directory aliases. Files, processes and owned state were cleaned after each run. See the public [validation record](./validation.md#hooks) for provenance and reproduction; CLI results do not establish IDE/App behavior.

| Client / version | Scope and tested path | Observed effect | Limits and next step |
| --- | --- | --- | --- |
| Codex CLI 0.167.0 | Project `<project>/.codex/hooks.json`; candidate `<project>/.agents/hooks.json` | Native `hooks/list` entry and an independent `SessionStart` event; shared candidate absent from both with the native control present | Trusted project, hooks enabled, unrelated hooks disabled for the process. The owned commands passed a catalog ownership check before a test-only hook-trust bypass. Ordinary interactive approval was not tested. User native/shared observers are **missing**, not a client rejection; use native JSON/TOML and normal review. |
| Claude Code 2.1.318 | Project `<project>/.claude/settings.json`; candidate `<project>/.agents/hooks.json` | `PreToolUse` matcher hit/miss, denied Read with paired error/no nonce, fresh-process replacement and disabled-hook behavior; shared candidate not observed | Project settings sources were selected explicitly. Existing user hooks/disablement blocked the user-native and user-shared cases. A separate explicit `--settings` hook succeeded, but does not establish user-file discovery. |
| Qoder CLI 1.1.81 | Project `<project>/.qoder/settings.json`; candidate `<project>/.agents/settings.json` | Matching `PreToolUse` recorder, nonmatching control, denied Read and allowed Read with distinct nonce; shared candidate not observed | Project/local sources only; ambient user extensions excluded. User tests were blocked by existing startup hooks. This candidate was `settings.json`, not every possible `.agents` hook filename. |
| agy 1.5.1 | User `~/.gemini/config/hooks.json`; project `<project>/.agents/hooks.json` and `<project>/.agent/hooks.json` | Independent `PreInvocation` events from all three paths | User `~/.agents/hooks.json` emitted no event while the same-scope native control succeeded. The legacy `.agent` result is a bounded CLI observation; prefer documented `.agents/hooks.json`. No claim about every lifecycle event or deny policy follows. |

The agy 1.5.2 rules follow-up also used an owned project `.agents/hooks.json` `PreToolUse` recorder to confirm an exact file read; it did not repeat the 1.5.1 user hook matrix. A `not-observed` result above applies only to the tested path, scope, version and configuration; it does not change undocumented shared discovery to `unsupported`.

## Codex

- Shared .agents support: `unverified` for standalone hooks.
- Format: json; inline configuration also uses toml.
- Reliability: High
- Evidence status: `official`; project catalog/execution also `agent-reproduced` on CLI 0.167.0 under the [test conditions](#agent-reproduced-observations).
- Sources: [OpenAI hook discovery and configuration](https://learn.chatgpt.com/docs/hooks).

<a id="codex-hooks-local"></a>
### Local path

- `<repo>/.codex/hooks.json` or inline `[hooks]` tables in `<repo>/.codex/config.toml`.
- Project hooks require a trusted project configuration layer.

<a id="codex-hooks-global"></a>
### Global path

- `~/.codex/hooks.json` or inline `[hooks]` in `~/.codex/config.toml`, under the active user configuration layer.
- Hook sources are merged across active layers. Enabled plugins can supply their own hook files.
- Discovery and permission to execute a hook are separate: current official docs require review/trust for non-managed hooks.

### Alternatives and limits

- Use native hook JSON or inline TOML in the appropriate active configuration layer. These are native edits; `ap` has no hook sync operation.
- Preserve the Codex hook schema and required client review/trust. Copying another client's `hooks.json` does not adapt its event names or payloads.

## Google Antigravity

- Shared .agents support: `partial`; project hooks are supported, user `~/.agents/hooks.json` discovery is unverified.
- Format: json
- Reliability: High
- Evidence status: `official`; named CLI paths also `agent-reproduced` on agy 1.5.1, with a separate 1.5.2 project guard observation above.
- Sources: [Antigravity hooks by surface](https://antigravity.google/docs/hooks).

<a id="antigravity-hooks-local"></a>
### Local path

- App, IDE, and CLI: `<workspace>/.agents/hooks.json`.

<a id="antigravity-hooks-global"></a>
### Global path

- App, IDE, and CLI: `~/.gemini/config/hooks.json`.
- CLI hooks placed in `~/.gemini/antigravity-cli/settings.json` are not loaded; installed plugins have a separate hook configuration mechanism.
- The event schema is client-specific even when the filename matches another client's.

### Alternatives and limits

- Use `.agents/hooks.json` for project hooks or `~/.gemini/config/hooks.json` for user hooks in the documented native schema.
- Move CLI hooks out of `~/.gemini/antigravity-cli/settings.json`; that preferences file does not load them. The native hooks file or an enabled plugin supplies the supported behavior.

## Other documented mechanisms

- [Cursor](https://cursor.com/docs/hooks) documents process hooks in project and user `hooks.json`, rather than only background-agent webhooks. Cloud Agents can use repository hooks; they do not have your local `~/.cursor/hooks.json`.
- [Gemini CLI](https://geminicli.com/docs/hooks/) configures hooks in the `hooks` portion of its project/user/system settings. Its shared skills alias does not establish shared hook configuration.
- [Claude Code](https://code.claude.com/docs/en/hooks) configures hooks in settings files and enabled plugins. A hook script directory such as `.claude/hooks/` is a script location, not an independent automatic configuration loader.
- [Qoder IDE](https://docs.qoder.com/extensions/hooks) and [CLI](https://docs.qoder.com/cli/hooks) explicitly document the same user/project/private project settings files, merging their hook entries. The IDE page says file changes require restart.
- [OpenCode](https://opencode.ai/docs/plugins/) exposes lifecycle callbacks through executable plugins. It does not establish a universal standalone `hooks.json` file.

The synthetic `agents` sync target does not manage hooks. Use the native paths above and the receiving client's event schema, or install/enable a compatible hook plugin. Merge hook entries into existing settings rather than replacing unrelated settings. Sharing skill folders does not register hook policies.
