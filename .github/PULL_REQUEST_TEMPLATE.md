## Summary

Describe what changed and why.

## Type of Change

- [ ] Bug fix
- [ ] New feature / utility
- [ ] Skill or evaluation update
- [ ] Platform adapter update
- [ ] Documentation or benchmark update
- [ ] Refactor / CI / tests

## Verification Checklist

- [ ] `npm run build` succeeds cleanly with strict TypeScript checks
- [ ] `npm test` passes (using sandboxed temporary directories for filesystem tests)
- [ ] `npm run benchmark` runs cleanly (if utilities, skills, or installer behavior changed)
- [ ] `package.json` keeps `"dependencies": {}` (zero runtime dependencies)
- [ ] No personal names, secrets, credentials, or telemetry were introduced
- [ ] Installer changes preserve safe backups, marker-scoped merges, idempotency, `--dry-run`, and byte-for-byte `uninstall` restoration
- [ ] Skill changes stay concise under progressive disclosure budgets, match `skills/registry.json` exact counts, and keep safety boundaries intact
- [ ] Platform compatibility docs clearly separate CI-tested adapters from documented-path adapters (no unverified runtime claims)
- [ ] Documentation numbers are strictly measured from actual runs, never estimated or invented
