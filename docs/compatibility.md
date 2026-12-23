# Platform Compatibility Matrix

TautKit targets the open [Agent Skills](https://agentskills.io/specification) standard and [`AGENTS.md`](https://agents.md/) convention alongside platform-specific path adapters for major AI coding agents.

## Honest Verification Tiers

We separate **automated filesystem/CI verification** from **host application runtime testing** so you know exactly what has been verified:

| Status Label | What It Means |
| :--- | :--- |
| **Tested in CI / Sandbox** | File layout, marker-scoped merges, backups, idempotent re-runs, checksum validation (`doctor`), and byte-for-byte `uninstall` are tested automatically across Linux, macOS, and Windows (Node 18, 20, 22). |
| **Locally Verified Host Docs** | Target paths and skill-loading conventions were also checked against the host tool's built-in documentation on a development machine, plus full CI sandbox testing. |
| **Documented Official-Path Adapter** | Target paths, extensions, and frontmatter were verified against official vendor documentation and tested in CI sandboxes — **not** runtime-tested inside the proprietary host application. |
| **Universal `AGENTS.md` Fallback** | Works with any agent that reads `AGENTS.md` and/or `.agents/skills/<id>/SKILL.md` without needing a vendor-specific adapter. |

## Adapter Matrix

| Platform ID | Tool / Ecosystem | Project-Local Skills Path | Global Skills Path (Opt-in) | Project Instruction File | Auto-Detect Trigger | Verification Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `agents` | Universal (`AGENTS.md` + Agent Skills) | `.agents/skills/<id>/SKILL.md` | `~/.agents/skills/<id>/SKILL.md` | `AGENTS.md` | `.agents/`, `AGENTS.md`, or default fallback | **Tested in CI / Sandbox** · Universal `AGENTS.md` fallback |
| `antigravity` | Google Antigravity | `.agents/skills/<id>/SKILL.md` | `~/.gemini/config/skills/<id>/SKILL.md` | `AGENTS.md` | `.agent/` | **Tested in CI / Sandbox** · **Locally Verified Host Docs** |
| `claude` | Anthropic Claude Code | `.claude/skills/<id>/SKILL.md` | `~/.claude/skills/<id>/SKILL.md` | `CLAUDE.md` | `.claude/` or `CLAUDE.md` | **Tested in CI / Sandbox** · **Documented Official-Path Adapter** (not runtime-tested in host app) |
| `codex` | OpenAI Codex | `.agents/skills/<id>/SKILL.md` | `~/.agents/skills/<id>/SKILL.md` | `AGENTS.md` | `.codex/` | **Tested in CI / Sandbox** · **Documented Official-Path Adapter** (not runtime-tested in host app) |
| `cursor` | Cursor | `.cursor/skills/<id>/SKILL.md` | `~/.cursor/skills/<id>/SKILL.md` | `.cursor/rules/tautkit.mdc` (`alwaysApply: false`) | `.cursor/` or `.cursorrules` | **Tested in CI / Sandbox** · **Documented Official-Path Adapter** (not runtime-tested in host app) |
| `gemini` | Gemini CLI | `.gemini/skills/<id>/SKILL.md` | `~/.gemini/skills/<id>/SKILL.md` | `GEMINI.md` | `.gemini/` or `GEMINI.md` | **Tested in CI / Sandbox** · **Documented Official-Path Adapter** (not runtime-tested in host app) |
| `copilot` | GitHub Copilot | `.github/skills/<id>/SKILL.md` | `~/.copilot/skills/<id>/SKILL.md` | `.github/copilot-instructions.md` | `.github/copilot-instructions.md`, `.github/skills/`, or `.github/instructions/` | **Tested in CI / Sandbox** · **Documented Official-Path Adapter** (not runtime-tested in host app) |
| `windsurf` | Windsurf (Cascade) | `.windsurf/skills/<id>/SKILL.md` | `~/.codeium/windsurf/skills/<id>/SKILL.md` | `.windsurf/rules/tautkit.md` | `.windsurf/` or `.windsurfrules` | **Tested in CI / Sandbox** · **Documented Official-Path Adapter** (not runtime-tested in host app) |

For full vendor documentation URLs and path-selection rationale, see [`docs/research-platforms.md`](./research-platforms.md).

## Path Deduplication & Shared Standard Paths

Several tools converge on the Agent Skills open standard (`.agents/skills/<id>/SKILL.md` and `AGENTS.md`):

- `agents`, `codex`, and `antigravity` share `.agents/skills/` and `AGENTS.md` in project-local scope.
- When you pass multiple platforms that resolve to the same path (for example `--platform agents,codex`), TautKit deduplicates writes, updates the file once, and records all owning platform IDs in `.tautkit/manifest.json`.
- GitHub Copilot auto-detection intentionally checks Copilot-specific paths (`.github/copilot-instructions.md`, `.github/skills/`, `.github/instructions/`) rather than `.github/` alone so standard CI repositories with `.github/workflows/` are not misclassified.

## Safe Merging & Uninstall Behavior Across All Adapters

- **Marker-scoped merges**: Every instruction file (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`, `.cursor/rules/tautkit.mdc`, `.windsurf/rules/tautkit.md`) places TautKit content strictly between `<!-- tautkit:start -->` and `<!-- tautkit:end -->`.
- **Automatic backups**: Pre-existing files are backed up with SHA-256 checksums under `.tautkit/backups/` prior to modification.
- **Reversible uninstall**: `tautkit uninstall` restores pre-existing files byte-for-byte (or removes only the TautKit marker block if you made additional edits outside the markers after installation).
- **Windsurf global rule budget protection**: Global installation (`--scope global`) writes skills to `~/.codeium/windsurf/skills/` and intentionally does **not** touch `~/.codeium/windsurf/memories/global_rules.md` to avoid consuming Windsurf's global character limit.

## OS & Node.js Runtime Support

- **Operating Systems**: Linux (`ubuntu-latest`), macOS (`macos-latest`), and Windows (`windows-latest`) — verified in GitHub Actions CI.
- **Node.js**: `>= 18.0.0` (tested on Node 18, 20, and 22 in CI).
- **Runtime Dependencies**: Zero (`"dependencies": {}`).
