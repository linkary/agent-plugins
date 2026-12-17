# Local Client Validation

Latest shared-user rerun: 2026-12-06<br/>
Historical baseline: 2026-11-06<br/>
Environment: macOS, `darwin/arm64`, Darwin kernel `27.2.0`

This is the shareable record of agent-reproduced tests. The [family pages](./index.md#surface-pages) remain the canonical reference for paths, formats, official contracts, and alternatives. These observations establish only the named version, scope, stage, and launch conditions. They do not apply to a same-brand IDE, GUI, remote session, or another release automatically.

## Shared-user rerun: 2026-12-06

Run `c624f4ca17` exercised the original installed CLIs with **real user `HOME` and `CODEX_HOME`**, separate native/shared fixtures, disposable Git workspaces, local fixed responders where supported, and journaled cleanup. This run tests user scope only; it does not refresh the historical project-scope results below.

| Client | Installed/tested version | Shared-user result | Remaining limit |
| --- | --- | --- | --- |
| Codex CLI | `0.174.0` | `~/.agents/skills` catalog and expanded body observed. `~/.agents/AGENTS.md`, MCP in `~/.agents/config.toml`, and standalone `~/.agents/agents/*.toml` not discovered with native controls. Shared `.rules` policy did not deny the owned command | Automatic policy-path observer blocked; explicit `--rules` parsing is not automatic discovery. Commands TUI observer audited only for `0.167.0`; user hooks/plugins observers unavailable |
| Claude Code CLI | `2.1.336` | Shared skills, memory, always-on/matching-Read rules, commands, and Markdown agents not observed with native controls. MCP candidates `mcp.json`, `mcp_config.json`, `.mcp.json`, and `config.toml` under `~/.agents` not discovered | Existing hooks block native/shared user hook tests. Explicit plugin-directory loading succeeds separately and does not prove `~/.agents/plugins` discovery |
| Qoder CLI | `1.1.98` | Native/shared user skills both listed. Shared MCP candidates `settings.json`, `mcp.json`, `mcp_config.json`, and `.mcp.json` not discovered with the native control | Body/execution observer audited only for `1.1.81`; no fake-response session was launched on `1.1.98`. Existing hooks also block user instruction initialization |
| Antigravity CLI (`agy`) | `1.5.23` | Version queried; discovery/body sessions blocked by unclassified existing startup hooks | No new absence conclusion. Historical `1.5.1`/`1.5.2` evidence remains version-bound; the startup customization was not removed to manufacture a passing baseline |

The live run exited **1**: 178 declared requirements, with 48 observed, 23 not-observed, nine not-applicable, **one failed**, 86 blocked, and 11 missing implementations. The one failure repeats the historical native Codex policy issue: the plain owned command was denied, while its shell-quoted spelling executed with identical argv. It is a bounded client finding, separate from shared-directory discovery; no installed-client patch or upgrade was attempted.

Versions and entry hashes were unchanged before/after. Cleanup reported zero conflicts across all four clients, 97 removed paths and five restored files. Shared client diagnostic logs are not byte-for-byte rolled back. Sanitized local receipts are `.client-probe-reports/2026-12-06T12-29-49Z-c624f4ca17.{json,md}`; private requests and configuration backups were removed by normal cleanup.

Reproduction:

```sh
bun run test:clients --target codex,claude,qodercli,agy --layer native \
  --suite skills,mcp,memory,rules,agents,plugins,hooks,commands,workflows \
  --scope user --allow-user-fixtures
```

The probe regression run passed: `bun test tests/client-probes-*.test.ts` — 227 tests, zero failures, 22 files, 3,223 assertions. This tests the harness, not installed-client support.

## Additional installed CLI checks: 2026-12-07

| Client | Tested installation | Actual result | Scope and limit |
| --- | --- | --- | --- |
| Gemini CLI | `0.64.0` | Original `gemini skills list` returned both independent native/shared user skill names, descriptions, and paths. An empty baseline returned no skills | Fresh isolated `HOME`, not the unchanged real-user session. `-p '/memory show' --output-format json` exited 41 for missing authentication; memory and skill-body loading remain unverified |
| Cline CLI | Started at `1.0.4`; global updater changed it to `3.0.76` | The task failed with `OpenRouter API key is required`; the owned loopback observer captured no request, and the native rule control did not produce evidence | The visible task workspace also resolved to the real repository instead of the intended disposable project. No shared discovery conclusion or current-version conclusion is adopted |

Gemini's native `~/.gemini/skills` and shared `~/.agents/skills` fixtures coexisted with different names. Body markers were not placed in prompts. The original executable catalog is evidence of discovery only. Its sanitized receipt is `.client-probe-reports/gemini-user-isolated-0.64.0-F1mBsM.json`. The owned temporary root was removed and its absence verified.

**Cline side effect:** relocating `HOME`/XDG did not isolate the old CLI's global updater. It unexpectedly replaced the global npm installation with `3.0.76`. Further Cline tests were stopped. The user chose **Keep 3.0.76**; no downgrade was performed. The owned processes exited, and the temporary fixture/state directory was removed with absence verified. The sanitized failure receipt is `.client-probe-reports/cline-user-isolated-1.0.4-2026-12-07.json`. This attempt does not verify Cline VS Code, SDK, or `3.0.76` discovery.

IDE inventory was checked separately. At final verification on 2026-12-08, Qoder IDE `0.6.5` and VS Code `1.149.0` with bundled GitHub Copilot Chat `0.77.0` were installed. No IDE discovery/body session was exercised. No Cursor app was found in `/Applications` or `~/Applications`; the PATH command named `agent` resolved to a separate `agent-cli` package and was not treated as Cursor.

The sections below retain the **2026-11-06 historical baseline** and its original run provenance. New user observations do not upgrade older project, IDE, or integration observations.

## Evidence and scope

| Layer | What ran | What the result establishes |
| --- | --- | --- |
| Product | The working tree's AP package version `0.5.0`, built to a temporary Node entry; 47 operations across eight adapters | 284 checks observed the declared output/lifecycle scenarios, including expected rejections; not client consumption or exhaustive behavior of every operation |
| Native | Original installed CLI with separately authored native/shared fixtures | Discovery, context, activation, execution, and refresh are separate observations |
| Integration | Original installed CLI consuming unchanged AP output, with entry hashes recorded before and after | The named consumer parsed or used that artifact at the stated stage; not every output shape or scope |

The complete plan declares 725 requirements: 371 native, 284 product, and 70 integration. At this snapshot, 19 native and 29 integration requirements still lack observers. The latter include targets without an implemented live observer and Qoder rule context; installed GUI applications and Gemini CLI are not inferred from other clients.

For the four tested CLIs, 42 project integration requirements were selected. The full AP run plus the final Codex commands rerun resolve 39: **35 observed, two not-observed, two not-applicable**. Two agy glob-rule requirements remain inconclusive and one Qoder rule-context requirement remains missing. The complete product run resolved all 284 product checks. These are scenario counts, not a universal support score. Native Codex policy tests also retain two failed assertions described [below](#rules).

| Client | Tested version | Launch and evidence conditions |
| --- | --- | --- |
| Codex CLI | `0.167.0` | Real app-server/prompt export; local fixed Responses provider for deterministic turns; original TUI for commands. Temporary project trust and scoped isolation of unrelated extensions; real `HOME`/`CODEX_HOME` retained |
| Claude Code CLI | `2.1.318` | Original client against a local fixed Anthropic responder; actual request markers and paired tools. User plugins disabled and existing hooks disabled where isolated loading was tested; native user-hook tests remain blocked |
| Qoder CLI | `1.1.81` | Original client with a verified version/implementation fingerprint and fixed-response interface; actual loading events, paired tools, and owned session supplementary messages. Existing user hooks/plugins block dependent user-session tests |
| Antigravity CLI (`agy`) | `1.5.1` full native run; `1.5.2` targeted rules/commands/plugins and AP integration | Real provider through the local system proxy; schema-checked model input, exact-file/tool permissions, independent hook events and nonce. Audited Otty observational hooks retained; this is not a hook-free baseline |

Native and shared fixtures were different physical files with independent names and markers, coexisting in real user roots and disposable Git projects. A body marker was not placed in the task prompt. Missing markers support a negative observation only when the corresponding positive control succeeds. No model self-report, directory existence, or MCP handshake alone proves context injection or tool execution.

Codex/Claude local responders test the real client's assembly and execution paths, not how reliably a live model follows natural-language instructions. Qoder body evidence excludes assistant echoes. agy input decoding excludes generated responses and debug/configuration fields. Raw requests, credentials, unrelated configuration, and personal absolute paths are not published here; paths in the family pages use `~` and `<project>` for the recorded user and project roots.

## Skills

| Client | User scope | Project scope |
| --- | --- | --- |
| Codex CLI `0.167.0` | `.codex/skills` and `.agents/skills` both discovered and body-expanded | Both roots discovered and body-expanded; AP shared output also consumed |
| Claude Code `2.1.318` | `.claude/skills` discovered/expanded; `.agents/skills` not observed with native positive control | Same bounded result; AP shared output also not observed |
| Qoder CLI `1.1.81` | `.qoder/skills` and `.agents/skills` both discovered; body tests blocked by existing extensions | Both discovered and invoked; body verified in same-session supplementary input linked to a successful Skill result. Native and shared AP artifacts also passed |
| agy | In `1.5.1`, `.gemini/config/skills`, `.gemini/antigravity-cli/skills`, and `.gemini/skills` discovered/expanded; `.agents/skills` not observed | `.agents/skills` and `.agent/skills` discovered/expanded in `1.5.1`; native/shared AP outputs confirmed again in `1.5.2` |

User-scope paths above are relative to `~`; project paths are relative to `<project>`. Qoder IDE's earlier positive user reports remain separate and have not been agent-reproduced. No result establishes the native-root-absent fallback, all collision priorities, or every refresh mechanism. See [the path and observation tables](./skills.md#cross-tool-discovery-audit).

The current [location policy](../../src/util/skill-location-policy.ts) still labels Qoder CLI shared discovery unknown, defaults to native, and rejects `--target qodercli --shared`. That code has not been changed by this documentation update. The existing `agents` writer can produce the tested shared layout using an explicit scope; the evidence/policy mismatch is tracked in [research](./research.md).

## Memory

Codex and Claude did not include user or project `.agents/AGENTS.md` markers with their native instruction positive controls present. Qoder's project shared file was not observed while root `AGENTS.md` loaded; its user case was blocked. agy `1.5.1` did not include user `~/.agents/AGENTS.md`, but included project `.agents/AGENTS.md` and `.agents/GEMINI.md` markers in decoded input. These agy memory cases were not all rerun on `1.5.2`.

These findings concern instruction files, not `.agents/agents`, automatic memory stores, or a generic shared configuration root. See [memory](./memory.md) for native alternatives.

## Rules

Codex automatic policy loading, explicit `execpolicy check`, and actual tool enforcement were tested separately. In `0.167.0`, two native runtime assertions failed, one per scope: an owned forbidden command was denied in plain form but executed with shell-quoted executable/path. Allowed controls returned the same expected argv. This bounded sample remains a failure; it does not establish a general bypass or prove all policy semantics.

Claude always-on and matching/nonmatching Read rules were checked in actual requests. Qoder project rules produced `InstructionsLoaded` events and matched trigger paths; the AP rule-context observer is still missing, so loading is not represented as captured model-input body.

agy `1.5.2` model-decision selection succeeded with an independent task description, autonomous exact-file read, hook receipt, TOOL-source nonce, and rule body in input. The glob hit/miss tests also proved the file read, but the conditional body did not appear. AP glob integration stays inconclusive because its native conditional positive control also lacked the body. This does not establish global non-support for glob rules. See [rules](./rules.md).

## MCP

All four project AP integrations observed native discovery/connection and an actual owned tool call with a server-side record and independent return nonce. Native tests distinguish configured discovery, `initialize/tools/list`, isolated execution, and absent-source controls; blocked user cases remain separate.

agy's earlier direct model request failed even when local MCP initialization worked. Through the local system HTTP(S) proxy, real model requests and tool calls succeeded. Proxy variables and auto-update disabling were child-process-only. Strict isolated MCP execution does not prove the unchanged default session's interactive authorization behavior, every transport, or remote-service authentication. See [MCP](./mcp.md).

## Commands

Codex `0.167.0`'s original TUI accepted `/pwd` and precisely rejected both the owned command and legacy `/prompts:` spelling. This held for native/shared user/project fixtures and the unchanged AP artifact, with zero provider requests. Combined with the version-specific retirement evidence linked in [commands](./commands.md), eight native and two integration requirements are not-applicable. Built-in slash commands are not retired by this finding, and the AP artifact was not converted into a skill to manufacture success.

Claude native command bodies, arguments, disabled behavior, refresh, and same-name selection were exercised; shared command candidates were not observed. Qoder project native command preprocessing, arguments, refresh, and same-name selection were exercised; shared candidates were not observed and dependent user sessions were blocked. agy command-directory observations remain inconclusive without a command-family positive control; slash-invoked skills cannot supply that control.

## Agents

Codex's standalone AP TOML agent produced a linked child ID and child request containing its body. Claude's AP `--agent` selection put the body in the actual request; separate handwritten native project tests produced child-dispatch evidence. These are different observations and do not establish AP Claude child dispatch. Qoder's paired Agent delegation result does not establish a captured child prompt. agy `--agent` body inclusion does not establish an independent child execution.

Resource-bundled Codex `<name>/agent.toml` discovery remains unverified; the product bundle roundtrip is only a writer check. See [agents](./agents.md) and research item R8.

## Hooks

Owned recorder events and controlled tool allow/deny effects are distinguished from hook catalog entries. Codex project runtime testing first disabled unrelated commands, rechecked the catalog, and set a temporary thread hook-trust override. User hook observers are not complete. Claude/Qoder native user scenarios blocked by pre-existing extensions remain blocked; their isolated project successes are not unchanged-user-session successes. agy lifecycle/precise-file guard receipts do not establish every event or matcher. See [hooks](./hooks.md).

## Plugins

Manifest/catalog discovery, explicitly selected local packages, component loading, and installation/activation are separate. In particular, Qoder `--plugin-dir` tests do not establish automatic scanning of a native/shared root. agy `1.5.2` project plugin discovery remains inconclusive: a global-only catalog and a user positive control cannot disprove project loading. Codex activation and other missing observers remain in the denominator. See [plugins](./plugins.md).

## Settings

The probes exercise selected effective configuration and observable effects, including Claude's owned environment value, Qoder's agent tool-set change, and agy's explicit `--settings` slash-disable override. agy's explicit flag does not prove discovery of a `.agents/settings` file, even when a fixture row carries a user/project label. These samples do not establish full cross-scope precedence or every settings source. See [settings](./settings.md).

## Workflows

The AP layer tests explicit legacy-workflow-to-skill migration and rejected retired writes. It does not prove legacy workflow execution. agy retirement conclusions rely on the dated vendor boundary linked in [workflows](./workflows.md); current skill slash expansion is a separate mechanism. Unimplemented client workflow observers are retained as missing rather than silently passed.

## Run provenance

Run IDs identify sanitized local JSON/Markdown receipts under the ignored `.client-probe-reports/` directory. Those private files are not required links in this reference. This page retains the shareable findings and the [harness](../../scripts/client-probes/README.md) provides reproduction commands.

| Run ID | Adopted evidence | Superseded or excluded portion |
| --- | --- | --- |
| `22774cb18b` | Full 284-product / 42-project-integration run | Its two Codex command blocks are replaced by `1b58fbca24` |
| `1b58fbca24` | Final Codex commands: 57 product observed, eight native and two integration not-applicable; exit 0 | Does not rerun other resource families |
| `7d8dde39f2` | Codex/Claude full native observations, including the two policy failures | Its Qoder portion and earlier incomplete MCP/commands stages are superseded |
| `f034b58631` | Codex/Claude MCP follow-up stages | Earlier commands blocks superseded by `1b58fbca24` |
| `ab0ac3c7aa` | Qoder full native run | Project rules/MCP applicability and skill body gaps superseded by the following two runs |
| `1ce75958b9` | Qoder project rules/MCP stage follow-up | Skill body gaps superseded by `1995e57b93` |
| `1995e57b93` | Qoder project skills: six discovery/invocation/body requirements resolved | No user-body or IDE inference |
| `dbda7c6f7a` | agy `1.5.1` full native evidence | Command-directory and project-plugin negative conclusions are withdrawn; use `ca1b21e027` |
| `ca1b21e027` | agy `1.5.2` targeted rules/commands/plugins | Does not upgrade all earlier `1.5.1` scopes to `1.5.2` evidence |

The mixed-version run `1c9f97e7a4` detected an agy `1.5.1` → `1.5.2` update and is invalid as a stable-version observation. Earlier failed transport and terminal-input diagnostics are not current client support findings. Overlapping reruns must not be summed as independent coverage.

## Reproduction and cleanup

```sh
# Read-only full plan; no installed client or fixture mutation
bun run test:clients --plan --all --layer product,native,integration --scope user,project

# AP output plus the four installed CLI consumers
bun run test:clients --layer integration --target codex,claude,qodercli,agy

# Native tests in real user roots and disposable projects; serial clients
bun run test:clients --target codex,claude,qodercli,agy --scope user,project --allow-user-fixtures

# agy process-only proxy selection; macOS defaults to system
bun run test:clients --target agy --proxy system
```

The final code validation was `bun test`: 881 passed, zero failed, 88 files, 5,320 assertions. This suite does not start installed AI clients; its success is separate from the live native failures and unresolved requirements above. `git diff --check` passed.

A read-only cleanup audit covered 48 run receipts, 1,465 recorded removed paths, and 46 known temporary roots. No recorded path/root, owned configuration marker, usage counter, client process, or global lock remained. Shared diagnostic logs are outside byte-for-byte rollback. See the [cleanup/recovery boundaries](../../scripts/client-probes/README.md#清理与隐私); normal cleanup removes fixtures and captured private bodies while retaining sanitized reports. This documentation update starts no further client experiments.
