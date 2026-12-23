# Quickstart Guide

Get started with TautKit in under two minutes—locally, offline, and reversibly.

## Prerequisites

- **Node.js `>= 18.0.0`** (tested on Node 18, 20, and 22 across Linux, macOS, and Windows)
- **Git** (optional; required only for `tautkit diff` without `--file`/stdin and `tautkit handoff`)

## 1. Running TautKit

### From a Local Clone (Current Pre-Publish Workflow)

Until `tautkit` is published to the npm registry, clone the repository and build locally (do **not** install globally):

```bash
npm ci
npm run build
```

Then run the CLI from your target project directory:

```bash
node /path/to/tautkit/bin/tautkit.js --help
```

> **Note on `npx tautkit`:** Once `tautkit@0.1.0` is published to npm, you will be able to run `npx tautkit init` directly in any repository. Until publication, replace `tautkit` in commands below with `node /path/to/tautkit/bin/tautkit.js`.

## 2. Preview Before Writing (`--dry-run`)

Always preview what TautKit will create or merge without modifying a single file:

```bash
tautkit init --dry-run
```

By default, `tautkit init`:
- Uses **project-local scope** (`--scope local`) — never touches your home directory unless you explicitly pass `--scope global --yes`.
- Auto-detects existing agent directories/files (`.claude/`, `CLAUDE.md`, `.cursor/`, `.gemini/`, `.windsurf/`, `.codex/`, `.agent/`, Copilot-specific `.github/copilot-instructions.md` or `.github/skills/`), falling back to universal `.agents/skills/` + `AGENTS.md`.
- Installs only the **5 `core` skills** (`context-budget`, `minimal-diff`, `smart-debug`, `verify-before-done`, `repo-nav`) to keep context overhead minimal.

## 3. Initialize & Verify

Install into the current project:

```bash
tautkit init
```

If `AGENTS.md` or `CLAUDE.md` already exists, TautKit:
1. Saves an exact byte-for-byte backup with its SHA-256 hash inside `.tautkit/backups/`.
2. Inserts a compact managed block strictly inside `<!-- tautkit:start -->` and `<!-- tautkit:end -->` markers without touching any of your existing lines.
3. Records every tracked file in `.tautkit/manifest.json`.

Check installation status and verify checksums:

```bash
tautkit status
tautkit doctor
```

## 4. Manage Skills Selectively

List all available and installed skills with byte sizes and token estimates:

```bash
tautkit list
```

Install optional `extended` skills on demand (`smart-plan`, `project-memory`, `lean-review`):

```bash
tautkit install smart-plan lean-review
```

Target specific platforms explicitly:

```bash
tautkit init --platform agents,claude,cursor
```

Safely update installed skills later (skips any skill files you customized unless you pass `--force`, which backs up your edits first):

```bash
tautkit update --dry-run
tautkit update
```

## 5. Use Deterministic Local Context Utilities

All utilities run **100% offline** with **zero runtime dependencies**:

```bash
# 1. Build a compact repository tree + exported symbols map (skips .env/keys & lockfiles)
tautkit map . --depth 3 --budget 1800

# 2. Rank the most relevant files for a coding task
tautkit select "jwt refresh token middleware" --max-files 6

# 3. Summarize git diff while collapsing noisy lockfiles
tautkit diff --max-lines 120
tautkit diff --staged

# 4. Trim noisy CI/build logs without losing errors or stack traces
npm run build 2>&1 | tautkit trim --max-lines 120

# 5. Extract only failing tests, diffs, and stack frames
npm test 2>&1 | tautkit failures

# 6. Measure context size against a token budget
tautkit budget src/index.ts src/types.ts --limit 4000

# 7. Detect duplicate context blocks across files or logs
tautkit dedup log1.txt log2.txt --min-lines 6

# 8. Generate a bounded Markdown session handoff
tautkit handoff --note "Finished auth middleware; run integration tests next"

# 9. Manage explicit local project memory (rejects secrets automatically)
tautkit memory add "Node 18 CI requires compiling tests via tsc before node --test"
tautkit memory list
```

Every command also supports `--json` for structured machine-readable output.

## 6. Run the Reproducible Benchmark Suite

Verify real local context reduction, signal retention, and security exclusions on your own machine:

```bash
npm run benchmark
```

## 7. Revert Cleanly (`uninstall`)

Preview and revert everything TautKit installed:

```bash
tautkit uninstall --dry-run
tautkit uninstall
```

- Pre-existing `AGENTS.md` / `CLAUDE.md` files are restored **byte-for-byte** (or only the TautKit marker block is removed if you added new content outside the markers after installation).
- Installed skills, empty TautKit-created directories, and `.tautkit/` metadata are removed cleanly.
- Pass `--keep-memory` if you want to keep `.tautkit/memory.json`.
