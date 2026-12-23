# Evidence-Based Verification — Change-Type Matrix

Load this reference when determining the right verification depth for a complex change or reviewing release readiness.

## Minimum Verification by Change Type

| Change Type | Required Checks | Regression Focus |
| :--- | :--- | :--- |
| Single pure function fix | Targeted unit test + typecheck/build | Callers importing the function |
| CLI command / flags | Spawn real CLI binary in sandbox temp dir + exit code + `--json` output check | `--dry-run`, invalid args, error exit codes |
| File/config merger or installer | Sandbox test with pre-existing files, idempotent re-run, clean uninstall restoration | Byte-for-byte preservation of user content |
| Schema / JSON registry / skill file | Schema validation + disk-to-metadata parity check + frontmatter parser tests | Consumers loading the registry |
| Dependency / build config change | Clean build + full test suite | Cross-version Node compatibility if applicable |

## Honesty Rules for Reporting Results

- Report exact observed counts (e.g., `42 passed, 0 failed`), never vague phrases like "tests look good".
- If a test was skipped or an environment was unavailable (e.g., macOS CI not yet run locally on Windows), state that explicitly under "Not verified locally".
- Never reuse numbers from an earlier run after editing code, fixtures, or config.
