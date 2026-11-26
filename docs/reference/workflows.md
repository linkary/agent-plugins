# Workflows Reference

Reviewed: 2026-11-06

“Workflow” is a product concept, not a universal filesystem family. Generic `~/.agents/workflows` discovery is unverified. Antigravity explicitly retires its old workflow-file loader; use the [support definitions](./index.md#support-labels) and its supported skills replacement. Other reusable-task alternatives are in [skills](./skills.md) and [commands](./commands.md).

| Target / primary source | Feature support / mechanism | Shared workflow discovery | Repo Support | Format | Alternative / limits | Reliability |
| --- | --- | --- | --- | --- | --- | --- |
| [Antigravity](https://antigravity.google/docs/migration/workflows-to-skills) | unsupported (officially retired legacy workflow files); skills supported | project legacy loader retired; user shared loader unverified | partial (legacy import/migration; retired writes rejected and CLI-tested) | package (replacement skills) | Use App `/migrate-workflows` or `ap commands migrate <name> -t antigravity`; sync the resulting skill with explicit scope; [validation boundary](#validation-and-agent-reproduced-observations) | High for official retirement/migration |
| Other repo vendor targets | Use the supported skills/commands mechanism for the named client | unverified as a generic directory | unsupported (no workflow sync family) | — | Use the [skills](./skills.md) or [native commands](./commands.md) route; choose the client-specific format | See linked family pages |
| Agentskills (`agents` target) | not applicable (skills writer) | unsupported for workflow files | unsupported for workflow files | — | Convert the reusable task into a skill, then use `ap skills sync -t agents` with explicit scope | Low |

## Validation and agent-reproduced observations

The **2026-11-06** [validation record](./validation.md#workflows) separates the retired interface from its replacement:

| Layer / tested version | Result | Evidence boundary |
| --- | --- | --- |
| Antigravity vendor contract, rechecked 2026-11-06 | Legacy workflow indexing/execution is retired after 2026-10-19 | The agy 1.5.1 workflow cases are `not-applicable` **on official-documentation evidence**. The observer does not create workflow fixtures or claim a live rejection; this is not an agent-reproduced directory-discovery result. |
| AP 0.5.0 product CLI | Antigravity command sync actually rejected retired writes; central command-to-skill migration and source preservation were exercised | These are repository operations using isolated `APG_HOME` and project fixtures. They do not validate Antigravity's App `/migrate-workflows` UI or establish legacy client loading. |
| agy CLI 1.5.1 / 1.5.2 skill replacement | 1.5.1 loaded and expanded current native user/project skills; 1.5.2 consumed AP-produced project `.agents/skills/<name>/SKILL.md` and its body | This is `agent-reproduced` skill behavior, recorded under [skills](./skills.md). It does not reactivate workflow files or prove that every legacy frontmatter field survives conversion. |
| Other clients / surfaces | No generic workflow-directory loader established by this run | Use each client's skills or commands contract. GUI/IDE workflow migration and additional legacy-entry observers remain unverified; a missing observer is not a vendor rejection. |

The tested fixtures used regular files without directory aliases; native skill consumption and AP product operations were cleaned independently. Original absolute paths remain in private receipts, while this page uses normalized user/project roots. There is no standalone `ap workflows` family, and neither `ap hooks`, `ap plugins` nor `ap settings` was inferred from these tests.

## Google Antigravity

- Shared .agents support: `unsupported` for retired Antigravity project workflow files; `unverified` for user `~/.agents/workflows`. Current project skills are supported as a separate replacement.
- Format: package for skills; markdown for legacy workflows.
- Reliability: High for the official migration contract.
- Evidence status: `official` for retirement and migration; `repo-only` for legacy import paths; `agent-reproduced` for the bounded product/skill cases above.
- Sources: [Antigravity workflow migration](https://antigravity.google/docs/migration/workflows-to-skills); [current skills](https://antigravity.google/docs/skills); [repo adapter](../../src/targets/adapters/antigravity.ts), [sync exclusion](../../src/targets/adapters.ts) and [central migration](../../src/commands/commands/migrate.ts).

Official documentation says legacy workflows stop being indexed or executable after **2026-10-19**. This review is later than that cutoff. The `/migrate-workflows` mechanism converts legacy files into skill packages, which can still be invoked by slash command.

<a id="antigravity-workflows-local"></a>
### Local path

- Current: `<project>/.agents/skills/<name>/SKILL.md`.
- Deprecated official workflows: `<project>/.agents/workflows/<name>.md`.
- Repo legacy command collection reads older `<project>/.agent/workflows`; command synchronization rejects new writes.

<a id="antigravity-workflows-global"></a>
### Global path

- App / IDE current skills: `~/.gemini/config/skills/<name>/SKILL.md`; CLI skills use the paths recorded in [skills](./skills.md#antigravity-skills-global).
- Deprecated official workflows: `~/.gemini/config/workflows/<name>.md`.
- Repo legacy command collection reads `~/.gemini/antigravity/global_workflows`; command synchronization rejects new writes.

These legacy paths are import/removal locations, not a current functioning workflow interface. The repo has no standalone `ap workflows sync` command; `ap commands migrate` creates central skill packages without deleting the source commands.

### Alternatives and limits

1. In the Antigravity App, run `/migrate-workflows` when the native migration discovers the legacy files; this native migration was not exercised by the CLI tests. For the repo's older `.agent/workflows` / `global_workflows`, collect the chosen command with `ap commands collect <name> -t antigravity --scope local` / `--scope global`, then preview and run `ap commands migrate <name> -t antigravity`.
2. Create `<name>/SKILL.md` with the required skill metadata and reusable workflow instructions. Retain only frontmatter supported by Antigravity's current skills mechanism.
3. Place the converted package in `.agents/skills/<name>` for projects, `~/.gemini/config/skills/<name>` for App/IDE users, or `~/.gemini/antigravity-cli/skills/<name>` for CLI users. Use `ap skills sync <name> -t antigravity` with `--scope local`, or `--scope global --surface app|ide|cli` for the selected user surface.

A converted skill can be imported into central storage and synchronized to a project's shared skill root:

```bash
ap skills add /path/to/converted-skill
ap skills sync <name> --target agents --scope local
```

This does not reactivate legacy workflow indexing. `ap commands sync -t antigravity` fails with migration guidance; use the skills route instead. See [commands](./commands.md#google-antigravity) for the full central migration recipe and metadata-loss behavior.
