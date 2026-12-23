# Scoped Implementation Planning — Compact Template

Load this reference when structuring a multi-step feature, migration, or cross-module refactor.

## 15-Line Plan Format

```markdown
## Goal
<One sentence describing the user-visible outcome.>

## Non-Goals
- <Explicitly excluded work so scope stays bounded.>

## Target Files & Contracts
- `path/to/fileA.ts`: <exact responsibility>
- `path/to/fileB.ts`: <exact responsibility>
- `tests/fileA.test.ts`: <cases to add/verify>

## Key Risks
- <Cross-platform, backwards compatibility, security, or rollback risk>

## Verification
- `<exact build command>`
- `<exact targeted + regression test command>`
```

## Planning Anti-Patterns

- Writing multi-page speculative architecture documents before reading the existing interfaces.
- Creating a plan for a 10-line single-file change (planning theater wastes tokens).
- Listing vague verification like "test that it works" instead of concrete commands and invariants.
