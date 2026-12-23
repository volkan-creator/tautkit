# Changelog

All notable changes to TautKit will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-23

### Added
- **Portable Agent Skills (`skills/`)**: Concise, progressive-disclosure skills following the Agent Skills standard (`SKILL.md` + optional `references/`) with a verified `skills/registry.json` manifest and `evals/scenarios.json` activation/non-activation evaluation suite.
- **Zero-Dependency CLI & Safe Installer (`bin/tautkit.js`, `src/cli/`, `src/installer/`, `src/adapters/`)**:
  - Commands: `init`, `install`, `list`, `status`, `doctor`, `update`, `uninstall`, and `benchmark`.
  - Project-local default installation with opt-in `--scope global`, `--dry-run` simulation, SHA-256 manifest verification, automatic backups prior to edits, marker-scoped config merging (`<!-- tautkit:start -->` / `<!-- tautkit:end -->`), idempotent re-runs, path-traversal protection, and reversible uninstall.
  - Platform adapters for universal `AGENTS.md` / `.agents/skills/` plus documented official-path adapters for Claude Code, OpenAI Codex, Google Antigravity, Cursor, Gemini CLI, GitHub Copilot, and Windsurf.
- **Deterministic Offline Context Utilities (`src/utils/`)**:
  - `map` (`repo-map`): Compact repository tree and top-level symbol index with `.gitignore` support and secret-file exclusions.
  - `select` (`file-select`): Deterministic query-ranked relevant file selection within token budgets with secret-file exclusions.
  - `diff` (`diff-summary`): Unified git diff summarizer that collapses noisy lockfiles while retaining hunk headers and key changes.
  - `trim` (`log-trim`): ANSI/spinner stripping and repeated-line collapsing while preserving errors, stack traces, diagnostics, and summaries.
  - `failures` (`test-failures`): Multi-framework test failure extractor (Node `node:test`, Jest, Vitest, Pytest, Go `go test`, Cargo `cargo test`, generic traces).
  - `dedup`: Normalized block hashing to detect duplicate or near-duplicate context chunks.
  - `budget`: Byte, character, line, word, and explicitly labeled heuristic token estimation (plus optional exact BPE counting via dev-only tokenizer in benchmarks).
  - `handoff`: Bounded, offline Markdown session handoff generator from local git state.
  - `memory`: Explicit user-controlled `.tautkit/memory.json` notes with secret-pattern rejection and untrusted-data framing.
- **Reproducible Benchmarks (`benchmarks/`)**: Deterministic synthetic fixtures measuring raw vs. processed size, heuristic estimates, exact BPE tokens (when dev tokenizer is present), critical-signal retention scores, secret-exclusion checks, runtime, and skill/install overhead.
- **Quality & Governance**: Node built-in `node:test` test suite covering skills, utilities, security invariants, and sandboxed end-to-end installer flows; cross-platform GitHub Actions CI matrix (Linux/macOS/Windows × Node 18/20/22); security policy, contribution guide, and documentation.
