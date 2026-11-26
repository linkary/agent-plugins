# Reference Index

Reviewed: 2026-11-06

The family pages are the canonical reference. They record official feature support, user-reported observations, agent-reproduced tests, automatic shared-directory discovery, and current `ap` synchronization separately. The [2026-11-06 local validation record](./validation.md) covers four installed CLIs and keeps stage, scope, version, and launch conditions explicit. Project `.agents` and user `~/.agents` are different scopes. Open questions and implementation gaps are tracked in the [research and validation backlog](./research.md).

## Support labels

Every support claim applies to the named client, surface, scope, and format:

| Status | Meaning | Required detail |
| --- | --- | --- |
| `supported` | Official docs establish the stated reader, path, and format, or an explicitly attributed observation establishes the tested behavior; in Repo Support, code implements the stated operation | Name the evidence type, covered scopes/product, and loading requirements; empirical support covers only the reported environment |
| `partial` | Only a documented subset works, or the adapter covers only some scopes/formats | Say what works, what is excluded, and give an actionable alternative |
| `unverified` | The exact discovery claim is not established by official docs or scoped observations, or evidence covers source code without a documented released-client contract | Keep the evidence limit explicit and use a verified native path, CLI/UI, or component mechanism |
| `unsupported` | Vendor docs explicitly exclude/retire the feature, or repo code excludes that operation | Identify which client or repo operation rejects it, then give the closest supported alternative |
| `not applicable` | The row is a synthetic write destination rather than an agent reader | Check the intended consuming client's row |

`native` and `compatibility` describe discovery mechanisms, not support levels. An officially documented compatibility directory is supported. `repo-only` describes provenance, not proof that a vendor reads the output.

`user-reported` describes empirical evidence, not a vendor guarantee or an agent-reproduced test. Preserve positive reports even when official docs omit the path. Record missing versions, absolute paths, scope, configuration, and reproduction details as unknown; never infer both project and user support from an unspecified `.agents/skills` report. An aggregate row can say `supported (user-reported; scope pending)` while the individual scope cells remain unverified separately. See the [Qoder observation records](./skills.md#qoder-shared-skill-observations).

Ordinary project trust and user-controlled disabling are recorded as conditions. A client is marked partial when the requested behavior has a real scope, product, format, or loading limitation, such as local-only user skills or plugin catalogs without automatic installation. Low evidence is unverified rather than automatically unsupported.

Alternative cells point to an exact native path, command, UI, or detailed procedure. Native paths must use that client's schema; placing another client's files there does not convert them. A shared instruction or skill does not reproduce every plugin, memory, or command capability.

## Shared directory audit

The Agent Skills format does not make every client read every surface under `~/.agents`.

| Resource | Shared user support | Covered behavior / limit | Alternative |
| --- | --- | --- | --- |
| `~/.agents/skills` | supported or partial, by client | Codex and Qoder CLI user discovery reproduced; Claude and agy user candidates not observed in the tested versions. Cursor Cloud and OpenClaw custom-state behavior have separate limits | Use the [client's native skills root or specified workaround](./skills.md#cross-tool-discovery-audit) |
| `~/.agents/agents` | supported for goose/Kimi; unverified for other listed readers | Junie reads Markdown agent files directly at the `~/.agents/` root | Use each [native agent directory and format](./agents.md), or Junie's documented root layout |
| `~/.agents/rules` | unverified | Antigravity's supported `.agents/rules` is project-scoped | Use [native rules or instruction files](./rules.md); Codex execution policies require `.rules` syntax |
| `~/.agents/AGENTS.md` | supported for Kimi and Cline; bounded negative observations for Codex/Claude/agy | User candidates not observed with native controls; Qoder user case blocked. agy project loading is a separate positive observation | For other clients use their [native user instruction file or UI](./memory.md) |
| `~/.agents/commands` | unverified | Slash-invoked skills are a separate mechanism | Use [native command files or explicitly invoked skills](./commands.md) |
| `~/.agents/mcp*` / `~/.agents/hooks*` | unverified | Antigravity supports project `.agents/mcp_config.json` and `.agents/hooks.json` | Use [native MCP configuration](./mcp.md) or [hook configuration](./hooks.md); Antigravity user files live in `~/.gemini/config` |
| `~/.agents/plugins` | partial; Cline shared package discovery unverified | Codex reads marketplace catalogs; goose discovers installed plugin skills; Cline's shared Agent Plugins lane has source-only evidence | [Install/enable packages through the client's manager or configure native components](./plugins.md) |
| Settings, memory, workflows | unverified as generic shared directories | Each client defines its own settings and memory; Antigravity legacy workflows are retired | Use [native settings](./settings.md), [instructions/memory](./memory.md), or [skills to replace workflows](./workflows.md) |

Unverified discovery is an evidence gap, not proof that every version or explicit configuration rejects the location. Qoder CLI `1.1.81` shared-skill discovery is now agent-reproduced in both scopes, with project body expansion verified; user body execution remains blocked by existing extensions. Its IDE report remains user-reported. Codex, Claude, and agy also have bounded [local observations](./validation.md); other readers retain their documentation/code provenance. Remote and cloud clients need files in their own environment; a local home directory is not uploaded automatically.

## Surface pages

- [Skills](./skills.md)
- [Commands](./commands.md)
- [Agents](./agents.md)
- [Rules](./rules.md)
- [MCP](./mcp.md)
- [Plugins](./plugins.md)
- [Hooks](./hooks.md)
- [Settings](./settings.md)
- [Memory and instructions](./memory.md)
- [Workflows](./workflows.md)
- [Local client validation](./validation.md)
- [Research and validation backlog](./research.md)

## Repo behavior and discrepancies

- `ap s sy -t agents` is supported as a skills-only writer. General scope resolution is explicit `--scope` > target `defaultScope` > `global`; Qoder rules operations consistently default to local and reject unsupported global operations. Invalid scopes fail before configuration access.
- Registered targets are `cursor`, `codex`, `claude-code`, `antigravity`, `agents`, `opencode`, `qoder`, and `qodercli`. Other listed clients are documented readers; use their native configuration because `ap` has no adapter for them.
- Codex skill sync now writes documented `.agents/skills` / `~/.agents/skills`. `collect --legacy` explicitly imports old Codex roots. Project MCP writes `.codex/config.toml` and requires a trusted project in the client; custom agents remain native TOML definitions.
- OpenCode skills default to shared roots in both scopes; `--native` selects its current native roots. Agents and commands remain native. MCP uses `mcp` in `opencode.json[c]` with dedicated encode/decode. An existing JSONC file is selected before JSON; new files default to JSON.
- Antigravity skills and modular rules use current project/user roots; skills distinguish App/IDE and CLI with `--surface`. MCP supports `.agents/mcp_config.json` and `~/.gemini/config/mcp_config.json`. Repo agents remain unsupported. Legacy command writes are rejected after the workflow cutoff; use the [explicit skill migration](./commands.md#google-antigravity).
- Qwen Code and Pi officially document shared skills in both scopes; use `ap skills sync -t agents` with explicit scope. Neither has a dedicated adapter. Qoder CLI shared discovery is now reproduced for `1.1.81` in both scopes, and project body expansion is verified. Its current policy still writes native `.qoder/skills` and rejects explicit `qodercli --shared`; the evidence/policy mismatch is tracked in the backlog. The existing `agents` writer can produce the shared layout with explicit scope; Qoder IDE remains user-reported.
- Rules sync/collect supports native modular files as well as additive global text items. Local operations do not access global stores. Qoder managed files are checked against actual Markdown content, and removal clears the sidecar. See the [operation matrix](./rules.md#current-repo-operation-coverage) for format and activation limits.
- MCP read/parse/shape failures abort operations rather than treating existing configuration as empty. Native codecs preserve unowned fields; JSONC and unrelated TOML sections/comments are retained. See [MCP limits](./mcp.md).
- Shared skill aliases are deduplicated by physical path and synchronize once. The shared-organize map still owns only `agents`; other physical native copies are report-only, and the retained destination cannot be pruned through an alias.

The [skills destination policy](./skills.md#default-destination-recommendation) now selects shared by default when the client/scope/product has confirmed discovery support, otherwise current native. Codex, OpenCode, and local Cursor use shared in both scopes, and Antigravity uses shared for projects. Qoder CLI/IDE and Claude in both scopes, plus Antigravity user scopes, still default to native. For Qoder CLI this reflects a policy that has not yet incorporated the new scoped observations; for Claude and agy user candidates, the local tests did not observe shared loading. IDE coverage remains separate. `--native` selects the current native root; `--shared` (alias `--share`) requires confirmed support. Central `$APG_HOME`, general scope defaults, and other resource families are unchanged. Sync history is bound to physical destinations and binding versions; old history is still readable but is not borrowed for a new destination.

Skills sync, collect, show, rm, organize, and [path migration](./skills.md#collection-and-path-migration) reuse this policy and validate all selected targets before scanning or writing. `--legacy` is collect-only. Migration sources are native and legacy roots excluding the policy-selected destination; default link mode retains source-entry links and recoverable originals. Collection rejects different same-name source versions before writing. These operations do not expand vendor discovery claims or shared-organize membership.

## Evidence policy

Official vendor documentation is primary. High means the relevant feature/path/format is directly documented; Medium means some details remain unspecified; Low means source-only, implementation-derived, or disputed. Evidence quality and support level are separate: a reliable source can explicitly document an unsupported feature.

User reports and agent-reproduced tests have separately stated reproduction status. A positive local observation is bounded to its client/version/scope/stage; a valid negative observation requires the corresponding positive control and is not a universal unsupported claim. `blocked`, `inconclusive`, and missing observers remain unresolved. The complete snapshot declares 725 requirements; product checks and native/integration evidence are not interchangeable. An incomplete report is not assigned High reliability merely because the client's native paths are well documented. Repo call-chain findings establish CLI behavior, not successful client discovery. Record reproducible evidence and outstanding experiments in the backlog rather than presenting planned checks as completed tests.

Current client mismatches are explicit: Codex `0.167.0` rejects legacy custom commands that AP can still write; agy glob-rule context and Qoder rule context are not resolved. See [local validation](./validation.md) and the [research backlog](./research.md).

Keep tables, detail blocks, alternatives, and source links consistent. A successful `ap` write does not prove client discovery, and supporting one surface does not establish another.
