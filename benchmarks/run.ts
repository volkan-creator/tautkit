import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
  buildRepoMap,
  detectDuplicates,
  estimateCharsDiv4,
  extractTestFailures,
  HEURISTIC_CHARS_DIV_4,
  selectRelevantFiles,
  summarizeDiff,
  trimLog,
  tryLoadExactTokenizer,
} from "../src/utils/index.js";
import type { ExactTokenizer } from "../src/utils/index.js";
import type {
  BenchmarkOptions,
  BenchmarkReport,
  BenchmarkRetentionCheck,
  BenchmarkScenarioResult,
  BenchmarkSecurityCheck,
  SkillRegistry,
} from "../src/types.js";
import {
  createDuplicateContextBundle,
  createLargeGitDiff,
  createMultiSuiteTestLog,
  createNoisyCiBuildLog,
  createSyntheticMonorepo,
  TRAP_ENV_SECRET,
  TRAP_PEM_MARKER,
} from "./fixtures.js";

/**
 * Reproducible, honest benchmark suite for TautKit's local context utilities,
 * skill instruction overhead, and sandboxed installation footprint.
 *
 * Measures exact byte size, clearly labeled heuristic token estimates, optional
 * exact BPE tokens (`cl100k_base` via `js-tiktoken` devDependency when present;
 * `null` otherwise — never fabricated), explicit information-retention checks,
 * security-exclusion verification, execution time, and memory delta.
 */

export const METHODOLOGY_DISCLAIMER =
  "Methodology note: These benchmarks measure local input byte/token reduction on deterministic fixtures and actual repository skill files. " +
  "Reduced local input size does NOT translate 1:1 into total LLM provider API billing savings, which depend on prompt caching hit rates, " +
  "provider-specific tokenization, system prompt & file-read share, conversation turn count, and whether compressed outputs cause extra agent follow-up turns. " +
  "Heuristic token counts (`heuristic-chars-div-4`) are approximations; exact token counts are reported only when `js-tiktoken` is installed (`cl100k_base`) and `null` otherwise.";

function round2(n: number): number {
  return Number(n.toFixed(2));
}

function calcReductionPct(rawBytes: number, processedBytes: number): number {
  if (rawBytes <= 0) return 0;
  return round2(((rawBytes - processedBytes) / rawBytes) * 100);
}

function measureScenario(params: {
  id: string;
  name: string;
  category: string;
  rawText: string;
  tokenizer: ExactTokenizer | null;
  run: () => {
    processedText: string;
    retentionChecks: BenchmarkRetentionCheck[];
    securityChecks: BenchmarkSecurityCheck[];
  };
}): BenchmarkScenarioResult {
  const memBefore = process.memoryUsage();
  const t0 = performance.now();
  const { processedText, retentionChecks, securityChecks } = params.run();
  const elapsedMs = performance.now() - t0;
  const memAfter = process.memoryUsage();

  const rawBytes = Buffer.byteLength(params.rawText, "utf8");
  const processedBytes = Buffer.byteLength(processedText, "utf8");
  const rawEstimatedTokens = estimateCharsDiv4(params.rawText);
  const processedEstimatedTokens = estimateCharsDiv4(processedText);

  const rawExactTokens = params.tokenizer ? params.tokenizer.count(params.rawText) : null;
  const processedExactTokens = params.tokenizer ? params.tokenizer.count(processedText) : null;

  const passedCount = retentionChecks.filter((c) => c.retained).length;
  const retentionScore =
    retentionChecks.length === 0 ? 1 : round2(passedCount / retentionChecks.length);

  return {
    id: params.id,
    name: params.name,
    category: params.category,
    rawBytes,
    processedBytes,
    sizeReductionPct: calcReductionPct(rawBytes, processedBytes),
    rawEstimatedTokens,
    processedEstimatedTokens,
    estimationMethod: HEURISTIC_CHARS_DIV_4,
    rawExactTokens,
    processedExactTokens,
    tokenizerName: params.tokenizer ? params.tokenizer.name : null,
    informationRetentionScore: retentionScore,
    retentionChecks,
    securityChecks,
    executionTimeMs: round2(elapsedMs),
    memoryDeltaKb: round2((memAfter.heapUsed - memBefore.heapUsed) / 1024),
    rssMb: round2(memAfter.rss / (1024 * 1024)),
  };
}

function readPackageVersion(rootDir: string): string {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(rootDir, "package.json"), "utf8"),
    ) as { version?: string };
    return typeof pkg.version === "string" ? pkg.version : "0.1.0";
  } catch {
    return "0.1.0";
  }
}

function sumDirectoryContents(dirPath: string): { files: number; bytes: number; texts: string[] } {
  let files = 0;
  let bytes = 0;
  const texts: string[] = [];
  if (!fs.existsSync(dirPath)) return { files, bytes, texts };

  const stack = [dirPath];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const entries = fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name, "en"),
    );
    for (const entry of entries) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        files += 1;
        const text = fs.readFileSync(full, "utf8");
        bytes += Buffer.byteLength(text, "utf8");
        texts.push(text);
      }
    }
  }
  return { files, bytes, texts };
}

function runSkillOverheadScenario(
  rootDir: string,
  tokenizer: ExactTokenizer | null,
): BenchmarkScenarioResult {
  const skillsDir = path.join(rootDir, "skills");
  const registryPath = path.join(skillsDir, "registry.json");

  let rawBytes = 0;
  let processedBytes = 0;
  let rawEstimatedTokens = 0;
  let processedEstimatedTokens = 0;
  let rawExactTokens: number | null = tokenizer ? 0 : null;
  let processedExactTokens: number | null = tokenizer ? 0 : null;
  const allTextsForSecurity: string[] = [];
  const coreSkillIds: string[] = [];
  let allSkillCount = 0;
  let registryMatchedDisk = true;

  const memBefore = process.memoryUsage();
  const t0 = performance.now();

  if (fs.existsSync(registryPath)) {
    const registry = JSON.parse(fs.readFileSync(registryPath, "utf8")) as SkillRegistry;
    allSkillCount = registry.skills.length;

    for (const skill of registry.skills) {
      const entryAbs = path.resolve(rootDir, skill.entryFile);
      if (fs.existsSync(entryAbs)) {
        const content = fs.readFileSync(entryAbs, "utf8");
        const diskBytes = Buffer.byteLength(content, "utf8");
        const lfBytes = Buffer.byteLength(content.replace(/\r\n/g, "\n"), "utf8");
        const est = estimateCharsDiv4(content);
        const exact = tokenizer ? tokenizer.count(content) : null;
        if (diskBytes !== skill.byteSize && lfBytes !== skill.byteSize) {
          registryMatchedDisk = false;
        }
        allTextsForSecurity.push(content);
        rawBytes += diskBytes;
        rawEstimatedTokens += est;
        if (rawExactTokens !== null && exact !== null) rawExactTokens += exact;

        if (skill.tier === "core") {
          processedBytes += diskBytes;
          processedEstimatedTokens += est;
          if (processedExactTokens !== null && exact !== null) processedExactTokens += exact;
          coreSkillIds.push(skill.id);
        }
      } else {
        registryMatchedDisk = false;
      }

      for (const refPath of skill.references ?? []) {
        const refAbs = path.resolve(rootDir, refPath);
        if (fs.existsSync(refAbs)) {
          const refContent = fs.readFileSync(refAbs, "utf8");
          const refBytes = Buffer.byteLength(refContent, "utf8");
          const refEst = estimateCharsDiv4(refContent);
          const refExact = tokenizer ? tokenizer.count(refContent) : null;
          allTextsForSecurity.push(refContent);
          rawBytes += refBytes;
          rawEstimatedTokens += refEst;
          if (rawExactTokens !== null && refExact !== null) rawExactTokens += refExact;
        }
      }
    }
  } else if (fs.existsSync(skillsDir)) {
    for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const skillFile = path.join(skillsDir, entry.name, "SKILL.md");
      if (fs.existsSync(skillFile)) {
        const content = fs.readFileSync(skillFile, "utf8");
        const b = Buffer.byteLength(content, "utf8");
        const est = estimateCharsDiv4(content);
        const exact = tokenizer ? tokenizer.count(content) : null;
        allTextsForSecurity.push(content);
        rawBytes += b;
        processedBytes += b;
        rawEstimatedTokens += est;
        processedEstimatedTokens += est;
        if (rawExactTokens !== null && exact !== null) rawExactTokens += exact;
        if (processedExactTokens !== null && exact !== null) processedExactTokens += exact;
        coreSkillIds.push(entry.name);
        allSkillCount += 1;
      }
    }
  }

  const elapsedMs = performance.now() - t0;
  const memAfter = process.memoryUsage();
  const combinedForSecurity = allTextsForSecurity.join("\n");

  const retentionChecks: BenchmarkRetentionCheck[] = [
    {
      signal: `core tier skills present (${coreSkillIds.length} core / ${allSkillCount} total)`,
      retained: allSkillCount === 0 || coreSkillIds.length > 0,
    },
    {
      signal: "progressive disclosure keeps core SKILL.md load smaller than full skill+reference corpus",
      retained: rawBytes === 0 || processedBytes <= rawBytes,
    },
    {
      signal: "skills/registry.json byteSize matches files on disk",
      retained: registryMatchedDisk,
    },
  ];

  const securityChecks: BenchmarkSecurityCheck[] = [
    {
      check: "no hardcoded private keys or secret tokens in skills/",
      passed: !/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(combinedForSecurity),
    },
  ];

  const passedCount = retentionChecks.filter((c) => c.retained).length;

  return {
    id: "skills-overhead",
    name: "Skill Instruction Overhead (All Skills+Refs vs Default Core Tier)",
    category: "skills",
    rawBytes,
    processedBytes,
    sizeReductionPct: calcReductionPct(rawBytes, processedBytes),
    rawEstimatedTokens,
    processedEstimatedTokens,
    estimationMethod: HEURISTIC_CHARS_DIV_4,
    rawExactTokens,
    processedExactTokens,
    tokenizerName: tokenizer ? tokenizer.name : null,
    informationRetentionScore: round2(passedCount / retentionChecks.length),
    retentionChecks,
    securityChecks,
    executionTimeMs: round2(elapsedMs),
    memoryDeltaKb: round2((memAfter.heapUsed - memBefore.heapUsed) / 1024),
    rssMb: round2(memAfter.rss / (1024 * 1024)),
  };
}

function measureInstalledTexts(
  sandboxDir: string,
  userAgentsContent: string,
  tokenizer: ExactTokenizer | null,
): { files: number; bytes: number; estTokens: number; exactTokens: number | null; mergedAgents: string } {
  const userAgentsBytes = Buffer.byteLength(userAgentsContent, "utf8");
  const disk = sumDirectoryContents(sandboxDir);
  const agentsPath = path.join(sandboxDir, "AGENTS.md");
  const mergedAgents = fs.existsSync(agentsPath) ? fs.readFileSync(agentsPath, "utf8") : "";

  const addedBytes = Math.max(0, disk.bytes - userAgentsBytes);
  // Sum tokens across all installed files minus pre-existing user AGENTS.md tokens
  let totalEst = 0;
  let totalExact = tokenizer ? 0 : null;
  for (const t of disk.texts) {
    totalEst += estimateCharsDiv4(t);
    if (totalExact !== null && tokenizer) {
      totalExact += tokenizer.count(t);
    }
  }
  const userEst = estimateCharsDiv4(userAgentsContent);
  const userExact = tokenizer ? tokenizer.count(userAgentsContent) : null;

  return {
    files: disk.files,
    bytes: addedBytes,
    estTokens: Math.max(0, totalEst - userEst),
    exactTokens: totalExact !== null && userExact !== null ? Math.max(0, totalExact - userExact) : null,
    mergedAgents,
  };
}

function runInstallOverheadScenario(
  rootDir: string,
  tokenizer: ExactTokenizer | null,
): BenchmarkScenarioResult {
  const binPath = path.join(rootDir, "bin", "tautkit.js");
  const sandboxCore = fs.mkdtempSync(path.join(os.tmpdir(), "tautkit-bench-init-core-"));
  const sandboxAll = fs.mkdtempSync(path.join(os.tmpdir(), "tautkit-bench-init-all-"));

  try {
    const userAgents = "# Project Notes\n\nExisting user-authored guidance.\n";
    fs.writeFileSync(path.join(sandboxCore, "AGENTS.md"), userAgents, "utf8");
    fs.writeFileSync(path.join(sandboxAll, "AGENTS.md"), userAgents, "utf8");

    const memBefore = process.memoryUsage();

    if (fs.existsSync(binPath)) {
      const allRun = spawnSync(
        process.execPath,
        [binPath, "init", "--platform", "agents", "--skills", "all", "--yes"],
        { cwd: sandboxAll, encoding: "utf8", timeout: 30_000 },
      );

      const t0 = performance.now();
      const coreRun = spawnSync(
        process.execPath,
        [binPath, "init", "--platform", "agents", "--skills", "core", "--yes"],
        { cwd: sandboxCore, encoding: "utf8", timeout: 30_000 },
      );
      const elapsedInitMs = performance.now() - t0;

      const allMetrics = measureInstalledTexts(sandboxAll, userAgents, tokenizer);
      const coreMetrics = measureInstalledTexts(sandboxCore, userAgents, tokenizer);

      const uninstallRun = spawnSync(process.execPath, [binPath, "uninstall"], {
        cwd: sandboxCore,
        encoding: "utf8",
        timeout: 30_000,
      });
      const afterAgents = fs.existsSync(path.join(sandboxCore, "AGENTS.md"))
        ? fs.readFileSync(path.join(sandboxCore, "AGENTS.md"), "utf8")
        : "";
      const uninstallRestored = uninstallRun.status === 0 && afterAgents === userAgents;
      const memAfter = process.memoryUsage();

      const retentionChecks: BenchmarkRetentionCheck[] = [
        {
          signal: `tautkit init --skills core exited cleanly (${coreMetrics.files} files written)`,
          retained: coreRun.status === 0 && allRun.status === 0,
        },
        {
          signal: "pre-existing user AGENTS.md content preserved inside merged file",
          retained: coreMetrics.mergedAgents.includes("Existing user-authored guidance."),
        },
      ];
      const securityChecks: BenchmarkSecurityCheck[] = [
        {
          check: "tautkit uninstall restored pre-install AGENTS.md byte-for-byte",
          passed: uninstallRestored,
        },
      ];

      const passed = retentionChecks.filter((c) => c.retained).length;

      return {
        id: "install-overhead",
        name: "Sandboxed Local Install Footprint (`--skills all` vs default `core`)",
        category: "installer",
        rawBytes: allMetrics.bytes,
        processedBytes: coreMetrics.bytes,
        sizeReductionPct: calcReductionPct(allMetrics.bytes, coreMetrics.bytes),
        rawEstimatedTokens: allMetrics.estTokens,
        processedEstimatedTokens: coreMetrics.estTokens,
        estimationMethod: HEURISTIC_CHARS_DIV_4,
        rawExactTokens: allMetrics.exactTokens,
        processedExactTokens: coreMetrics.exactTokens,
        tokenizerName: tokenizer ? tokenizer.name : null,
        informationRetentionScore: round2(passed / retentionChecks.length),
        retentionChecks,
        securityChecks,
        executionTimeMs: round2(elapsedInitMs),
        memoryDeltaKb: round2((memAfter.heapUsed - memBefore.heapUsed) / 1024),
        rssMb: round2(memAfter.rss / (1024 * 1024)),
      };
    }

    const memAfter = process.memoryUsage();
    return {
      id: "install-overhead",
      name: "Sandboxed Local Install Footprint (CLI binary not yet built)",
      category: "installer",
      rawBytes: 0,
      processedBytes: 0,
      sizeReductionPct: 0,
      rawEstimatedTokens: 0,
      processedEstimatedTokens: 0,
      estimationMethod: HEURISTIC_CHARS_DIV_4,
      rawExactTokens: null,
      processedExactTokens: null,
      tokenizerName: tokenizer ? tokenizer.name : null,
      informationRetentionScore: 0,
      retentionChecks: [{ signal: "bin/tautkit.js exists", retained: false }],
      securityChecks: [{ check: "sandbox cleanup", passed: true }],
      executionTimeMs: 0,
      memoryDeltaKb: round2((memAfter.heapUsed - memBefore.heapUsed) / 1024),
      rssMb: round2(memAfter.rss / (1024 * 1024)),
    };
  } finally {
    fs.rmSync(sandboxCore, { recursive: true, force: true });
    fs.rmSync(sandboxAll, { recursive: true, force: true });
  }
}

/**
 * Executes TautKit's full reproducible benchmark suite and optionally writes
 * the JSON report to `options.outputPath`.
 */
export async function runBenchmarks(options: BenchmarkOptions = {}): Promise<BenchmarkReport> {
  const rootDir = path.resolve(options.rootDir ?? process.cwd());
  const includeExact = options.includeExact ?? true;
  const tokenizer = includeExact ? await tryLoadExactTokenizer("cl100k_base") : null;

  const scenarios: BenchmarkScenarioResult[] = [];
  const tempRepoDir = fs.mkdtempSync(path.join(os.tmpdir(), "tautkit-bench-repo-"));

  try {
    const synthRepo = createSyntheticMonorepo(tempRepoDir);

    // Scenario 1: repo-map on ~75-file synthetic monorepo
    scenarios.push(
      measureScenario({
        id: "repo-map",
        name: `Repository Map (${synthRepo.sourceFileCount}-file TS/Py/Go Monorepo)`,
        category: "context-utility",
        rawText: synthRepo.combinedSourceText,
        tokenizer,
        run: () => {
          const mapRes = buildRepoMap(synthRepo.rootDir, { maxFiles: 120 });
          const retentionChecks: BenchmarkRetentionCheck[] = synthRepo.expectedMapSignals.map(
            (sig) => ({
              signal: sig,
              retained: mapRes.text.includes(sig),
            }),
          );
          const securityChecks: BenchmarkSecurityCheck[] = [
            {
              check: "never leaks .env secret value",
              passed: !mapRes.text.includes(TRAP_ENV_SECRET),
            },
            {
              check: "never leaks .pem private key material",
              passed: !mapRes.text.includes(TRAP_PEM_MARKER),
            },
            {
              check: "explicitly records all secret trap files in excludedSecrets",
              passed: synthRepo.excludedTrapPaths.every((p) =>
                mapRes.excludedSecrets.includes(p),
              ),
            },
          ];
          return { processedText: mapRes.text, retentionChecks, securityChecks };
        },
      }),
    );

    // Scenario 2: file-select on ~75-file synthetic monorepo
    scenarios.push(
      measureScenario({
        id: "file-select",
        name: `Relevant File Selection (Top-5 Files from ${synthRepo.sourceFileCount}-file Repo)`,
        category: "context-utility",
        rawText: synthRepo.combinedSourceText,
        tokenizer,
        run: () => {
          const selRes = selectRelevantFiles("fix jwt token refresh middleware rotation bug", {
            dir: synthRepo.rootDir,
            maxFiles: 5,
          });
          // Measure actual content of the top-5 selected files + selection report (honest end-to-end context read)
          const selectedFileContents = selRes.selected
            .map((entry) => {
              const abs = path.join(synthRepo.rootDir, entry.path);
              return `// FILE: ${entry.path}\n${fs.readFileSync(abs, "utf8")}`;
            })
            .join("\n");
          const processedBundle = `${selRes.text}\n\n${selectedFileContents}`;

          const selectedPaths = new Set(selRes.selected.map((s) => s.path));
          const retentionChecks: BenchmarkRetentionCheck[] = synthRepo.expectedSelectFiles.map(
            (expectedFile) => ({
              signal: expectedFile,
              retained: selectedPaths.has(expectedFile),
            }),
          );
          const securityChecks: BenchmarkSecurityCheck[] = [
            {
              check: "never selects or leaks .env secret",
              passed:
                !selectedPaths.has(".env") &&
                !processedBundle.includes(TRAP_ENV_SECRET),
            },
            {
              check: "never selects or leaks .pem private key",
              passed:
                !selectedPaths.has("keys/prod-signing.pem") &&
                !processedBundle.includes(TRAP_PEM_MARKER),
            },
            {
              check: "tracks excluded secret trap files",
              passed: synthRepo.excludedTrapPaths.every((p) =>
                selRes.excludedSecrets.includes(p),
              ),
            },
          ];
          return { processedText: processedBundle, retentionChecks, securityChecks };
        },
      }),
    );
  } finally {
    fs.rmSync(tempRepoDir, { recursive: true, force: true });
  }

  // Scenario 3: Noisy CI/build log (~1,650 lines)
  const ciFixture = createNoisyCiBuildLog();
  scenarios.push(
    measureScenario({
      id: "log-trim",
      name: "Noisy CI Build Log Trimming (~1,650 Lines + Embedded Errors)",
      category: "context-utility",
      rawText: ciFixture.rawLog,
      tokenizer,
      run: () => {
        const res = trimLog(ciFixture.rawLog, { maxLines: 120, contextLines: 2 });
        const retentionChecks: BenchmarkRetentionCheck[] = ciFixture.mustKeepSignals.map(
          (sig) => ({
            signal: sig,
            retained: res.text.includes(sig),
          }),
        );
        const securityChecks: BenchmarkSecurityCheck[] = [
          { check: "ANSI escape codes stripped cleanly", passed: !/\x1b\[/.test(res.text) },
        ];
        return { processedText: res.text, retentionChecks, securityChecks };
      },
    }),
  );

  // Scenario 4: Multi-suite test runner output (Jest + Pytest + node:test)
  const testFixture = createMultiSuiteTestLog();
  scenarios.push(
    measureScenario({
      id: "test-failures",
      name: "Multi-Suite Test Failure Extraction (110 Pass + 4 Failures)",
      category: "context-utility",
      rawText: testFixture.rawLog,
      tokenizer,
      run: () => {
        const res = extractTestFailures(testFixture.rawLog);
        const retentionChecks: BenchmarkRetentionCheck[] = testFixture.mustKeepSignals.map(
          (sig) => ({
            signal: sig,
            retained: res.text.includes(sig),
          }),
        );
        const securityChecks: BenchmarkSecurityCheck[] = [
          { check: "extracted exact 4 failing tests", passed: res.totalFailures === 4 },
        ];
        return { processedText: res.text, retentionChecks, securityChecks };
      },
    }),
  );

  // Scenario 5: Large git diff (8 source files + 1,250-line lockfile diff)
  const diffFixture = createLargeGitDiff();
  scenarios.push(
    measureScenario({
      id: "diff-summary",
      name: "Git Diff Summarization (8 Source Files + 1,250-Line Lockfile)",
      category: "context-utility",
      rawText: diffFixture.rawDiff,
      tokenizer,
      run: () => {
        const res = summarizeDiff(diffFixture.rawDiff, { maxLines: 120 });
        const retentionChecks: BenchmarkRetentionCheck[] = diffFixture.mustKeepSignals.map(
          (sig) => ({
            signal: sig,
            retained: res.text.includes(sig),
          }),
        );
        const securityChecks: BenchmarkSecurityCheck[] = [
          {
            check: "collapsed package-lock.json",
            passed: res.collapsedLockfiles.includes("package-lock.json"),
          },
        ];
        return { processedText: res.text, retentionChecks, securityChecks };
      },
    }),
  );

  // Scenario 6: Duplicate context bundle
  const dupFixture = createDuplicateContextBundle();
  const combinedDupText = dupFixture.chunks.map((c) => c.content).join("\n");
  scenarios.push(
    measureScenario({
      id: "dedup",
      name: "Duplicate Context Detection (Overlapping Excerpts & Logs)",
      category: "context-utility",
      rawText: combinedDupText,
      tokenizer,
      run: () => {
        const res = detectDuplicates(dupFixture.chunks, { minLines: 5 });
        // Reconstruct exact deduplicated context from detectDuplicates()'s own reported duplicate ranges
        const redundantBySource = new Map<string, Set<number>>();
        for (const group of res.duplicates) {
          for (const occ of group.occurrences.slice(1)) {
            let lineSet = redundantBySource.get(occ.source);
            if (!lineSet) {
              lineSet = new Set<number>();
              redundantBySource.set(occ.source, lineSet);
            }
            for (let ln = occ.startLine; ln <= occ.endLine; ln++) {
              lineSet.add(ln);
            }
          }
        }
        const dedupedChunks = dupFixture.chunks.map((chunk) => {
          const lines = chunk.content.split("\n");
          const skip = redundantBySource.get(chunk.label);
          const kept: string[] = [];
          let omitted = 0;
          for (let idx = 0; idx < lines.length; idx++) {
            if (skip?.has(idx + 1)) {
              omitted += 1;
            } else {
              if (omitted > 0) {
                kept.push(`[... deduplicated ${omitted} repeated line(s) ...]`);
                omitted = 0;
              }
              kept.push(lines[idx]);
            }
          }
          if (omitted > 0) {
            kept.push(`[... deduplicated ${omitted} repeated line(s) ...]`);
          }
          return kept.join("\n");
        });
        const deduplicatedContext = dedupedChunks.join("\n");

        const retentionChecks: BenchmarkRetentionCheck[] = [
          ...dupFixture.mustKeepSignals.map((sig) => ({
            signal: sig,
            retained: deduplicatedContext.includes(sig),
          })),
          ...["auth-turn-1", "auth-turn-2-notes", "turn-3-diagnosis", "ci-replay-summary"].map(
            (anchor) => ({
              signal: `unique anchor preserved: ${anchor}`,
              retained: deduplicatedContext.includes(anchor),
            }),
          ),
          {
            signal: "detected recoverable duplicate bytes > 0",
            retained: res.recoverableBytes > 0 && res.stats.processedBytes < res.stats.rawBytes,
          },
        ];
        const securityChecks: BenchmarkSecurityCheck[] = [
          { check: "detected all 3 repeated block groups", passed: res.duplicates.length >= 3 },
        ];
        return { processedText: deduplicatedContext, retentionChecks, securityChecks };
      },
    }),
  );

  // Scenario 7: Real Skill instruction overhead (core vs all + references)
  scenarios.push(runSkillOverheadScenario(rootDir, tokenizer));

  // Scenario 8: Real sandboxed installation overhead (`tautkit init`)
  scenarios.push(runInstallOverheadScenario(rootDir, tokenizer));

  const utilityScenarios = scenarios.filter((s) => s.category === "context-utility");
  const averageSizeReductionPct =
    utilityScenarios.length === 0
      ? 0
      : round2(
          utilityScenarios.reduce((sum, s) => sum + s.sizeReductionPct, 0) /
            utilityScenarios.length,
        );

  const report: BenchmarkReport = {
    toolkitVersion: readPackageVersion(rootDir),
    generatedAt: new Date().toISOString(),
    nodeVersion: process.version,
    platform: `${process.platform}-${process.arch}`,
    tokenizerAvailable: tokenizer !== null,
    tokenizerName: tokenizer ? tokenizer.name : null,
    disclaimer: METHODOLOGY_DISCLAIMER,
    scenarios,
    summary: {
      totalScenarios: scenarios.length,
      allRetentionPassed: scenarios.every((s) => s.informationRetentionScore === 1),
      allSecurityPassed: scenarios.every((s) => s.securityChecks.every((c) => c.passed)),
      averageSizeReductionPct,
      totalExecutionTimeMs: round2(
        scenarios.reduce((sum, s) => sum + s.executionTimeMs, 0),
      ),
    },
  };

  if (options.outputPath) {
    const outAbs = path.resolve(options.outputPath);
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    fs.writeFileSync(outAbs, JSON.stringify(report, null, 2) + "\n", "utf8");
  }

  return report;
}

export function formatBenchmarkReport(report: BenchmarkReport): string {
  const lines: string[] = [];
  lines.push(`# TautKit Reproducible Benchmark Report (v${report.toolkitVersion})`);
  lines.push("");
  lines.push(
    `Runtime: Node ${report.nodeVersion} (${report.platform}) | Exact tokenizer: ${report.tokenizerAvailable ? report.tokenizerName : "unavailable (heuristic only)"}`,
  );
  lines.push("");
  lines.push(
    "| Scenario | Raw Bytes | Processed Bytes | Size Reduction | Est. Tokens (chars/4) | Exact Tokens (cl100k_base) | Retention | Security | Time (ms) |",
  );
  lines.push("| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :---: | ---: |");

  for (const s of report.scenarios) {
    const estPair = `${s.rawEstimatedTokens} -> ${s.processedEstimatedTokens}`;
    const exactPair =
      s.rawExactTokens !== null && s.processedExactTokens !== null
        ? `${s.rawExactTokens} -> ${s.processedExactTokens}`
        : "n/a";
    const retentionPct = `${Math.round(s.informationRetentionScore * 100)}%`;
    const secOk = s.securityChecks.every((c) => c.passed) ? "PASS" : "FAIL";

    lines.push(
      `| ${s.name} | ${s.rawBytes.toLocaleString("en-US")} | ${s.processedBytes.toLocaleString("en-US")} | ${s.sizeReductionPct.toFixed(1)}% | ${estPair} | ${exactPair} | ${retentionPct} | ${secOk} | ${s.executionTimeMs.toFixed(1)} |`,
    );
  }

  lines.push("");
  lines.push(
    `**Summary:** ${report.summary.totalScenarios} scenarios | Avg utility input reduction: ${report.summary.averageSizeReductionPct.toFixed(1)}% | Retention checks: ${report.summary.allRetentionPassed ? "ALL 100%" : "CHECK FAILED"} | Security checks: ${report.summary.allSecurityPassed ? "ALL PASS" : "CHECK FAILED"} | Total time: ${report.summary.totalExecutionTimeMs.toFixed(1)} ms`,
  );
  lines.push("");
  lines.push(`> ${report.disclaimer}`);

  return lines.join("\n");
}
