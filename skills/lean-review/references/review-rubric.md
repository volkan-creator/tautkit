# Focused Code & Dependency Review — Security & Dependency Rubric

Load this reference during high-risk PR reviews, release audits, or changes touching dependencies, filesystem writes, or authentication.

## Security & Reliability Spot-Checks

- **Filesystem & paths:** Validate user-supplied IDs/paths against path traversal (`..`, absolute paths, symlink escape); back up before modifying existing user files.
- **Command execution:** Avoid shell interpolation of untrusted strings; prefer argument arrays (`execFileSync`/`spawnSync` without `shell: true`).
- **Secrets & privacy:** Confirm `.env`, private keys, and tokens are excluded from scans, logs, diffs, and persisted state.
- **Reversibility:** Confirm installers, migrations, and writers handle partial failures cleanly without corrupting user data.

## Dependency Audit Checklist

For every added or upgraded package in `package.json` (or language manifest):
1. **Necessity:** Could <50 lines of standard library code replace this dependency?
2. **Scope:** Is a test/build/benchmark tool accidentally placed in `dependencies` instead of `devDependencies`?
3. **License:** Is the package license compatible with the project license (e.g., MIT/Apache-2.0/ISC)?
4. **Supply chain:** Check for unexpected install scripts (`preinstall`/`postinstall`), typosquatted names, or massive transitive dependency trees.
5. **Version & lockfile hygiene:** Ensure manifest changes match lockfile changes with no unintended unrelated bumps.
