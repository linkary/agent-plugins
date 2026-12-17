---
name: agent-plugins-video
description: Update and render this repository's promotional video and README MP4/GIF using the existing Remotion scaffold and verified CLI demonstrations. Use for agent-plugins video content, scene, or generation workflow changes.
---

# agent-plugins promotional video

Maintain the existing `video/` Remotion project and `assets/intro.mp4` / `assets/intro.gif`. Resolve the repository from this skill's location or the current checkout; do not assume a machine-specific absolute path. Read [video/README.md](../../../video/README.md) for commands, scene ownership, and validation.

## Content and evidence

- Use the current README, `docs/reference/`, `src/util/cli-defs.ts`, registered adapters, and `src/util/skill-location-policy.ts` to choose the story. Run `bun run prepare:content` in `video/` to regenerate facts and real command output before changing demonstrations. Do not hand-edit generated JSON or invent terminal success lines.
- The capture script launches the real CLI in temporary fixtures. `HOME`, `APG_HOME`, and `CODEX_HOME` must be set before launching each child: changing `HOME` in an existing Bun process does not isolate `os.homedir()`. Keep captures local; never sync or migrate the user's installed skills to record a demo.
- Keep shared skills discovery scoped to the named client/product. `agents` is a skills-only writer. Skills share one location policy across sync, collect, management, and migrate; `--native` is the current supported root, and `--legacy` is collect-only. Unsupported or unknown `--shared` requests reject before mutation. Preserve Qoder scope evidence limits and Cursor Cloud's native requirement.
- Commands remain available for supported clients. Antigravity's retired workflow writes use `commands migrate` followed by skills sync; this does not mean all commands are deprecated. Other resource families keep their own native formats and support boundaries.

## Update and render

Keep the existing English, dark terminal style unless the user requests a different audience or format. Prefer clear product benefits and a few readable operations over exhaustive compatibility tables. Shorten captured output by selecting lines, without changing their meaning; normalize only fixture paths and volatile backup identifiers. Keep a reading pause after each complete terminal script.

Reuse scene components and the shared timeline in `IntroVideo.tsx`. Animate with Remotion frame APIs rather than CSS animation. Verify terminal scripts fit their scene duration and viewport. If adding fonts or assets, keep rendering reproducible and document the dependency.

From the repository root run `bun run video:validate`, inspect representative stills, then `bun run video:build`. The build validates both staged outputs before replacing README assets. Inspect frames near each scene's completion and confirm text remains legible at the GIF's width. Use the installed Remotion/FFmpeg tools; `video/README.md` explains dependency installation if needed.

Report changed content, generated artifacts, and validation results. Updating local assets is within this workflow; committing or publishing follows the user's instructions.
