import { computeReductionStats } from "./budget.js";
import { isCriticalLogLine, resolveCarriageReturns, stripAnsi } from "./log-trim.js";
import type { TestFailureEntry, TestFailuresOptions, TestFailuresResult } from "./types.js";

/**
 * Deterministic test-failure extractor across major test runners:
 *   - Jest & Vitest
 *   - Node built-in `node:test` (spec & TAP reporters)
 *   - Pytest
 *   - Go `go test`
 *   - Cargo `cargo test`
 *   - Generic error / stack-trace fallback
 *
 * Drops passing-test chatter while retaining 100% of failing test names,
 * expected/received diffs, assertion messages, file:line locations, stack
 * traces, and runner summary lines.
 */

const FILE_LINE_RE =
  /(?:File\s+"([^"]+)",\s+line\s+(\d+)|([A-Za-z0-9_./\\-]+\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|py|go|rs|java|kt|cs|rb|php)):(\d+)(?::\d+)?)/;

function extractFileAndLine(lines: string[]): { file?: string; line?: number } {
  for (const line of lines) {
    const m = line.match(FILE_LINE_RE);
    if (m) {
      if (m[1] && m[2]) {
        return { file: m[1], line: Number(m[2]) };
      }
      if (m[3] && m[4]) {
        return { file: m[3], line: Number(m[4]) };
      }
    }
  }
  return {};
}

function isPassingNoiseLine(line: string): boolean {
  const t = line.trim();
  if (!t) return false;
  return (
    /^(?:PASS\s+|✓\s+|✔\s+|○\s+skipped|ok\s+\d+\s+-|---\s*PASS:|=== RUN\s+|ok\s+\S+\s+\d|\s*test\s+\S+\s+\.\.\.\s+ok$)/.test(
      t,
    ) ||
    /\.py::\S+\s+PASSED\b/.test(t) ||
    /^[.sSxX]+(?:\s+\[\s*\d+%\])?$/.test(t)
  );
}

function isSummaryLine(line: string): boolean {
  const t = line.trim();
  if (!t) return false;
  return (
    /^(?:Test Suites:|Tests:|Test Files\s+|Snapshots:|Time:|Duration\s+|Ran all test suites)/i.test(t) ||
    /^(?:ℹ|#)\s*(?:tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\b/i.test(t) ||
    /^={3,}\s*.*(?:\d+\s+failed|\d+\s+passed|\d+\s+error).*\s*={3,}$/i.test(t) ||
    /^test result:\s*(?:ok|FAILED)\./i.test(t) ||
    /^FAIL\t\S+/.test(t) ||
    /^FAILED\s+\S+::\S+/.test(t) ||
    /^\d+\s+passing|\d+\s+failing/i.test(t)
  );
}

function detectFrameworks(lines: string[]): string[] {
  const found = new Set<string>();
  for (const line of lines) {
    if (/^\s*●\s+/.test(line) || /^Test Suites:\s+/.test(line)) found.add("jest");
    if (/^ Test Files\s+/.test(line) || /^\s*FAIL\s+\S+\s+>\s+/.test(line)) found.add("vitest");
    if (
      /^ℹ\s+(?:tests|fail|pass)\s+\d+/.test(line) ||
      /^\s*not ok\s+\d+\s+-/.test(line) ||
      /^\s*✖\s+.+\(\d+(?:\.\d+)?ms\)/.test(line) ||
      /^failing tests:$/.test(line.trim())
    ) {
      found.add("node:test");
    }
    if (
      /^={3,}\s*FAILURES\s*={3,}/.test(line.trim()) ||
      /^FAILED\s+\S+::\S+/.test(line.trim()) ||
      /^_{3,}\s+\S+\s+_{3,}$/.test(line.trim())
    ) {
      found.add("pytest");
    }
    if (/^---\s*FAIL:\s+\S+/.test(line.trim()) || /^FAIL\t\S+/.test(line)) found.add("go");
    if (/^----\s+\S+\s+stdout\s+----$/.test(line.trim()) || /^test result:\s+FAILED\./.test(line.trim())) {
      found.add("cargo");
    }
  }
  return Array.from(found);
}

function extractPrimaryMessage(details: string[]): string {
  for (const line of details) {
    const t = line.trim();
    if (!t) continue;
    if (
      /^(?:E\s{2,}|AssertionError|TypeError|ReferenceError|Error:|expect\(|Expected:|Received:|thread '.+' panicked|Error\s*:)/.test(
        t,
      )
    ) {
      return t;
    }
  }
  return details.find((l) => l.trim().length > 0)?.trim() ?? "Test failed";
}

function parseFailuresMultiFramework(lines: string[]): {
  failures: TestFailureEntry[];
  summaryLines: string[];
  passedDropped: number;
} {
  const failures: TestFailureEntry[] = [];
  const summaryLines: string[] = [];
  const seenSummaries = new Set<string>();
  let passedDropped = 0;

  const pushSummary = (line: string): void => {
    const key = line.trim();
    if (!key || seenSummaries.has(key)) return;
    seenSummaries.add(key);
    summaryLines.push(line);
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (isSummaryLine(line)) {
      pushSummary(line);
      // Capture short pytest FAILED summary line as a fallback entry only if not already parsed from FAILURES section
      i += 1;
      continue;
    }

    if (isPassingNoiseLine(line)) {
      passedDropped += 1;
      i += 1;
      continue;
    }

    // 1. Jest failure block: `  ● Suite › test name`
    const jestMatch = line.match(/^\s*●\s+(.+)$/);
    if (jestMatch) {
      const testName = jestMatch[1].trim();
      const details: string[] = [];
      i += 1;
      while (i < lines.length) {
        const cur = lines[i];
        const curTrim = cur.trim();
        if (
          /^\s*●\s+/.test(cur) ||
          /^(?:PASS|FAIL)\s+\S+/.test(curTrim) ||
          /^={3,}\s*(?:FAILURES|short test summary|ERRORS)/.test(curTrim) ||
          isSummaryLine(cur)
        ) {
          break;
        }
        if (curTrim.length > 0 || details.length > 0) {
          details.push(cur);
        }
        i += 1;
      }
      while (details.length > 0 && details[details.length - 1].trim() === "") details.pop();
      const loc = extractFileAndLine(details);
      failures.push({
        framework: "jest",
        testName,
        ...loc,
        message: extractPrimaryMessage(details),
        details,
      });
      continue;
    }

    // 2. Vitest failure block: ` FAIL  src/foo.test.ts > suite > test`
    const vitestMatch = line.match(/^\s*FAIL\s+([^\s>]+)\s+>\s+(.+)$/);
    if (vitestMatch) {
      const fileHint = vitestMatch[1].trim();
      const testName = vitestMatch[2].trim();
      const details: string[] = [];
      i += 1;
      while (i < lines.length) {
        const cur = lines[i];
        const curTrim = cur.trim();
        if (
          /^\s*FAIL\s+\S+\s+>\s+/.test(cur) ||
          /^⎯{4,}/.test(curTrim) ||
          isSummaryLine(cur)
        ) {
          if (/^⎯{4,}/.test(curTrim)) i += 1;
          break;
        }
        if (curTrim.length > 0 || details.length > 0) details.push(cur);
        i += 1;
      }
      while (details.length > 0 && details[details.length - 1].trim() === "") details.pop();
      const loc = extractFileAndLine(details);
      failures.push({
        framework: "vitest",
        testName,
        file: loc.file ?? fileHint,
        ...(loc.line !== undefined ? { line: loc.line } : {}),
        message: extractPrimaryMessage(details),
        details,
      });
      continue;
    }

    // 3. Pytest failure block: `____ test_name ____`
    const pytestHeader = trimmed.match(/^_{3,}\s+(.+?)\s+_{3,}$/);
    if (pytestHeader) {
      const testName = pytestHeader[1].trim();
      const details: string[] = [];
      i += 1;
      while (i < lines.length) {
        const cur = lines[i];
        const curTrim = cur.trim();
        if (
          /^_{3,}\s+.+?\s+_{3,}$/.test(curTrim) ||
          /^={3,}\s+/.test(curTrim) ||
          isSummaryLine(cur)
        ) {
          break;
        }
        if (curTrim.length > 0 || details.length > 0) details.push(cur);
        i += 1;
      }
      while (details.length > 0 && details[details.length - 1].trim() === "") details.pop();
      const loc = extractFileAndLine(details);
      failures.push({
        framework: "pytest",
        testName,
        ...loc,
        message: extractPrimaryMessage(details),
        details,
      });
      continue;
    }

    // 4. Node `node:test` TAP failure: `not ok N - test name`
    const tapMatch = line.match(/^\s*not ok\s+\d+\s*-\s*(.+)$/);
    if (tapMatch) {
      const testName = tapMatch[1].trim();
      const details: string[] = [];
      i += 1;
      while (i < lines.length) {
        const cur = lines[i];
        const curTrim = cur.trim();
        if (
          /^\s*(?:ok|not ok)\s+\d+\s*-/.test(cur) ||
          /^#\s*(?:tests|pass|fail)\b/.test(curTrim) ||
          isSummaryLine(cur)
        ) {
          break;
        }
        if (curTrim.length > 0) details.push(cur);
        i += 1;
      }
      const loc = extractFileAndLine(details);
      failures.push({
        framework: "node:test",
        testName,
        ...loc,
        message: extractPrimaryMessage(details),
        details,
      });
      continue;
    }

    // 5. Node `node:test` spec reporter failure: `✖ test name (12.3ms)`
    const nodeSpecMatch = line.match(/^\s*✖\s+(.+?)(?:\s+\(\d+(?:\.\d+)?m?s\))?$/);
    if (nodeSpecMatch) {
      const testName = nodeSpecMatch[1].trim();
      const details: string[] = [];
      // Look back 1 line for `test at file:line:col` emitted right before `✖` in `failing tests:` section
      if (i > 0 && /^\s*test at\s+/.test(lines[i - 1])) {
        details.push(lines[i - 1].trim());
      }
      i += 1;
      while (i < lines.length) {
        const cur = lines[i];
        const curTrim = cur.trim();
        if (
          /^\s*[✖✔▶]\s+/.test(cur) ||
          /^\s*test at\s+/.test(cur) ||
          /^ℹ\s+/.test(curTrim) ||
          /^={3,}\s+/.test(curTrim) ||
          isSummaryLine(cur)
        ) {
          break;
        }
        if (curTrim.length > 0 || details.length > 0) details.push(cur);
        i += 1;
      }
      while (details.length > 0 && details[details.length - 1].trim() === "") details.pop();
      // Only record as detailed failure if it has diagnostic lines OR wasn't duplicated in summary
      const loc = extractFileAndLine(details);
      const existing = failures.find(
        (f) => f.framework === "node:test" && f.testName === testName,
      );
      if (existing) {
        if (details.length > existing.details.length) {
          existing.details = details;
          existing.message = extractPrimaryMessage(details);
          if (loc.file) existing.file = loc.file;
          if (loc.line !== undefined) existing.line = loc.line;
        }
      } else {
        failures.push({
          framework: "node:test",
          testName,
          ...loc,
          message: extractPrimaryMessage(details),
          details,
        });
      }
      continue;
    }

    // 6. Go `go test` failure: `--- FAIL: TestName (0.01s)`
    const goMatch = trimmed.match(/^---\s*FAIL:\s+(\S+)(?:\s+\([^)]+\))?/);
    if (goMatch) {
      const testName = goMatch[1];
      const details: string[] = [];
      i += 1;
      while (i < lines.length) {
        const cur = lines[i];
        const curTrim = cur.trim();
        if (
          /^---\s*(?:FAIL|PASS):/.test(curTrim) ||
          /^=== RUN\s+/.test(curTrim) ||
          /^FAIL\t/.test(cur) ||
          /^ok\t/.test(cur) ||
          isSummaryLine(cur)
        ) {
          break;
        }
        if (curTrim.length > 0) details.push(cur);
        i += 1;
      }
      const loc = extractFileAndLine(details);
      failures.push({
        framework: "go",
        testName,
        ...loc,
        message: extractPrimaryMessage(details),
        details,
      });
      continue;
    }

    // 7. Cargo `cargo test` failure: `---- module::test_name stdout ----`
    const cargoMatch = trimmed.match(/^----\s+(\S+)\s+stdout\s+----$/);
    if (cargoMatch) {
      const testName = cargoMatch[1];
      const details: string[] = [];
      i += 1;
      while (i < lines.length) {
        const cur = lines[i];
        const curTrim = cur.trim();
        if (
          /^----\s+\S+\s+stdout\s+----$/.test(curTrim) ||
          /^failures:$/.test(curTrim) ||
          isSummaryLine(cur)
        ) {
          break;
        }
        if (curTrim.length > 0 || details.length > 0) details.push(cur);
        i += 1;
      }
      while (details.length > 0 && details[details.length - 1].trim() === "") details.pop();
      const loc = extractFileAndLine(details);
      failures.push({
        framework: "cargo",
        testName,
        ...loc,
        message: extractPrimaryMessage(details),
        details,
      });
      continue;
    }

    i += 1;
  }

  // Pytest short-summary fallback: if pytest FAILED lines exist without detailed blocks
  for (const sLine of summaryLines) {
    const pm = sLine.trim().match(/^FAILED\s+([^\s:]+)::(\S+)(?:\s+-\s+(.*))?$/);
    if (pm) {
      const fullTest = `${pm[1]}::${pm[2]}`;
      const shortName = pm[2];
      const alreadyCaptured = failures.some(
        (f) => f.framework === "pytest" && (f.testName === shortName || f.testName === fullTest),
      );
      if (!alreadyCaptured) {
        failures.push({
          framework: "pytest",
          testName: fullTest,
          file: pm[1],
          message: pm[3]?.trim() || sLine.trim(),
          details: [sLine.trim()],
        });
      }
    }
  }

  // Generic error/stack-trace fallback when no structured test framework failure matched
  if (failures.length === 0) {
    let idx = 0;
    while (idx < lines.length) {
      if (isCriticalLogLine(lines[idx]) && !isSummaryLine(lines[idx])) {
        const block: string[] = [lines[idx]];
        idx += 1;
        while (idx < lines.length && lines[idx].trim().length > 0 && !isPassingNoiseLine(lines[idx])) {
          if (isSummaryLine(lines[idx])) {
            pushSummary(lines[idx]);
            idx += 1;
            break;
          }
          block.push(lines[idx]);
          idx += 1;
          if (block.length >= 25) break;
        }
        const loc = extractFileAndLine(block);
        failures.push({
          framework: "generic",
          testName: block[0].trim().slice(0, 100),
          ...loc,
          message: extractPrimaryMessage(block),
          details: block,
        });
      } else {
        idx += 1;
      }
    }
  }

  return { failures, summaryLines, passedDropped };
}

/**
 * Extracts actionable test failures and summaries from noisy test runner output.
 */
export function extractTestFailures(
  input: string,
  options: TestFailuresOptions = {},
): TestFailuresResult {
  const cleanedLines = resolveCarriageReturns(stripAnsi(input));
  const detectedFrameworks = detectFrameworks(cleanedLines);
  const { failures, summaryLines } = parseFailuresMultiFramework(cleanedLines);

  const frameworkLabel =
    detectedFrameworks.length === 0
      ? "generic"
      : detectedFrameworks.length === 1
        ? detectedFrameworks[0]
        : detectedFrameworks.join("+");

  const out: string[] = [];
  out.push(`# Test Failure Summary (${frameworkLabel})`);
  out.push(`Total failures extracted: ${failures.length}`);

  if (failures.length === 0) {
    out.push("");
    out.push("No test failures detected.");
  } else {
    for (let i = 0; i < failures.length; i++) {
      const f = failures[i];
      const locStr = f.file
        ? ` (${f.file}${f.line !== undefined ? `:${f.line}` : ""})`
        : "";
      out.push("");
      out.push(`## Failure ${i + 1} [${f.framework}]: ${f.testName}${locStr}`);
      for (const detailLine of f.details) {
        out.push(detailLine);
      }
    }
  }

  if (summaryLines.length > 0) {
    out.push("");
    out.push("## Runner Summary");
    for (const s of summaryLines) {
      out.push(s);
    }
  }

  // Optional maxLines cap: trim only redundant blank/verbose trace tail while NEVER losing headers/assertions/summary
  let finalLines = out;
  if (typeof options.maxLines === "number" && options.maxLines > 20 && out.length > options.maxLines) {
    const essential = out.filter(
      (l) =>
        l.startsWith("#") ||
        l.startsWith("##") ||
        isCriticalLogLine(l) ||
        isSummaryLine(l) ||
        /^\s*(?:Expected|Received|Actual|\+|-|E\s{2,}|at\s+)/.test(l),
    );
    finalLines = essential.length > 0 ? essential : out.slice(0, options.maxLines);
  }

  const text = finalLines.join("\n");
  const stats = computeReductionStats(input, text);

  return {
    framework: frameworkLabel,
    failures,
    summaryLines,
    totalFailures: failures.length,
    text,
    stats,
  };
}
