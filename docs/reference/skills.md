# Skills Reference

Reviewed: 2026-11-06

Official vendor documentation is the primary evidence for discovery paths. User-reported observations and [agent-reproduced client tests](./validation.md#skills) are attributed separately, including their scope and evidence limits. The `agent-plugins` write paths are recorded separately when they differ. `shared` means a discovery location; it is not an additional `--scope` value.

The Agent Skills specification defines the `SKILL.md` package format. It does not require every client to scan the same home directory, and it does not standardize sibling `agents`, `rules`, `commands`, or MCP directories.

Use the [support definitions](./index.md#support-labels). The shared column covers both scopes unless limited; the per-client audit below separates them. Repo Support describes `ap`, not the vendor reader.

| Target / primary source | Feature support | Shared discovery | Repo Support | Format | Alternative / limits | Reliability |
| --- | --- | --- | --- | --- | --- | --- |
| [Cursor](https://cursor.com/docs/skills) | supported | partial (local user loading; Cloud differs) | supported | package | Defaults to shared in both local scopes; `ap s sy -t cursor --scope global --native` writes `~/.cursor/skills` for Cloud personal skill sync | High |
| [Gemini CLI](https://geminicli.com/docs/cli/skills/) | supported | supported (compatibility) | unsupported (no adapter) | package | Create packages in `.gemini/skills` or `~/.gemini/skills`; shared roots also work; `ap` has no Gemini adapter | High |
| [Codex](https://learn.chatgpt.com/docs/build-skills) | supported | supported (native) | supported | package | `ap s sy -t codex` writes `.agents/skills` / `~/.agents/skills`; use explicit scope. Old Codex roots are explicit `collect --legacy` sources | High |
| [Claude Code](https://code.claude.com/docs/en/skills) | supported | unverified; not observed in 2.1.318 at either scope | supported | package | `ap s sy -t claude-code` with explicit local/global scope writes native `.claude/skills` / `~/.claude/skills`; both native scopes were reproduced | High for native paths; bounded local evidence for shared absence |
| [Google Antigravity](https://antigravity.google/docs/skills) | supported | partial (project only) | supported (surface-specific native roots) | package | `ap s sy -t antigravity --scope local`; user App/IDE defaults to `~/.gemini/config/skills`, while `--surface cli` selects `~/.gemini/antigravity-cli/skills` | High |
| Agentskills (`agents` target) | not applicable (writer) | not applicable (writer) | supported (skills writer) | package | Use this target only for shared skill packages; consuming-client support is listed below | Low |
| [OpenCode](https://opencode.ai/docs/skills/) | supported | supported (compatibility) | supported | package | Defaults to `.agents/skills` / `~/.agents/skills`; `--native` selects `.opencode/skills` / `~/.config/opencode/skills` | High |
| [Qoder IDE](https://docs.qoder.com/extensions/skills) | supported | supported (user-reported; scope pending) | supported (native writer) | package | See [observation E2](#qoder-shared-skill-observations); `ap s sy -t qoder` still writes native `.qoder/skills` / `~/.qoder/skills` | High for native paths; shared report not independently reproduced |
| [Qoder CLI](https://docs.qoder.com/cli/Skills) | supported | supported (1.1.81 discovery in both scopes; project body reproduced) | supported (native writer; policy not yet updated) | package | See [E3](#qoder-shared-skill-observations); `-t qodercli` still writes native roots and rejects `--shared`. The existing `-t agents` writer can target shared roots | High for native paths; Low for undocumented shared contract, agent-reproduced |

## Cross-tool discovery audit

This table covers the repo's vendor targets and additional widely used clients. `unverified` means the exact scope/path is not established by the checked official sources or scoped observations; it is not proof that every version rejects it. Qoder CLI now has scoped observations; its IDE still has only the earlier user report. These are local discovery paths: a remote or cloud client needs the files in its own environment.

| Client / primary source | Project `.agents/skills` | `~/.agents/skills` | Native user skills alternative | Conditions / alternative | Evidence |
| --- | --- | --- | --- | --- | --- |
| [Cursor](https://cursor.com/docs/skills) | supported | partial (local only) | `~/.cursor/skills` | Local shared discovery is the default; Cloud personal sync uses `~/.cursor/skills`, writable with `ap s sy -t cursor --scope global --native` | High |
| [Gemini CLI](https://geminicli.com/docs/cli/skills/) | supported | supported | `~/.gemini/skills` | Shared root wins over the Gemini root at the same tier | High |
| [Codex](https://learn.chatgpt.com/docs/build-skills) | supported | supported | Admin: `/etc/codex/skills`; bundled system skills | Both `ap s sy -t codex` and `-t agents` write the documented shared roots | High |
| [Claude Code](https://code.claude.com/docs/en/skills) | unverified; not observed in 2.1.318 | unverified; not observed in 2.1.318 | `~/.claude/skills` | Native discovery/body controls succeeded in both scopes; `ap s sy -t claude-code` writes those native roots | Official native paths; [agent-reproduced shared negative observation](./validation.md#skills) |
| [Antigravity App / IDE](https://antigravity.google/docs/skills) | supported | unverified | `~/.gemini/config/skills` | `ap s sy -t antigravity --scope global --surface app` / `--surface ide` selects the native user root | High |
| [Antigravity CLI](https://antigravity.google/docs/skills) | supported; body reproduced in 1.5.1 and AP output in 1.5.2 | unverified; not observed in 1.5.1 | `~/.gemini/antigravity-cli/skills` | `ap s sy -t antigravity --scope global --surface cli` selects the native CLI user root; 1.5.2 did not repeat all user cases | Official project/native paths; [bounded CLI reproduction](./validation.md#skills) |
| [OpenCode](https://opencode.ai/docs/skills/) | supported | supported | `~/.config/opencode/skills` | `ap skills sync -t opencode --scope local` / `--scope global` defaults to shared; add `--native` for the current native root | High |
| [Qoder IDE](https://docs.qoder.com/extensions/skills) | unverified separately (report scope pending) | unverified separately (report scope pending) | `~/.qoder/skills` | Shared loading observed by the user: [E2](#qoder-shared-skill-observations). Native fallback: `ap s sy -t qoder` with explicit scope | User report for shared loading; official native paths |
| [Qoder CLI](https://docs.qoder.com/cli/Skills) | supported: discovery, invocation and body in 1.1.81 | supported: discovery in 1.1.81; body blocked by existing extensions | `~/.qoder/skills` | [E3](#qoder-shared-skill-observations); `ap s sy -t agents` writes shared packages with explicit scope. `-t qodercli` retains its native default | Agent-reproduced; shared paths remain undocumented |
| [GitHub Copilot in VS Code](https://code.visualstudio.com/docs/agent-customization/agent-skills) | supported | supported | `~/.copilot/skills`, `~/.claude/skills` | Use documented roots; VS Code/profile and remote settings govern the named surface | High |
| [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-skills) | supported | supported | `~/.copilot/skills` | Use documented roots in the CLI's own environment | High |
| [Devin CLI / Local (current Windsurf docs destination)](https://docs.devin.ai/desktop/devin-local/customizations) | supported | supported | `~/.config/devin/skills` | Use `.devin/skills` or native user skills if shared discovery is unavailable; this row follows current Devin docs | High |
| [Cline VS Code](https://docs.cline.bot/getting-started/config) | supported | supported | `~/.cline/skills` | Native alternative: `.cline/skills` / `~/.cline/skills`; official configuration docs establish shared discovery | High |
| [Cline CLI / SDK](https://docs.cline.bot/getting-started/config) | supported | supported | `~/.cline/skills` | Native alternative: `.cline/skills` / `~/.cline/skills`; `ap` has no Cline adapter | High |
| [Roo Code](https://roocodeinc.github.io/Roo-Code/features/skills/) | supported | supported | `~/.roo/skills` | — | High |
| [Kilo Code](https://kilo.ai/docs/customize/skills) | supported | supported | `~/.kilo/skills` | — | High |
| [goose](https://goose-docs.ai/docs/guides/context-engineering/using-skills/) | supported | supported | Legacy goose and Claude skill directories are also supported | — | High |
| [Amp](https://ampcode.com/docs/customize/skills) | supported | supported | `~/.config/agents/skills`, `~/.config/amp/skills` | If shared user loading is disabled, use `~/.config/amp/skills` or re-enable `amp.skills.disableGlobalAgentsSkills` | High |
| [Kimi Code CLI](https://www.kimi.com/code/docs/en/kimi-code-cli/customization/skills.html) | supported | supported | `$KIMI_CODE_HOME/skills` (default `~/.kimi-code/skills`) | Use native user root if `KIMI_CODE_HOME` is customized; shared home remains distinct | High |
| [Qwen Code](https://qwenlm.github.io/qwen-code-docs/en/users/features/skills/) | supported | supported | `~/.qwen/skills` | Native `.qwen/skills` wins over shared skills at the same tier; use `ap skills sync -t agents` with explicit scope | High (official; not locally tested) |
| [Pi coding agent](https://github.com/earendil-works/pi/blob/0441483926f283e42ca44eb7b4a46552e9469d6f/packages/coding-agent/docs/skills.md) | supported | supported | `<agent-dir>/skills`, default `~/.pi/agent/skills` | Use shared skill packages via `ap skills sync -t agents`; no dedicated Pi adapter. See [Pi](#pi-coding-agent) | High (official docs; not locally tested) |
| [Zed Agent](https://zed.dev/docs/ai/skills) | supported | supported | Shared paths are the documented default | Built-in Agent only; direct child folders and project trust required. Use each external agent's own roots for external sessions | High |
| [Junie CLI](https://junie.jetbrains.com/docs/agent-skills.html) | supported | supported | `~/.junie/skills` | Project trust and default skill locations required; re-enable defaults or use the documented Junie skill import | High |
| [Warp](https://docs.warp.dev/agents/capabilities/skills) | supported | supported | `~/.warp/skills` and documented compatibility directories | — | High |
| [Kiro IDE / CLI](https://kiro.dev/docs/skills/) | unverified | unverified | `~/.kiro/skills` | Create packages in `.kiro/skills` / `~/.kiro/skills`; custom agents must list `skill://` resources | High |
| [TRAE Work, China edition](https://docs.trae.cn/work_skills) | unverified | unverified | `~/.trae-cn/skills`; project: `.trae/skills` | Create packages in `.trae/skills` / the China Work user root; international IDE behavior is unverified | High |
| [Augment IDE / JetBrains](https://docs.augmentcode.com/using-augment/skills) | supported | supported | `~/.augment/skills`, `~/.claude/skills` | Shared roots are documented; native `.augment/skills` / user root also work | High |
| [Auggie CLI](https://docs.augmentcode.com/cli/skills) | supported | supported | `~/.augment/skills`, `~/.claude/skills` | Shared roots are documented; ancestor search is bounded by the repository | High |
| [OpenHands](https://docs.openhands.dev/overview/skills) | supported | supported | Legacy `.openhands` skill directories also supported | Shared roots work; SDK discovery configuration and OpenHands-specific trigger fields remain client-specific | High |
| [OpenClaw](https://docs.openclaw.ai/tools/skills) | supported | partial (default state only) | `<state-dir>/skills`, default `~/.openclaw/skills` | If state is relocated, use `<state-dir>/skills`; place project skills in the active workspace | High |
| [Continue IDE agent](https://docs.continue.dev/ide-extensions/agent/how-it-works) | unverified | unverified | No automatic `SKILL.md` discovery established by the checked agent/config docs | Translate guidance into [Continue rules](https://docs.continue.dev/customize/deep-dives/rules) or configured rule blocks; automatic skill invocation is unverified | Medium |
| [Aider](https://aider.chat/docs/usage/conventions.html) | unverified | unverified | No automatic `SKILL.md` discovery established; instructions can be passed with `--read` | `aider --read path/to/instructions.md` supplies explicit context; it does not provide automatic skill discovery | Medium |

Evidence boundaries:

- Qoder's earlier [user reports](#qoder-shared-skill-observations) remain separate from the 1.1.81 CLI reproduction. Both CLI scopes were discovered, and project invocation/body were observed with native positive controls. User body execution was blocked by existing hooks/plugins. IDE scope coverage and native/shared same-name precedence remain unverified; the CLI observations do not establish an official shared-path contract.
- Qwen Code and Pi shared-skills support is documented, not locally reproduced in this audit. Pi documentation is pinned to revision `0441483926f283e42ca44eb7b4a46552e9469d6f`; it is not a claim that every historical release behaves identically.
- Cline's [official configuration layout](https://docs.cline.bot/getting-started/config) explicitly documents project `.agents/skills` and user `~/.agents/skills` across its clients. The pinned [VS Code scanner](https://raw.githubusercontent.com/cline/cline/a47448718ad77e6316b12d81927fc1373ade1243/apps/vscode/src/core/storage/skill-directories.ts) and [SDK resolver](https://raw.githubusercontent.com/cline/cline/a47448718ad77e6316b12d81927fc1373ade1243/sdk/packages/shared/src/storage/paths.ts) are supplementary implementation evidence.
- The checked [Windsurf skills URL](https://docs.windsurf.com/windsurf/cascade/skills) redirects to Devin Local documentation. The row describes that destination, not all historical Windsurf releases.
- Cursor's local `~/.agents/skills` is not uploaded to Cloud Agents. Cursor's personal skill sync uses `~/.cursor/skills`.
- Zed's built-in Agent loads direct child skill folders only; project skills require a trusted worktree. This does not establish skill discovery for external agents running inside Zed.
- Junie CLI requires project trust for shared project skills and can disable default locations with `--skill-default-locations false`; importing another client's native skills is a separate operation.
- Amp can disable both shared user directories with `amp.skills.disableGlobalAgentsSkills`.
- Kiro's default agent loads its native skills directories; custom agents require explicit `skill://` resources.
- TRAE's international IDE page did not expose readable discovery documentation during this audit. The China-edition Work paths above must not be generalized to that client.
- Augment's [IDE](https://docs.augmentcode.com/using-augment/skills) and [JetBrains](https://docs.augmentcode.com/jetbrains/using-augment/skills) pages explicitly document shared project/user skills; Auggie CLI's page documents the same shared directories and a repository-bounded ancestor search.
- OpenHands documents shared project/user skills across its surfaces; SDK loader configuration and precedence are separate. OpenHands-specific `triggers` and `paths` fields need not work in other clients.
- OpenClaw excludes home-scoped shared skills when `OPENCLAW_STATE_DIR` points away from its default `~/.openclaw`; its selected workspace and execution environment determine project discovery.
- Discovery does not imply support for another client's extra frontmatter fields. For other surfaces, see [agents](./agents.md), [rules](./rules.md), [commands](./commands.md), [MCP](./mcp.md), and [plugins](./plugins.md).

## Qoder shared skill observations

Reported by the repository user in this conversation on 2026-10-30:

> 我测试了qodercli, qoder ide会读取 .agents/skills, 其它的我没有测试

| Record | Client | Observed behavior | Missing reproduction details |
| --- | --- | --- | --- |
| E1 | Qoder CLI | User reports successful loading from `.agents/skills` | Version, project/user scope, absolute path, OS, restart/reload, custom configuration, symlinks, native duplicates, and invocation evidence not recorded |
| E2 | Qoder IDE | User reports successful loading from `.agents/skills` | Version, project/user scope, absolute path, OS, restart/reload, custom configuration, symlinks, native duplicates, and invocation evidence not recorded |

E1/E2 are positive user reports, not assistant-run tests, and their missing details remain unknown. They did not cover agents, rules, commands, MCP, hooks, plugins, settings, or memory.

| Record / provenance | Client, date and scope | Observed behavior | Conditions and remaining limits |
| --- | --- | --- | --- |
| E3 — agent-reproduced | Qoder CLI 1.1.81, macOS, 2026-11-06; user and project | `.qoder/skills` and `.agents/skills` were discovered independently in both scopes. Project skills from both roots were invoked and their unique body markers appeared in same-session supplementary user input linked to a successful Skill call. AP native and shared project output reproduced the same result | Distinct names, coexisting native/shared fixtures, no root symlink introduced; fresh isolated project sessions. The user-scope body test was blocked by existing hooks/plugins. Exact fixture provenance, cleanup and evidence stages: [validation](./validation.md#skills). IDE and same-name precedence were not reproduced |

E3 supplements E1; it does not fill E2's IDE gaps. Official pages still describe native `.qoder/skills` locations. The current location-policy code has not incorporated E3, so its native default and `--shared` rejection remain unchanged. See [follow-up R1/R2](./research.md#pending-research) for the remaining IDE, user-body and precedence checks.

## Other agent-reproduced skill observations

These 2026-11-06 macOS tests distinguish discovery from body input and use distinct owned fixtures with native positive controls. They do not change the official path contracts or establish every same-name precedence rule. See [validation](./validation.md#skills) for methods and scope boundaries.

| Client | Scope and paths | Evidence and limits |
| --- | --- | --- |
| Codex CLI 0.167.0 | Project/user `.codex/skills` and `.agents/skills` | Both roots were discovered and supplied body markers to actual client requests. AP shared output also succeeded. The repo still treats `.codex/skills` as a legacy import source and writes the documented shared roots |
| Claude Code 2.1.318 | Project/user `.claude/skills` and `.agents/skills` | Native catalog and body controls succeeded; shared catalog entries were absent. AP project shared output also was not discovered/expanded. This is a bounded negative observation under coexistence, not a universal unsupported classification |
| agy 1.5.1 | User `~/.gemini/config/skills`, `~/.gemini/antigravity-cli/skills`, `~/.gemini/skills`, `~/.agents/skills`; project `.agents/skills`, `.agent/skills` | All three native user candidates and both project candidates supplied body input; user shared skills were not observed. Real-provider sessions used the child-process system proxy and audited existing observational hooks |
| agy 1.5.2 | AP project native and shared output | Both were discovered and supplied body input. This focused reproduction does not relabel the complete 1.5.1 user audit as 1.5.2; App/IDE were not run |

<a id="default-destination-recommendation"></a>
## Default destination policy

One [location policy](../../src/util/skill-location-policy.ts) selects the skills root for sync, collect, show, rm, organize, and migrate. It defaults to shared for the client/scope/product tuples currently marked supported in code, otherwise current native. This allowlist has not yet incorporated the Qoder CLI observations above. Central `$APG_HOME` storage and general scope defaults are unchanged.

- Codex, OpenCode, and local Cursor default to shared in both scopes; Antigravity projects also default to shared. Claude and Qoder IDE/CLI in both scopes, plus Antigravity user scopes, still default to native. Qoder CLI has new scoped shared evidence, but its policy entry still says `unknown`; this documentation update does not change that behavior. Qwen Code and Pi have documented shared support but no dedicated adapters.
- `--native` selects the current official root. `--shared` (alias `--share`) requires confirmed support and fails for unknown or unsupported scopes. All selected targets are validated before scanning or writing. Cursor Cloud personal upload needs `--native`; shared user files stay local.
- Native means the current supported root: for Codex and Antigravity projects, native is already `.agents/skills`. `--native` does not reactivate retired directories.
- Existing files are not moved or deleted when a binding changes. Use `ap skills collect -t codex --scope local --legacy` (or global), then sync to the current root. OpenCode user and Antigravity legacy roots also support explicit `collect --legacy`; it never scans unrelated native directories automatically.
- Sync and collect deduplicate physical paths, including directory symlinks. A shared package is written once even when several selected targets point to it. Both directions bind history to each package's physical destination and binding version, rather than just its skills root; redirecting a package symlink does not reuse the old destination's baseline.
- Different logical skill names or source packages cannot share one physical sync destination, even when their current payloads match. This collision fails before any skill is written and cannot be overridden with `--force`; only aliases of the same named central package are merged.
- Check native/shared same-name precedence before migration. A stale native copy can hide a shared update. Do not remove native copies or enlarge organize membership solely because shared discovery is available.
- Use the existing `agents` writer with explicit scope for clients without adapters, after checking their discovery support. It is a writer, not evidence for any vendor reader. There is no `qwen` or `pi` target. Other resource families retain their own path/schema contracts.

## Collection and path migration

`sync` writes central packages to the selected location; `collect` reads that location into the central store. Selecting a client does not scan every directory that its loader might discover.

| Selection | Sync destination / collect source |
| --- | --- |
| Default `-t codex` / `-t opencode` / local `-t cursor` | Project `.agents/skills` or user `~/.agents/skills` |
| Default `-t antigravity` | Project `.agents/skills`; user surface-specific native root |
| Default `-t claude-code` / `-t qoder` / `-t qodercli` | Current native root; the policy still marks shared discovery unknown, including Qoder CLI despite its newer scoped observations |
| `-t <client> --shared` / `--share` | Shared root in both directions, after client/scope support validation |
| `-t <client> --native` | Current official native root in both directions; for Codex this is already shared |
| `collect -t codex --legacy` | Project `.codex/skills` or user `$CODEX_HOME/skills` |
| Other `collect --legacy` targets | Only their explicitly configured legacy roots; current roots are not appended |

The same default and `--shared` / `--native` selections apply to skills show, rm, and organize. Show/rm require `--target` with an explicit location selection. `--shared`, `--native`, and `--legacy` are mutually exclusive; `--legacy` is collect-only and reads only declared old roots. Shared discovery does not expand organize's deletion compatibility.

Collection preflights all selected sources: identical same-named packages are collected once, while different versions or case-colliding names fail before any central package is written, including with `--force`. Select one source explicitly to resolve a source-version conflict.

Use `ap skills migrate` to relocate existing native or legacy packages directly into the destination selected by the same policy:

```bash
# Preview all source packages; scope is required
ap skills migrate --from codex,cursor,opencode --scope local --dry-run

# Apply the previewed source selection; --all is required for unnamed batches
ap skills migrate --from codex,cursor,opencode --scope local --all

# Future skills use the same default shared location in both directions
ap skills sync deploy -t opencode --scope local
ap skills collect deploy -t opencode --scope local

# Legacy user Antigravity packages migrate to the selected current native surface
ap skills migrate --from antigravity --scope global --surface cli --dry-run
```

Migration derives its sources from the selected targets' current native and configured legacy roots, excluding each destination and its physical aliases. It uses the same default and `--shared` / `--native` switches as sync/collect, and supports Antigravity user `--surface`. There is no separate client whitelist: targets without distinct source roots safely produce no work. Shared roots are not automatically selected as sources. `--from all` uses installed targets by default; add `--all-targets` to include registered targets, or name a target explicitly to inspect its leftover files. Every selected destination is validated before scanning or mutation.

- Default `--mode link` copies and verifies the complete package, retains the original under the source root's hidden `.ap-migrate-backups`, and replaces the source entry with a relative directory symlink to the destination. Future default sync/collect and migration select the same location.
- `--mode copy` retains the original entry and adds the destination package. Use this when a workflow such as Cursor Cloud personal-skill upload needs a physical native copy; native/shared precedence still applies to subsequent edits.
- `--mode move` retains the original in the hidden backup and removes its active source entry. It does not change the location policy; use matching overrides afterward if migration used an explicit override.

The complete package comparison includes resources, `.git` contents, empty directories, permissions, and internal symlinks. Differing source copies or an existing differing destination package fail without choosing a winner; `--force` does not bypass migration conflicts. Relative resource links leaving the package are rejected because relocation would change their target. Root package symlinks retain their external payload; only the selected source entry is replaced. AP migration locks serialize AP migrations, while unrelated clients do not participate in those locks.

Migration does not import or replace central skill contents or source registry entries. Bindings are derived from actual package locations and consuming target policies; stale history is cleared and a new baseline is established only when the central and destination packages already match. Packages already pointing to the destination are retained. `organize` remains a separate duplicate report with its existing compatibility membership.

## Cursor

- Shared .agents support: `partial` across local/Cloud products; project and local user discovery are supported compatibility paths.
- Format: package
- Reliability: High
- Evidence status: `official+implementation`
- Sources: [Cursor skills](https://cursor.com/docs/skills); current adapter: `src/targets/adapters/cursor.ts`.

<a id="cursor-skills-local"></a>
### Local path

- Native path: `<project>/.cursor/skills`; select with `--native`.
- Default repo path: `<project>/.agents/skills`.
- Also discovered: `<project>/.agents/skills`. Nested project skill directories are supported.

<a id="cursor-skills-global"></a>
### Global path

- Native path: `~/.cursor/skills`; select with `--native`.
- Default local repo path: `~/.agents/skills`.
- Also discovered locally: `~/.agents/skills`; see the cloud limitation above.

### Alternatives and limits

- Supported locally: `.agents/skills` and `~/.agents/skills`.
- Partial across products: the shared user root is not uploaded to Cloud Agents. Run `ap s sy -t cursor --scope global --native` to write `~/.cursor/skills`, then use Cursor's documented personal skill sync for Cloud sessions.

## Gemini CLI

- Shared .agents support: `supported` (compatibility) in both scopes.
- Format: package
- Reliability: High
- Evidence status: `official`
- Sources: [Gemini CLI skills](https://geminicli.com/docs/cli/skills/).

<a id="gemini-skills-local"></a>
### Local path

- `<project>/.gemini/skills` or `<project>/.agents/skills`.

<a id="gemini-skills-global"></a>
### Global path

- `~/.gemini/skills` or `~/.agents/skills`.
- The `.agents/skills` alias wins over `.gemini/skills` at the same discovery tier.
- Gemini CLI is documented here but is not registered as an `ap --target` in the current adapter registry. The repo's shared-organize map no longer contains Gemini.

### Alternatives and limits

- Shared and native skill roots are supported. `ap` cannot target Gemini directly because no adapter is registered.
- Create `<name>/SKILL.md` in `.gemini/skills` / `~/.gemini/skills`, or use `ap s sy -t agents --scope local` / `--scope global` for the documented shared roots.

## Codex

- Shared .agents support: `supported` (native) in both scopes.
- Format: package
- Reliability: High for official discovery paths.
- Evidence status: `official+implementation+agent-reproduced`; 0.167.0 discovery and body input succeeded in both native/shared roots and both scopes. AP shared output also succeeded; see [validation](./validation.md#skills).
- Sources: [OpenAI local skill discovery](https://learn.chatgpt.com/docs/build-skills); current adapter: `src/targets/adapters/codex.ts`.

<a id="codex-skills-local"></a>
### Local path

- Official discovery: `.agents/skills` in each directory from CWD to the repository root.
- Current repo write path: `<project>/.agents/skills`, using the nearest Git root.
- Explicit legacy import root: `<project>/.codex/skills`; use `ap skills collect -t codex --scope local --legacy`.

<a id="codex-skills-global"></a>
### Global path

- Official user discovery: `$HOME/.agents/skills`.
- Current repo write path: `$HOME/.agents/skills`.
- Explicit legacy import root: `$CODEX_HOME/skills`, default `~/.codex/skills`. `CODEX_HOME` does not relocate the current user shared skills root.
- Official admin skills live at `/etc/codex/skills`; system skills are bundled. They are not all stored under `.agents`.
- Both the Codex adapter and the synthetic `agents` writer use the documented shared skills roots. The old Codex locations are retained only as explicit import sources.
- A skill's `agents/openai.yaml` is optional skill metadata; it is not a custom subagent definition in `~/.agents/agents`.

### Alternatives and limits

- Vendor shared discovery and the current repo mapping are supported. Use `ap s sy -t codex --scope local` / `--scope global`; selecting `agents` writes the same physical roots.
- Legacy import uses ordinary conflict handling and preserves the source. Collect a package first, then sync it to the current root; a same-named central package with different content requires review.

## Claude Code

- Shared .agents support: `unverified`; not observed in the 2.1.318 project/user coexistence tests.
- Format: package
- Reliability: High for native paths.
- Evidence status: `official+implementation+agent-reproduced`; native discovery/body succeeded in both scopes, shared discovery was absent, and AP shared project output was not expanded. See [validation](./validation.md#skills).
- Sources: [Claude Code skills](https://code.claude.com/docs/en/skills); current adapter: `src/targets/adapters/claude-code.ts`.

<a id="claude-code-skills-local"></a>
### Local path

- `<project>/.claude/skills`.

<a id="claude-code-skills-global"></a>
### Global path

- `~/.claude/skills`.
- Official skills documentation lists Claude-specific directories, additional project directories, and plugins. It does not establish automatic discovery from `~/.agents/skills`.
- Supporting the Agent Skills format does not establish a shared home-directory loader.

### Alternatives and limits

- Shared automatic discovery remains unverified after the bounded negative observation; native discovery and repo sync are supported. The absence result does not cover every configuration or fallback mode.
- Use `ap s sy -t claude-code --scope local` or `--scope global`. Packages must contain `<name>/SKILL.md` in the resulting native skills root.

## Google Antigravity

- Shared .agents support: `partial`; project `.agents/skills` is supported, user `~/.agents/skills` is unverified and was not observed by agy 1.5.1.
- Format: package
- Reliability: High for documented paths; bounded local evidence for CLI aliases and shared-user absence.
- Evidence status: `official+implementation+agent-reproduced`; agy 1.5.1 project/user and 1.5.2 AP project results are recorded separately in [validation](./validation.md#skills). App/IDE loading was not tested.
- Sources: [Antigravity skills by surface](https://antigravity.google/docs/skills); current adapter: `src/targets/adapters/antigravity.ts`.

<a id="antigravity-skills-local"></a>
### Local path

- Current official path: `<project>/.agents/skills`.
- Current repo write path: `<project>/.agents/skills`.
- Backward-compatible legacy import root: `<project>/.agent/skills`, selected only with `collect --legacy`.

<a id="antigravity-skills-global"></a>
### Global path

- App / IDE: `~/.gemini/config/skills`.
- CLI: `~/.gemini/antigravity-cli/skills`.
- agy 1.5.1 also discovered and expanded user skills at `~/.gemini/config/skills` and `~/.gemini/skills`; these observations do not change the adapter's surface-specific writer.
- Repo user writes default to the App/IDE root; `--surface app` / `--surface ide` make that choice explicit, and `--surface cli` selects the CLI root. The flag applies to skills sync, collect, show, rm, organize, and migrate.
- The IDE also documents legacy `~/.gemini/antigravity/skills`; `collect --legacy` reads that old root without moving its files.
- `~/.gemini/antigravity/global_skills` was an incorrect README path.

### Alternatives and limits

- Project shared discovery is supported; user shared discovery remains unverified. Current repo sync supports the native App/IDE and CLI user roots independently.
- Use `ap s sy -t antigravity --scope local` (or `-t agents`) for projects. For user skills use `ap s sy -t antigravity --scope global --surface app` or `--surface cli`; a user shared package can instead be copied to the selected native root.

## Agentskills (`agents` target)

- Shared .agents support: `not applicable` to vendor discovery; this synthetic target is a supported shared-skills writer.
- Format: package
- Reliability: Low for the repo convention; vendor reader evidence is in the audit table.
- Evidence status: `implementation-only`
- Sources: `src/targets/adapters/agents.ts`; `src/util/organize-compat.ts`; `src/commands/skills/organize.ts`.

<a id="agents-skills-local"></a>
### Local path

- Repo write path: `<project>/.agents/skills`.

<a id="agents-skills-global"></a>
### Global path

- Repo write path: `~/.agents/skills`.
- `agents` is a skills-only destination, not an independent agent application or proof that every vendor reads it.
- The current shared-organize map has `ownerTarget: 'agents'` and `memberTargets: ['agents']`. Other targets are report-only; it does not currently promote Gemini or OpenCode copies.
- Physical aliases are collapsed before planning, and removal checks the real destination again. Selecting Codex and `agents` does not create a removable duplicate of the same shared package. This protection does not expand the compatibility map.
- The target does not provide agents, commands, rules, MCP, settings, or hooks directories.

### Alternatives and limits

- Both skill write scopes are supported: `ap s sy -t agents --scope local` / `--scope global`.
- Other resources are unsupported by this target. Use their consuming client's native configuration or supported `ap` target; this destination alone does not establish reader support.

## OpenCode

- Shared .agents support: `supported` (compatibility) in both scopes.
- Format: package
- Reliability: High
- Evidence status: `official+implementation`; regression fixtures check repo behavior, not client loading.
- Sources: [OpenCode skills](https://opencode.ai/docs/skills/); current adapter: `src/targets/adapters/opencode.ts`.

<a id="opencode-skills-local"></a>
### Local path

- Native path: `<project>/.opencode/skills`; select with `--native`.
- Default repo path: `<project>/.agents/skills`.
- Also discovered: `.agents/skills` and `.claude/skills` along the project search path.

<a id="opencode-skills-global"></a>
### Global path

- Official native path: `~/.config/opencode/skills`.
- Official aliases: `~/.agents/skills` and `~/.claude/skills`.
- Default repo path: `~/.agents/skills`; `--native` selects `~/.config/opencode/skills`.
- Explicit legacy import root: `~/.opencode/skills`, selected with `ap skills collect -t opencode --scope global --legacy`.

### Alternatives and limits

- Vendor shared skills and native repo sync are supported in both scopes. Existing native copies can use `collect --native`; legacy user packages use `collect --legacy`.
- Use `ap s sy -t opencode --scope local` / `--scope global` for default shared roots, or add `--native`. Packages must retain their `SKILL.md` and resource-relative references.

## Qoder IDE

- Shared .agents support: `supported (user-reported; scope pending)`; official shared-path discovery remains undocumented in the checked source.
- Format: package
- Reliability: High for native paths; shared loading has an incomplete, unreplicated user report.
- Evidence status: `official+implementation+user-reported` ([E2](#qoder-shared-skill-observations)).
- Sources: [Qoder IDE skills](https://docs.qoder.com/extensions/skills); [Qoder CLI skills](https://docs.qoder.com/cli/Skills); current adapter: `src/targets/adapters/qoder.ts`.

<a id="qoder-skills-local"></a>
### Local path

- Official and repo write path: `<project>/.qoder/skills`.
- Shared loading was reported, but the report does not isolate this project scope from the user scope.

<a id="qoder-skills-global"></a>
### Global path

- Official and repo write path: `~/.qoder/skills`.
- The IDE skills page explicitly documents both directories and says skills work identically in the IDE and CLI. It does not list `.agents/skills` aliases.
- The IDE page says project skills win on same-name conflicts, while the CLI page says user skills win. Do not assume identical precedence; see [R2](./research.md#pending-research).

### Alternatives and limits

- Shared loading is user-observed; each scope and native/shared precedence still need isolation. The common policy defaults to native and rejects explicit `--shared` until scope coverage is recorded.
- Use `ap s sy -t qoder --scope local` / `--scope global`, or create skill packages directly in `.qoder/skills` / `~/.qoder/skills`.

## Qoder CLI

- Shared .agents support: `supported` for 1.1.81 discovery in both scopes and project invocation/body; user body remains blocked in this environment. Official shared-path discovery remains undocumented in the checked source.
- Format: package
- Reliability: High for native paths; Low for the undocumented shared contract, with bounded agent reproduction.
- Evidence status: `official+implementation+user-reported+agent-reproduced` ([E1/E3](#qoder-shared-skill-observations)).
- Sources: [Qoder CLI skills](https://docs.qoder.com/cli/Skills); current adapter: `src/targets/adapters/qodercli.ts`.

<a id="qodercli-skills-local"></a>
### Local path

- Official and current repo default: `<project>/.qoder/skills`.
- In 1.1.81, both that native root and `<project>/.agents/skills` were discovered, invoked and supplied skill body input. The same body observer succeeded for unchanged AP native and shared output. This used distinct names; native/shared same-name precedence remains unverified.

<a id="qodercli-skills-global"></a>
### Global path

- `~/.qoder/skills`.
- 1.1.81 catalog discovery succeeded for both `~/.qoder/skills` and `~/.agents/skills`. Existing user hooks/plugins blocked the execution sessions, so user body expansion was not established.
- The current CLI docs say user skills win over same-named project skills.

### Alternatives and limits

- The current common policy still defaults to native and rejects `ap skills sync -t qodercli --shared`: its `unknown` entry predates E3 and has not been changed by this documentation update.
- To write the tested shared project location, use `ap s sy -t agents --scope local`; `--scope global` writes the user shared location whose catalog discovery was observed. These are explicit uses of the existing shared writer, not a change to Qoder defaults or proof of user body execution.
- Use `ap s sy -t qodercli --scope local` / `--scope global`. User skills override same-named project skills, so update the intended scope.

## Qwen Code

- Shared .agents support: `supported` for project and user skills by official documentation; not locally tested here.
- Format: package; no dedicated repo adapter.
- Source: [Qwen Code skills](https://qwenlm.github.io/qwen-code-docs/en/users/features/skills/).
- Both `.agents/skills/<name>/SKILL.md` and `~/.agents/skills/<name>/SKILL.md` are discovered automatically. Native alternatives are `.qwen/skills` and `~/.qwen/skills`.
- At each tier, native Qwen skills win over shared skills; project skills precede personal skills. Native `allowedTools` and portable `allowed-tools` are not interchangeable.
- Sync shared packages with `ap skills sync -t agents --scope local` / `--scope global`; do not use an unregistered `--target qwen`.
- Additional directories can be configured with [`skills.directories`](https://qwenlm.github.io/qwen-code-docs/en/users/configuration/settings/); they load at the personal tier. Shared skill discovery does not establish shared agents/rules/MCP loading.

## Pi coding agent

- Shared .agents support: `supported` for project and user skills by the project's official documentation; not locally tested here.
- Format: skill directory containing `SKILL.md`; no dedicated repo adapter.
- Sources: [skills](https://github.com/earendil-works/pi/blob/0441483926f283e42ca44eb7b4a46552e9469d6f/packages/coding-agent/docs/skills.md), [configuration](https://github.com/earendil-works/pi/blob/0441483926f283e42ca44eb7b4a46552e9469d6f/packages/coding-agent/docs/configuration.md), and [settings](https://github.com/earendil-works/pi/blob/0441483926f283e42ca44eb7b4a46552e9469d6f/packages/coding-agent/docs/settings.md), pinned at revision `0441483926f283e42ca44eb7b4a46552e9469d6f`.
- Shared roots: `.agents/skills` and `~/.agents/skills`; project search follows ancestors up to the repository root. Native roots are `.pi/skills` and `<agent-dir>/skills`, defaulting to `~/.pi/agent/skills`; project resources require trust.
- The agent directory can be changed through `PI_CODING_AGENT_DIR`. That does not establish a generic shared configuration root.
- Use `ap skills sync -t agents --scope local` / `--scope global`; no `--target pi` is registered. Run Pi's `/reload` after changes and inspect `/skill:<name>` with a distinctive test skill. These are verification instructions, not a completed runtime test.
- Shared/native collision order, symlink handling, and relocated-agent-directory behavior remain runtime follow-ups in [R2/R3](./research.md#pending-research).
