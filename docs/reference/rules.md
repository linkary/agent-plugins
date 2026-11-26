# Rules Reference

Reviewed: 2026-11-06

This page distinguishes prompt instructions from command execution policies. Official discovery paths come first; the current `agent-plugins` write paths and conversion limits are listed separately.

There is no universal `~/.agents/rules` loader established by the sources checked here. Antigravity documents project `.agents/rules`, while Kimi and Cline officially document a user `~/.agents/AGENTS.md` instruction file. These are different locations and formats. The [support labels](./index.md#support-labels) separate vendor loading from repo conversion.

| Target / primary source | Feature support | Shared discovery (project / user) | Repo Support | Format | Alternative / limits | Reliability |
| --- | --- | --- | --- | --- | --- | --- |
| [Cursor](https://cursor.com/docs/rules) | supported (prompt rules) | unverified | supported (local modular files; global text items) | mdc + text | `ap rules sync -t cursor --scope local` manages `.cursor/rules/*.mdc`; global operations use Settings User Rules. See [operation coverage](#current-repo-operation-coverage) | High for docs; Medium for storage backend |
| [Gemini CLI](https://geminicli.com/docs/cli/gemini-md/) | supported (instructions) | unverified | unsupported (no adapter) | markdown | Write project `GEMINI.md` / `~/.gemini/GEMINI.md`; no Gemini `ap` adapter exists | High |
| [Codex execution policies](https://learn.chatgpt.com/docs/agent-configuration/rules) | supported (execution policies; two runtime cases failed) | unverified; tested shared policies did not autoload | unsupported (prompt conversion) | .rules | Prompt guidance: `AGENTS.md`; policy: native `.codex/rules/*.rules`. See [quoted-command limits](#codex) | High for documented paths; bounded runtime evidence |
| [Claude Code](https://code.claude.com/docs/en/memory) | supported (prompt rules) | unverified; tested shared rules were absent from input | partial (modular files and global text; activation conversion limits) | markdown | `ap rules sync -t claude-code` with explicit scope preserves `paths`; manual/model-decision activation has no equivalent Claude rule. Use [native skills or supported rule conditions](#claude-code) instead | High |
| [Antigravity](https://antigravity.google/docs/rules) | supported (prompt rules; CLI glob observation limited) | partial (project observed; user shared rules not observed) | partial (native files/global instructions; manual/include limits) | markdown | `ap rules sync -t antigravity` with explicit scope uses `.agents/rules` / `~/.gemini/config/rules`; [trigger, filename, and CLI limits](#google-antigravity) apply | High for docs; bounded CLI evidence |
| Agentskills (`agents` target) | not applicable | unsupported by this writer | unsupported | — | Select a supported native rules target or the client's instruction file; this target cannot sync rules | Low |
| [OpenCode](https://opencode.ai/docs/rules/) | supported (instructions) | unverified | unsupported (prompt conversion) | markdown | Use `AGENTS.md`, `~/.config/opencode/AGENTS.md`, or configured `instructions` imports | High |
| [Qoder IDE](https://docs.qoder.com/user-guide/rules) | supported (project rules) | unverified | partial (local modular and managed sync/collect; global excluded) | markdown | `ap rules sync -t qoder` defaults local `.qoder/rules`; [collection/removal and user alternatives](#qoder-ide-and-cli) | High |
| [Qoder CLI](https://docs.qoder.com/cli/memory) | supported (project load events observed; body unverified) | unverified; project shared load not observed, user blocked | partial (local modular and managed sync/collect; global excluded) | markdown | `ap rules collect -t qodercli` defaults local; for user instructions write `~/.qoder/AGENTS.md` directly. See [observation limits](#qoder-ide-and-cli) | High for docs; bounded CLI evidence |

## Installed-client observations

The 2026-11-06 [validation record](./validation.md#rules) separates automatic discovery, rule-body input, and execution effects. Tests used unique files under the real user roots and isolated projects, with same-family native positive controls. A shared-path negative applies to that tested configuration; it does not rule out configured imports or an untested fallback. The CLI results do not establish IDE/App behavior.

| Client / version | Scope and native observation | Shared-path observation | Limit |
| --- | --- | --- | --- |
| Codex CLI 0.167.0 | User and trusted project `.codex/rules/*.rules` loaded; ordinary allow/deny effects observed | User/project `.agents/rules/*.rules` did not autoload | Explicit policy-file checks accepted shared files, but do not prove discovery. Two quoted-shell denial cases failed |
| Claude Code 2.1.318 | User/project `.claude/rules` always-on bodies and matching `Read`-triggered bodies reached captured model input | User/project `.agents/rules` bodies not observed | Nonmatching controls remained absent; unchanged AP project rules were also consumed |
| Antigravity CLI 1.5.1; focused 1.5.2 | 1.5.1 loaded always-on user `~/.gemini/config/rules`, project `.agents/rules`, and legacy `.agent/rules`; 1.5.2 autonomously selected and read a `model_decision` rule into model input | Project `.agents/rules` positive; user `~/.agents/rules` absent in 1.5.1 | In 1.5.2, matching files were read successfully but glob-rule bodies were absent; AP glob consumption remains inconclusive |
| Qoder CLI 1.1.81 | Project `.qoder/rules` emitted `InstructionsLoaded`; matching rules included `trigger_file_path` | Project `.agents/rules` emitted no corresponding event with native controls present | User runtime probes blocked by existing hooks/plugins; body input was not captured, including for AP rules |

Antigravity's successful provider-backed tests used the machine's system proxy for the probe process. Earlier provider failures are not loading evidence. The 1.5.1 broad run and 1.5.2 focused runs have separate version scopes; an intervening auto-update run was invalidated. Later runs disabled auto-update for their process and checked the version and entry-point hash before and after execution. No assistant restatement was accepted as proof of rule loading.

## Current repo operation coverage

This matrix describes command coverage from current entry points and isolated filesystem/subprocess regression tests. Installed-client consumption is recorded separately [above](#installed-client-observations). `sync` reads central `_global.json` text items and modular `.md`/`.mdc` files. Modular sync/collect call the canonical serializer, preserving activation and path conditions where the destination supports them.

| Target | `sync` | `collect` | Named target `rm` |
| --- | --- | --- | --- |
| Cursor | Local `.cursor/rules/*.mdc`; global User Rules text items | Local native files or global User Rules, according to scope | Named and interactive local files; global items |
| Claude Code | Local/global `.claude/rules/**/*.md`; `_global.json` uses user `CLAUDE.md` only with global scope | Scoped modular files; global scope also collects `CLAUDE.md` items | Named/interactive scoped files and global items |
| Antigravity | Scoped native modular rules with `trigger`; global text items use `~/.gemini/GEMINI.md` | Scoped direct-child `.md` rules; global instructions also collected | Named/interactive scoped files and global items |
| Qoder / QoderCLI | Local modular `.md` files and managed `agent-plugins-global.md`; defaults local | Local recursive `.md` files and actual managed Markdown items; defaults local | Local files; deleting managed Markdown removes its sidecar; defaults local |
| Codex / OpenCode | Unsupported prompt-rule operation; explicit requests return nonzero | Unsupported prompt-rule operation; explicit requests return nonzero | Unsupported prompt-rule operation; use native instructions or execution policies |

Local operations do not fall back to global stores. Explicit scope overrides target defaults; Qoder's rule operations consistently default local. Invalid scope values are rejected. An unsupported explicit target/scope returns nonzero with a native alternative; mixed requests report unsupported/conflicted routes separately.

Modular files can be selected by name or canonical id. Collection stores them as central `.md` with `ap_activation` and path metadata; synchronization writes the target's native fields. Standard YAML descriptions, including multiline values, are supported. Complex metadata and activation conversions that cannot preserve behavior are rejected, including with `--force`; `--force` only authorizes replacing a conflicting supported file. Same-id central definitions with different canonical content, disagreeing native sources in a multi-target collection, and collisions with `agent-plugins-global` managed items are rejected. Cross-target collection validates these conflicts before writing any files; collect one source explicitly to resolve a disagreement.

Unknown scalar/list frontmatter can be retained for round trips, but retaining a native field does not prove another client executes its meaning. Portability covers the explicitly converted activation/path fields; client-specific metadata still needs the client's native configuration and schema.

`_global.json` items remain additive. With local scope they are merged into a native always-on `agent-plugins-global.mdc` (Cursor) or `agent-plugins-global.md` (other prompt-rule targets); global scope uses the existing supported instruction store. Removing central items does not delete target copies; remove the target copy explicitly with `ap rules rm ... --target ... --scope ...`. Modular `organize` remains report-only.

Unreadable or malformed central JSON aborts the operation instead of becoming an empty store. Legacy `_global.md` is read without migration or deletion; actual writes may create `_global.json` while retaining the legacy file. `--dry-run` does not create files, migrate storage, or delete rules.

Sources: [sync entry point](../../src/commands/rules/sync.ts), [collect entry point](../../src/commands/rules/collect.ts), [removal routing](../../src/commands/rules/rm.ts), [modular operations](../../src/commands/rules/file-operations.ts), [managed local store](../../src/commands/rules/local-store.ts), [central storage](../../src/core/rule-store.ts), [converter](../../src/util/rule-transform.ts). Regression coverage includes [scope safety](../../tests/rules-scope-safety.test.ts) and [native files/lifecycle](../../tests/rules-files.test.ts); installed-client reproduction remains separate.

## Cursor

- Shared .agents support: `unverified`.
- Format: mdc + text
- Reliability: High for documented project files and User Rules; Medium for the repo's user storage backend.
- Evidence status: `official+implementation`
- Sources: [Cursor rules](https://cursor.com/docs/rules); `src/util/cursor-user-rules.ts`; `src/util/rule-transform.ts`.

<a id="cursor-rules-local"></a>
### Local path

- Official project directory and current local sync/collect: `<project>/.cursor/rules/*.mdc`.
- Plain `AGENTS.md` is a separate supported project instruction mechanism.

<a id="cursor-rules-global"></a>
### Global path

- Official: User Rules text configured in Cursor Settings.
- Repo: `AP_CURSOR_USER_RULES_FILE` override, then the Knowledge Base API, with a legacy SQLite fallback at `~/Library/Application Support/Cursor/User/globalStorage/state.vscdb` (`aicontext.personalContext`).
- User Rules are not an official `~/.cursor/rules` directory loader, and the repo storage backend is not a vendor-specified file interface.

### Alternatives and limits

- Native project rules and User Rules are supported; shared rule-directory loading is unverified.
- Use `ap rules sync -t cursor --scope local` or `ap rules collect -t cursor --scope local` for project/path-scoped `.mdc` rules; `--scope global` selects always-on Settings User Rules. Global User Rules are text items, so they do not provide a modular user directory for conditional rule files.

## Gemini CLI

- Shared .agents support: `unverified` for rules.
- Format: markdown
- Reliability: High
- Evidence status: `official`
- Sources: [Gemini CLI context files](https://geminicli.com/docs/cli/gemini-md/).

<a id="gemini-rules-local"></a>
### Local path

- Hierarchical `GEMINI.md` files in the project and relevant directories.
- The context filename is configurable; choosing `AGENTS.md` does not establish a `.agents/rules` directory loader.

<a id="gemini-rules-global"></a>
### Global path

- `~/.gemini/GEMINI.md`.
- Gemini CLI is not registered in the current `ap` adapter list. The previous references to a current Gemini rules adapter were stale.

### Alternatives and limits

- `ap` rules sync is unsupported because Gemini has no registered adapter.
- Write prompt guidance in the native project/user `GEMINI.md`. A configurable context filename can reuse `AGENTS.md`; it does not add a shared `.agents/rules` reader.

## Codex

- Shared .agents support: `unverified` for execution policies.
- Format: .rules
- Reliability: High
- Evidence status: `official+implementation`
- Sources: [OpenAI execution rules](https://learn.chatgpt.com/docs/agent-configuration/rules); [AGENTS.md instructions](https://learn.chatgpt.com/docs/agent-configuration/agents-md); `src/targets/adapters/codex.ts`; `src/util/rule-transform.ts`.

<a id="codex-rules-local"></a>
### Local path

- Official and repo location: `<repo>/.codex/rules/*.rules`.
- Official discovery requires the project `.codex` configuration layer to be trusted.

<a id="codex-rules-global"></a>
### Global path

- Official default: `~/.codex/rules/*.rules`; repo resolves this through `CODEX_HOME`.
- Codex scans `rules/` next to active configuration layers at startup. These are now explicitly documented locations, not repo-only conventions.
- The files contain execution policy functions such as `prefix_rule`, not Markdown prompt instructions.
- `ap` rejects explicit Codex prompt-rule operations with a nonzero result. Persistent prompt guidance belongs in `AGENTS.md`; see [memory](./memory.md#codex).

### Alternatives and limits

- Prompt-rule conversion is unsupported. Put natural-language guidance in project `AGENTS.md` or `$CODEX_HOME/AGENTS.md`.
- If the intent is command execution policy, author native `.rules` files using functions such as `prefix_rule` under trusted `.codex/rules` / `~/.codex/rules`. Markdown rules are not equivalent policy syntax.
- In CLI 0.167.0, automatic native loading, explicit `execpolicy check --rules <file>`, and actual execution were tested separately. Explicitly checking a file under `.agents/rules` succeeded without establishing automatic discovery there. In two user/project runtime cases, the ordinary command spelling was denied while its quoted-shell spelling executed; the allow control established the same resulting argv. These remain failed cases, not a claim that all execution policies fail. See [validation](./validation.md#rules).

## Claude Code

- Shared .agents support: `unverified` for rules.
- Format: markdown
- Reliability: High
- Evidence status: `official+implementation`
- Sources: [Claude Code rules and memory](https://code.claude.com/docs/en/memory); `src/targets/adapters/claude-code.ts`; `src/util/global-rules-store.ts`.

<a id="claude-code-rules-local"></a>
### Local path

- Official location and current local sync/collect: `<project>/.claude/rules/**/*.md`.
- Optional `paths` frontmatter restricts a rule to matching files; other rule frontmatter fields are ignored.

<a id="claude-code-rules-global"></a>
### Global path

- Official modular rules: `~/.claude/rules/**/*.md`.
- Repo global sync/collect manages modular files in `~/.claude/rules`; central `_global.json` items separately merge into `~/.claude/CLAUDE.md`.
- Current project `AGENTS.md` support depends on version and the Project instructions setting; see [memory](./memory.md#claude-code). It does not establish `~/.agents/rules` support.

### Alternatives and limits

- Use `ap rules sync -t claude-code --scope local` or `ap rules collect -t claude-code --scope local` for native modular rules and `paths` conditions; substitute `--scope global` for user rules. Text items in `_global.json` use the user `CLAUDE.md` only for global scope; local items use an always-on managed project rule.
- Claude rules do not reproduce manual or model-decision activation from other clients; conversion rejects these modes. For reusable workflows use native `.claude/skills/<name>/SKILL.md` / `~/.claude/skills/<name>/SKILL.md` with the documented invocation controls, or author a native unconditional/path-scoped rule. This changes the mechanism, so it is an explicit authoring choice rather than an automatic equivalent conversion.
- CLI 2.1.318 supplied native user/project bodies to captured model requests, including matching `Read` activation and nonmatching controls. Shared `.agents/rules` bodies were absent in those configurations. An unchanged AP-generated project rule also reached model input; this is consumption evidence beyond a successful file write. See [validation](./validation.md#rules).

## Google Antigravity

- Shared .agents support: `partial`; project rules are supported, user `~/.agents/rules` is unverified.
- Format: markdown
- Reliability: High for official discovery; repo operation coverage follows the inspected entry points.
- Evidence status: `official+implementation`
- Sources: [Antigravity rules by surface](https://antigravity.google/docs/rules); `src/targets/adapters/antigravity.ts`; `src/util/rule-transform.ts`; `src/util/global-rules-store.ts`.

<a id="antigravity-rules-local"></a>
### Local path

- Official: `<dir>/.agents/rules/*.md`, `AGENTS.md`, or `GEMINI.md`; instruction files inside `<dir>/.agents/` are also documented.
- Legacy `<dir>/.agent/rules/*.md` remains documented; the current adapter writes `<project>/.agents/rules`.
- Modular rule files require YAML `trigger: always_on | model_decision | glob | manual`. Missing or invalid triggers can cause a file to be silently ignored.
- Nested rule files require explicit registration in `.agents/rules.json`; the default modular scan covers direct children.
- Repo sync generates native `trigger` and comma-separated `globs`, and collection preserves activation in central metadata. Nested canonical ids are encoded as flat filenames, for example `web/style` becomes `web%2Fstyle.md`, while `ap_id` preserves the original id. Relative file includes that would change after flattening are rejected; author a native rule with correct includes or register it natively instead.

<a id="antigravity-rules-global"></a>
### Global path

- App / IDE / CLI: `~/.gemini/config/rules/*.md`; global `AGENTS.md` or `GEMINI.md` under `~/.gemini/` or `~/.gemini/config/` are also documented.
- Repo global modular sync/collect uses `~/.gemini/config/rules`; text items separately use `~/.gemini/GEMINI.md`, a supported single-file instruction surface.
- Neither scope's support establishes a user `~/.agents/rules` loader.

### Alternatives and limits

- Global always-on instructions are supported through `ap rules sync -t antigravity --scope global`, which manages `~/.gemini/GEMINI.md`.
- Use `ap rules sync -t antigravity --scope local` or `ap rules collect -t antigravity --scope local` for current native modular rules; substitute `--scope global` for user rules. For unconditional guidance, project `AGENTS.md` / `GEMINI.md` remains a native alternative.
- A minimal always-on modular file uses:

```markdown
---
trigger: always_on
---

Your project conventions.
```

- Use `model_decision` with a description or `glob` with comma-separated patterns for conditional behavior. `manual` rules require an App/IDE `@` mention; Antigravity CLI does not support rule mentions, and sync prints this limitation. CLI reusable tasks can use native skills instead. Native nested files require registration in `.agents/rules.json`; repo sync uses flat filenames, and automatic collection scans only direct `.md` children.
- CLI 1.5.2 autonomously selected a `model_decision` rule from its description: the task prompt supplied neither its path nor its body marker, and the exact rule read plus subsequent model input established activation. The baseline contained its index entry without its body.
- The same version successfully executed `read_file` on a glob-matching test file, but the conditional rule body did not appear in the captured model input. AP's unchanged glob rule and a native rule with the same format both lacked body evidence, leaving AP consumption inconclusive. This does not establish a writer defect or negate the documented trigger contract. For guidance that must be present in this tested CLI, use verified always-on instructions; choosing a description-driven rule is an explicit behavior change. See [validation](./validation.md#rules).

## Agentskills (`agents` target)

- Shared .agents support: `unsupported` for this surface in the repo.
- Format: —
- Reliability: Low
- Evidence status: `implementation-only`
- Sources: `src/targets/adapters/agents.ts`; `src/targets/adapters.ts`.
- This synthetic target is skills-only and cannot synchronize rules.

### Alternatives and limits

- `ap rules sync -t agents` is unsupported. Select a supported native prompt-rule target, or place instructions in that client's documented instruction file.
- Codex needs `AGENTS.md` for prompts or native `.rules` syntax for execution policy. OpenCode needs its instruction mechanism; neither accepts this synthetic target as a rule converter.

## OpenCode

- Shared .agents support: `unverified` for rules.
- Format: markdown
- Reliability: High for official paths.
- Evidence status: `disputed` for the repo directory layout.
- Sources: [OpenCode rules](https://opencode.ai/docs/rules/); `src/targets/adapters/opencode.ts`; `src/util/rule-transform.ts`.

<a id="opencode-rules-local"></a>
### Local path

- Official: `<project>/AGENTS.md`; extra files or patterns can be listed in the configuration's `instructions` array.
- Repo adapter location: `<project>/.opencode/rules`, which is not a documented automatic rules-directory loader.

<a id="opencode-rules-global"></a>
### Global path

- Official: `~/.config/opencode/AGENTS.md`.
- Repo adapter location: `~/.opencode/rules`; prompt-rule operations reject OpenCode as incompatible.
- The documented `.agents/skills` aliases are separate from instruction discovery.

### Alternatives and limits

- Directory-based prompt-rule conversion is unsupported. Write `AGENTS.md` / `~/.config/opencode/AGENTS.md`, or list additional files/globs in native `opencode.json[c]` under `instructions`.
- This explicit import can reuse instruction content; it does not enable default `~/.agents/rules` discovery or preserve another client's trigger schema.

## Qoder IDE and CLI

- Shared .agents support: `unverified` for rules.
- Format: markdown
- Reliability: High for documented IDE and CLI project rules.
- Evidence status: `official+implementation`
- Sources: [Qoder IDE rules](https://docs.qoder.com/user-guide/rules); [CLI static memory and rules](https://docs.qoder.com/cli/memory); `src/targets/adapters/qoder.ts`; `src/targets/adapters/qodercli.ts`; `src/commands/rules/sync.ts`.

<a id="qoder-rules-local"></a>
### Local path

- Official project rule directory and both repo adapters: `<project>/.qoder/rules`; CLI docs explicitly support recursive `**/*.md` discovery.
- IDE also imports a project `AGENTS.md`; explicit IDE rules take precedence on conflict.
- CLI static-memory docs explicitly establish project `AGENTS.md`, `AGENTS.local.md`, and hierarchical `.qoder/rules/**/*.md` discovery within a trusted workspace. User instructions use `~/.qoder/AGENTS.md`; this is separate from a global rules directory.
- Rules sync/collect/rm/organize and rule-file discovery consistently default both Qoder targets to local scope; explicit global operations are unsupported and return nonzero.
- Modular `.md` files are synchronized/collected recursively, preserving supported path and activation metadata. `_global.json` items use `.qoder/rules/agent-plugins-global.md` and its `.agent-plugins-global.json` derived state.
- The serializer writes Qoder's `trigger` and singular `glob` array; Antigravity's comma-separated `globs` field is a different target format.
- Managed Markdown is authoritative: stale state cannot hide edits or a missing file. The state is used only when it matches the current Markdown, and deleting managed Markdown also removes its state. Qoder IDE/CLI aliases sharing one rules directory are processed once by sync/collect.
- In CLI 1.1.81, native project rules emitted the documented [InstructionsLoaded event](https://docs.qoder.com/cli/hooks), including the matching file in `trigger_file_path`. Project `.agents/rules` produced no matching events with native controls present. The event reports file loading, not the body actually sent to the model; AP-generated rules passed this load observation but still lack a body-input observer. User runtime checks were blocked by existing user hooks/plugins. See [validation](./validation.md#rules).
- The [shared-skills observations](./skills.md#qoder-shared-skill-observations) cover a separate resource. CLI rule results do not establish IDE rule discovery.

### Alternatives and limits

- Use `ap rules sync -t qoder --scope local`, `ap rules collect -t qoder --scope local`, or `ap rules rm <file>.md -t qoder --scope local`; substitute `qodercli` for CLI. Explicit local scope is optional because all these operations default local. Modular files and managed items are separate, and their same-id collision is rejected.
- Global directory operations are unsupported. For Qoder CLI user guidance, write `~/.qoder/AGENTS.md`; for conditional project behavior author native `.qoder/rules/*.md` or synchronize a supported modular rule. Shared-skills loading does not establish a shared/global rule directory.

## Additional clients and instruction discovery

All `~/.agents/rules` entries below are `unverified` by the checked sources. A shared `AGENTS.md` file is recorded separately where established.

| Client / source | Native alternative / conditions | ~/.agents/AGENTS.md | Evidence |
| --- | --- | --- | --- |
| [Kimi Code CLI](https://www.kimi.com/code/docs/en/kimi-code-cli/customization/agents.html) | Use project `AGENTS.md` or `.kimi-code/AGENTS.md`; user `$KIMI_CODE_HOME/AGENTS.md` (default `~/.kimi-code/AGENTS.md`) | supported | High |
| [Cline VS Code / Desktop / CLI](https://docs.cline.bot/customization/cline-rules) | Use `.clinerules` / `.cline/rules`; user `~/.cline/rules` or `~/Documents/Cline/Rules`; shared `~/.agents/AGENTS.md` is also supported | supported | High |
| [Devin CLI / Local](https://docs.devin.ai/cli/extensibility/rules) | Use project `AGENTS.md`, `.devin/rules`; user `~/.config/devin/AGENTS.md`, `~/.devin/rules`; Windsurf rule imports | unverified | High |
| [GitHub Copilot in VS Code](https://code.visualstudio.com/docs/agent-customization/custom-instructions) | Use `.github/copilot-instructions.md`, `.github/instructions/*.instructions.md`, `AGENTS.md`; user/profile instructions | unverified | High |
| [GitHub Copilot CLI](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference) | Use repository instruction files; user `~/.copilot/copilot-instructions.md` | unverified | High |
| [goose](https://goose-docs.ai/docs/guides/context-engineering/using-goosehints/) | Use hierarchical `AGENTS.md` and `.goosehints`; user `~/.config/goose/.goosehints` | unverified | High |
| [Amp](https://ampcode.com/docs/customize/agents-md) | Use hierarchical `AGENTS.md`; user `~/.config/amp/AGENTS.md` and `~/.config/AGENTS.md` | unverified | High |
| [Qwen Code](https://qwenlm.github.io/qwen-code-docs/en/users/features/rules/) | Use `.qwen/rules`, `~/.qwen/rules` or `$QWEN_HOME/rules`; project rules require trust | unverified | High |
| [Augment IDE](https://docs.augmentcode.com/setup-augment/guidelines.md) / [Auggie CLI](https://docs.augmentcode.com/cli/rules.md) | Use `.augment/rules`, `~/.augment/rules`; hierarchical `AGENTS.md` or fallback `CLAUDE.md` | unverified | High |
| [Roo Code](https://roocodeinc.github.io/Roo-Code/features/custom-instructions/) | Use `.roo/rules`, `~/.roo/rules`, mode-specific variants; project `AGENTS.md` | unverified | High |
| [Kilo Code](https://kilo.ai/docs/customize/custom-rules) | Configure `kilo.jsonc.instructions` with paths/globs; import legacy `.kilocode/rules` explicitly | unverified | High |
| [Kiro](https://kiro.dev/docs/steering/) | Use `.kiro/steering`, `~/.kiro/steering`; `AGENTS.md` support | unverified | High |
| [Junie CLI](https://junie.jetbrains.com/docs/guidelines-and-memory.html) | Use `.junie/AGENTS.md` or project `AGENTS.md`; user `~/.junie/AGENTS.md` | unverified | High |
| [Zed Agent](https://zed.dev/docs/git) | Use project instruction files; user `~/.config/zed/AGENTS.md` | unverified | High |
| [Warp](https://docs.warp.dev/knowledge-and-collaboration/warp-drive/agent-mode-context) | Write project `AGENTS.md` or configure Warp Drive rules in its UI | unverified | Medium for user file paths |
| [TRAE Work, China edition](https://docs.trae.cn/work_rules) | Use project `.trae/rules`; user `~/.trae-cn/user_rules`; desktop instruction-file import settings | unverified | High |
| [Continue IDE agent](https://docs.continue.dev/customize/deep-dives/rules) | Use project `.continue/rules` and configured rule blocks | unverified | High |
| [OpenHands](https://docs.openhands.dev/overview/skills) | Use project `AGENTS.md`; path-triggered rule skills in `.agents/skills` | unverified | High |
| [OpenClaw](https://docs.openclaw.ai/concepts/agent-workspace) | Use workspace `AGENTS.md`, `SOUL.md`, and memory files | unverified | High |
| [Aider](https://aider.chat/docs/usage/conventions.html) | Run `aider --read path/to/instructions.md`; rules are explicit context, not an automatic shared directory | unverified | High |

Cline's [official rules page](https://docs.cline.bot/customization/cline-rules) establishes shared user `AGENTS.md` loading; its pinned [instruction loader](https://raw.githubusercontent.com/cline/cline/a47448718ad77e6316b12d81927fc1373ade1243/sdk/packages/core/src/extensions/config/user-instruction-config-loader.ts) is supplementary evidence. Kimi's generic `~/.agents/AGENTS.md` remains under the real OS home when `KIMI_CODE_HOME` changes.

Augment scans modular project rules in the workspace-root `.augment/rules` directory, while `AGENTS.md` / `CLAUDE.md` follow directory ancestry. VS Code user guidelines live at `~/.augment/user-guidelines.md`. Auggie CLI skips the IDE-only Manual rule type; the shared native rule directories do not imply identical behavior across surfaces.

Kilo's example `.kilo/rules` folder requires the documented `instructions` configuration; do not interpret an example path as unconditional scanning. Shared file discovery and configured imports do not standardize another client's trigger or frontmatter schema.
