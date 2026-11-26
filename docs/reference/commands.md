# Commands Reference

Reviewed: 2026-11-06

Custom slash commands, built-in commands, and skill invocation are separate mechanisms. The sources below do not establish a universal project `.agents/commands` or user `~/.agents/commands` loader. A skill's explicit invocation does not turn its skills directory into a command directory. Use the [support definitions](./index.md#support-labels); current skills and retired workflow outputs have different support.

`ap commands sync` and `collect` bind each command's history to the physical Markdown and resource paths. Retargeting a file or resource-directory symlink does not reuse the previous destination's overwrite baseline; differing content requires review or explicit `--force`.

An existing limitation remains for central directory-form commands with resources: directory and native flat-form hashes differ, so a later ordinary sync or collect can require conflict review. This was reproduced in an isolated CLI fixture and is tracked as [R9](./research.md#pending-research). Command-to-skill migration retains those resources and uses skills synchronization instead.

| Target / primary source | Feature support | Shared .agents/commands | Repo Support | Format | Alternative / limits | Reliability |
| --- | --- | --- | --- | --- | --- | --- |
| [Cursor](https://cursor.com/docs/skills) | supported (skills); legacy files unverified | unverified | unverified (legacy directory discovery) | markdown | Migrate to `.cursor/skills` / `~/.cursor/skills`; use `disable-model-invocation: true` for explicit invocation | Medium; Low for current legacy-directory discovery |
| [Gemini CLI](https://geminicli.com/docs/cli/custom-commands/) | supported | unverified | unsupported (no adapter) | toml | Create TOML commands in `.gemini/commands` / `~/.gemini/commands` | High |
| [Codex](https://github.com/openai/codex/issues/15941#issuecomment-4139904931) | supported (skills/built-ins); old custom prompts unsupported since 0.117.0 | unverified as a loader; retired command cases not applicable in 0.167.0 | partial (writer retained; output not executable as old custom prompts) | markdown (repo); package (skills) | Use `ap commands migrate <name> -t codex`, then native skills sync; [0.167.0 TUI evidence](./validation.md#commands) | High for official retirement; agent-reproduced rejection |
| [Claude Code](https://code.claude.com/docs/en/skills) | supported | unverified; not observed in 2.1.318 at either scope | supported | markdown | Use `.claude/commands` / `~/.claude/commands` or migrate to native skills for bundled resources | High for native paths; bounded shared negative observation |
| [Antigravity](https://antigravity.google/docs/migration/workflows-to-skills) | supported (skills); legacy workflows unsupported | unverified | partial (legacy import and central migration; retired writes rejected) | package | Use `ap commands collect -t antigravity`, then `ap commands migrate <name> -t antigravity` and native skills sync with explicit scope; see the migration recipe below | High for migration |
| Agentskills (`agents` target) | not applicable | unsupported by this writer | unsupported | — | Use skills via this target, or a supported native commands target for command files | Low |
| [OpenCode](https://opencode.ai/docs/commands/) | supported | unverified | supported | markdown | Use `ap commands sync -t opencode` with explicit local/global scope, or native config command blocks | High |
| [Qoder IDE](https://docs.qoder.com/user-guide/commands) | supported | unverified | supported (documented directories) | markdown | Use `.qoder/commands` / `~/.qoder/commands` or the IDE command creation UI | Medium for file format |
| [Qoder CLI](https://docs.qoder.com/cli/commands) | supported | unverified; project not observed in 1.1.81, user test blocked | supported (native Markdown paths) | markdown (repo) | Use native Markdown with required `description`; run `/commands` to reload after changes | High for native contract; bounded project reproduction |

## Agent-reproduced command observations

The 2026-11-06 macOS tests use exact owned command names and distinguish native preprocessing from model prose. [Validation](./validation.md#commands) records the controls, scopes and cleanup. Fresh-process refresh does not prove live reload in an already-running session.

| Client / provenance | Scope and path | Observed behavior and limit |
| --- | --- | --- |
| Codex CLI 0.167.0 — agent-reproduced | Project/user `.codex/commands` and `.agents/commands`; unchanged AP project output | Actual TUI `/pwd` control succeeded; `/<name>` and `/prompts:<name>` were exactly rejected. Eight native and two AP cases are `not-applicable` under the official custom-prompt retirement, with zero provider requests. Built-in slash commands still work |
| Claude Code 2.1.318 — agent-reproduced | Project/user `.claude/commands` and `.agents/commands` | Native catalog, body and argument expansion succeeded; shared candidates were absent with native controls. Same-name selection, disabling and fresh-process refresh were also exercised. AP native project output supplied its body |
| Qoder CLI 1.1.81 — agent-reproduced | Project `.qoder/commands` and `.agents/commands` | Native preprocessing, arguments, fresh-process refresh and same-name selection succeeded; shared candidates were not observed. AP native project output also succeeded. Existing hooks/plugins blocked user-scope sessions; IDE was not run |
| agy 1.5.2 — agent-reproduced, inconclusive | User native/shared and project `.agents/commands` / `.agent/commands` candidates | No successful command-directory positive control; lack of body input remains inconclusive. Successful skill slash invocation cannot prove command-directory absence or support |

Negative observations are limited to these versions and coexisting fixtures, not universal rejection of every explicit configuration. Codex's retirement conclusion additionally relies on the vendor's explicit removal statement.

## Cursor

- Shared .agents support: `unverified` for command files.
- Format: markdown for the repo command layout; package for skills.
- Reliability: Medium for legacy commands; Low for current directory discovery.
- Evidence status: `official+implementation`
- Sources: [Current Cursor skills and command migration](https://cursor.com/docs/skills); [historical 1.6 command release](https://cursor.com/changelog/1-6); `src/targets/adapters/cursor.ts`.

<a id="cursor-commands-local"></a>
### Local path

- Historical release documentation and current repo: `<project>/.cursor/commands/<name>.md`.

<a id="cursor-commands-global"></a>
### Global path

- Repo: `~/.cursor/commands/<name>.md`.
- The old commands documentation URL now redirects to the docs homepage. The current skills page describes migrating both user and workspace slash commands, but does not establish these legacy directories as the current automatic discovery contract.
- Current skills can be explicitly invoked; the migration sets `disable-model-invocation: true` to preserve that behavior.

### Alternatives and limits

- Current reusable command behavior is supported through skills; automatic discovery of the repo's legacy command paths is unverified. `ap commands migrate <name> -t cursor` converts a central command into a central skill with explicit-only invocation metadata, retaining the original.
- Migrate each command to `<name>/SKILL.md` in `.cursor/skills` / `~/.cursor/skills` with `name`, `description`, and `disable-model-invocation: true` to preserve explicit invocation. Native skill sync uses `ap skills sync -t cursor` with explicit scope; command sync itself does not perform this migration.

## Gemini CLI

- Shared .agents support: `unverified` for commands.
- Format: toml
- Reliability: High
- Evidence status: `official`
- Sources: [Gemini CLI custom commands](https://geminicli.com/docs/cli/custom-commands/).

<a id="gemini-commands-local"></a>
### Local path

- `<project>/.gemini/commands/**/*.toml`.

<a id="gemini-commands-global"></a>
### Global path

- `~/.gemini/commands/**/*.toml`.
- Subdirectories form command namespaces; project commands override user commands with the same name.
- Gemini CLI is not an adapter target in the current repo.

### Alternatives and limits

- Native TOML commands are supported; a Gemini `ap` commands target is unsupported.
- Author `.gemini/commands/<name>.toml` or `~/.gemini/commands/<name>.toml` using Gemini's prompt schema. Markdown from another commands target is not a format conversion.

## Codex

- Feature support: old custom prompts are `unsupported` from 0.117.0; built-in slash commands and skills remain separate supported mechanisms.
- Shared .agents support: `unverified` as a command-directory contract; the retired mechanism's 0.167.0 tests are `not-applicable`.
- Format: markdown for the repo layout.
- Reliability: High for the official removal; the retained `.codex/commands` writer is an implementation convention, not a supported reader contract.
- Evidence status: `official+implementation+agent-reproduced`; [actual 0.167.0 TUI observations](./validation.md#commands).
- Sources: [OpenAI maintainer confirmation of removal in 0.117.0](https://github.com/openai/codex/issues/15941#issuecomment-4139904931); [built-in commands](https://learn.chatgpt.com/docs/app/commands); [Codex skills](https://learn.chatgpt.com/docs/build-skills); `src/targets/adapters/codex.ts`; `src/util/command-transform.ts`.

<a id="codex-commands-local"></a>
### Local path

- Repo write path: `<project>/.codex/commands`.

<a id="codex-commands-global"></a>
### Global path

- Repo write path: `$CODEX_HOME/commands`, default `~/.codex/commands`.
- The historical custom-prompt mechanism used `~/.codex/prompts`, which is distinct from the repo's `.codex/commands` layout. The vendor explicitly removed custom prompts beginning with 0.117.0. In the 0.167.0 TUI, both old invocation spellings for the owned fixtures were rejected while `/pwd` worked.
- The adapter and command sync still write `.codex/commands`; this is a current repo/client mismatch, not a newly disabled write operation. A successful AP write does not make its command executable in this client.
- The documented reusable workflow mechanism is skills, whose native shared paths are covered in [skills](./skills.md#codex).

### Alternatives and limits

- Old custom-prompt execution is unsupported in the tested client. The supported alternative is a reusable skill in `.agents/skills/<name>/SKILL.md` or `~/.agents/skills/<name>/SKILL.md`; it does not restore the removed prompt-directory UI.
- Use `ap commands migrate <name> -t codex` to convert a central command into a central skill, with `agents/openai.yaml` setting `allow_implicit_invocation: false`. Then run `ap skills sync <name> -t codex --scope local` / `--scope global` and invoke it through Codex's documented skill mechanism. Commands sync does not perform this conversion.

## Claude Code

- Shared .agents support: `unverified`; project/user candidates were not observed in 2.1.318 with native positive controls.
- Format: markdown
- Reliability: High
- Evidence status: `official+implementation+agent-reproduced`; native body/argument expansion and AP project consumption were observed. See [validation](./validation.md#commands).
- Sources: [Claude Code skills and existing slash commands](https://code.claude.com/docs/en/skills); `src/targets/adapters/claude-code.ts`.

<a id="claude-code-commands-local"></a>
### Local path

- Official and repo: `<project>/.claude/commands/<name>.md`.

<a id="claude-code-commands-global"></a>
### Global path

- Official and repo: `~/.claude/commands/<name>.md`.
- Custom commands are now part of the skills model. Existing command files still work; use skills for workflows that need bundled files or richer control.

### Alternatives and limits

- Native command files are supported. Use `ap commands sync -t claude-code --scope local` / `--scope global` or author the corresponding `.claude/commands/<name>.md` file.
- Use `.claude/skills/<name>/SKILL.md` / `~/.claude/skills/<name>/SKILL.md` when the task needs bundled resources or richer skill controls. Shared command-directory loading is unverified.

## Google Antigravity

- Shared .agents support: `unverified` for command directories; current skill paths are a separate surface.
- Format: package for current skills; markdown for legacy workflow files.
- Reliability: High for official migration paths; Low for the outdated repo mapping.
- Evidence status: `official+implementation+agent-reproduced`; the separate commands-directory experiment in agy 1.5.2 remains inconclusive, not a supported negative observation.
- Sources: [Antigravity workflow migration](https://antigravity.google/docs/migration/workflows-to-skills); [skills](https://antigravity.google/docs/skills); `src/targets/adapters/antigravity.ts`.

<a id="antigravity-commands-local"></a>
### Local path

- Current workflow-as-skill location: `<project>/.agents/skills/<name>/SKILL.md`.
- Deprecated official workflow location: `<project>/.agents/workflows/<name>.md`.
- Repo legacy import directory: `<project>/.agent/workflows`. New command writes to Antigravity are rejected.

<a id="antigravity-commands-global"></a>
### Global path

- App / IDE skills: `~/.gemini/config/skills/<name>/SKILL.md`; CLI locations are listed in [skills](./skills.md#antigravity-skills-global).
- Deprecated official workflows: `~/.gemini/config/workflows/<name>.md`.
- Repo legacy import directory: `~/.gemini/antigravity/global_workflows`. New command writes are rejected.
- Official documentation says legacy workflow directories stop being indexed or executable after **2026-10-19**, which precedes this review. `ap commands sync -t antigravity` now fails before writing. Legacy collection and removal remain available. See [workflows](./workflows.md).

### Alternatives and limits

- Legacy workflow files are unsupported after the published 2026-10-19 cutoff; the repo blocks new writes to them.
- The CLI commands-directory tests lacked a successful same-family control. Neither that unresolved result nor successful skill slash invocation establishes a new `.agents/commands` contract; see [validation](./validation.md#commands).
- Run the documented `/migrate-workflows` migration or manually turn each workflow into a `<name>/SKILL.md` package. Use `.agents/skills` for projects, `~/.gemini/config/skills` for App/IDE users, or the CLI's native user skills root.
- For older files written by `ap`, use this explicit migration sequence (replace `deploy` with the chosen command name):

```bash
ap commands collect deploy -t antigravity --scope local
ap commands migrate deploy -t antigravity --dry-run
ap commands migrate deploy -t antigravity
ap skills sync deploy -t antigravity --scope local
```

- Migration writes `$APG_HOME/skills/deploy/SKILL.md`, preserves relative resources, and retains both the central command and original client file. `--target` selects metadata, not a client write destination. Choose names or `--all`; use `--name` for a single command that needs a valid skill name.
- Existing skills and metadata that cannot be carried over stop migration unless `--force` explicitly accepts replacement or conversion loss. Antigravity migration keeps normal implicit and slash invocation. Cursor/Claude Code migrations use `disable-model-invocation: true`; Codex uses its native metadata policy.
- User skills can use `ap skills sync deploy -t antigravity --scope global --surface app` (App/IDE) or `--surface cli` (CLI). For official workflow roots outside the repo's legacy import paths, use `/migrate-workflows` or import the chosen Markdown file with `ap commands add <path>` first.

## Agentskills (`agents` target)

- Shared .agents support: `unsupported` for this repo surface.
- Format: —
- Reliability: Low
- Evidence status: `implementation-only`
- Sources: `src/targets/adapters.ts`; `src/targets/adapters/agents.ts`.
- The target is excluded from command synchronization. It does not write `.agents/commands`.

### Alternatives and limits

- Command synchronization is unsupported. If explicit reusable skill invocation meets the need, create a real skill package and use `ap skills sync -t agents` with explicit scope.
- For native command-file semantics choose a supported commands target. A skill does not preserve every client's namespaces or command UI behavior.

## OpenCode

- Shared .agents support: `unverified` for commands.
- Format: markdown
- Reliability: High for official paths.
- Evidence status: `disputed` for the repo user location.
- Sources: [OpenCode commands](https://opencode.ai/docs/commands/); `src/targets/adapters/opencode.ts`.

<a id="opencode-commands-local"></a>
### Local path

- Official and repo: `<project>/.opencode/commands/<name>.md`.

<a id="opencode-commands-global"></a>
### Global path

- Official: `~/.config/opencode/commands/<name>.md`.
- Repo: `~/.config/opencode/commands`.
- Commands can also be defined in `opencode.json` or `opencode.jsonc`. The documented shared skills loader does not cover command files.

### Alternatives and limits

- Native commands and both repo scopes are supported. Use `ap commands sync -t opencode --scope local` for projects or `--scope global` for users.
- Older `~/.opencode/commands/<name>.md` files can be explicitly imported with `ap commands add <path>` before native synchronization. Config-defined commands remain managed through OpenCode's native configuration.

## Qoder IDE and CLI

- Shared .agents support: `unverified` for commands; CLI 1.1.81 project candidates were not observed, while user sessions were blocked. IDE loading was not reproduced.
- Format: markdown in the current repo.
- Reliability: High for CLI paths/Markdown schema and IDE scope/path documentation; Medium for IDE-specific format details.
- Evidence status: `official+implementation+agent-reproduced` for the CLI project path; preprocessing and AP output consumption were observed. See [validation](./validation.md#commands).
- Sources: [Qoder IDE commands](https://docs.qoder.com/user-guide/commands); [Qoder CLI commands](https://docs.qoder.com/cli/commands); [CLI command reloading](https://docs.qoder.com/cli/troubleshoot-loading); `src/targets/adapters/qoder.ts`; `src/targets/adapters/qodercli.ts`.

<a id="qoder-commands-local"></a>
### Local path

- IDE and CLI documented, and both repo adapters: `<project>/.qoder/commands`.

<a id="qoder-commands-global"></a>
### Global path

- IDE and CLI documented, and both repo adapters: `~/.qoder/commands` on macOS/Linux.
- The CLI's dedicated command page explicitly establishes Markdown frontmatter, native paths, and `/commands` reloading. `description` is required; `name` is optional, and the invocation name follows the file path. User definitions override same-named project definitions.
- These native command contracts do not establish shared `.agents/commands` discovery.

### Alternatives and limits

- Native commands are supported in the documented Qoder directories. Use the corresponding `ap commands sync -t qoder` / `-t qodercli` with explicit local/global scope, or the product's native creation mechanism.
- CLI files require `description` frontmatter. Run `/commands` to reload after edits; user files take precedence. CLI custom extensions submit prompts and do not reproduce built-in TUI command dialogs.
