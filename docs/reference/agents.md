# Agents Reference

Reviewed: 2026-11-06

`ap agents sync` and `collect` bind history to each native agent's physical file or package path. Retargeting a symlink or selecting another file/package form does not borrow the previous item's overwrite baseline. Successful sync records the actual written path, including conversions between native forms.

This page covers custom agent/subagent definitions. `AGENTS.md` is an instruction file, not a directory of subagent definitions; see [rules](./rules.md) and [memory](./memory.md).

Project `.agents/agents` and user `~/.agents/agents` are checked separately. Skill discovery from `.agents/skills` does not establish either agent-definition path. Use the [support definitions](./index.md#support-labels); partial, unverified, and unsupported entries give native alternatives below.

| Target / primary source | Feature support | Shared discovery (project / user) | Repo Support | Format | Alternative / limits | Reliability |
| --- | --- | --- | --- | --- | --- | --- |
| [Cursor](https://cursor.com/docs/subagents) | supported | unverified | supported | markdown | Use `.cursor/agents` / `~/.cursor/agents`; `ap agents sync -t cursor` supports explicit local/global scopes | High |
| [Gemini CLI](https://geminicli.com/docs/core/subagents/) | supported | unverified | unsupported (no adapter) | markdown | Create Markdown definitions in `.gemini/agents` / `~/.gemini/agents`; no Gemini `ap` target exists | High |
| [Codex](https://learn.chatgpt.com/docs/agent-configuration/subagents) | supported | unverified; both scopes not observed in 0.167.0 | partial (standalone AP child reproduced; bundled-layout discovery unverified) | toml | Use standalone `.codex/agents/<name>.toml` / `~/.codex/agents/<name>.toml`; resource bundles use a nested layout still requiring validation | High for standalone native files; bounded shared negative observation |
| [Claude Code](https://code.claude.com/docs/en/sub-agents) | supported | unverified; both scopes not observed in 2.1.318 | supported | markdown | Use `.claude/agents` / `~/.claude/agents`; AP selection/body and a separate native project child request were reproduced | High for native paths; bounded shared negative observation |
| [Google Antigravity](https://antigravity.google/docs/subagents) | supported | partial (project selection/body reproduced; user shared unresolved) | unsupported (capability filter) | markdown | Manually create `.agents/agents` project definitions or `~/.gemini/config/agents` user definitions; `ap` cannot sync Antigravity agents | High for documented paths; agy 1.5.1 selection evidence |
| Agentskills (`agents` target) | not applicable | unsupported by this writer | unsupported | — | Create goose/Kimi shared definitions manually, or use an actual supported native agent target | Low |
| [OpenCode](https://opencode.ai/docs/agents/) | supported | unverified | supported | markdown | `ap agents sync -t opencode --scope local` / `--scope global` writes native Markdown to `.opencode/agents` / `~/.config/opencode/agents` | High |
| [Qoder IDE](https://docs.qoder.com/qoder/custom-agents) | supported (UI) | unverified | unverified (IDE file discovery) | — | Use Qoder's documented custom-agent UI; the CLI's directory contract is separately supported | Medium |
| [Qoder CLI](https://docs.qoder.com/cli/subagent) | supported | unverified; both catalogs absent in 1.1.81 | supported | markdown | Use `.qoder/agents` / `~/.qoder/agents`; project dispatch reproduced, user execution blocked, child prompt body not captured | High for native contract; bounded runtime evidence |

`unverified` records an evidence gap for automatic discovery, not a claim that every version or explicit custom configuration rejects the path. `unsupported` for the synthetic `agents` target and Antigravity describes repo agent synchronization, while Antigravity's native custom agents are supported.

## Agent-reproduced observations

These 2026-11-06 macOS observations distinguish registration, selecting an agent for the current session, and dispatching an independent child. A catalog entry alone proves neither body input nor execution. See [validation](./validation.md#agents) for fixture provenance, controls and cleanup; the CLI results do not cover IDE/GUI readers.

| Client / provenance | Scope and layout | Evidence and limit |
| --- | --- | --- |
| Codex CLI 0.167.0 — agent-reproduced | Project/user standalone `.codex/agents/<name>.toml`; corresponding `.agents/agents` candidates | Native role registration and separate child body input succeeded; shared candidates were not observed with native controls. An unchanged AP project standalone TOML artifact also registered and supplied a child body marker with a returned child ID. Nested `<name>/agent.toml` resource bundles were not tested |
| Claude Code 2.1.318 — agent-reproduced | Project/user `.claude/agents/<name>.md`; corresponding `.agents/agents` candidates | Native catalog and selected-agent system prompts succeeded; shared candidates were not observed. A native project Agent call had a correlated independent child request. AP project output was separately registered and selected with its body in the request; that AP check did not dispatch a child |
| agy 1.5.1 — agent-reproduced | User `~/.gemini/config/agents`; project `.agents/agents` and `.agent/agents` | Native user catalog and explicit selection body succeeded. Both project layouts supplied selected-agent body input despite inconclusive catalog checks. User `~/.agents/agents` remained inconclusive; independent child dispatch was not measured. These are 1.5.1 observations, not 1.5.2 or App/IDE tests |
| Qoder CLI 1.1.81 — agent-reproduced | Project/user `.qoder/agents`; corresponding `.agents/agents` candidates | Native catalogs succeeded and shared catalogs were absent in both scopes. Native project selection/dispatch and unchanged AP project dispatch succeeded through paired Agent results and task-start events. The child's model-input body was not captured; user execution was blocked by existing hooks/plugins |

The negative shared observations cover the tested version and coexisting fixtures only. No new universal `.agents/agents` rejection is inferred, and none of these observations changes the repo's supported target list or conversion policy.

## Cursor

- Shared .agents support: `unverified`.
- Format: markdown
- Reliability: High
- Evidence status: `official+implementation`
- Sources: [Cursor subagents](https://cursor.com/docs/subagents); current adapter: `src/targets/adapters/cursor.ts`; `src/util/agent-transform.ts`.

<a id="cursor-agents-local"></a>
### Local path

- `<project>/.cursor/agents/<name>.md`.

<a id="cursor-agents-global"></a>
### Global path

- `~/.cursor/agents/<name>.md`.
- Cursor also documents Claude and Codex agent directories as compatibility locations. The checked discovery list does not include `.agents/agents`.
- Markdown files carry YAML frontmatter and a prompt body; project definitions override user definitions of the same name.

### Alternatives and limits

- Shared agent-directory discovery is unverified. Use native YAML-frontmatter Markdown definitions at `.cursor/agents/<name>.md` or `~/.cursor/agents/<name>.md`.
- `ap agents sync -t cursor --scope local` / `--scope global` is the repo route. Supported native aliases still require the receiving client's agent schema.

## Gemini CLI

- Shared .agents support: `unverified`.
- Format: markdown
- Reliability: High
- Evidence status: `official`
- Sources: [Gemini CLI subagents](https://geminicli.com/docs/core/subagents/).

<a id="gemini-agents-local"></a>
### Local path

- `<project>/.gemini/agents/*.md`.

<a id="gemini-agents-global"></a>
### Global path

- `~/.gemini/agents/*.md`.
- Definitions use YAML frontmatter followed by the agent's system prompt.
- The official subagent page lists Gemini-specific directories. The previous claim that `.agents` is also an agent-definition alias had no supporting source and has been removed.
- Gemini CLI is not registered in the current `ap` adapter list.

### Alternatives and limits

- Native Markdown definitions are supported; shared agent roots and a Gemini `ap` target are unavailable as a documented/registered route.
- Create `.gemini/agents/<name>.md` or `~/.gemini/agents/<name>.md` following the official frontmatter schema.

## Codex

- Shared .agents support: `unverified`; native-controlled shared candidates were not observed in either scope on 0.167.0.
- Format: toml
- Reliability: High for standalone native files; bounded local evidence for shared absence.
- Evidence status: `official+implementation+agent-reproduced`; native registration/child body and AP standalone project consumption succeeded. See [validation](./validation.md#agents).
- Sources: [OpenAI custom agents](https://learn.chatgpt.com/docs/agent-configuration/subagents); current adapter: `src/targets/adapters/codex.ts`; `src/util/agent-transform.ts`.

<a id="codex-agents-local"></a>
### Local path

- `<project>/.codex/agents/*.toml`.

<a id="codex-agents-global"></a>
### Global path

- Official default: `~/.codex/agents/*.toml`.
- The repo resolves the user directory through `CODEX_HOME`.
- Each standalone agent file requires `name`, `description`, and `developer_instructions`.
- Custom agents inherit the parent's permissions, provider, and MCP configuration. Their TOML files are separate from skill metadata at `<skill>/agents/openai.yaml`.

### Alternatives and limits

- Shared agent roots are unverified. Use `ap agents sync -t codex --scope local` / `--scope global` for TOML definitions in the native roots.
- Direct native files require `name`, `description`, and `developer_instructions`; a Markdown agent or skill `agents/openai.yaml` is not an equivalent definition.
- Repo TOML conversion is already implemented, and the AP client reproduction used a standalone `<name>.toml` artifact. Agents with bundled resources are currently written as `<name>/agent.toml`; neither this reproduction nor the checked official standalone-file contract establishes recursive loading of that bundle layout. For a verified route, author the standalone native TOML file and reference resources explicitly. The [R8 bundle check](./research.md#pending-research) remains open.

## Claude Code

- Shared .agents support: `unverified`; native-controlled shared candidates were not observed in either scope on 2.1.318.
- Format: markdown
- Reliability: High for native paths; bounded local evidence for shared absence.
- Evidence status: `official+implementation+agent-reproduced`; AP selected-agent body and native project child dispatch are separate observations. See [validation](./validation.md#agents).
- Sources: [Claude Code subagents](https://code.claude.com/docs/en/sub-agents); current adapter: `src/targets/adapters/claude-code.ts`.

<a id="claude-code-agents-local"></a>
### Local path

- `<project>/.claude/agents/<name>.md`.

<a id="claude-code-agents-global"></a>
### Global path

- `~/.claude/agents/<name>.md`.
- Custom definitions use YAML frontmatter and Markdown instructions. CLI-provided and plugin agents are additional mechanisms, not proof of a `~/.agents/agents` loader.
- In 2.1.318, native user and project agents were registered and their bodies appeared when explicitly selected. The independent child-request test used a native project definition; the AP integration selected the emitted project agent with `--agent` and did not test AP child dispatch.

### Alternatives and limits

- Shared agent roots are unverified. Use `ap agents sync -t claude-code --scope local` / `--scope global`, or author native frontmatter Markdown in `.claude/agents` / `~/.claude/agents`.

## Google Antigravity

- Target support: `supported` by current vendor docs.
- Repo support: `unsupported`.
- Shared .agents support: `partial`; project definitions are supported, while user `~/.agents/agents` is unverified and remained inconclusive in agy 1.5.1.
- Format: markdown
- Reliability: High
- Evidence status: `official+implementation+agent-reproduced`; agy 1.5.1 explicit selection/body was observed for native user and both project layouts. Project catalog checks and child dispatch remain separate limits; see [validation](./validation.md#agents).
- Sources: [Antigravity subagents](https://antigravity.google/docs/subagents); [CLI agent discovery](https://antigravity.google/docs/cli/commands/agents); current adapter: `src/targets/adapters/antigravity.ts`; capability filter: `src/targets/adapters.ts`.

<a id="antigravity-agents-local"></a>
### Local path

- `<project>/.agents/agents/<name>.md` or `<project>/.agents/agents/<name>/agent.md`.

<a id="antigravity-agents-global"></a>
### Global path

- `~/.gemini/config/agents/<name>.md` or `~/.gemini/config/agents/<name>/agent.md`.
- Current Antigravity supports custom agents and subagents. The repo still excludes Antigravity from agent sync and returns an empty agents directory. Vendor support must not be reported as unsupported merely because this adapter cannot manage it.
- agy 1.5.1 supplied selected-agent body input from this native user root and project `.agents/agents` / `.agent/agents`. Selection is not a child-dispatch observation, and the catalog command did not establish project registration. No App/IDE behavior was reproduced.

### Alternatives and limits

- Vendor definitions are supported at the stated project/user roots, while `ap agents sync -t antigravity` is unsupported.
- Author native Markdown definitions directly at `.agents/agents/<name>.md` or `~/.gemini/config/agents/<name>.md`; directory-form definitions can use `<name>/agent.md`. Adapt the required Antigravity frontmatter rather than selecting another client's converter.

## Agentskills (`agents` target)

- Target / repo support: `unsupported` for agent definitions.
- Shared .agents support: `unsupported` in this synthetic target.
- Format: —
- Reliability: Low
- Evidence status: `implementation-only`
- Sources: `src/targets/adapters/agents.ts`; `src/targets/adapters.ts`.
- This target owns only `.agents/skills`. It does not create or synchronize `.agents/agents`.

### Alternatives and limits

- `ap agents sync -t agents` is unsupported; this target only writes skills.
- For goose/Kimi, author shared Markdown agent definitions directly under `.agents/agents` / `~/.agents/agents` using the client's schema. For other readers choose a supported native target, or Junie's documented `.agents/*.md` root layout.

## OpenCode

- Shared .agents support: `unverified`.
- Format: markdown
- Reliability: High for official paths.
- Evidence status: `official+implementation`; regression checks do not establish client loading.
- Sources: [OpenCode agents](https://opencode.ai/docs/agents/); current adapter: `src/targets/adapters/opencode.ts`.

<a id="opencode-agents-local"></a>
### Local path

- Official and repo path: `<project>/.opencode/agents/<name>.md`.

<a id="opencode-agents-global"></a>
### Global path

- Official: `~/.config/opencode/agents/<name>.md`.
- Current repo: `~/.config/opencode/agents`.
- Previously written `~/.opencode/agents` files are not automatically moved or removed by the new binding. Review and import them explicitly through `ap agents add <path>` before syncing to the current root.
- Agents can also be defined in `opencode.json`. The Markdown agent directories are separate from the documented `.agents/skills` compatibility loader.

### Alternatives and limits

- Shared agent roots remain unverified. Native sync is supported through `ap agents sync -t opencode --scope local` / `--scope global`.
- Define agents in native `opencode.json` when config-based definitions fit your workflow. Directory sync writes Markdown definitions and does not edit those config blocks.

## Qoder IDE and Qoder CLI

- Shared .agents support: `unverified`; CLI 1.1.81 shared catalogs were absent in both scopes with native controls. IDE shared discovery remains untested.
- Format: markdown for CLI definitions.
- Reliability: High for CLI file paths; Medium for the IDE feature.
- Evidence status: `official+implementation+agent-reproduced` for CLI catalogs and project execution; see [validation](./validation.md#agents).
- Sources: [Qoder CLI subagents](https://docs.qoder.com/cli/subagent); [Qoder application agent management](https://docs.qoder.com/qoder/custom-agents); current adapters: `src/targets/adapters/qoder.ts`, `src/targets/adapters/qodercli.ts`.

<a id="qoder-agents-local"></a>
### Local path

- CLI official and both repo adapters: `<project>/.qoder/agents/<name>.md`.

<a id="qoder-agents-global"></a>
### Global path

- CLI official and both repo adapters: `~/.qoder/agents/<name>.md`.
- The checked current application page describes managing custom agents through UI. CLI discovery paths must not be generalized to every Qoder product without matching documentation.
- The 1.1.81 CLI registered native user and project definitions. Project native and AP output dispatch had correlated task-start events and successful Agent results, but no observer captured the child's model-input body. Existing hooks/plugins blocked user execution; catalog success must not be reported as successful user dispatch.

### Alternatives and limits

- CLI native file discovery is supported: use `ap agents sync -t qodercli --scope local` / `--scope global` for `.qoder/agents` / `~/.qoder/agents`.
- IDE directory discovery is unverified by the checked application page. Use Qoder's custom-agent management UI for the IDE. Shared `.agents/agents` loading remains unverified for both.

## Additional clients and shared agent discovery

These clients are not `ap` targets. The sources below describe their own discovery mechanisms, not additional repo-managed destinations.

| Client / source | Project .agents/agents | ~/.agents/agents | Native alternative / conditions | Evidence |
| --- | --- | --- | --- | --- |
| [goose](https://goose-docs.ai/docs/guides/context-engineering/custom-agents/) | supported | supported | `.agents/agents/*.md`, `~/.agents/agents/*.md`; goose/Claude aliases also supported | High |
| [Kimi Code CLI](https://www.kimi.com/code/docs/en/kimi-code-cli/customization/agents.html) | supported | supported | `.kimi-code/agents`, `$KIMI_CODE_HOME/agents` (default `~/.kimi-code/agents`) | High |
| [Devin CLI / Local](https://docs.devin.ai/cli/subagents) | supported | unverified | `.devin/agents` or `.agents/agents`; user: `~/.config/devin/agents` | High |
| [Qwen Code](https://qwenlm.github.io/qwen-code-docs/en/users/features/sub-agents/) | unverified | unverified | `.qwen/agents`, `~/.qwen/agents` | High |
| [Auggie CLI](https://docs.augmentcode.com/cli/subagents.md) | unverified | unverified | `.augment/agents`, `~/.augment/agents`; Markdown agent definitions | High |
| [GitHub Copilot in VS Code](https://code.visualstudio.com/docs/agent-customization/custom-agents) | unverified | unverified | `.github/agents` and configured agent-file locations | High |
| [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/use-copilot-cli/invoke-custom-agents) | unverified | unverified | `.github/agents`, `~/.copilot/agents` | High |
| [Cline CLI / SDK](https://docs.cline.bot/getting-started/config) | unverified | unverified | Use `.cline/agents` / `~/.cline/agents`; shared agents are not established by the config page | High for native locations |
| [Kiro](https://kiro.dev/docs/custom-agents/) | unverified | unverified | `.kiro/agents`, `~/.kiro/agents` | High |
| [Junie CLI](https://junie.jetbrains.com/docs/junie-cli-subagents.html) | unverified | unverified | Native `.junie/agents`, `~/.junie/agents`; shared agent Markdown files at project `.agents/` and user `~/.agents/` root | High |
| [Roo Code](https://roocodeinc.github.io/Roo-Code/features/custom-modes/) | unverified | unverified | Custom modes in `.roomodes` or user `custom_modes.yaml` / `custom_modes.json` | High |
| [Kilo Code](https://kilo.ai/docs/code-with-ai/agents/using-agents) | unverified | unverified | Use `/agents` or the sidebar agent picker for built-in roles; custom definitions follow the linked Custom Modes setup. Shared file discovery is unverified | Medium for custom configuration details |
| [Warp](https://docs.warp.dev/factories/factory-agents/creating-custom-agents/) | unverified | unverified | Factory web UI: Agents > New > Custom agent. GitHub-backed factories: author `agents/<name>/agent.md` in the definition repository using Warp's schema; factory edit access is required | High for factory paths/UI |
| [Amp](https://ampcode.com/docs/customize/plugins) | unverified | unverified | Custom agent definitions are unverified by this plugin source; use supported skills or native JS/TS plugin tools for reusable guidance, which does not create an independent subagent | Medium for the alternative; custom definitions unverified |

- goose defines Markdown agent files with YAML frontmatter. Its documented shared agents directory is a real reader feature, even though the repo's synthetic `agents` target cannot sync definitions there.
- Kimi scans its shared and native agent directories recursively. Project/user scope and explicit `--agent-file` precedence are documented separately.
- Devin's experimental subagent docs establish the shared project directory, but list only `~/.config/devin/agents` for user definitions. The Local customization page says it shares the CLI harness; neither source establishes `~/.agents/agents` discovery.
- Junie CLI documents shared subagent files directly in `.agents/` and `~/.agents/`, rather than an `agents/` child directory. This distinct layout must not be labeled `~/.agents/agents` support.
- Shared directory discovery does not make the frontmatter schemas interchangeable: required fields and agent capabilities remain client-specific.
- Sources for the remaining clients' instruction and skill mechanisms are in [rules](./rules.md#additional-clients-and-instruction-discovery) and the [skills audit](./skills.md#cross-tool-discovery-audit). No additional universal `~/.agents/agents` loader is claimed for an unlisted client.
