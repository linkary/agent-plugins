# agent-plugins (ap)

A CLI tool for centralized management and cross-tool synchronization of **LLM Agent Skills**, **Subagents**, **Commands**, **Rules**, and **MCP server configs**.

<div align="center">
  <a href="assets/intro.mp4">
    <img src="assets/intro.gif" alt="agent-plugins demo" width="800" />
  </a>
  <br />
  <sub>Click to watch in full quality</sub>
</div>

Video source and regeneration: [Remotion scaffold](./video/README.md) · [project skill](./.agents/skills/agent-plugins-video/SKILL.md). Run `bun run video:build` to refresh the MP4 and GIF from verified CLI demonstrations.

## Core Conventions

- Central skills directory (default): `$HOME/.agent-plugins/skills/<skill-name>/`
- Central agents directory (default): `$HOME/.agent-plugins/agents/<agent-name>/`
- Central commands directory (default): `$HOME/.agent-plugins/commands/<command-name>/`
- `add/rm/update` commands operate on central items by default.
- `sync`: Central -> Target tool (one-way copy, supports conflict resolution).
- `collect`: Target tool -> Central (collects items scattered across different tools, supports conflict resolution).
- `skills migrate`: Native/legacy packages -> the same policy-selected destination as sync/collect, with a preview and recoverable originals.
- Commands support two forms: **file-form** (single `.md` file) and **directory-form** (a directory containing multiple files).
- Rules sync/collect manages additive global text items and native modular rule files with scope isolation. See [Rules Compatibility](#rules-compatibility) for activation and format limits.
- MCP sync/collect now uses target-aware conversion. Unsupported transport/fields are marked as `incompatible`/`lossy` before write.

You can override the default directories using environment variables:

- `APG_HOME` or `AGENT_PLUGINS_HOME`: Overrides `~/.agent-plugins`.
- `CODEX_HOME`: Overrides Codex's native configuration/agent roots and legacy skill import root. Current user skills remain in `~/.agents/skills`.

## Installation and Build

This project is developed/built using Bun, but the artifacts can run under Node.js (>= 20):

```bash
bun run build
node dist/cli.mjs --help
```

After publishing to npm, two command entry points will be provided:

- `ap` (short alias)
- `agent-plugins` (full name)

## Interactive Experience

Interactive features (selection, conflict resolution, browsing) use an ink-based TUI:

- **SkillBrowser / CommandBrowser**: Two-panel view with a navigable list on the left and metadata on the right. Supports search (`/`), vim-style navigation (`j/k/f/b/d/u/g/G`), and Enter to open.
- **FileBrowser**: Directory-based navigation for directory-form items.
- **FileViewer**: Syntax-highlighted file viewer with scrolling support.

## Command Overview

`skills`, `agents`, `commands`, `rules`, and `mcp` share lifecycle-style subcommands. `organize` is compatibility-aware: it scans target tools, previews exact duplicates, and only proposes safe mutations.

### Skills

```bash
# List central skills
ap skills list

# Find skills (local + remote)
ap skills find [query]
ap skills find react --limit 10
ap skills find react --offline

# Browse and inspect skills (interactive TUI)
ap skills show

# Add a skill (git URL or local path)
ap skills add <git-url|local-path> [--name <skill>] [--ref <ref>] [--force]

# Update skills (based on the source recorded during 'add')
ap skills update [<skill>...] [--all] [--dry-run] [--force]

# Sync: Central -> Target Tool
ap skills sync [<skill>...] --target <target> [--scope local|global] [--shared|--native] [--dry-run] [--force]

# Collect: Target Tool -> Central
ap skills collect [<skill>...] --target <target> [--scope local|global] [--shared|--native|--legacy] [--all] [--dry-run] [--force]

# Relocate existing packages using the same destination policy; default keeps source symlinks
ap skills migrate --from codex,cursor,opencode --scope local --dry-run
ap skills migrate [<skill>...] --from <targets> --scope local|global [--shared|--native] [--surface app|ide|cli] [--all] [--mode link|copy|move]

# Remove skills (interactive mode when no args given)
ap skills rm [<skill>...] [--target <...>] [--scope local|global] [--shared|--native] [--dry-run]

# Organize exact duplicate skills across selected target tools
ap skills organize [<skill>...] --target <target> [--scope local|global] [--shared|--native] [--dry-run] [--force]
```

### Commands

```bash
# List central commands
ap commands list

# Find commands (local + remote)
ap commands find [query]

# Browse and inspect commands (interactive TUI)
ap commands show

# Add a command (git URL or local path)
ap commands add <git-url|local-path> [--name <cmd>] [--ref <ref>] [--force]

# Update commands
ap commands update [<command>...] [--all] [--dry-run] [--force]

# Sync: Central -> Target Tool
ap commands sync [<command>...] --target <target> [--scope local|global] [--dry-run] [--force]

# Collect: Target Tool -> Central
ap commands collect [<command>...] --target <target> [--scope local|global] [--all] [--dry-run] [--force]

# Convert central commands into central skills; target selects invocation metadata
ap commands migrate [<command>...] --target antigravity|cursor|codex|claude-code [--all] [--dry-run] [--force]

# Remove commands
ap commands rm [<command>...] [--target <...>] [--scope local|global] [--dry-run]

# Organize exact duplicate commands across selected target tools
ap commands organize [<command>...] --target <target> [--scope local|global] [--dry-run] [--force]
```

### Agents

```bash
# List central agents
ap agents list

# Find agents (local + remote)
ap agents find [query]

# Add an agent (git URL or local path)
ap agents add <git-url|local-path> [--name <agent>] [--ref <ref>] [--force]

# Update agents
ap agents update [<agent>...] [--all] [--dry-run] [--force]

# Sync: Central -> Target Tool
ap agents sync [<agent>...] --target <target> [--scope local|global] [--dry-run] [--force]

# Collect: Target Tool -> Central
ap agents collect [<agent>...] --target <target> [--scope local|global] [--all] [--dry-run] [--force]

# Remove agents
ap agents rm [<agent>...] [--target <...>] [--scope local|global] [--dry-run]

# Organize exact duplicate agents across selected target tools
ap agents organize [<agent>...] --target <target> [--scope local|global] [--dry-run] [--force]
```

### Rules

```bash
# List central rules
ap rules list

# Find rules (local + remote)
ap rules find [query]

# Browse and inspect rules (interactive TUI)
ap rules show [rule]
ap rules show --target cursor --scope local

# Add rules from git URL, local path, or rule file
ap rules add <git-url|local-path|rule-file> [--name <rule>] [--ref <ref>] [--force]

# Sync: Central -> Target Tool
ap rules sync [<rule>...] --target <target> [--scope local|global] [--dry-run] [--force]

# Collect: Target Tool -> Central
ap rules collect [<rule>...] --target <target> [--scope local|global] [--dry-run] [--force]

# Remove rules
ap rules rm [<rule>...] [--target <...>] [--scope local|global] [--dry-run]

# Validate rules (empty files / basename conflicts)
ap rules validate

# Organize exact duplicate prompt-rules across selected target tools
ap rules organize [<rule>...] --target <target> [--scope local|global] [--dry-run] [--force]
```

### MCP

```bash
# List central MCP servers
ap mcp list

# Find MCP servers (local + remote)
ap mcp find [query]

# Browse and inspect MCP server definitions
ap mcp show [server]

# Sync portable definitions to native configuration, or explicitly import legacy files
ap mcp sync [<server>...] --target <target> [--scope local|global] [--dry-run] [--force]
ap mcp collect [<server>...] --target <target> [--scope local|global] [--legacy] [--dry-run] [--force]

# Organize exact duplicate MCP servers across selected target tools
ap mcp organize [<server>...] --target <target> [--scope local|global] [--dry-run] [--force]
```

Note: Cursor global rules operations use **User Rules (Settings text)**. Sync/collect merges content items additively; removal is a separate operation.
Storage uses `AP_CURSOR_USER_RULES_FILE` when set, otherwise the Knowledge Base API when available, with a legacy SQLite fallback at `~/Library/Application Support/Cursor/User/globalStorage/state.vscdb` (`ItemTable[aicontext.personalContext]`).

### Aliases

Root groups support abbreviations:

| Full       | Aliases               |
| ---------- | --------------------- |
| `skills`   | `skill`, `sk`, `s`    |
| `agents`   | `ag`                  |
| `commands` | `command`, `cmd`, `c` |
| `rules`    | `rule`, `rl`, `r`     |

Subcommands also support abbreviations (parsed by position):

```bash
ap s ls           # skills list
ap s a /path      # skills add
ap s o            # skills organize
ap c ls           # commands list
ap c show         # commands show
```

### Compatibility-Aware Organize

- `organize` compares exact canonical content only. Same name is not enough.
- Skills have a shared destination at `.agents/skills`. Physical aliases are deduplicated and the retained destination cannot be removed through another target. The organize map still owns only `agents`; other native copies are report-only.
- Commands, agents, rules, and MCP mostly remain preview/report-only in cross-tool cases because their official storage models are still tool-specific.
- `organize` does not rewrite `config.json`; later `sync` can recreate removed copies if your include lists still target them.

### Targets

`--target` supports `all`, comma-separated values (e.g., `--target cursor,codex`), or repeated flags (e.g., `--target cursor --target codex`).

Supported targets: `cursor`, `codex`, `claude-code`, `antigravity`, `agents`, `opencode`, `qoder`, `qodercli`.

## Sync Targets and Default Paths (macOS)

General scope resolution is `--scope` > the target's configured `defaultScope` > `global`. With `--scope local`, `<project>` is the nearest Git root, or the starting directory when no Git root exists. Qoder/QoderCLI rules operations consistently default to local and reject unsupported global operations. Invalid scopes fail before configuration access. See the [rules operation matrix](./docs/reference/rules.md#current-repo-operation-coverage).

`ap s sy -t agents` synchronizes skills to `~/.agents/skills` when no local default is configured. Use explicit scope to select the destination:

```bash
ap s sy -t agents --scope global  # ~/.agents/skills
ap s sy -t agents --scope local   # <project>/.agents/skills
```

The `agents` target is a synthetic **skills-only destination**. It does not synchronize agents, commands, rules, MCP servers, hooks, settings, or plugins.

Many clients discover shared skills, but `~/.agents` is not a universal configuration root. Shared agent definitions, instruction files, and plugin catalogs exist in some clients, with different schemas and paths. Project `.agents` support does not imply user `~/.agents` support.

Qwen Code and Pi officially document shared skills in both scopes. On 2026-11-06, Qoder CLI `1.1.81` independently discovered native and shared skills in user and project scopes; project body expansion was verified, while user body tests were blocked by existing extensions. Qoder IDE retains its earlier user-reported evidence. See the [observation records](./docs/reference/skills.md#qoder-shared-skill-observations) and [four-client local validation](./docs/reference/validation.md).

The [skills destination policy](./docs/reference/skills.md#default-destination-recommendation) is shared-first for confirmed client/scope support: Codex, OpenCode, and local Cursor in both scopes, plus Antigravity projects. Claude and Qoder in both scopes, plus Antigravity user skills, still default to their current native roots. Qoder CLI's current policy has not yet incorporated the new scoped evidence and still rejects `--target qodercli --shared`; the existing `agents` writer can produce the tested shared layout with explicit scope. Qoder IDE remains unverified by the agent; Claude and agy user shared candidates were not observed in the tested versions. `--native` selects the current native root; `--shared` (alias `--share`) selects the shared root only after capability validation. Sync, collect, show, rm, organize, and migrate reuse this policy. `$APG_HOME` and general scope defaults are unchanged; Qwen/Pi use the existing `agents` writer.

Existing files are preserved when defaults change. Use `collect --native` to read current native copies and `collect --legacy` for explicitly declared old roots; legacy selection is collect-only. For Codex, the current native root is already `.agents/skills`, and `.codex/skills` remains a legacy import source. Antigravity user `--surface app` / `--surface ide` selects `~/.gemini/config/skills`; `--surface cli` selects `~/.gemini/antigravity-cli/skills`. The flag also applies to migrate. Cursor Cloud personal skill upload needs `ap s sy -t cursor --scope global --native` to populate `~/.cursor/skills`. Remaining client experiments are in the [research backlog](./docs/reference/research.md).

Preview relocation with `ap skills migrate --from codex,cursor,opencode --scope local --dry-run`, then apply selected names or `--all`. Sources are the selected clients' native and legacy roots, excluding the destination and its physical aliases. Default link mode keeps recoverable originals and source-entry symlinks; copy/move modes are explicit. Migration uses the same default and override flags as sync/collect and does not import central contents. Invalid location selections and differing same-named source versions fail before writing. Shared discovery does not expand organize's deletion compatibility. See the [migration recipe and limits](./docs/reference/skills.md#collection-and-path-migration).

### Support Status and Alternatives

Reference tables distinguish **supported**, **partial**, **unverified**, and **unsupported**. Partial entries state the covered behavior and its limits; partial, unverified, and unsupported entries include an actionable alternative. `native` / `compatibility` describe loading mechanisms. Repo Support describes `ap` operations separately; see the [support definitions](./docs/reference/index.md#support-labels).

| Shared user resource | Support / limit | Alternative |
| --- | --- | --- |
| `skills` | Broadly supported; Cursor user shared skills are local-only, and OpenClaw requires its default state directory | Use the documented native skills root; Cursor Cloud personal skills use `~/.cursor/skills` |
| `agents` | Supported by goose/Kimi; other audited readers use native layouts or remain unverified | Use native agent definitions; Junie uses `~/.agents/*.md`, Codex uses `~/.codex/agents/*.toml` |
| `AGENTS.md` | Supported by Kimi/Cline; Codex/Claude/agy user candidates were not observed in scoped tests, and Qoder user tests were blocked | Use the client's native instruction file or settings UI |
| `rules`, MCP, hooks, settings | No verified generic user shared loader | Use native configuration; Antigravity user rules/MCP/hooks use `~/.gemini/config`, while CLI preferences use `~/.gemini/antigravity-cli/settings.json` |
| `commands`, memory, workflows | No verified generic shared directory; Codex legacy custom prompts and Antigravity legacy workflows are retired, with client/version limits in the reference | Use native commands/instructions/memory, or migrate reusable workflows into skills |
| `plugins` | Partial: catalogs and installed plugin skills differ from package discovery | Install/enable through the client's plugin manager; configure standalone components in their native locations |


Current vendor discovery paths and this repo's actual write paths are documented separately in the canonical [reference index](./docs/reference/index.md) and its [skills audit](./docs/reference/skills.md#cross-tool-discovery-audit), [agents](./docs/reference/agents.md), [commands](./docs/reference/commands.md), [rules](./docs/reference/rules.md), and [MCP](./docs/reference/mcp.md) pages. In particular:

- Codex skill writes now match `.agents/skills` / `~/.agents/skills`. Project MCP uses trusted `.codex/config.toml`; user MCP respects `CODEX_HOME`.
- OpenCode skills default to shared roots; `--native` selects `.opencode/skills` / `~/.config/opencode/skills`. Agents and commands remain native. MCP uses `mcp` in `opencode.json[c]`, selecting existing JSONC before JSON.
- Antigravity uses current project/user skills, rules, and MCP roots. Legacy command writes are rejected after the workflow cutoff; use `ap commands migrate` and skills sync.
- Claude global text items use `~/.claude/CLAUDE.md`; Cursor uses User Rules storage. Claude and Antigravity modular rules are managed separately in their native rules directories.
- Qoder/QoderCLI rule sync writes the managed project file `.qoder/rules/agent-plugins-global.md`.

### Local Validation

The [2026-11-06 validation record](./docs/reference/validation.md) separates AP output, native-client configuration, and actual consumption of AP artifacts. All 284 product checks covering 47 operations and eight adapters resolved as expected; this does not mean every client loads every output. The four CLI project integrations resolve 39 of 42 requirements; agy glob context and Qoder rule context remain unresolved. Native tests also retain two Codex quoted-command policy failures. GUI/IDE behavior is not inferred from CLI results.

Use `bun run test:clients --plan --all --layer product,native,integration --scope user,project` for the read-only complete plan. Run instructions, evidence requirements, proxy selection, and cleanup recovery are in the [probe README](./scripts/client-probes/README.md). This documentation update does not change runtime defaults.

### Rules Compatibility

- Cursor, Claude Code, and Antigravity support native modular rule sync/collect in documented scopes. Local operations never access global stores; global text-item sync remains additive and deletion uses target `rm`.
- Qoder/QoderCLI local sync/collect includes recursive native rule files and the managed project file. Actual Markdown content is checked against the sidecar; removal invalidates both. Antigravity rules use native `trigger` metadata; incompatible activation semantics are rejected, including manual-to-automatic conversion.
- Codex uses execution-policy `.rules`, so prompt-rule conversion is unsupported. Use `AGENTS.md` for prompt guidance, or author valid `.codex/rules/*.rules` execution policies directly.
- `agents` is skills-only: select a supported native rules target instead. OpenCode's directory-based prompt-rule conversion is unsupported: use `AGENTS.md`, `~/.config/opencode/AGENTS.md`, or its configured `instructions` imports.

## Configuration and State Files

- Configuration: `$APG_HOME/config.json`
  - `defaultScope` (local/global) for each target.
  - `include` for each target (skills to sync; supports `["*"]` for all).
  - `includeCommands` for each target (commands to sync; supports `["*"]` for all).
  - `includeRules` for each target (rules to sync; supports `["*"]` for all).
- State: `$APG_HOME/sync-state.json`
  - Records hashes by target/scope/project and physical destination binding/version. Old v1 history remains readable; a new destination does not reuse the old destination's baseline.

MCP read, parse, and schema failures abort before writing. Native Codex, Antigravity, and OpenCode codecs support STDIO and Streamable HTTP while preserving existing unowned options. JSONC comments and unrelated TOML settings/comments are retained; unsupported inline TOML MCP layouts fail explicitly. `ap mcp collect --legacy` imports older adapter locations without writing them.

## Conflict Strategy

- Both `sync` and `collect` compare directory content hashes.
- In case of conflict:
  - Non-interactive environment: Requires `--force` (otherwise exits with error).
  - Interactive environment: Prompts to choose `overwrite / backup / skip / keep both ...`.
