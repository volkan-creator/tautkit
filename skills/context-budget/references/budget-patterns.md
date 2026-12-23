# Context & Output Discipline — Extended Patterns

Load this reference only when handling unusually noisy logs, multi-file context pressure, or ambiguous trimming trade-offs.

## High-Noise Sources to Filter First

| Source | Default Problem | Preferred Action |
| :--- | :--- | :--- |
| Lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `Cargo.lock`) | Thousands of lines with low semantic signal | Never read full file; use `tautkit diff` to collapse lockfile hunks |
| Build artifacts (`dist/`, `build/`, `*.min.js`, source maps) | Generated output duplicates source | Exclude via `tautkit map` defaults; read source files instead |
| Test runner chatter | Hundreds of `PASS` lines hide 2 failures | Pipe through `tautkit failures` |
| Progress bars / ANSI spinners | `\r` overwrites bloat raw logs | Pipe through `tautkit trim` |
| Repeated excerpts across files/logs | Same stack trace or boilerplate pasted 5x | Check with `tautkit dedup --min-lines 6` |

## Signal Retention Checklist

Before trusting trimmed output, verify these signals were NOT lost:
1. First root error message and exit code.
2. Exact `file:line:column` references and compiler error codes (e.g., `TS2345`, `E0308`).
3. Assertion diffs (`expected` vs `received`) and stack frames inside user source code.
4. Summary counts (passed/failed/skipped).

If a trimmed log still looks incomplete, widen `--max-lines` or inspect only the 30 lines around the first error line rather than dumping the entire file.

## Token Estimate Caveats

- Heuristic estimates (`ceil(bytes / 4)`) are deterministic and offline, making them reliable for *relative* comparisons (before vs. after reduction).
- Exact BPE token counts vary by model family (`cl100k_base`, `o200k_base`, SentencePiece, etc.).
- Smaller single-turn input does not guarantee lower total cost if over-trimming hides the root cause and triggers extra back-and-forth turns.
