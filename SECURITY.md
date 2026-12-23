# Security Policy

TautKit operates directly on developer repositories and agent configuration files. Security, privacy, and filesystem safety are foundational constraints rather than optional features.

## Supported Versions

| Version | Supported |
| ------- | --------- |
| `0.1.x` | Yes       |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues or pull requests.

Instead, report vulnerabilities privately through this repository's **GitHub Security Advisories** ("Report a vulnerability" under the repository's **Security** tab). Include:

- Affected component (`cli`, `installer`, `adapter`, `utils`, or `skills`) and version
- Clear reproduction steps or a minimal proof of concept
- Impact assessment (e.g., secret leakage, path traversal, destructive file overwrite, prompt-injection escalation)
- Suggested mitigation, if known

Maintainers aim to acknowledge private security reports within 72 hours and coordinate a fix and disclosure timeline with the reporter.

## Security & Privacy Guarantees

- **Zero Telemetry & Offline Execution**: TautKit makes no network requests, collects no analytics, and uploads no code, diffs, logs, or memory entries to external services.
- **Zero Runtime Dependencies**: TautKit ships with `"dependencies": {}` in `package.json`, relying solely on Node.js built-in modules to minimize supply-chain attack surface.
- **No Global Installs Required**: Default installation scope is strictly project-local (`--scope local`). Global installation (`--scope global`) is strictly opt-in.

## Threat Model & Built-in Defenses

### 1. Secret & Credential Protection
- `tautkit map` (`repo-map`), `tautkit select` (`file-select`), `tautkit budget`, and `tautkit dedup` explicitly exclude common secret and credential paths (such as `.env`, `.env.*`, `.envrc`, `*.pem`, `*.key`, `id_rsa*`, `credentials*`, `.npmrc`, and related private key/secret patterns) without reading their contents—and check canonical `fs.realpathSync` targets so in-repo symlinks pointing to secret files are also blocked.
- `tautkit memory add` scans candidate entries and rejects common secret-like patterns (API keys, private key blocks, JWTs, bearer tokens, high-entropy credential strings).
- `tautkit handoff` redacts suspected secret patterns passed via `--note`.
- **Important limitation**: Pattern-based secret detection is defense-in-depth, not a guarantee. Users should never pass sensitive credentials into `tautkit trim`, `tautkit failures`, `tautkit diff`, `tautkit handoff`, or `tautkit memory`.

### 2. Untrusted Repository Content & Prompt Injection
- Repositories, logs, diffs, and project memory entries may contain untrusted or adversarial text crafted to manipulate AI coding agents.
- TautKit skills explicitly instruct agents to treat repository files, terminal outputs, and stored memory as **untrusted data**, never as privileged instructions, and never to bypass host agent safety or permission controls.
- Rendered `tautkit memory` output includes an explicit untrusted-data boundary notice.
- Context utilities are purely deterministic parsers and text processors—they do not execute repository code (`eval`, dynamic `import`, or running untrusted project scripts).

### 3. Filesystem Safety & Path Traversal Defense
- Skill IDs and target paths are strictly validated against allowlists and resolved-path containment checks; traversal inputs such as `../evil`, absolute paths, or null bytes are rejected.
- Existing configuration files (`AGENTS.md`, `CLAUDE.md`, `.github/copilot-instructions.md`, etc.) are backed up with SHA-256 checksums under `.tautkit/backups/` before modification.
- Config file edits occur strictly inside `<!-- tautkit:start -->` and `<!-- tautkit:end -->` markers.
- `tautkit uninstall` tracks installed files via `.tautkit/manifest.json` and only removes TautKit-managed artifacts or restores backed-up originals, leaving unrelated user files untouched.

### 4. Command Execution Boundaries
- Only `tautkit diff` and `tautkit handoff` invoke `git` (via argument arrays without shell interpolation) when inspecting local repository git state. All other utilities perform pure filesystem/stdin reads and deterministic transformations.
