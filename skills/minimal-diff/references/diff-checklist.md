# Minimal Diff & Clean Changes — Decision Checklist

Load this reference when deciding whether an abstraction, refactor, or extra guard is justified or speculative bloat.

## Anti-Overengineering Tests

Before adding a new file, class, wrapper, or dependency, ask:
1. **Single caller test:** If a new interface/factory/adapter has only one concrete implementation and no explicit extensibility requirement, inline the concrete implementation.
2. **Dependency weight test:** Does this problem really need a new package, or can 15 lines of standard-library code solve it with zero supply-chain risk?
3. **Drive-by test:** Would reverting this hunk break the user's requested task? If no, drop the hunk.
4. **Error-path test:** Are error cases handled clearly at the system boundary (user input, filesystem, network) without wrapping internal invariants in silent `try/catch` blocks that hide bugs?

## When Larger Edits ARE Justified

- Fixing a broken contract across multiple callers that would otherwise fail type-checking or tests.
- Extracting a pure function specifically so critical edge cases can be unit-tested deterministically.
- Eliminating an active security flaw (e.g., path traversal, injection, secret exposure) found directly on the modified code path.

## Pre-Finish Diff Audit

Run `tautkit diff --max-lines 120` and confirm:
- No stray debug `console.log` / `print` statements.
- No unrelated whitespace, lockfile, or config churn.
- Every added line serves correctness, clarity, safety, or test coverage for the requested change.
