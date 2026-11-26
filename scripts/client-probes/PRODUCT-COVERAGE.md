# Product CLI verification

This layer validates **ap output and lifecycle behavior**. It never starts an AI
client and never labels an ap write as client discovery or model execution.
`product-cases.ts` declares all 47 operations currently dispatched by the five
resource families. Its existing-test references are navigation aids, not records
that those tests ran. The manifest test compares this declaration with CLI
definitions so a newly added operation cannot silently disappear from scope.

Run the deterministic integration suite with:

```sh
bun test tests/client-probes-product.test.ts
```

`runProductProbes(ctx)` returns ordinary `ProbeCheck[]`. It builds the configured
published Node CLI into a fresh child directory of `ctx.root`, then invokes that
artifact through `ctx.run`. It does not overwrite `dist`. The complete test takes
roughly two minutes on this development machine; it makes no model requests.

`describeProductProbes(families?)` declares the denominator before execution:
one definition for each of the 47 CLI operations, plus independently declared
scenario definitions for every selected matrix cell and extension scenario.
Every product observation carries its fixed `caseId`, `target`, `layer: product`
and `origin: ap-output`. Operation summaries reference actual scenario check IDs
and subprocess receipt counts. A failed prerequisite fills downstream definitions
with explicit blocked rows; it does not shrink the denominator. Client-observer
callbacks must supply their own predeclared integration definitions and identities.

## What is executed

| Family | Required operations | Actual deterministic scenario |
| --- | --- | --- |
| skills | add, rm, update, sync, collect, migrate, find, list, show, organize | Local package add and update; eight-target native/default/shared policy; dry-run, idempotence, target edit protection, force replacement, collect, removal; migration copy/link/move; offline search; real TTY show; duplicate reporting |
| agents | add, rm, update, sync, collect, find, list, show, organize | AGENT.md package add/update; six supported targets and two rejected targets; native Markdown/standalone Codex TOML; Codex/Claude resource bundle roundtrip; duplicate reporting; real TTY show |
| commands | add, rm, update, sync, collect, migrate, find, list, show, organize | File add/update; six supported destinations and two rejected targets; resource bundle roundtrip; central command to Codex skill and legacy Antigravity workflow to synchronized skill; original and explicit invocation metadata preservation; real TTY show |
| rules | add, rm, sync, collect, find, list, show, validate, organize | Conditional Markdown add; five supported targets and three rejected targets; native glob/path/trigger format; safe collect/remove; valid and empty-rule validation; duplicate reporting; modular-file and collected global text-item TTY display |
| mcp | add, rm, update, sync, collect, find, list, show, organize | Manual stdio definition; seven native configurations and synthetic skills writer rejection; JSON/JSONC/TOML native keys; unowned configuration preservation; collect/update from recorded source; duplicate reporting; real TTY show |

Every supported family/target cell executes sync preview, actual sync, a second
sync with byte comparison, collect into a different central store, and native
removal. Central removal is also executed. Preconditions are explicit: a failed
sync does not release its artifact to a client observer.

The target matrix is independently declared, not generated with production
adapters. Codex agents are checked for native TOML fields; MCP is parsed using its
native syntax/key; prompt rules retain conditional activation; bundle reference
paths and content are checked. Synthetic marker presence is combined with actual
exit status, semantic assertions and source/destination snapshots. File existence
alone is never a passing criterion.

The matrix includes `cursor`, `codex`, `claude-code`, `antigravity`, `agents`,
`opencode`, `qoder` and `qodercli`. Unsupported product operations are exercised
and must return nonzero without creating output. This is a positive observation
of **product rejection**, not a claim about a client's native feature support.

## Isolation and cleanup

- `APG_HOME` points to a fresh central store. `HOME`, `CODEX_HOME` and the current
  process environment are unchanged.
- Each workspace is initialized with `git init`, not just an empty `.git` directory. Target operations explicitly use
  local scope and that workspace.
- Each temporary central store has `config.json` with **all eight default scopes
  set to local**. This also contains implicit copy scans in show/remove; scope
  flags alone are insufficient because some UI sidebars scan every adapter.
- Every subprocess uses the existing bounded process runner. TTY show uses a
  Python standard-library PTY, sends `q` only after the fixture name is rendered,
  and terminates its child after a 15-second deadline. This needs POSIX Python 3.
- Cleanup removes only the directory allocated by `mkdtemp`, in `finally`. Tests
  verify cleanup after a successful run and after a failed build.
- Evidence retains CLI arguments, bounded output, status, marker assertions and
  artifact hashes. Temporary artifact paths in a report identify where the
  observation occurred; those files intentionally no longer exist after cleanup.

## Connecting actual products to client observations

The optional `observeArtifact(artifact)` callback receives the native output
after a successful format check, while it still exists, before collection/removal.
The payload identifies target, family, workspace, central store, name, marker,
body-only marker, entry path, and a file hash manifest. Run-owned names include
the run ID, preventing persistent client usage counters from colliding between
runs. The description marker and instruction-body marker are distinct; observers
must use `bodyMarker` to prove expansion rather than merely catalog metadata.
An observer can launch the real matching
client against `artifact.project` and return discovery/context/activation checks.
It must finish its processes before returning. The harness never substitutes a
hand-written native output for that artifact.

An optional `mcp(target, suggestedName)` factory supplies an inert executable
`McpProbe`. Its exact command/argument array is used as the isolated central input
and the real CLI produces the native configuration with `ap mcp sync`. This avoids
the CLI add flag's whitespace splitting of `--args`. The observer receives the
same probe and can independently match its server log/nonce. No factory means the
writer-only fixture is deliberately non-executable; no handshake is inferred.

Observer exceptions produce separate integration-layer blocked rows for discovery
and the family's second stage. They do not change the product write assertion or
its operation summary. Raw exception messages are omitted to avoid retaining
credentials/private request data in the report.

No observer means this run proves only the product writer. In particular, writing
Codex `.codex/commands` or Cursor legacy commands does not prove either client
loads them. Standalone and bundled Codex agents are separate output shapes; the
bundle writer check does not establish native bundle discovery.

The synthetic `agents` skills output is also consumed independently by Codex,
Claude Code, Qoder CLI and agy. Its producer remains `agents` in every case ID;
consumer identity, version and unchanged shared-entry hashes are recorded
separately. A failure in one consumer does not suppress the remaining consumers.

The Codex integration observer uses a temporary loopback Responses provider with
fixed SSE responses for skill and agent context checks. A skill must first appear
in `skills/list`; its unchanged entry is then selected using the installed
protocol's explicit skill input, and the body-only marker must occur in the real
request. Agent checks require a linked `spawn_agent` result and the unchanged body
marker in a child request's developer instructions. These are deterministic local
turns, not paid model inference or a claim about natural-language auto-selection.
Only marker booleans, owned call IDs and counts are retained, not request bodies.

The native Codex extension suite separately exercises execpolicy enforcement with
inert owned commands: an allowed nonce/argv control in both plain and quoted
spellings, a native forbidden-rule control, and the candidate rule in both
spellings. A version-specific difference with matching argv is an explicit failed
quoted-runtime requirement, not a passed discovery test. Hook execution disables foreign hooks through
process-only state overrides and rechecks the effective catalog before starting
a turn; only then does `thread/start.config.bypass_hook_trust=true` permit the
owned hooks. Its receipt is an independently written owned event file. The root
CLI hook-trust flag alone did not activate app-server hooks in the installed
0.167.0 sample. Plugin catalog
discovery remains distinct from activation; installation is not attempted without
an exact cache/configuration rollback strategy.

## Limits recorded rather than inferred

- User/global target writes are not performed by this isolated layer. Testing a
  real user root requires the live runner's owned-entry journal, locks, recovery,
  and a per-store rollback strategy. Cursor User Rules can involve a remote API
  and cannot be treated as an ordinary local JSON file.
- `find --offline` proves local matching only. Remote catalog/provider behavior is
  covered by separate provider tests or an explicitly requested network run.
- Update uses local fixture sources and collected MCP sources; it does not prove
  live remote Git availability, authentication, ref resolution, or network retries.
- Show is observed through real terminal output. Its full navigation/search/open
  interactions are not comprehensively covered by the name-render-and-exit test.
- `rules show` displays modular files as well as global text items. Independent TTY
  checks verify both; the global text-item positive control
  is an item produced by real `rules collect`, not a fabricated UI success.
- Current duplicate cases select native targets without the shared `agents`
  owner, so organize must report and preserve copies. Mutating shared promotion
  and more complex symlink cases remain covered by their dedicated unit/integration
  tests and should not be described as executed by this scenario.
- Hooks, plugins, settings, memory and workflows have no independent ap management
  group. Native-client verification belongs to separate suites; Antigravity's
  legacy workflow import/migration is explicitly exercised through commands.
- The client observer bridge currently receives baseline standalone outputs;
  bundle and migrated-output discovery need their own observer scenarios.

The report must retain scenario names and stages. A successful offline search is
not a full remote search result; a successful rejection is not feature support;
and an output format assertion is not model-visible activation.
