# Root-Cause Debugging — Extended Playbook

Load this reference when dealing with non-obvious failures: flaky tests, environment divergence, cascading errors, or regressions across commits.

## Triage Decision Tree

1. **Deterministic failure with stack trace:** Start at the highest user-owned frame, inspect inputs/invariants at that boundary, and verify assumptions with a minimal unit test.
2. **Cascading failures (many tests/files fail at once):** Ignore the tail. Extract the *first* failure via `tautkit failures` or the first compiler diagnostic via `tautkit trim`, fix that root cause, and re-run.
3. **Flaky / order-dependent failure:**
   - Run the single failing test repeatedly in isolation.
   - Check shared mutable state (module globals, fixed temp filenames, ports, system clock, locale/timezone).
   - Ensure temp directories are unique (`mkdtemp`) and cleaned up in `finally` / teardown hooks.
4. **Cross-platform failure (Windows vs POSIX):**
   - Check path separators (`/` vs `\`), CRLF vs LF line endings, shell quoting (`cmd` / PowerShell vs `sh`), and symlink/permission differences.
5. **Recent regression with unknown origin:**
   - Inspect recent changes via `tautkit diff` or `git log -n 10 --oneline` to narrow suspect commits before deep reading.

## Anti-Patterns to Avoid

- **Shotgun editing:** Changing 3 unrelated places before knowing which hypothesis explains the failure.
- **Symptom suppression:** Wrapping throwing code in `try { ... } catch {}` or widening assertions (`assert(x)` instead of exact expected value).
- **Skipping the red check:** Writing a regression test that already passes before the fix proves nothing.
