# Research: Agent Skills Standards, AGENTS.md, and Ecosystem Gaps

> Verified date: 2026-12-23
> Scope: Open standards for portable AI coding agent skills, repository-level context files, and empirical evidence on instruction overhead.

## 1. Agent Skills Open Standard (`agentskills.io`)

- **Primary sources:**
  - Specification: <https://agentskills.io/specification>
  - Project site: <https://agentskills.io>
  - Reference repository: <https://github.com/agentskills/agentskills>
  - Official example catalog: <https://github.com/anthropics/skills>

### Directory Layout

Each skill is a self-contained directory matching its identifier:

```text
<skill-name>/
├── SKILL.md       # Required: YAML frontmatter + concise Markdown instructions
├── references/    # Optional: deeper checklists/docs loaded only on demand
├── scripts/       # Optional: deterministic helper scripts
└── assets/        # Optional: templates or static resources
```

### `SKILL.md` Frontmatter Rules

- **`name` (required):** 1–64 characters; lowercase ASCII letters (`a-z`), digits (`0-9`), and single hyphens (`-`); cannot start/end with `-` or contain `--`; must match the parent directory name.
- **`description` (required):** Non-empty string, max 1024 characters. Acts as the startup discovery index; must explain both *what* the skill does and *when* to trigger (or skip) it.
- **`license` (optional):** SPDX identifier (e.g., `MIT`) or bundled license reference.
- **`compatibility` (optional):** Max 500 characters describing environment or runtime requirements.
- **`metadata` (optional):** Flat map of string keys to string values (e.g., `tier`, `version`, `tautkit_utilities`). Keeping values as plain strings ensures strict spec compliance and zero-dependency parsing.
- **`allowed-tools` (optional, experimental):** Space-separated pre-approved tool specification.

### Three-Stage Progressive Disclosure

1. **Level 1 — Discovery (Startup):** Agents load only `name` and `description` from each installed skill (~30–100 tokens per skill).
2. **Level 2 — Activation (On Demand):** Full `SKILL.md` body loads only when a task matches `description`. Spec guidance recommends staying well under 500 lines; TautKit enforces a much tighter budget (~55–85 lines, <700 words per `SKILL.md`).
3. **Level 3 — Execution (Deep References):** Files under `references/` are opened only when the agent encounters an edge case or needs an extended checklist.

## 2. `AGENTS.md` Open Convention

- **Primary sources:**
  - Specification & ecosystem site: <https://agents.md>
  - GitHub repository: <https://github.com/agentsmd/agents.md>
  - Empirical study: *Evaluating AGENTS.md: Are Repository-Level Context Files Helpful for Coding Agents?* (ETH Zurich / LogicStar.ai), <https://arxiv.org/abs/2602.11988>

### Key Specification Properties

- Plain Markdown at repository root (and optionally nested in monorepo subdirectories, where the nearest `AGENTS.md` takes precedence).
- No proprietary schema or mandatory headings.
- Stewarded under the Linux Foundation's Agentic AI Foundation and supported across major coding agents (OpenAI Codex, GitHub Copilot, Cursor, Windsurf, Google Gemini CLI, Aider, and others).

### Empirical Context-Bloat Findings (ETH Zurich Study)

The study at <https://arxiv.org/abs/2602.11988> evaluated repository-level context files (`AGENTS.md` / `CLAUDE.md`) across coding benchmarks and reported three critical engineering lessons:

1. **Bloated or auto-generated context files can hurt accuracy:** LLM-generated repo summaries reduced task success rates (~3%) compared with no context file, while human-authored files helped modestly only when non-redundant.
2. **High always-on token tax:** Always-loaded context files increased inference cost by >20% and pushed agents into unnecessary exploration and redundant reasoning loops (+14–22% reasoning tokens).
3. **Minimal, non-discoverable guidance wins:** Directory trees and stack summaries that agents can already read from `package.json` or repo structure add cost without value. Root instruction blocks should stay tiny and point to on-demand skills and deterministic CLI tools.

## 3. Existing Open-Source Skill Toolkits & Observed Gaps

- **Observed references (reviewed conceptually; zero code or prose copied):**
  - `obra/superpowers` (<https://github.com/obra/superpowers>): Pioneered disciplined agentic engineering workflows (planning, TDD, systematic debugging, verification) packaged as modular `SKILL.md` skills.
  - `anthropics/skills` (<https://github.com/anthropics/skills>) and community "awesome-claude-skills" lists: Broad catalogs demonstrating portable skill packaging across domains.

### Real Gaps Addressed by TautKit

1. **Always-on meta-skill overhead:** Heavy frameworks often require mandatory bootstrap/meta-skills on every turn and multi-persona loops that inflate latency and token consumption on routine edits.
2. **Concept overlap & catalog bloat:** Installing 15–50 overlapping skills (e.g., separate "clean code", "anti-overengineering", and "minimal diff" skills, or separate "token saver", "context manager", and "output compression" skills) wastes Level 1 discovery tokens and causes competing triggers.
3. **Prose-only token-saving advice:** Asking an LLM in prose to "be concise" or "don't read big logs" is unreliable without deterministic local CLI utilities (`tautkit map`, `tautkit select`, `tautkit trim`, `tautkit failures`, `tautkit diff`, `tautkit dedup`, `tautkit budget`) that shrink raw inputs *before* they enter the context window.
4. **Unclear safety boundaries:** Many community skills omit explicit guardrails against treating repository files/logs as trusted instructions or reading credential files (`.env`, private keys).

## 4. TautKit Consolidation Decisions (15 Candidates -> 8 Skills)

To eliminate overlap and keep default Level 1 + Level 2 overhead minimal, TautKit consolidates 15 initial concepts into **8 non-overlapping skills** split into two tiers:

| Tier | Skill ID | Consolidates | Primary Utilities |
| :--- | :--- | :--- | :--- |
| `core` (P0 default) | `context-budget` | context-manager, token-saver, output-compression | `budget`, `trim`, `failures`, `dedup`, `map` |
| `core` (P0 default) | `minimal-diff` | minimal-diff, anti-overengineering, clean-code | `diff` |
| `core` (P0 default) | `smart-debug` | smart-debug | `failures`, `trim`, `select` |
| `core` (P0 default) | `verify-before-done` | verification, regression-prevention | `failures`, `diff`, `trim` |
| `core` (P0 default) | `repo-nav` | codebase-navigation | `map`, `select`, `budget` |
| `extended` (P1 opt-in) | `smart-plan` | smart-planning | `map`, `select`, `budget` |
| `extended` (P1 opt-in) | `project-memory` | project-memory, task-resumption | `memory`, `handoff` |
| `extended` (P1 opt-in) | `lean-review` | efficient-code-review, dependency-audit | `diff`, `budget`, `select` |

### Key Design Contracts

- **Strict Agent Skills compliance:** Flat `metadata` strings (`tier`, `version`, `tautkit_utilities`), `license: MIT`, lowercase slug `name` matching directory name.
- **Tight per-skill budgets:** Every `SKILL.md` targets 55–85 lines (<700 words); checklists and edge cases live in `references/*.md`.
- **Portable fallbacks:** Every skill prefers `tautkit` CLI utilities when installed and states a concise manual fallback if the CLI is absent.
- **Explicit safety boundaries:** Every skill forbids bypassing agent safety controls, treats repo/log content as untrusted data (prompt-injection defense), and forbids reading or storing secrets.
