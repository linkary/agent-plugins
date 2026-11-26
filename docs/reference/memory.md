# Memory and Instructions Reference

Reviewed: 2026-11-06

This page covers persistent instruction files and notes the distinction from automatic memory. `AGENTS.md` is a Markdown instruction file; it is not a custom agent definition or a requirement to read everything under `~/.agents`.

Memory synchronization is unsupported as a repo family. Some global rule operations write user instructions; those partial integrations are documented in [rules](./rules.md), and do not synchronize automatic memory. Use the [support definitions](./index.md#support-labels) and native alternatives below.

| Target / primary source | Instruction support | ~/.agents/AGENTS.md | Repo Support | Format | Alternative / limits | Reliability |
| --- | --- | --- | --- | --- | --- | --- |
| [Cursor](https://cursor.com/docs/rules) | supported | unverified | partial (User Rules via rules family) | markdown / text | Write project `AGENTS.md`; use Settings User Rules or `ap rules sync -t cursor --scope global` for user guidance | High for instructions |
| [Gemini CLI](https://geminicli.com/docs/cli/gemini-md/) | supported | unverified | unsupported (no memory sync) | markdown | Write project `GEMINI.md` / `~/.gemini/GEMINI.md`; no Gemini adapter exists | High |
| [Codex](https://learn.chatgpt.com/docs/agent-configuration/agents-md) | supported | unverified; not observed in tested 0.167.0 configuration | unsupported (no memory sync) | markdown | Write project `AGENTS.md` / `$CODEX_HOME/AGENTS.md` (default `~/.codex/AGENTS.md`); see [local observations](#installed-client-observations) | High |
| [Claude Code](https://code.claude.com/docs/en/memory) | partial (direct AGENTS.md is conditional) | unverified; not observed in tested 2.1.318 configuration | partial (user instructions via rules) | markdown | Use `CLAUDE.md` / `.claude/CLAUDE.md` when direct AGENTS loading is unavailable; user guidance uses `~/.claude/CLAUDE.md` | High |
| [Antigravity](https://antigravity.google/docs/rules) | supported (including project `.agents` instructions) | unverified; not observed in tested CLI 1.5.1 configuration | partial (user instructions via rules) | markdown | Project `.agents/AGENTS.md` / `.agents/GEMINI.md` were observed; user files use [native `~/.gemini` locations](#google-antigravity) | High |
| Agentskills (`agents` target) | not applicable | unsupported by this writer | unsupported | — | Use the consuming client's instruction file/UI; this target only synchronizes skills | Low |
| [OpenCode](https://opencode.ai/docs/rules/) | supported | unverified | unsupported (no memory sync) | markdown | Write project `AGENTS.md` / `~/.config/opencode/AGENTS.md`, or configure instruction imports | High |
| [Qoder IDE](https://docs.qoder.com/user-guide/rules) | partial (project instructions established) | unverified | unsupported (no memory sync) | markdown | Use project `AGENTS.md` / `.qoder/rules`; user file discovery is unverified for the IDE | High for project instructions |
| [Qoder CLI](https://docs.qoder.com/cli/memory) | supported (project load event observed) | unverified; user runtime check blocked | unsupported (no memory sync) | markdown | Write project `AGENTS.md` / `AGENTS.local.md`, or user `~/.qoder/AGENTS.md`; see [CLI evidence limits](#qoder-cli) | High for docs; bounded CLI evidence |
| [Kimi Code CLI](https://www.kimi.com/code/docs/en/kimi-code-cli/customization/agents.html) | supported | supported | unsupported (no memory sync) | markdown | Use shared `~/.agents/AGENTS.md` or native `$KIMI_CODE_HOME/AGENTS.md` (default `~/.kimi-code/AGENTS.md`) | High |
| [Cline](https://docs.cline.bot/customization/cline-rules) | supported | supported | unsupported (no memory sync) | markdown | Use project `AGENTS.md`; user shared `~/.agents/AGENTS.md` or native rule Markdown in `~/.cline/rules` | High |

## Installed-client observations

The 2026-11-06 [validation record](./validation.md#memory) used unique markers in real user roots and isolated projects. Native and shared candidates coexisted, so absence is scoped to that configuration, not every possible fallback or explicit import. Codex observations came from its actual prompt-input export; Claude observations came from captured model requests. Antigravity observations came from decoded model-input fields, excluding assistant output and unrelated metadata. Qoder supplied a load event, which is weaker than captured body input. No assistant restatement was accepted as evidence.

| Client / version | User instructions observed | Project instructions observed | Shared candidates not observed / limits |
| --- | --- | --- | --- |
| Codex CLI 0.167.0 | `$CODEX_HOME/AGENTS.md`, with the normal home unchanged | Root `AGENTS.md` | User/project `.agents/AGENTS.md` absent from input with native positive controls |
| Claude Code 2.1.318 | `~/.claude/CLAUDE.md` | Root `CLAUDE.md` | User/project `.agents/AGENTS.md` absent from input; direct root `AGENTS.md` settings were not this test |
| Antigravity CLI 1.5.1 | `AGENTS.md` and `GEMINI.md` under both `~/.gemini/` and `~/.gemini/config/` | Root, `.agents/`, and legacy `.agent/` variants of both `AGENTS.md` and `GEMINI.md` | User `~/.agents/AGENTS.md` and `~/.agents/GEMINI.md` absent from input |
| Qoder CLI 1.1.81 | Runtime checks blocked by existing user hooks/plugins | Root `AGENTS.md` emitted `InstructionsLoaded` | Project `.agents/AGENTS.md` emitted no corresponding load event; user shared discovery remains untested |

Antigravity's successful requests used the machine's system proxy for the probe process; earlier provider failures do not establish discovery behavior. Its memory results are from 1.5.1, not the later 1.5.2 rules/MCP follow-ups. None of these CLI results establishes behavior for a separate IDE/App or Gemini CLI, and the tests did not exercise automatic memory.

## Codex

- Shared .agents support: `unverified` for a global instruction file.
- Format: markdown
- Reliability: High
- Evidence status: `official`
- Sources: [OpenAI AGENTS.md discovery](https://learn.chatgpt.com/docs/agent-configuration/agents-md).

<a id="codex-memory-local"></a>
### Local path

- In each directory from the project root to the current working directory, Codex checks `AGENTS.override.md`, then `AGENTS.md`, then configured fallback filenames.
- It takes at most one instruction file per directory and combines the relevant hierarchy.

<a id="codex-memory-global"></a>
### Global path

- `$CODEX_HOME/AGENTS.override.md` or `$CODEX_HOME/AGENTS.md`; default home: `~/.codex`.
- Skill discovery at `~/.agents/skills` does not establish instruction discovery at `~/.agents/AGENTS.md`.
- Explicit instruction files and model-maintained memory are separate mechanisms.

### Alternatives and limits

- Shared user instruction loading is unverified. Write native `$CODEX_HOME/AGENTS.md` or `AGENTS.override.md` and project `AGENTS.md` / override files as required by the documented hierarchy.
- This is native Markdown guidance. `ap rules` cannot convert prompt text into Codex execution-policy `.rules`, and `ap` has no memory sync family.
- CLI 0.167.0 included native user/project instruction bodies in its prompt-input export while the corresponding `.agents/AGENTS.md` candidates were absent. This supports the native alternative in that configuration; an isolated shared-only fallback was not established. See [validation](./validation.md#memory).

## Claude Code

- Shared .agents support: `unverified` for home-directory instruction discovery.
- Format: markdown
- Reliability: High
- Evidence status: `official+implementation`
- Sources: [Claude Code memory and instruction loading](https://code.claude.com/docs/en/memory); `src/util/global-rules-store.ts`.

<a id="claude-code-memory-local"></a>
### Local path

- `<project>/CLAUDE.md` or `<project>/.claude/CLAUDE.md`, plus applicable parent/nested files and private `CLAUDE.local.md`.
- Direct project `AGENTS.md` support starts with v2.1.277; some sessions require v2.1.281 or later. The Project instructions setting controls whether it is loaded.
- By default, project `CLAUDE.md` / `CLAUDE.local.md` takes precedence over direct `AGENTS.md`; `claude-md-and-agents-md` enables both. This is not a blanket home `.agents` alias.

<a id="claude-code-memory-global"></a>
### Global path

- Native user instructions: `~/.claude/CLAUDE.md`; modular rules: `~/.claude/rules`.
- Auto memory lives separately under `~/.claude/projects/<project>/memory/`, with a `MEMORY.md` index.
- Repo global prompt-rule sync uses `~/.claude/CLAUDE.md`.

### Alternatives and limits

- Direct project `AGENTS.md` support is partial by version/settings. Use `CLAUDE.md` or `.claude/CLAUDE.md` to provide the guidance when the direct AGENTS reader is unavailable or disabled.
- User guidance belongs in `~/.claude/CLAUDE.md`. `ap rules sync -t claude-code --scope global` supplies always-on instruction content, not automatic memory; use Claude's native memory mechanism for its `MEMORY.md` store.
- CLI 2.1.318 consumed native user/project `CLAUDE.md` bodies, while user/project `.agents/AGENTS.md` candidates were absent from captured input. This is separate from the version/settings-dependent root `AGENTS.md` feature above. See [validation](./validation.md#memory).

## Google Antigravity

- Shared .agents support: `partial`; documented project instruction paths are supported, user `~/.agents/AGENTS.md` loading is unverified.
- Format: markdown
- Reliability: High
- Evidence status: `official+implementation`
- Sources: [Antigravity rules and instruction files](https://antigravity.google/docs/rules); `src/util/global-rules-store.ts`.

<a id="antigravity-memory-local"></a>
### Local path

- `<dir>/AGENTS.md`, `<dir>/GEMINI.md`, `<dir>/.agents/AGENTS.md`, or `<dir>/.agents/GEMINI.md`.
- These standalone files are always-on and do not require modular-rule trigger frontmatter.

<a id="antigravity-memory-global"></a>
### Global path

- `~/.gemini/AGENTS.md`, `~/.gemini/GEMINI.md`, `~/.gemini/config/AGENTS.md`, or `~/.gemini/config/GEMINI.md`.
- Repo global rule operations use `~/.gemini/GEMINI.md`.

### Alternatives and limits

- Use project `AGENTS.md` / `GEMINI.md`, including the documented `.agents/` variants. User instructions belong in supported files under `~/.gemini` / `~/.gemini/config`.
- `ap rules sync -t antigravity --scope global` manages `~/.gemini/GEMINI.md` only. Other instruction paths and automatic memory require native configuration; generic `~/.agents/AGENTS.md` user discovery is unverified.
- CLI 1.5.1 supplied all four documented user instruction files and the project `.agents/AGENTS.md` / `.agents/GEMINI.md` bodies to model input. Shared user candidates were absent with native controls present. Project support must therefore not be generalized to the same relative path under the user's home. See [validation](./validation.md#memory).

## Qoder CLI

- Native project instructions use `AGENTS.md` / `AGENTS.local.md`; user instructions use `~/.qoder/AGENTS.md`. These are the [documented static-memory paths](https://docs.qoder.com/cli/memory), separate from skills or a shared instruction directory.
- CLI 1.1.81 emitted the documented [InstructionsLoaded event](https://docs.qoder.com/cli/hooks) for the root project `AGENTS.md`, but not the project `.agents/AGENTS.md` candidate with the native control present. This establishes file loading, not a captured model-input body.
- Existing user hooks/plugins prevented safe user runtime checks. Neither the native user path nor `~/.agents/AGENTS.md` was assigned a runtime positive or negative from those blocked checks. Use the documented native path; IDE behavior remains separate. See [validation](./validation.md#memory).

## Additional shared instruction readers

- [Kimi Code CLI](https://www.kimi.com/code/docs/en/kimi-code-cli/customization/agents.html) documents generic `~/.agents/AGENTS.md` and native `$KIMI_CODE_HOME/AGENTS.md` (default `~/.kimi-code/AGENTS.md`).
- Cline's [official rules page](https://docs.cline.bot/customization/cline-rules) and [configuration layout](https://docs.cline.bot/getting-started/config) directly establish generic `~/.agents/AGENTS.md` loading. Reliability is High for the documented instruction path; native user rules remain an alternative.

Other audited clients' instruction paths are recorded in [rules](./rules.md#additional-clients-and-instruction-discovery). A shared instruction filename does not standardize memory storage or the `~/.agents/rules` directory.

### Alternatives and limits

- Kimi/Cline can use the documented shared user instruction file directly. For Kimi a native `$KIMI_CODE_HOME/AGENTS.md` is also supported; for Cline use native `.cline/rules` / `~/.cline/rules` when modular guidance is needed.
- Other clients need the native files or settings in their table rows. These routes supply instructions; they do not standardize or synchronize a client's automatic memory.
