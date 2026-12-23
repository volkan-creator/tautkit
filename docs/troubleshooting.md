# Troubleshooting

Common issues when installing, verifying, or running TautKit utilities and skills.

## CLI & Installation Issues

### `npx tautkit init` fails before npm publication

Before `tautkit` is published to the npm registry (or when working from a local clone), invoke the local CLI binary directly after building:

```bash
npm ci
npm run build
node bin/tautkit.js init --dry-run
```

### `tautkit doctor` reports modified files or checksum mismatches

`tautkit doctor` verifies SHA-256 checksums recorded in `.tautkit/manifest.json` against files on disk.

- **If you intentionally edited an installed skill**: This is expected. `tautkit update` will skip your customized file unless you pass `--force` (which creates a backup in `.tautkit/backups/` first).
- **If an instruction file (`AGENTS.md`, `CLAUDE.md`, etc.) had broken markers**: Check that both `<!-- tautkit:start -->` and `<!-- tautkit:end -->` remain intact and properly paired. To restore the pre-install file cleanly, run `tautkit uninstall` (or inspect `.tautkit/backups/`).

### `tautkit init` refuses a skill name or path

TautKit strictly validates skill IDs (kebab-case identifiers present in `skills/registry.json`) and prevents paths from escaping the target workspace root. Inputs containing `..`, path separators, or unknown skill IDs are rejected intentionally for security.

Run `tautkit list` to see valid skill IDs.

### `tautkit init --scope global` warns or refuses without `--yes`

Global installations write outside the current repository (for example under user home agent directories). TautKit defaults to project-local scope (`--scope local`). To intentionally install globally, pass `--scope global --yes` after previewing changes with `--dry-run`.

### Windows PowerShell 5.1 command chaining errors

In Windows PowerShell 5.1, `&&` is not a valid operator. Use `;` or run commands on separate lines:

```powershell
npm run build
npm test
```

## Context Utility Issues

### `tautkit diff` or `tautkit handoff` reports git unavailable or not a git repository

`diff` and `handoff` inspect local repository state using `git`.

- Ensure `git` is installed and on your `PATH`.
- Run from inside a git repository, or pass a diff file / stdin directly to `tautkit diff --file <path>` (or pipe diff text over stdin).

### `tautkit map` or `tautkit select` skips `.env` or key files

This is intentional security behavior. TautKit automatically excludes common credential and private-key files (`.env`, `.env.*`, `*.pem`, `*.key`, `id_rsa*`, `.npmrc`, `credentials*`, and similar patterns) without reading their contents.

### `tautkit memory add` rejects an entry

`tautkit memory add` blocks strings matching common secret patterns (API keys, private key headers, JWTs, bearer tokens, or high-entropy credential tokens). Remove any credentials from the note and store only non-sensitive architectural facts or decisions.

### Exact BPE token counts show `null` in `tautkit budget` or `tautkit benchmark`

TautKit has **zero runtime dependencies**. By default, token counts are computed with deterministic offline heuristics (`heuristic-chars-div-4` and `heuristic-code-aware`). Exact BPE counts (`cl100k_base`) are reported only when the optional development dependency `js-tiktoken` is installed (for example after `npm ci` in a repository clone). TautKit never fabricates exact token counts when a tokenizer is unavailable.

### `tautkit trim` or `tautkit failures` output is still larger than `--max-lines`

TautKit prioritizes **critical diagnostic retention** over aggressive truncation. When a log contains many distinct errors, stack frames, or failing test assertions, TautKit preserves error signals rather than silently discarding root-cause evidence. Narrow the failing test suite or inspect specific files instead of feeding multi-megabyte logs at once.

## Uninstalling Completely

Preview what will be removed or restored without modifying disk:

```bash
tautkit uninstall --dry-run
```

Then run:

```bash
tautkit uninstall
```

By default, `tautkit uninstall` removes installed skill files, removes TautKit marker blocks (or restores backed-up original config files byte-for-byte), and cleans up `.tautkit/` metadata. Pass `--keep-memory` if you want to retain `.tautkit/memory.json`.
