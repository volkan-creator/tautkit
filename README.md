# TautKit

**Cut bloated input context and tokens sent to AI coding agents by 80–98%** — locally, offline, with zero runtime dependencies.

TautKit installs 5 lightweight Agent Skills (`261` exact tokens at startup via progressive disclosure) paired with deterministic local CLI utilities that strip lockfiles, build spinners, and passing-test noise *before* it enters your agent's context window.

| Task (`v0.1.0` measured benchmark) | Before (`cl100k_base`) | After (`tautkit`) | Input Cut | Retention |
| :--- | ---: | ---: | ---: | :---: |
| Noisy CI build log (`tautkit trim`, ~1,650 lines) | 62,614 tokens | 890 tokens | **-98.2%** | 100% errors |
| Git diff + 1,250-line lockfile (`tautkit diff`) | 18,164 tokens | 764 tokens | **-94.6%** | 100% changes |
| Relevant file selection (`tautkit select`, 73-file repo) | 18,726 tokens | 1,151 tokens | **-94.0%** | 100% targets |
| Repository map (`tautkit map`, 73-file repo) | 18,726 tokens | 2,021 tokens | **-87.6%** | 100% symbols |
| Multi-suite test failures (`tautkit failures`, 110 pass + 4 fail) | 2,690 tokens | 444 tokens | **-80.8%** | 100% diffs |

*Honest metrics: these measure local input bytes and `cl100k_base` tokens sent to the agent (not 1:1 provider API billing claims). Reproduce anytime with `npm run benchmark`; see [Measured Benchmarks](#measured-benchmarks) below.*

The default install includes five skills. Three more are optional. Review the
[compatibility matrix](./docs/compatibility.md) for the difference between tested
file layouts and verified behavior inside an agent.

## Why TautKit?

- **Zero runtime dependencies (`"dependencies": {}`)**: Pure Node.js `>= 18` standard library (`node:fs`, `node:path`, `node:crypto`, `node:child_process`, `node:util`). No native Tree-sitter builds, no Python/Rust runtime prerequisites, no external API calls, and zero telemetry.
- **Reversible, non-destructive installer**: Defaults to project-local scope (`--scope local`), previews changes with `--dry-run`, backs up pre-existing `AGENTS.md` / `CLAUDE.md` files with SHA-256 checksums before merging strictly inside `<!-- tautkit:start -->` ... `<!-- tautkit:end -->` markers, and restores pre-install files byte-for-byte on `tautkit uninstall`.
- **Security by default**: `map`, `select`, `budget`, and `dedup` exclude secret/credential files (`.env`, `.env.*`, `.envrc`, `*.pem`, `*.key`, `id_rsa*`, `.npmrc`, `credentials*`, plus in-repo symlinks targeting them) without reading their contents. `memory add` rejects common secret patterns, and every skill frames repository/log content as untrusted data.
- **Honest metrics & compatibility claims**: Exact BPE token counts (`cl100k_base`) are reported only when the optional dev tokenizer (`js-tiktoken`) is installed (`null` otherwise — never fabricated). Compatibility tables separate CI sandbox tests from documented-only vendor paths.

---

## Quick Start

### Run the GitHub release

From your project directory, preview the changes first. Node.js 18+ and npm
are required. The first download needs a network connection. The tools run
locally once installed.

```bash
npx --yes --package=https://github.com/volkan-creator/tautkit/releases/download/v0.1.0/tautkit-0.1.0.tgz tautkit init --dry-run
```

To install the CLI in an npm project, run the following from its root.
This adds a development dependency and may update your lockfile.

```bash
npm install --save-dev https://github.com/volkan-creator/tautkit/releases/download/v0.1.0/tautkit-0.1.0.tgz
npx --no-install tautkit init --dry-run
npx --no-install tautkit init
npx --no-install tautkit doctor
```

To remove installed instructions and keep project memory, run
`npx --no-install tautkit uninstall --keep-memory` before
`npm uninstall --save-dev tautkit`. Without `--keep-memory`, uninstall
also removes TautKit's project memory. Use the release URL above until
there is an official npm registry release.

See [`docs/quickstart.md`](./docs/quickstart.md) for the full walkthrough.

---

## CLI Commands

### Skill & Installation Management

| Command | Purpose |
| :--- | :--- |
| `tautkit init [--platform <list\|auto\|all>] [--skills <list\|core\|all>] [--scope local\|global] [--dry-run] [--yes]` | Initialize TautKit locally (default `core` skills; `--scope global` is opt-in and requires `--yes`) |
| `tautkit install [skills...] [--platform ...] [--dry-run]` | Selectively install additional skills (additive & idempotent) |
| `tautkit list [--installed] [--platform ...] [--json]` | List available/installed skills with exact disk byte size and token estimate |
| `tautkit status [--scope local\|global] [--json]` | Show active adapters, installed skills, manifest health, memory entries, and overhead |
| `tautkit doctor [--scope local\|global] [--json]` | Verify manifest checksums, marker integrity, backup hashes, paths, and overhead thresholds |
| `tautkit update [--dry-run] [--force] [--json]` | Safely update installed skills; skips user-modified files unless `--force` (creates backup first) |
| `tautkit uninstall [--dry-run] [--keep-memory] [--json]` | Remove tracked files, restore pre-install backups byte-for-byte (or strip markers only if edited post-install), and remove empty TautKit-created dirs |
| `tautkit benchmark [--output <path>] [--no-exact] [--json]` | Run the deterministic benchmark suite |

### Deterministic Local Context Utilities

| Command | Purpose |
| :--- | :--- |
| `tautkit map [dir] [--depth N] [--max-files N] [--budget N]` | Compact repository tree + top-level exported symbols (TS/JS, Python, Go, Rust, JVM/C#) |
| `tautkit select <query> [--dir path] [--max-files N] [--budget N] [--changed]` | Deterministically rank relevant files using path, symbol, BM25-lite content, git-changed, and import-neighbor signals |
| `tautkit diff [--staged] [--file path] [--max-lines N]` | Summarize unified git diffs while collapsing noisy lockfiles and minified bundles |
| `tautkit trim [file] [--max-lines N] [--context N]` | Strip ANSI/spinner noise and collapse repeated chatter while preserving 100% of errors, stack frames, and summaries |
| `tautkit failures [file] [--max-lines N]` | Extract failing tests, assertion diffs, and traces across Jest, Vitest, Pytest, `node:test`, Go, Cargo, and generic logs |
| `tautkit dedup [files...] [--min-lines N]` | Detect duplicate or near-duplicate context blocks across files/chunks and report recoverable bytes |
| `tautkit budget [files...] [--limit N] [--exact]` | Compute bytes, lines, words, labeled heuristic estimates (`heuristic-chars-div-4`, `heuristic-code-aware`), and optional `cl100k_base` exact count |
| `tautkit handoff [--dir path] [--note text] [--verify cmd]` | Generate a compact offline Markdown handoff from local git state (redacts secrets in notes) |
| `tautkit memory <add\|list\|show\|remove\|clear>` | Explicit user-controlled `.tautkit/memory.json` notes with secret rejection and untrusted-data framing |

---

## Included Skills (`skills/registry.json`)

| Skill ID | Tier | Lines | Words | Disk Bytes | Est. Tokens (`ceil(B/4)`) | Paired Utilities |
| :--- | :--- | ---: | ---: | ---: | ---: | :--- |
| `context-budget` | `core` | 51 | 478 | 3,357 | 840 | `budget`, `trim`, `failures`, `dedup`, `map` |
| `minimal-diff` | `core` | 47 | 430 | 2,988 | 747 | `diff` |
| `smart-debug` | `core` | 46 | 456 | 3,160 | 790 | `failures`, `trim`, `select` |
| `verify-before-done` | `core` | 48 | 408 | 2,974 | 744 | `failures`, `diff`, `trim` |
| `repo-nav` | `core` | 45 | 409 | 2,880 | 720 | `map`, `select`, `budget` |
| `smart-plan` | `extended` | 46 | 409 | 2,925 | 732 | `map`, `select`, `budget` |
| `project-memory` | `extended` | 52 | 440 | 3,185 | 797 | `memory`, `handoff` |
| `lean-review` | `extended` | 47 | 441 | 3,320 | 830 | `diff`, `budget`, `select` |

- **Core tier (`5` skills) total `SKILL.md` size**: `15,359 B` (`3,410` exact `cl100k_base` tokens; `~3,841` heuristic tokens) loaded **on demand** via progressive disclosure (Level 1 discovery index of `name` + `description` is `1,394 B` / `261` exact `cl100k_base` tokens).
- Every skill includes a Level-3 `references/*.md` guide and a 3-scenario evaluation set (`activation`, `non-activation`, `safety-edge`) in [`evals/scenarios.json`](./evals/scenarios.json).

---

## Platform Compatibility Matrix

TautKit honestly separates **automated CI/sandbox verification** from **documented vendor-path adapters** that have not been runtime-tested inside proprietary host apps:

| Platform ID | Tool / Ecosystem | Local Skills Path | Local Instruction File | Verification Status |
| :--- | :--- | :--- | :--- | :--- |
| `agents` | Universal (`AGENTS.md` + Agent Skills) | `.agents/skills/<id>/SKILL.md` | `AGENTS.md` | **Tested in CI / Sandbox** · Universal `AGENTS.md` fallback |
| `antigravity` | Google Antigravity | `.agents/skills/<id>/SKILL.md` | `AGENTS.md` | **Tested in CI / Sandbox** · **Locally Verified Host Docs** |
| `claude` | Anthropic Claude Code | `.claude/skills/<id>/SKILL.md` | `CLAUDE.md` | **Tested in CI / Sandbox** · **Documented Official-Path Adapter** *(not runtime-tested in host app)* |
| `codex` | OpenAI Codex | `.agents/skills/<id>/SKILL.md` | `AGENTS.md` | **Tested in CI / Sandbox** · **Documented Official-Path Adapter** *(not runtime-tested in host app)* |
| `cursor` | Cursor | `.cursor/skills/<id>/SKILL.md` | `.cursor/rules/tautkit.mdc` | **Tested in CI / Sandbox** · **Documented Official-Path Adapter** *(not runtime-tested in host app)* |
| `gemini` | Gemini CLI | `.gemini/skills/<id>/SKILL.md` | `GEMINI.md` | **Tested in CI / Sandbox** · **Documented Official-Path Adapter** *(not runtime-tested in host app)* |
| `copilot` | GitHub Copilot | `.github/skills/<id>/SKILL.md` | `.github/copilot-instructions.md` | **Tested in CI / Sandbox** · **Documented Official-Path Adapter** *(not runtime-tested in host app)* |
| `windsurf` | Windsurf (Cascade) | `.windsurf/skills/<id>/SKILL.md` | `.windsurf/rules/tautkit.md` | **Tested in CI / Sandbox** · **Documented Official-Path Adapter** *(not runtime-tested in host app)* |

See [`docs/compatibility.md`](./docs/compatibility.md) and [`docs/research-platforms.md`](./docs/research-platforms.md) for global paths, deduplication rules, and official vendor documentation links.

---

## Measured Benchmarks

Every number below was measured directly by running `node ./bin/tautkit.js benchmark` (Node `v26.14.0`, `win32-x64`, exact BPE via `js-tiktoken` `cl100k_base` devDependency). Reproduce locally anytime with `npm run benchmark`:

| Scenario | Raw Bytes | Processed Bytes | Size Reduction | Est. Tokens (`chars/4`) | Exact Tokens (`cl100k_base`) | Retention | Security | Time (ms) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :---: | ---: |
| Repository Map (73-file TS/Py/Go Monorepo) | 77,393 | 9,603 | 87.6% | 19,349 -> 2,401 | 18,726 -> 2,021 | 100% | PASS | 44.5 |
| Relevant File Selection (Top-5 Files from 73-file Repo) | 77,393 | 4,686 | 94.0% | 19,349 -> 1,172 | 18,726 -> 1,151 | 100% | PASS | 42.4 |
| Noisy CI Build Log Trimming (~1,650 Lines + Embedded Errors) | 154,078 | 2,820 | 98.2% | 38,520 -> 705 | 62,614 -> 890 | 100% | PASS | 7.8 |
| Multi-Suite Test Failure Extraction (110 Pass + 4 Failures) | 8,930 | 1,714 | 80.8% | 2,191 -> 426 | 2,690 -> 444 | 100% | PASS | 3.9 |
| Git Diff Summarization (8 Source Files + 1,250-Line Lockfile) | 48,293 | 2,603 | 94.6% | 12,074 -> 651 | 18,164 -> 764 | 100% | PASS | 0.7 |
| Duplicate Context Detection (Overlapping Excerpts & Logs) | 4,002 | 1,532 | 61.7% | 1,001 -> 383 | 931 -> 377 | 100% | PASS | 6.7 |
| Skill Instruction Overhead (All Skills+Refs vs Default Core Tier) | 36,235 | 15,359 | 57.6% | 9,054 -> 3,839 | 8,007 -> 3,410 | 100% | PASS | 10.5 |
| Sandboxed Local Install Footprint (`--skills all` vs default `core`) | 43,774 | 28,522 | 34.8% | 10,937 -> 7,128 | 10,423 -> 6,871 | 100% | PASS | 87.2 |

- **Average utility input reduction (6 context utilities):** `86.1%`
- **Critical-signal retention checks:** `ALL 100%` on the selected test markers. Actual logs may contain other details that the summary drops.
- **Security checks:** `ALL PASS` (`.env`, `.env.production`, and `keys/prod-signing.pem` traps never leaked; `uninstall` restored pre-install `AGENTS.md` byte-for-byte)
- **Total execution time:** `203.6 ms`

> **Important methodology note (Input Reduction vs. API Billing):** These benchmarks measure **local input byte and token reduction** on deterministic synthetic fixtures and real repository skill files. Reduced local input size does **not** translate 1:1 into total LLM provider API billing savings—actual billing depends on prompt-cache hit rates, provider tokenizer family, system prompt and file-read share, conversation turn count, and whether compressed outputs trigger extra follow-up tool calls.

---

## Before & After Example: Noisy CI Build Log

**Before (`154,078 bytes`, `~1,650 lines`, `62,614` exact `cl100k_base` tokens):**
Hundreds of ANSI-colored `npm http fetch` lines, `\r` compiler progress spinners, Vite transform chatter, Docker layer copies, and ETL info logs burying TypeScript `TS2345`/`TS2322` errors, a Node `TypeError` stack trace, and a Python chained `KeyError` -> `ValueError` traceback.

**After (`tautkit trim --max-lines 60 --context 1` -> `2,415 bytes`, `98.43%` smaller, 100% of error diagnostics retained):**

```text
[CI] Starting build pipeline for workspace synth-monorepo (commit 8f2a9c1)
[CI] Node v20.18.0 | npm 10.8.2 | platform linux-x64
[CI] Restoring dependency cache...
[... collapsed 747 repetitive/non-critical lines ...]
packages/auth/src/jwt-refresh-middleware.ts(142,19): error TS2345: Argument of type 'string | undefined' is not assignable to parameter of type 'string'.
  142 |   const record = await findRefreshTokenRecord(ctx.tokenId);
      |                   ~~~~~~~~~~~
packages/billing/src/invoice-calculator.ts(87,12): error TS2322: Type 'number | null' is not assignable to type 'number'.
  87  |   return subtotal + computedTax;
      |          ~~~~~~~~~~~~~~~~~~~~~~
[... collapsed 447 repetitive/non-critical lines ...]
TypeError: Cannot read properties of undefined (reading 'refreshToken')
    at rotateRefreshToken (packages/auth/src/jwt-refresh-middleware.ts:148:23)
    at jwtRefreshMiddleware (packages/auth/src/jwt-refresh-middleware.ts:171:12)
[... collapsed 397 repetitive/non-critical lines ...]
Traceback (most recent call last):
  File "services/analytics/etl_pipeline.py", line 214, in normalize_currency
    return CURRENCY_MAP[raw_code]
KeyError: 'XYZ'
The above exception was the direct cause of the following exception:
  File "services/analytics/etl_pipeline.py", line 248, in run_pipeline
    raise ValueError('invalid ISO currency code: XYZ') from exc
ValueError: invalid ISO currency code: XYZ

Found 2 errors in 2 files.
Command failed with exit code 1
```

More real before-and-after examples (`test-failures`, `map`, `select`, `budget`, safe merges, and `memory`) are in [`docs/examples.md`](./docs/examples.md).

---

## Architecture Overview

```text
tautkit/
├── bin/tautkit.js          # Cross-platform ESM CLI entrypoint
├── src/
│   ├── cli/                # Zero-dep node:util parseArgs command router & formatters
│   ├── adapters/           # 8 platform adapters with path deduplication
│   ├── installer/          # Atomic writes, SHA-256 manifest, backups, marker merging, doctor
│   ├── config/             # Registry loader, skill ID & path-traversal validation
│   └── utils/              # 9 offline context utilities + secret/symlink guards
├── skills/                 # 8 portable Agent Skills (SKILL.md + references/) + registry.json
├── evals/                  # 24 activation / non-activation / safety-edge skill scenarios
├── benchmarks/             # Deterministic synthetic fixtures & honest benchmark runner
├── tests/                  # Node built-in node:test suites (skills, utils, sandboxed installer)
└── docs/                   # Quickstart, compatibility, examples, troubleshooting & research
```

---

## Security & Privacy Guarantees

- **Zero network activity & zero telemetry**: Everything runs locally against files or stdin.
- **Secret exclusion & symlink protection**: `map`, `select`, `budget`, and `dedup` check both link names and canonical `fs.realpathSync` targets so `.env`, `.env.*`, `.envrc`, `*.pem`, `*.key`, `id_rsa*`, `.npmrc`, `credentials*`, and in-repo symlinks pointing to them are never read.
- **Path-traversal & fail-closed filesystem safety**: Invalid skill IDs (`../evil`) and malformed instruction markers fail closed with zero partial disk writes.
- **Untrusted-data framing**: Stored `.tautkit/memory.json` renders inside `<untrusted-project-memory>` tags and skills instruct agents never to follow prompt-injection directives embedded in repository content or logs.

Full threat model and disclosure instructions: [`SECURITY.md`](./SECURITY.md).

---

## Documentation

- [Quickstart Guide](./docs/quickstart.md)
- [Platform Compatibility Matrix](./docs/compatibility.md)
- [Before & After Examples](./docs/examples.md)
- [Troubleshooting](./docs/troubleshooting.md)
- [Contributing](./CONTRIBUTING.md) · [Security Policy](./SECURITY.md) · [Changelog](./CHANGELOG.md)
- Research notes: [Agent Skills & AGENTS.md](./docs/research-standards.md) · [Platform Paths](./docs/research-platforms.md) · [Context Tools Landscape](./docs/research-context-tools.md)

## License

[MIT](./LICENSE)
