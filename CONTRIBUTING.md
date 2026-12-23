# Contributing to TautKit

Thank you for your interest in contributing to TautKit. TautKit is an open-source, MIT-licensed toolkit providing portable AI coding agent skills and deterministic local context utilities.

## Design Principles

Every contribution must uphold these core principles:

1. **Zero Runtime Dependencies**: Production code in `src/` and `bin/` must rely exclusively on the Node.js standard library (`node:fs`, `node:path`, `node:crypto`, `node:child_process`, `node:util`, etc.) targeting Node.js >= 18. Development dependencies are limited to TypeScript tooling and optional benchmark verification tokenizers.
2. **Deterministic & Offline First**: Context utilities must run completely offline with predictable, reproducible outputs—no external API calls, no hidden LLM calls, and no telemetry.
3. **Signal Preservation Over Naive Compression**: Context utilities (`log-trim`, `test-failures`, `diff-summary`, `repo-map`, `file-select`) must preserve critical diagnostic signals (error codes, failing test names, assertions, stack traces, `file:line` pointers). Never strip root-cause evidence just to inflate compression percentages.
4. **Progressive Disclosure & Low Overhead**: Skills under `skills/<id>/SKILL.md` must stay compact so default installations add minimal context overhead. Put extended checklists and reference material in `skills/<id>/references/`.
5. **Reversible, Safe File Operations**: Installer commands must never silently overwrite user files. Existing files must be backed up prior to modification, merged only inside `<!-- tautkit:start -->` / `<!-- tautkit:end -->` markers, and cleanly restorable via `tautkit uninstall`.
6. **Honest Claims & Measured Benchmarks**: Never invent benchmark numbers or claim runtime verification for host coding agents that were not actually tested. Always distinguish local input-size/token reduction from actual provider API billing savings.

## Development Setup

Requirements:
- Node.js >= 18 (tested on Node 18, 20, and 22 across Linux, macOS, and Windows)
- npm

Install dev dependencies locally (do not install globally):

```bash
npm ci
```

Build, test, and run benchmarks:

```bash
npm run build
npm test
npm run benchmark
```

## Repository Layout

- `bin/` — CLI entry point (`tautkit.js`)
- `src/cli/` — CLI argument parsing and command routing
- `src/installer/` — Manifest tracking, safe marker merges, backups, install/update/uninstall, doctor checks
- `src/adapters/` — Multi-agent path adapters (universal `AGENTS.md`, Claude Code, Codex, Cursor, Gemini CLI, Copilot, Windsurf, Antigravity)
- `src/utils/` — Deterministic local context utilities (`repo-map`, `file-select`, `diff-summary`, `log-trim`, `test-failures`, `dedup`, `budget`, `handoff`, `memory`)
- `skills/` — Portable Agent Skills (`SKILL.md` + optional `references/`) and `skills/registry.json`
- `evals/` — Skill activation/non-activation evaluation scenarios
- `benchmarks/` — Deterministic synthetic benchmark fixtures and runner
- `tests/` — Automated tests using Node's built-in `node:test` and `node:assert/strict`
- `docs/` — Quickstart, compatibility matrix, examples, troubleshooting, and research notes

## Adding or Updating a Skill

1. Keep `skills/<id>/SKILL.md` concise and compliant with the Agent Skills frontmatter format (`name`, `description`, `license: MIT`, `metadata`).
2. Explicitly define activation criteria, non-activation criteria, limitations, and safety boundaries (never instruct agents to bypass safety controls or inspect secrets).
3. Move deep checklists or edge-case tables to `skills/<id>/references/`.
4. Update `skills/registry.json` with exact file byte sizes, word counts, and deterministic token estimates computed directly from disk (the test suite checks exact parity).
5. Add activation and non-activation scenarios in `evals/scenarios.json`.

## Adding or Updating a Platform Adapter

1. Cite official vendor documentation in `docs/research-platforms.md`.
2. Explicitly classify support status in `docs/compatibility.md`:
   - **Tested in CI/sandbox** (filesystem layout, install/merge/uninstall verified by automated tests)
   - **Documented official-path adapter** (paths verified against vendor docs, not runtime-tested inside the proprietary host app)
   - **Universal `AGENTS.md` fallback**
3. Never modify user configuration files outside TautKit markers or without creating a checksummed backup first.

## Running Tests Safely

- All installer and CLI integration tests must run in isolated temporary directories (`fs.mkdtempSync(path.join(os.tmpdir(), 'tautkit-test-'))`) and clean up after themselves.
- Cross-platform path handling must use `node:path` and work on Windows, macOS, and Linux.

## Pull Request Process

1. Fork the repository and create a focused branch.
2. Keep diffs minimal and scoped to one logical change.
3. Add or update unit/integration tests covering bug fixes and edge cases.
4. Confirm `npm run build`, `npm test`, and `npm run benchmark` all succeed.
5. Complete the PR template checklist.

## License

By contributing to TautKit, you agree that your contributions will be licensed under the [MIT License](./LICENSE).
