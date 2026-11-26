# MCP Reference

Reviewed: 2026-11-06

MCP standardizes the tool protocol, not a universal client configuration path. The sources below do not establish a user `~/.agents/mcp.json`, `~/.agents/mcp_config.json`, or `~/.agents/mcp/` loader. Antigravity's documented shared path is project-scoped `.agents/mcp_config.json`.

Plugin-provided MCP servers are another mechanism: an installed plugin can contribute servers from its own package. That does not imply scanning an arbitrary standalone config under `~/.agents`; see [plugins](./plugins.md). Use the [support definitions](./index.md#support-labels) to distinguish shared loading from native configuration and repo coverage.

| Target / primary source | Feature support | Shared discovery (project / user) | Repo Support | Format | Alternative / limits | Reliability |
| --- | --- | --- | --- | --- | --- | --- |
| [Cursor](https://cursor.com/docs/mcp) | supported | unverified | supported | json | Use `.cursor/mcp.json` / `~/.cursor/mcp.json` with `mcpServers`; `ap mcp sync -t cursor` supports both scopes | High |
| [Gemini CLI](https://geminicli.com/docs/tools/mcp-server/) | supported | unverified | unsupported (no adapter) | json | Use `mcpServers` in `.gemini/settings.json` / `~/.gemini/settings.json` | High |
| [Codex](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) | supported (native calls observed) | unverified; tested shared config did not autoload | partial (both scopes; advanced options native) | toml | Sync portable fields; use native `[mcp_servers.<name>]` tables in `.codex/config.toml` / `$CODEX_HOME/config.toml` for OAuth and tool permissions | High |
| [Claude Code](https://code.claude.com/docs/en/mcp) | supported (native calls observed) | unverified; tested shared candidates not discovered | partial (scope mapping) | json | Project-shared: repo local sync; private: Claude's native `--scope local` MCP command | High |
| [Antigravity](https://antigravity.google/docs/mcp) | supported (native calls observed) | partial (project handshake/call observed; user shared candidates absent) | partial (both scopes; advanced options native) | json | Sync portable STDIO/Streamable HTTP fields; configure OAuth/tool filters natively in `.agents/mcp_config.json` / `~/.gemini/config/mcp_config.json` | High |
| Agentskills (`agents` target) | not applicable | unsupported by this writer | unsupported | — | Use a supported native MCP target or client configuration; this writer only handles skills | Low |
| [OpenCode](https://opencode.ai/docs/mcp-servers/) | supported | unverified | partial (both scopes; advanced options native) | json/jsonc | Sync native `mcp` entries; configure OAuth directly in project `opencode.json[c]` / user `~/.config/opencode/opencode.json[c]` | High |
| [Qoder IDE](https://docs.qoder.com/user-guide/chat/model-context-protocol) | supported (UI) | unverified | unverified (cache paths) | json | Use the MCP settings UI and its JSON editor; exact IDE file paths remain unverified | Medium |
| [Qoder CLI](https://docs.qoder.com/cli/mcp-servers) | supported (project calls observed; user catalog only) | unverified; tested shared candidates not discovered | partial (user/project-shared; private scope native) | json | `ap` local writes team `.mcp.json`; use native `.qoder/settings.local.json` for private configuration. See [runtime limits](#qoder-cli) | High for docs; bounded CLI evidence |

## Installed-client observations

The 2026-11-06 [validation record](./validation.md#mcp) distinguishes three outcomes: a configuration entry appears in a native catalog; a server receives `initialize` / `tools/list`; and `tools/call` returns its unique probe nonce. A successful configuration write or list command alone does not prove the last two. Tests used harmless local STDIO servers, unique entries under real user roots and isolated projects, and same-family native positive controls. Negative discovery is limited to the listed paths and tested configuration; it does not exclude explicit imports.

| Client / version | Native scope and evidence | Shared candidates and result | Limit |
| --- | --- | --- | --- |
| Codex CLI 0.167.0 | User `$CODEX_HOME/config.toml` and trusted project `.codex/config.toml`: discovery, handshake, and nonce-bearing call | User/project `.agents/config.toml`: no automatic discovery | Other shared filenames were not established by this test |
| Claude Code 2.1.318 | User `~/.claude.json` and project `.mcp.json`: discovery, handshake, and nonce-bearing call | User/project `.agents/{mcp.json,mcp_config.json,.mcp.json,config.toml}`: no discovery | Claude private-project scope is distinct from the tested project-shared file |
| Antigravity CLI 1.5.1; project AP follow-up in 1.5.2 | User `~/.gemini/config/mcp_config.json`, project `.agents/mcp_config.json`, and legacy project `.agent/mcp_config.json`: handshake and nonce-bearing call in 1.5.1 | User `.agents/{mcp_config.json,mcp.json}` and project `.agents/mcp.json`: no handshake; project `.agents/mcp_config.json` positive | 1.5.2 confirmed handshake and call from the unchanged AP project artifact |
| Qoder CLI 1.1.81 | User `~/.qoder/settings.json`: native catalog; project `.mcp.json` and `.qoder/settings.json`: catalog and nonce-bearing call | User/project `.agents/{settings.json,mcp.json,mcp_config.json,.mcp.json}`: no catalog entry | Existing user hooks/plugins blocked user execution probes; project results do not prove user execution |

AP integration tests separately consumed unchanged project MCP files produced by the actual AP CLI for all four clients, with artifact hashes checked before and after. Native discovery/handshake was checked separately from the controlled tool invocation. This establishes the tested portable STDIO configuration and invocation, not every transport, OAuth flow, default permission, or client setting. CLI evidence is not an IDE/App result.

Antigravity required the machine's system proxy in the probe process for successful provider-backed calls. Earlier cloud failures, even when a local MCP handshake succeeded, were not tool-execution evidence. The 1.5.1 broad results and 1.5.2 focused results are recorded separately; the intervening auto-update run was invalidated, and later runs used process-only update suppression plus version/hash checks.

## Current repo configuration I/O limits

The [MCP spec](../../src/core/mcp-types.ts) and [I/O layer](../../src/util/mcp-config-io.ts) support JSON, JSONC, and TOML. Only an absent file is an empty configuration. Existing unreadable, malformed, or incorrectly shaped target/central configuration stops the operation, including `--force`. JSON/JSONC edits preserve comments and unrelated keys. Updates retain native server fields outside the portable model, such as OAuth, `cwd`, and tool filters; switching transports removes obsolete managed command/URL fields.

Target writes and removals hold a per-configuration AP lock across the full read-modify-write operation. A competing AP operation fails explicitly and can be retried. First creation uses an atomic no-clobber commit, so a file created by another client is not overwritten. Existing configurations are rechecked before commit; native clients do not participate in the AP lock, so this is not a universal filesystem compare-and-swap guarantee.

An abnormal process exit can retain the `.ap-mcp.lock` file. The error identifies its full path; confirm no AP operation is running before removing it and retrying. AP does not automatically delete a lock owned by another operation.

TOML edits rewrite only the selected server's tables and preserve unrelated sections and comments. Comments within the rewritten server may be reformatted. Inline MCP TOML maps are safely rejected for modification; use native `[mcp_servers.<name>]` tables or edit the inline configuration through Codex's native mechanism. Existing file permissions and symlink targets are preserved.

The [codecs](../../src/util/mcp-transform.ts) decode native fields for sync/collect/update/show/organize. Portable STDIO and Streamable HTTP definitions round-trip for Codex, Antigravity, and OpenCode. SSE is rejected for those outputs rather than silently relabeled. Native-only options remain in the original target; collection does not make them portable or automatically copy them into another client's schema.

Sync baselines include the actual configuration path and binding version. Changing destinations does not reuse an old path's history. Isolated fixture and subprocess tests verify file I/O, native field preservation, and sync/collect baselines. Installed-client consumption has the separate [scope and limits above](#installed-client-observations). Client trust, authentication, and reload requirements remain separate from a successful write.

### Explicit legacy import

Current sync writes only current native files. `collect --legacy` reads the old adapter files without moving, deleting, or rewriting them:

| Target / scope | Legacy source | Preview command |
| --- | --- | --- |
| Antigravity user | `~/.gemini/antigravity/mcp_config.json` | `ap mcp collect -t antigravity --scope global --legacy --dry-run` |
| OpenCode project | `<project>/.opencode/mcp.json` | `ap mcp collect -t opencode --scope local --legacy --dry-run` |
| OpenCode user | `~/.opencode/mcp.json` | `ap mcp collect -t opencode --scope global --legacy --dry-run` |
| Qoder CLI project | `<project>/.qoder/settings.json` | `ap mcp collect -t qodercli --scope local --legacy --dry-run` |

Remove `--dry-run` to collect into central storage, then use ordinary sync to write the selected current native destination. Legacy sources use their original `mcpServers` schema. SSE is preserved as SSE during import and still rejected for current Codex/Antigravity/OpenCode outputs; choose a genuine Streamable HTTP endpoint and definition before syncing. Native-only settings such as OAuth must be configured in the new native file separately. Damaged legacy files stop collection, and existing central edits require the ordinary conflict review.

Collected records retain the source file and schema, so `ap mcp update` refreshes that original source even after changing cwd. Older registry records remain readable and resolve through the current adapter. Legacy and current destinations have independent baselines. Multiple target aliases pointing to one real configuration file are scanned or updated once; incompatible schema bindings for the same server path are rejected.

## Cursor

- Shared .agents support: `unverified` for MCP configuration.
- Format: json
- Reliability: High
- Evidence status: `official+implementation`
- Sources: [Cursor MCP](https://cursor.com/docs/mcp); `src/targets/adapters/cursor.ts`.

<a id="cursor-mcp-local"></a>
### Local path

- Official and repo: `<project>/.cursor/mcp.json`.

<a id="cursor-mcp-global"></a>
### Global path

- Official and repo: `~/.cursor/mcp.json`.
- Server definitions use the `mcpServers` map. Transport fields and environment interpolation remain client-specific.

### Alternatives and limits

- Native configuration and repo sync are supported; shared MCP config loading is unverified.
- Use `ap mcp sync -t cursor --scope local` / `--scope global` or edit the corresponding native `mcp.json` using the Cursor `mcpServers` schema.

## Gemini CLI

- Shared .agents support: `unverified` for MCP configuration.
- Format: json
- Reliability: High
- Evidence status: `official`
- Sources: [Gemini CLI MCP](https://geminicli.com/docs/tools/mcp-server/); [configuration locations](https://geminicli.com/docs/reference/configuration/).

<a id="gemini-mcp-local"></a>
### Local path

- `<project>/.gemini/settings.json`.

<a id="gemini-mcp-global"></a>
### Global path

- `~/.gemini/settings.json`.
- Server definitions live under `mcpServers`. Gemini CLI is not registered in the repo's current adapter list.

### Alternatives and limits

- `ap` cannot sync Gemini MCP because no adapter is registered.
- Add native `mcpServers` entries to `.gemini/settings.json` / `~/.gemini/settings.json`; preserve other settings in those files.

## Codex

- Shared .agents support: `unverified` for standalone MCP configuration.
- Format: toml
- Reliability: High
- Evidence status: `official+implementation`
- Sources: [OpenAI MCP configuration](https://learn.chatgpt.com/docs/extend/mcp?surface=cli); `src/targets/adapters/codex.ts`; `src/util/mcp-transform.ts`.

<a id="codex-mcp-local"></a>
### Local path

- Official and repo: `<project>/.codex/config.toml`; Codex loads it only in trusted projects.

<a id="codex-mcp-global"></a>
### Global path

- Official default: `~/.codex/config.toml`.
- Repo: `$CODEX_HOME/config.toml`, defaulting to that location.
- Servers use `[mcp_servers.<name>]`. The codec supports STDIO and Streamable HTTP, `http_headers`, `enabled`, and `tool_timeout_sec`.

### Alternatives and limits

- Both repo scopes are supported for portable fields: `ap mcp sync -t codex --scope local` / `--scope global`. Project loading still requires Codex trust; configuring that trust is a native client operation.
- Author native-only options such as OAuth, `env_vars`, `cwd`, and tool permissions in `[mcp_servers.<name>]` tables. Updating portable fields preserves those existing options. Collection does not transfer them to another target. Inline-table edits have the [I/O limitation](#current-repo-configuration-io-limits).
- CLI 0.167.0 completed native user/project probe calls; `.agents/config.toml` did not automatically contribute its server with native controls present. An unchanged AP-generated project configuration also passed discovery and controlled nonce-bearing invocation. See [validation](./validation.md#mcp).

## Claude Code

- Shared .agents support: `unverified` for standalone MCP configuration.
- Format: json
- Reliability: High
- Evidence status: `official+implementation`
- Sources: [Claude Code MCP scopes](https://code.claude.com/docs/en/mcp); `src/targets/adapters/claude-code.ts`.

<a id="claude-code-mcp-local"></a>
### Local path

- Official project-shared scope: `<project>/.mcp.json`.
- Official local-private scope: a project-specific entry in `~/.claude.json`.
- The repo's `--scope local` writes the project-shared `.mcp.json`; it is not Claude's local-private scope.

<a id="claude-code-mcp-global"></a>
### Global path

- Official user and repo global file: `~/.claude.json`.
- These files use `mcpServers`. Sharing a project MCP config does not establish shared `.agents` discovery.

### Alternatives and limits

- Repo local sync supports project-shared `.mcp.json`, and global sync supports user configuration. It does not manage Claude's private per-project scope.
- For private project configuration use Claude's native `mcp add` command with `--scope local`. For team-shared configuration use `ap mcp sync -t claude-code --scope local` or native `--scope project`. All routes require Claude's server schema.
- CLI 2.1.318 completed native user/project probe calls. The shared candidate files listed [above](#installed-client-observations) were not discovered in the same tested scopes. The unchanged AP project `.mcp.json` passed discovery and controlled nonce-bearing invocation; this does not test Claude's private-project scope. See [validation](./validation.md#mcp).

## Google Antigravity

- Shared .agents support: `partial`; project MCP configuration is supported, user `~/.agents` MCP configuration is unverified.
- Format: json
- Reliability: High for official paths and schema.
- Evidence status: `official+implementation`; CLI 1.5.1 native probes and a CLI 1.5.2 project AP-artifact reproduction.
- Sources: [Antigravity MCP by surface](https://antigravity.google/docs/mcp); `src/targets/adapters/antigravity.ts`.

<a id="antigravity-mcp-local"></a>
### Local path

- Official and repo: `<workspace>/.agents/mcp_config.json`.
- The SDK also documents discovering this workspace config.
- Repo local sync now writes the documented workspace file.

<a id="antigravity-mcp-global"></a>
### Global path

- Official and repo: `~/.gemini/config/mcp_config.json`.
- Legacy repo configuration lives at `~/.gemini/antigravity/mcp_config.json`; current sync does not write that location.
- The official page explicitly covers App, IDE, and CLI configuration and the `mcpServers` JSON map. Earlier docs understated the published path evidence.
- Installed plugins use their own `<plugin-root>/mcp_config.json`; this is separate from standalone user/project configuration.

### Alternatives and limits

- Use `ap mcp sync -t antigravity --scope local` / `--scope global` for portable STDIO or Streamable HTTP definitions. The codec maps central URL to `serverUrl`, enablement to `disabled`, and timeout seconds to `timeoutSeconds`; collection also accepts native `url`.
- The CLI requires Streamable HTTP for remote MCP: legacy HTTP+SSE and `httpUrl` are unsupported. The SDK's separate programmatic SSE support does not establish CLI support.
- Configure native OAuth, `authProviderType`, `cwd`, and tool filters in the same `mcpServers` JSON file; portable updates preserve existing options. Installed plugins can supply their own `mcp_config.json`, but plugin installation is not an `ap mcp` operation.
- CLI 1.5.2 discovered the original AP-written `.agents/mcp_config.json` in a tool-denying baseline session: the local server's handshake established loading independently of model tool execution. A subsequent exact-tool permission test returned its nonce into model input. The artifact was not rewritten or substituted, and a global-only catalog was not used to judge project discovery. See [validation](./validation.md#mcp).

## Agentskills (`agents` target)

- Shared .agents support: `unsupported` for this repo surface.
- Format: —
- Reliability: Low
- Evidence status: `implementation-only`
- Sources: `src/targets/adapters/agents.ts`.
- This target cannot synchronize MCP servers.

### Alternatives and limits

- `ap mcp sync -t agents` is unsupported. Configure the actual client through its native MCP file or supported `ap mcp` target.
- Sharing skills can describe how to use a server; it does not register or start the MCP server.

## OpenCode

- Shared .agents support: `unverified` for MCP configuration.
- Format: json/jsonc
- Reliability: High for official paths and schema.
- Evidence status: `official+implementation`; no installed-client reproduction.
- Sources: [OpenCode MCP](https://opencode.ai/docs/mcp-servers/); [OpenCode config](https://opencode.ai/docs/config/); `src/targets/adapters/opencode.ts`.

<a id="opencode-mcp-local"></a>
### Local path

- Official and repo: `<project>/opencode.json` or `opencode.jsonc`.

<a id="opencode-mcp-global"></a>
### Global path

- Official and repo: `~/.config/opencode/opencode.json` or `opencode.jsonc`.
- Repo operations select an existing `opencode.jsonc` first, otherwise `opencode.json`; a new file defaults to JSON. When both exist, only JSONC is edited. The server map is the native `mcp` key.
- Legacy repo files are `<project>/.opencode/mcp.json` and `~/.opencode/mcp.json`; current sync does not write them.

### Alternatives and limits

- Use `ap mcp sync -t opencode --scope local` / `--scope global`. The codec emits native `type: "local"` with a command array and `environment`, or `type: "remote"` with its URL. It converts portable timeout seconds to native `timeout` milliseconds and decodes the same fields during collection.
- Use native `mcp` configuration in the selected `opencode.json[c]` for OAuth, `cwd`, and other options outside the portable model. Those existing fields, other servers, and unrelated settings/comments survive portable updates. Their presence does not make them transferable to another client.

## Qoder IDE

- Shared .agents support: `unverified` for MCP configuration.
- Format: json
- Reliability: Medium for filesystem locations.
- Evidence status: `official+implementation`
- Sources: [Qoder IDE MCP](https://docs.qoder.com/user-guide/chat/model-context-protocol); `src/targets/adapters/qoder.ts`.

<a id="qoder-mcp-local"></a>
### Local path

- The checked IDE docs explain editing a JSON file through MCP settings without publishing its path.
- Repo: `<project>/.mcp.json`. This is a documented CLI project file, but IDE equivalence is not established by the checked IDE source.

<a id="qoder-mcp-global"></a>
### Global path

- Repo on macOS: `~/Library/Application Support/Qoder/SharedClientCache/mcp.json`; other platforms use the adapter's application data root.
- This is implementation-derived, not a path directly established by the current IDE page.
- The previous `~/.qoder.json` claim had no support in the current checked source and has been removed.

### Alternatives and limits

- MCP settings are supported through the IDE UI. Repo cache/file discovery is unverified by the current official IDE page.
- Open Qoder's MCP settings and edit its supplied JSON configuration. Use this native entry point rather than assuming the CLI paths or the repo's SharedClientCache location are a public IDE interface.

## Qoder CLI

- Shared .agents support: `unverified` for MCP configuration.
- Format: json
- Reliability: High
- Evidence status: `official+implementation`
- Sources: [Qoder CLI MCP scopes and files](https://docs.qoder.com/cli/mcp-servers); `src/targets/adapters/qodercli.ts`.

<a id="qodercli-mcp-local"></a>
### Local path

- Official project-shared scope: `<project>/.mcp.json`.
- Official local-private scope, the CLI default: `<project>/.qoder/settings.local.json`.
- Repo `--scope local` writes the team-shared `<project>/.mcp.json`; it does not mean Qoder CLI's private local scope.

<a id="qodercli-mcp-global"></a>
### Global path

- Official user and repo global path: `~/.qoder/settings.json`.
- Qoder CLI's own local/private/project scopes must not be conflated with the repo's local/global abstraction.

### Alternatives and limits

- Global repo sync matches the documented user config: `ap mcp sync -t qodercli --scope global`.
- Use `ap mcp sync -t qodercli --scope local` for team `mcpServers` in project `.mcp.json`. For private configuration use native `.qoder/settings.local.json`; that file is not managed by the repo's local/global abstraction.
- CLI 1.1.81's JSON `mcp get` output established the native user entry, but existing user hooks/plugins blocked user runtime probes. Project `.mcp.json` and the older `.qoder/settings.json` location both yielded probe calls; observing the older path does not change AP's current write destination or establish the private `settings.local.json` path through that test. The unchanged AP project `.mcp.json` also passed catalog discovery and nonce-bearing invocation. See [validation](./validation.md#mcp).

## Additional user configurations

These are additional vendor-specific locations, not new `ap` targets:

- [GitHub Copilot CLI](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference): `~/.copilot/mcp-config.json`.
- [Kimi Code CLI](https://www.kimi.com/code/docs/en/kimi-code-cli/configuration/data-locations.html): `$KIMI_CODE_HOME/mcp.json` (default `~/.kimi-code/mcp.json`), merged with project `.kimi-code/mcp.json`.
- [Devin Local / CLI](https://docs.devin.ai/desktop/devin-local/customizations): MCP entries in `.devin/config.json` or `~/.config/devin/config.json`.

The absence of a documented default does not prevent a user from explicitly configuring another location. The distinction here is automatic default discovery.
