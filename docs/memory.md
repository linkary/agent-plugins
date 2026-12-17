# Lessons

## Reference overview

- Use the user's selected targets as rows and resource families as columns in the supplied order. Keep paths and loading caveats inside cells with `<br/>`.
- Do not reintroduce removed targets in the overview narrative. Keep their historical test records in `docs/reference/validation.md`.

**Why:** The overview must match the requested schema and target selection.

## Discovery evidence

- Distinguish user `~/.agents/` discovery from project discovery and general feature support. Keep CLI, IDE, and SDK results separate.
- When asked for local tests, inventory installed products and run their actual executables. Documentation and previous receipts do not replace a fresh run.
- Record exact versions, launch conditions, native positive controls, observation stages, blocked cases, and cleanup. Keep discovery, body loading, and execution distinct.
- Failed controls or absent markers do not establish universal non-support. Installation and catalog discovery do not establish authenticated customer usability.
- Update only claims supported by the new evidence. Preserve historical results and identify untested products.

**Why:** Results apply only to the tested product, version, scope, and stage.

## Client probe safety

- Before launch, verify a supported process-only way to disable self-updates. Stop if suppression cannot be established; retain fail-closed version gates.
- Verify the actual client workspace. Relocated `HOME`/XDG and a disposable cwd do not guarantee installation or workspace isolation.
- Record package version and entry hash before/after each run. Report unintended installation changes immediately and ask before downgrading.

**Why:** An isolated client probe can still replace a global package or select an existing workspace.
