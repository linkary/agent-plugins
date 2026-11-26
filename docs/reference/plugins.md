# Plugins Reference

Reviewed: 2026-11-06

A plugin package, its marketplace catalog, and an installed plugin directory are different resources. The Agent Plugins format does not require every client to scan `~/.agents/plugins`. Installed plugins may contribute skills or MCP servers without establishing standalone shared rules, agents, or MCP configuration paths.

`agent-plugins` currently manages skills, agents, commands, rules, and MCP entries individually. Plugin synchronization is unsupported by this repo, including the synthetic skills-only `agents` target. Use the [support definitions](./index.md#support-labels) and each row's native installation or component alternative.

| Client / primary source | Feature support / mechanism | Project .agents/plugins | ~/.agents/plugins | Repo Support | Format | Alternative / limits | Reliability |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [Cursor](https://cursor.com/docs/plugins) | supported (Agent/Cursor Plugins) | unverified | unverified | unsupported (no plugin sync) | package | Install/enable through Cursor Plugins; local development uses `~/.cursor/plugins/local/<name>` and the documented manifest | High |
| [Gemini CLI](https://geminicli.com/docs/extensions/) | supported (extensions) | unverified | unverified | unsupported (no plugin sync) | package | Install through Gemini CLI extension management; a skills alias does not install an extension | Medium for filesystem discovery |
| [Codex](https://developers.openai.com/plugins/build/plugins) | supported (installed packages) | partial (catalog discovery reproduced; activation observer missing) | partial (official catalog contract; user observer missing) | unsupported (no plugin sync) | package | Add the marketplace catalog, then install/enable entries in Codex; [test boundaries](#agent-reproduced-observations) | High for official catalog contract |
| [Claude Code](https://code.claude.com/docs/en/plugins) | supported; explicit local package loading reproduced | unverified (explicit directory test only) | unverified | unsupported (no plugin sync) | package | Install/enable via Claude's plugin manager using `.claude-plugin/plugin.json` packages; [explicit-directory result](#agent-reproduced-observations) | High for native contract |
| [Antigravity](https://antigravity.google/docs/build-plugins/) | supported (installed packages); user catalog reproduced | partial (official installed-package location; CLI test inconclusive) | unverified (user catalog candidate not observed) | unsupported (no plugin sync) | package | Install through Antigravity's plugin manager; user packages use `~/.gemini/config/plugins/<name>`; [catalog limits](#agent-reproduced-observations) | High for documented paths |
| Agentskills (`agents` target) | not applicable | unsupported by this writer | unsupported by this writer | unsupported (no plugin sync) | — | Install/enable in the consuming client or sync supported individual resources; there is no `ap plugins sync` | Low |
| [OpenCode](https://opencode.ai/docs/plugins/) | supported (JS/TS or npm plugins) | unverified | unverified | unsupported (no plugin sync) | package | Use `.opencode/plugins` / `~/.config/opencode/plugins` with JS/TS plugin exports, or configure npm plugins | High |
| [Qoder IDE](https://docs.qoder.com/extensions/plugins) | supported (installed bundles) | unverified | unverified | unsupported (no plugin sync) | package | Use IDE Settings > Plugins for Marketplace installation/local import and user/project scope | Medium for filesystem discovery |
| [Qoder CLI](https://docs.qoder.com/cli/plugins) | supported; explicit local package catalog reproduced | unverified (explicit directory test only) | unverified (user test blocked) | unsupported (no plugin sync) | package | `qoder plugins install <directory>`, then restart or `/plugins reload`; follow `.qoder-plugin/plugin.json` conventions; [test boundaries](#agent-reproduced-observations) | High for native contract |
| [goose](https://goose-docs.ai/docs/guides/context-engineering/using-skills/) | partial (installed plugin skills established) | unverified | partial (installed plugin skills) | unsupported (no plugin sync) | package | For skills use `~/.agents/skills`; configure other components through their native mechanisms | High for skill discovery |
| [Cline CLI / SDK](https://docs.cline.bot/customization/plugins) | supported (native JS/TS); shared packages unverified | unverified | unverified (source-only Agent Plugins) | unsupported (no plugin sync) | package | `cline plugin install <path>`; add `--cwd <project>` for project scope. Use native JS/TS/package.json format, not portable plugin.json | High for native; Low for shared package discovery |
| [Cline VS Code / JetBrains](https://docs.cline.bot/customization/plugins) | unsupported (SDK/CLI JS/TS plugin feature) | unverified | unverified | unsupported (no plugin sync) | — | Configure native skills/rules/MCP, or use CLI/SDK plugins; separate components do not reproduce SDK plugin tools in the IDE | High for native plugin exclusion |
| [Amp](https://ampcode.com/docs/customize/plugins) | supported (JS/TS plugins) | unverified | unverified | unsupported (no plugin sync) | package | `amp plugins add <url>` or native `.amp/plugins` / `~/.config/amp/plugins`; bundled skills need explicit registration | High |

## Agent-reproduced observations

The **2026-11-06** observations distinguish catalog availability, explicit package loading, component expansion and installed-plugin lifecycle. Paths below use the normalized `<project>` and `~` roots; the [public validation record](./validation.md#plugins) identifies the runs and retains their limits. Fixtures were regular files with no test-created directory aliases, and owned packages/state were removed after testing. No result below establishes a universal `.agents/plugins` auto-installer.

| Client / version | Tested entry point and scope | Evidence | What remains unverified |
| --- | --- | --- | --- |
| Codex CLI 0.167.0 | Project `.agents/plugins/marketplace.json`, containing a local package reference and root `plugin.json` | `plugin/list` returned the exact owned marketplace and package. The same response omitted the project `.codex/plugins/marketplace.json` candidate | Installation/enablement and component activation observers are **missing**; the user catalog mutation observer is also missing. Project catalog success does not prove the user path or activate a package. |
| Claude Code 2.1.318 | An owned temporary `.claude-plugin/plugin.json` package supplied through `--plugin-dir`; project test session | Namespaced command/skill catalog entries and their bodies entered actual requests. A fresh process saw a changed command body; omitting `--plugin-dir` removed the entries | This did not install a marketplace package, discover a loose `.agents/plugins` directory, or test an installed-plugin enable/disable switch. |
| Qoder CLI 1.1.81 | Project `.qoder/plugins/<name>` and `.agents/plugins/<name>`, each supplied explicitly through `--plugin-dir` | `system/init` reported the exact plugin and namespaced command; a fresh session without the option omitted them | Both are **explicit directory** results. Automatic project/shared discovery, installed-plugin toggles and component body execution were not measured. User tests were blocked by existing startup hooks. |
| agy 1.5.2 | User `~/.gemini/config/plugins/<name>/plugin.json`, checked by `plugin list --json` | Exact name/path, enabled state and declared skill were listed. `~/.agents/plugins/<name>` was absent with that same-scope user control present | Catalog listing does not prove runtime component loading. Setting the fixture's manifest `disabled` field did not change the reported enabled state; the plugin manager's disable operation was not tested. |
| agy 1.5.2 | Project `.agents/plugins/<name>` and `.agent/plugins/<name>` | Catalog comparisons remained **inconclusive**: neither provided a successful same-scope project control | A successful user catalog is not a project control. The earlier 1.5.1 project `not-observed` classification is superseded; retain the documented installed-package route rather than declaring project support absent. |

These are CLI observations only. Gemini CLI, GUI/IDE clients and complete plugin installation/activation across all scopes still need their own observers. The official feature/path contracts below remain separate from the empirical subset.

## Codex marketplace discovery

- Shared .agents support: `partial`; project/user marketplace catalogs are supported, arbitrary package discovery and activation do not follow from that catalog.
- Format: package; catalog: json
- Reliability: High
- Evidence status: `official`; project catalog also `agent-reproduced` on CLI 0.167.0 (see above).
- Sources: [OpenAI plugin packaging and marketplace setup](https://developers.openai.com/plugins/build/plugins); [plugin installation](https://learn.chatgpt.com/docs/plugins).

Official local catalogs can be placed at:

- Project: `<repo>/.agents/plugins/marketplace.json`, referencing repo-local plugin packages such as `./plugins/<name>`.
- User: `~/.agents/plugins/marketplace.json`, with the documented personal package layout under `~/.codex/plugins/<name>`.

Current portable packages use a root `plugin.json`; existing `.codex-plugin/plugin.json` manifests remain a compatibility fallback. Marketplace entries reference packages, while installation and enablement determine which plugin components are active. A catalog under `~/.agents/plugins` is not evidence that arbitrary sibling files or other `~/.agents` surfaces are loaded.

### Alternatives and limits

- Partial shared support means catalog discovery only. Use the plugin manager to install and enable referenced packages; editing `marketplace.json` alone does not activate their components.
- For standalone resources use each native component mechanism. A root `plugin.json` package is not an instruction to scan every sibling file under `~/.agents`.
- The local test confirmed project `.agents/plugins/marketplace.json`, not project `.codex/plugins/marketplace.json`. User catalog discovery and runtime activation were not completed by the current observer.

## goose and Cline shared plugin resources

- goose's [official skills page](https://goose-docs.ai/docs/guides/context-engineering/using-skills/) explicitly lists `~/.agents/plugins/<plugin-name>/` as a source of skills supplied by installed plugins. This proves the stated skill discovery mechanism, not a universal loader for unrelated files.
- Cline's pinned [SDK path resolver](https://raw.githubusercontent.com/cline/cline/a47448718ad77e6316b12d81927fc1373ade1243/sdk/packages/shared/src/storage/paths.ts) returns only the user's `~/.agents/plugins` as the automatic Agent Plugins search root. Its comments explicitly exclude repository-controlled package auto-discovery. This is source evidence at the cited revision, not validation of every released client.
- Cline's [official native plugins page](https://docs.cline.bot/customization/plugins) documents JS/TS plugins for SDK, CLI, and Kanban, and explicitly excludes VS Code and JetBrains extensions. This native `.cline/plugins` lane is separate from source-only shared Agent Plugins package discovery.

### Alternatives and limits

- goose: the established shared behavior is installed plugin skill discovery. A standalone skill in `~/.agents/skills/<name>` supplies the skill functionality; other plugin components need their own supported configuration.
- Cline CLI/SDK: install native JS/TS or compatible `package.json` plugins with `cline plugin install <path>`; add `--cwd <project>` for project scope. Check `cline config`. Portable shared packages remain unverified and use a different format.
- Cline IDE extensions: configure native skills/rules/MCP separately. SDK plugin tools require a supported CLI/SDK surface; separate components do not recreate them.

## Other native plugin mechanisms

- [Cursor](https://cursor.com/docs/plugins): Agent Plugins use root `plugin.json`; Cursor Plugins use `.cursor-plugin/plugin.json`. Local development uses `~/.cursor/plugins/local/<name>`. The official page does not establish `~/.agents/plugins` as that development directory.
- [Gemini CLI](https://geminicli.com/docs/extensions/): extensions bundle capabilities and are installed through extension management. Shared skills discovery does not establish shared extension discovery.
- [Claude Code](https://code.claude.com/docs/en/plugins): `.claude-plugin/plugin.json` identifies the package; skills, agents, hooks, and MCP definitions are plugin components. Installation is distinct from standalone native directories.
- [Antigravity](https://antigravity.google/docs/build-plugins/): plugin manifests can be at `<plugin-root>/plugin.json` or `<plugin-root>/.antigravity-plugin/plugin.json`. The [CLI settings page](https://antigravity.google/docs/settings/) lists installed plugins under project `.agents/plugins/<plugin>/` or user `~/.gemini/config/plugins/<plugin>/`. Installed package locations do not establish standalone user `~/.agents` config discovery.
- [OpenCode](https://opencode.ai/docs/plugins/): automatically loads local plugins from `<project>/.opencode/plugins/` and `~/.config/opencode/plugins/`; npm plugins are specified in configuration. These executable modules are not the same package format as Agent Plugins.
- [Qoder CLI](https://docs.qoder.com/cli/plugins): installed packages can contribute `commands/`, `agents/`, `skills/`, `hooks/hooks.json`, and `.mcp.json`. The recommended manifest is `.qoder-plugin/plugin.json`; conventional directories also work without a manifest. Installation followed by restart or `/plugins reload` activates the package.
- [Qoder IDE](https://docs.qoder.com/extensions/plugins): supports Marketplace installation and local folder import at user or project scope. Bundles can include skills, MCP servers, agents, commands, rules, and hooks; this feature does not establish a shared `~/.agents/plugins` discovery path.
- [Amp](https://ampcode.com/docs/customize/plugins): loads JS/TS modules from `.amp/plugins`, `~/.config/amp/plugins` (or the documented XDG root), and managed personal/workspace repositories. Use `amp plugins add <url>` for a single-file plugin or the corresponding settings UI. A bundled skills directory must be registered with `await amp.registerSkill(...)`; it is not scanned automatically. This source does not establish custom subagent definitions or shared `~/.agents/plugins` discovery.

`unverified` means the checked source does not establish that automatic discovery path. Explicit configuration can use other locations; no universal shared plugin reader is inferred.
