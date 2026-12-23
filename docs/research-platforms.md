# Platform Research: Coding Agent Skill & Instruction Paths

> Research verified against official documentation and local host configuration.
> Last verified: 2026-12-23.

## Methodology & Verification Honesty

TautKit distinguishes three verification tiers so documentation never overclaims compatibility:

1. **Sandbox-tested (`sandbox-tested`)**: Directory structure, marker-based merging, backup creation, idempotent re-install, and byte-for-byte uninstall are verified in automated CI tests across Linux, macOS, and Windows.
2. **Locally verified host (`locally-verified-host`)**: File paths and loading semantics were additionally verified against the host agent's installed documentation on the development machine.
3. **Documented official-path adapter (`documented-official-path`)**: Target paths, file extensions, and frontmatter requirements were verified from official vendor documentation, and the generated filesystem layout is verified in CI sandboxes — **not** runtime-tested inside the proprietary host application.

---

## Verified Adapter Path Matrix

| Platform ID | Tool | Project-Local Skills Path | Global Skills Path (Opt-in) | Project Instruction File | Global Instruction File | Auto-Detect Signals | Verification Level |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `agents` | Universal (Agent Skills + AGENTS.md) | `.agents/skills/<id>/SKILL.md` | `~/.agents/skills/<id>/SKILL.md` | `AGENTS.md` | *(none)* | `.agents/` or `AGENTS.md` (also default fallback) | `sandbox-tested` |
| `claude` | Anthropic Claude Code | `.claude/skills/<id>/SKILL.md` | `~/.claude/skills/<id>/SKILL.md` | `CLAUDE.md` | `~/.claude/CLAUDE.md` | `.claude/` or `CLAUDE.md` | `documented-official-path` |
| `codex` | OpenAI Codex | `.agents/skills/<id>/SKILL.md` | `~/.agents/skills/<id>/SKILL.md` | `AGENTS.md` | `~/.codex/AGENTS.md` | `.codex/` | `documented-official-path` |
| `antigravity` | Google Antigravity | `.agents/skills/<id>/SKILL.md` | `~/.gemini/config/skills/<id>/SKILL.md` | `AGENTS.md` | *(none)* | `.agent/` | `locally-verified-host` |
| `cursor` | Cursor | `.cursor/skills/<id>/SKILL.md` | `~/.cursor/skills/<id>/SKILL.md` | `.cursor/rules/tautkit.mdc` | *(none)* | `.cursor/` or `.cursorrules` | `documented-official-path` |
| `gemini` | Gemini CLI | `.gemini/skills/<id>/SKILL.md` | `~/.gemini/skills/<id>/SKILL.md` | `GEMINI.md` | `~/.gemini/GEMINI.md` | `.gemini/` or `GEMINI.md` | `documented-official-path` |
| `copilot` | GitHub Copilot | `.github/skills/<id>/SKILL.md` | `~/.copilot/skills/<id>/SKILL.md` | `.github/copilot-instructions.md` | *(none)* | `.github/copilot-instructions.md`, `.github/skills/`, or `.github/instructions/` | `documented-official-path` |
| `windsurf` | Windsurf (Cascade) | `.windsurf/skills/<id>/SKILL.md` | `~/.codeium/windsurf/skills/<id>/SKILL.md` | `.windsurf/rules/tautkit.md` | *(none)* | `.windsurf/` or `.windsurfrules` | `documented-official-path` |

### Important Path Deduplication Note

Several platforms intentionally converge on the Agent Skills open standard (`.agents/skills/<id>/SKILL.md` and `AGENTS.md`):
- `agents`, `codex`, and `antigravity` share `.agents/skills/<id>/SKILL.md` and `AGENTS.md` in project-local scope.
- `cursor`, `gemini`, and `copilot` also document `.agents/skills/` as a secondary/cross-tool discovery path alongside their native directories.

When multiple platforms resolve to the same target file path during `tautkit init` or `tautkit install`, the installer deduplicates writes by normalized relative path, writes or merges the file exactly once, and records all owning platform IDs in `.tautkit/manifest.json`.

---

## Per-Platform Official Documentation Findings

### 1. Universal Agent Skills Open Standard & `AGENTS.md` (`agents`)
- **Official sources:**
  - Agent Skills Specification: `https://agentskills.io/specification`
  - `AGENTS.md` Convention: `https://agents.md/`
- **Conventions:**
  - Skill folder structure: `<skills-dir>/<skill-name>/SKILL.md` with optional `references/`, `scripts/`, and `assets/` subdirectories.
  - Required `SKILL.md` YAML frontmatter: `name` (lowercase alphanumeric and hyphens, <= 64 chars, matching directory name) and `description` (<= 1024 chars explaining capability and trigger criteria). Optional fields: `license`, `compatibility`, `metadata` (string key-value map), `allowed-tools`.
  - Progressive disclosure: agents load only `name` and `description` at session startup and read the full `SKILL.md` body (and linked `references/`) only when triggered.
  - `AGENTS.md` sits at the repository root as plain Markdown without YAML frontmatter for standing repository guidance.
- **Verification status:** Open specification verified from official docs; file operations verified in sandbox CI tests.

### 2. Anthropic Claude Code (`claude`)
- **Official sources:**
  - Claude Code Skills: `https://code.claude.com/docs/en/skills`
  - Claude Code Memory / `CLAUDE.md`: `https://code.claude.com/docs/en/memory`
- **Conventions:**
  - Project-local skills: `.claude/skills/<skill-name>/SKILL.md`
  - Personal/global skills: `~/.claude/skills/<skill-name>/SKILL.md`
  - Persistent repository instructions: `CLAUDE.md` (project root) and `~/.claude/CLAUDE.md` (user-level).
  - Skills support progressive disclosure (only `name`/`description` loaded upfront; body loaded on automatic relevance match or explicit `/<skill-name>` slash invocation). Legacy `.claude/commands/` has been unified into `.claude/skills/`.
- **Verification status:** Documented official-path adapter (not runtime-tested inside Claude Code).

### 3. OpenAI Codex (`codex`)
- **Official sources:**
  - Codex Skills: `https://developers.openai.com/codex/skills`
  - Codex `AGENTS.md` Guide: `https://developers.openai.com/codex/guides/agents-md`
  - OpenAI Codex Repository: `https://github.com/openai/codex`
- **Conventions:**
  - Project-local skills: `.agents/skills/<skill-name>/SKILL.md` (discovered walking from CWD up to repository root).
  - User/global skills: `~/.agents/skills/<skill-name>/SKILL.md`.
  - Persistent instructions: `AGENTS.md` (and `AGENTS.override.md`) at project root / subdirectories; user-level global instructions at `~/.codex/AGENTS.md`.
- **Verification status:** Documented official-path adapter (not runtime-tested inside OpenAI Codex).

### 4. Google Antigravity (`antigravity`)
- **Official sources:**
  - Antigravity Official Site: `https://antigravity.google`
  - Local built-in customization guide verified on host machine: `~/.gemini/antigravity/builtin/skills/agy-customizations/SKILL.md` and `docs/skills.md`
- **Conventions:**
  - Workspace skills: `.agents/skills/<skill-name>/SKILL.md` (default) with backward compatibility for `.agent/skills/<skill-name>/SKILL.md`.
  - Workspace rules: `AGENTS.md`, `GEMINI.md`, and `.agents/rules/*.md`.
  - Global skills: `~/.gemini/config/skills/<skill-name>/SKILL.md` (host also discovers `~/.agents/skills/`).
  - Progressive disclosure: only `name` and `description` are injected at startup; full `SKILL.md` and `references/` load on demand.
- **Verification status:** Locally verified host customization docs on development machine + sandbox-tested in CI.

### 5. Cursor (`cursor`)
- **Official sources:**
  - Cursor Agent Skills: `https://cursor.com/docs/context/skills`
  - Cursor Rules: `https://cursor.com/docs/context/rules`
- **Conventions:**
  - Project-local skills: `.cursor/skills/<skill-name>/SKILL.md` (Cursor also scans `.agents/skills/`).
  - Global/user skills: `~/.cursor/skills/<skill-name>/SKILL.md` (also scans `~/.agents/skills/`).
  - Project rules: `.cursor/rules/*.mdc` — **must use `.mdc` extension** with YAML frontmatter (`description`, optional `globs`, `alwaysApply`). Plain `.md` files in `.cursor/rules/` are ignored by Cursor's rules engine.
  - Cursor also supports plain `AGENTS.md` without frontmatter.
  - To minimize always-on token overhead, TautKit's `.cursor/rules/tautkit.mdc` sets `alwaysApply: false` with a concise `description` so Cursor only applies it when relevant, while skills in `.cursor/skills/` load progressively.
- **Verification status:** Documented official-path adapter (not runtime-tested inside Cursor IDE).

### 6. Gemini CLI (`gemini`)
- **Official sources:**
  - Gemini CLI Skills: `https://geminicli.com/docs/cli/skills`
  - Gemini CLI Repository: `https://github.com/google-gemini/gemini-cli`
- **Conventions:**
  - Workspace skills: `.gemini/skills/<skill-name>/SKILL.md` (also supports `.agents/skills/`, which takes precedence over `.gemini/skills/` within the same scope).
  - User/global skills: `~/.gemini/skills/<skill-name>/SKILL.md` (and `~/.agents/skills/` alias).
  - Persistent instructions: `GEMINI.md` at project root and `~/.gemini/GEMINI.md` globally.
  - Uses progressive disclosure via `activate_skill` with user confirmation.
- **Verification status:** Documented official-path adapter (not runtime-tested inside Gemini CLI).

### 7. GitHub Copilot (`copilot`)
- **Official sources:**
  - About Agent Skills: `https://docs.github.com/en/copilot/concepts/agents/about-agent-skills`
  - Repository Custom Instructions: `https://docs.github.com/en/copilot/how-tos/configure-custom-instructions/add-repository-instructions`
- **Conventions:**
  - Project-local skills: `.github/skills/<skill-name>/SKILL.md` (recommended; also supports `.agents/skills/` and legacy `.claude/skills/`).
  - Personal/global skills: `~/.copilot/skills/<skill-name>/SKILL.md` (also supports `~/.agents/skills/`).
  - Repository-wide custom instructions: `.github/copilot-instructions.md`.
  - Auto-detection intentionally checks for `.github/copilot-instructions.md`, `.github/skills/`, or `.github/instructions/` rather than `.github/` alone, because almost every GitHub repository has `.github/workflows/` even when not using Copilot.
- **Verification status:** Documented official-path adapter (not runtime-tested inside GitHub Copilot).

### 8. Windsurf (`windsurf`)
- **Official sources:**
  - Windsurf Cascade Skills: `https://docs.windsurf.com/windsurf/cascade/skills`
  - Windsurf Rules & Memories: `https://docs.windsurf.com/windsurf/cascade/memories`
- **Conventions:**
  - Workspace skills: `.windsurf/skills/<skill-name>/SKILL.md` (uses progressive disclosure).
  - Global skills: `~/.codeium/windsurf/skills/<skill-name>/SKILL.md`.
  - Workspace rules: `.windsurf/rules/*.md` with YAML frontmatter (`trigger: model_decision` + `description`), subject to a 12,000-character per-file guideline. Windsurf also reads root `AGENTS.md`.
  - Global rules live in `~/.codeium/windsurf/memories/global_rules.md` with a strict 6,000-character limit; TautKit intentionally does **not** touch `global_rules.md` during global install so it never consumes the user's global rule budget (global skills in `~/.codeium/windsurf/skills/` load progressively instead).
- **Verification status:** Documented official-path adapter (not runtime-tested inside Windsurf IDE).

---

## Safe Merging & Reversibility Rules Across All Platforms

1. **Managed marker blocks:** All instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`, `.cursor/rules/tautkit.mdc`, `.windsurf/rules/tautkit.md`) wrap TautKit-managed content strictly between:
   ```html
   <!-- tautkit:start -->
   ...
   <!-- tautkit:end -->
   ```
2. **Pre-modification backups:** Before any existing file is merged or overwritten, an exact byte-for-byte copy is saved in `.tautkit/backups/<timestamp>-<hash>/` with its SHA-256 checksum recorded in `.tautkit/manifest.json`.
3. **Byte-for-byte uninstall:** On `tautkit uninstall`:
   - If a merged file existed before install and has not been modified outside the TautKit marker block, the original backup is restored byte-for-byte (or, if the user edited outside the markers after install, ONLY the TautKit marker block is stripped while preserving all user edits!).
   - Files created solely by TautKit are removed (unless user-modified, in which case warnings are emitted or backups preserved).
   - Empty directories created by TautKit are cleaned up; pre-existing or non-empty user directories are never removed.
