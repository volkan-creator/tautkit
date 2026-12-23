# Large-Repository Navigation — Scoping Heuristics

Load this reference when navigating large monorepos, polyglot repositories, or codebases with heavy generated artifacts.

## Narrowing Strategy

1. **Start at package boundaries:** Check root workspace config (`package.json` workspaces, `pnpm-workspace.yaml`, `Cargo.toml`, `go.work`), then scope `tautkit map <subpackage> --depth 3` to the relevant package.
2. **Use `--changed` during active work:** When debugging or reviewing recent edits, combine `tautkit select "<query>" --changed` so modified files get prioritized alongside lexical matches.
3. **Separate entry points from implementation:** Identify the CLI/HTTP/public entrypoint first (`bin/`, `src/index.*`, `cmd/`, `routes/`), then follow direct imports to the core implementation and matching test file.

## Directories to Skip by Default

- Dependencies & caches: `node_modules/`, `.venv/`, `vendor/`, `target/`, `.cache/`
- Build outputs: `dist/`, `build/`, `.next/`, `out/`, `coverage/`
- Secrets & local state: `.env*`, `*.pem`, `*.key`, `.tautkit/backups/` (unless debugging installer backups explicitly in a test sandbox)

## Stop Rule

Stop navigating as soon as you can name:
1. The exact files to edit,
2. Their direct callers/contracts, and
3. The test command that exercises them.
