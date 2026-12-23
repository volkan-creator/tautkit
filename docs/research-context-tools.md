# Research: Context Optimization & Token-Saving Tools for AI Coding Agents

> Research compiled to inform TautKit's deterministic local context utilities and reproducible benchmark methodology. All external tools are analyzed strictly from public documentation and third-party evaluations; TautKit reuses no third-party implementations and respects all upstream licenses.

## 1. Landscape Survey

| Tool | Repository / Reference | Primary Mechanism | Runtime / Dependency Profile | Key Strength | Primary Limitation / Risk |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Repomix** | https://github.com/yamadashy/repomix | Packs repository into a single XML/Markdown/JSON file; optional Tree-sitter `--compress`, `.gitignore` + secretlint | Node.js CLI with Tree-sitter & secretlint dependencies | Fast single-file codebase snapshot for chat UIs and audits | Static snapshots go stale mid-session; bulk dumps induce "lost in the middle" attention dilution and high multi-turn token cost |
| **Aider Repo Map** | https://github.com/Aider-AI/aider (`https://aider.chat/`) | Dynamic Tree-sitter symbol & call-graph map ranked to a token budget (~1,000 tokens default) | Python agent + Tree-sitter native grammars | Compact cross-file orientation without reading full files | Native Tree-sitter dependency overhead; dynamic/metaprogrammed bindings missed; tight 1k budget can omit subtle architectural invariants |
| **RTK (Rust Token Killer)** | https://github.com/rtk-ai/rtk | Shell CLI proxy / hook rewriting commands (`git`, test runners, builds) to filter verbose stdout/stderr | Compiled Rust binary + shell hook integration | Large reductions on noisy command outputs (60–90% on raw stdout/stderr) | Independent benchmarks (JetBrains Research, Quesma) show real end-to-end task billing savings are far smaller—sometimes ~0% or slightly negative—because file reads, reasoning, and extra agent follow-up turns dominate total cost; OS/hook friction on Windows; risk of dropping debugging details |
| **code2prompt** | https://github.com/mufeedvh/code2prompt | Rust CLI converting codebases into templated LLM prompts with tree/entity maps and token counts | Compiled Rust binary | Fast structured prompt generation and customizable templates | Optimized for upfront static prompt assembly rather than incremental agent tool-loop filtering |
| **Chisle** | https://github.com/JayPokale/Chisle | Multi-agent plugin combining terse-prose prompting, YAGNI discipline, and tool-output hook filtering | Multi-platform plugin/hook setup | Addresses behavioral verbosity (prose + over-engineering) alongside tool outputs | Hook-based interception can diverge across host agents and requires careful guardrails against losing diagnostic context |
| **slimctx (`token_optimizer`)** | https://github.com/omkar9854/token_optimizer | Pure-Python stdlib reversible context compression (code skeletons, log template mining, MCP server) | Python runtime (zero third-party pip deps) | Reversible/structured compression without secondary LLM calls | Requires Python runtime or MCP server wiring rather than drop-in Node/npx CLI tooling |

## 2. Documented Failure Modes & Unmet Needs

1. **Over-aggressive output stripping that destroys root-cause evidence**
   - Naive head/tail truncation or blanket regex filtering frequently drops chained exception causes (e.g., Python `The above exception was the direct cause...`), compiler error codes (`TS####`), file:line pointers, or assertion diffs buried in the middle of a 1,500-line CI log.
   - When critical diagnostic lines disappear, the coding agent must run extra investigative commands or re-run uncompacted tests—wiping out any token reduction from the first turn.

2. **Conflating local stdout reduction with end-to-end API billing savings**
   - Independent empirical studies—including **JetBrains Research** ([Does "rtk" skill really cut agent tokens by 60–90%? We tested it](https://blog.jetbrains.com/ai/2026/07/rtk-claude-code-token-savings/)) and **Quesma** ([RTK reports huge token savings, but our cost benchmarks disagree](https://quesma.com/blog/does-rtk-make-ai-coding-cheaper/))—demonstrated a major gap between *command-output compression* (e.g., 80% smaller `git diff` or test log) and *total session API cost*.
   - Why: in multi-turn coding sessions, total input tokens are dominated by file reads, system prompts, conversation history accumulation, and prompt-cache behavior. Counterfactual dashboards that compare compressed outputs against unrequested full dumps inflate perceived savings.

3. **Prompt-cache invalidation hazards**
   - Modern LLM providers bill cached prompt prefixes at a sharp discount only when prefixes match byte-for-byte.
   - Injecting volatile data (timestamps, PIDs, temporary paths, non-deterministic ordering) early in context or rewriting historical prefixes breaks prompt caching and increases real cost even if raw character count drops.

4. **Opaque token estimates presented as exact counts**
   - The common `chars / 4` heuristic originates from clean English prose and routinely underestimates dense source code, JSON, symbols, and non-ASCII text (where real BPE tokenization can approach `chars / 2` to `chars / 3`).
   - Tools that print a single unqualified "tokens saved" integer mislead developers when no real BPE tokenizer (such as `cl100k_base` or `o200k_base` via `js-tiktoken`, https://www.npmjs.com/package/js-tiktoken) was executed.

5. **Secret and credential leakage into context**
   - Repository packers, search selectors, and persistent agent memory tools risk ingesting `.env` files, private keys (`*.pem`, `*.key`, `id_rsa`), `.npmrc` tokens, or bearer credentials unless security exclusions are enforced deterministically by default.

6. **Heavy native dependencies, shell-hook fragility, and cloud requirements**
   - Tools requiring Tree-sitter native compilation, Rust toolchains, Python runtimes, or secondary LLM summarization APIs create installation friction (especially on Windows) and introduce latency, non-determinism, or external data exfiltration risks.

## 3. Design Principles for TautKit

Directly addressing the failure modes above, TautKit's local context utilities and benchmarks follow six non-negotiable engineering rules:

1. **Zero runtime dependencies & offline determinism:** Pure Node.js standard library (`node:fs`, `node:path`, `node:crypto`, `node:child_process`) in strict TypeScript—no native builds, no Python/Rust prerequisite, no LLM API calls, deterministic output ordering to stay prompt-cache friendly.
2. **Error-retention invariant (100% critical signal survival):** Log trimming and test-failure extraction must preserve every compiler diagnostic, exception/traceback block, assertion diff, file:line pointer, and final summary—dropping only ANSI/spinner noise, passing-test chatter, and repetitive lines.
3. **Security-by-default exclusions:** Repository walkers and file selectors never read secret/credential files (`.env`, `.env.*`, `*.pem`, `*.key`, `id_rsa*`, `credentials*`, `.npmrc`, etc.) and explicitly report them as excluded; local project memory rejects secret-like payloads and wraps rendered output as untrusted reference data.
4. **Honest, labeled metrics:** Always report exact byte/char/line counts alongside clearly labeled heuristic estimates (`heuristic-chars-div-4` and `heuristic-code-aware`). When an optional BPE tokenizer (`js-tiktoken`, dev/benchmark dependency only) is installed, also report exact `cl100k_base` / `o200k_base` counts; when absent, report `null` and never fabricate exact token counts.
5. **No misleading billing claims:** Every benchmark report explicitly separates *local input size / token reduction* from *provider API billing savings*, noting prompt caching, conversation turns, and agent tool-calling effects.
6. **Composable opt-in CLI (not invasive shell-hook hijacking):** Every utility works cleanly via stdin, file arguments, or directory paths across Windows, macOS, and Linux, and pairs cleanly with lightweight progressive-disclosure skills.
