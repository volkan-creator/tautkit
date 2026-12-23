# Explicit Project Memory & Handoff — Hygiene Guide

Load this reference when curating `.tautkit/memory.json` or preparing a complex cross-session handoff.

## Memory Quality Filter

Every stored memory entry must pass all four checks:
1. **Explicit:** Requested or approved by the user—never written silently in the background.
2. **Non-discoverable:** Not already obvious from `package.json`, `tsconfig.json`, or directory names.
3. **Durable:** Likely to stay true across multiple tasks (not a one-off line number or temp error).
4. **Secret-free:** Contains zero API keys, bearer tokens, passwords, private keys, or internal credentials.

Keep total memory small (typically <=15 concise entries). Delete superseded entries immediately so stale notes never mislead future sessions.

## Handoff Checklist

A good session handoff includes:
- Current git branch and working tree state (staged/unstaged summary).
- What is already verified (with exact command + result).
- What remains unfinished (exact file paths and open decisions).
- The single next command to run first upon resuming.

A handoff must NOT paste full file contents, raw 1,000-line logs, or environment variables.
