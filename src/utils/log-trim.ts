import { computeReductionStats } from "./budget.js";
import type { LogTrimOptions, LogTrimResult } from "./types.js";

/**
 * Terminal log trimming & repeated-output compression utility.
 *
 * CRITICAL INVARIANT:
 *   NEVER drops errors, exceptions, assertion failures, stack trace frames,
 *   compiler diagnostics (`TS####`, `error:`, `ERR!`, `FAIL`, `Traceback`,
 *   `panic:`), file:line pointers, or final exit summaries!
 *
 * Removes ANSI escape sequences, carriage-return spinner overwrites, and
 * consecutive identical or structurally repeated chatter lines while keeping
 * head context, all error blocks with surrounding context, and tail summary.
 */

// CSI sequences (\x1b[...m), OSC sequences (\x1b]...BEL/ST), and simple ESC codes
const ANSI_REGEX =
  /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;

const PURE_SPINNER_LINE = /^[|/\\\-⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏\s.=*>#\[\]%0-9]+$/;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_REGEX, "");
}

/**
 * Resolves terminal `\r` overwrites (progress bars, spinners) while preserving
 * normal CRLF (`\r\n`) line endings cleanly.
 */
export function resolveCarriageReturns(text: string): string[] {
  // Normalize CRLF -> LF first, then resolve standalone \r within each line
  const lf = text.replace(/\r\n/g, "\n");
  const rawLines = lf.split("\n");
  const cleaned: string[] = [];

  for (const raw of rawLines) {
    if (!raw.includes("\r")) {
      cleaned.push(raw);
      continue;
    }
    const frames = raw.split("\r").filter((f) => f.trim().length > 0);
    if (frames.length === 0) {
      continue;
    }
    const lastFrame = frames[frames.length - 1];
    // Drop pure spinner progress frames if they carry no error signal
    if (PURE_SPINNER_LINE.test(lastFrame) && !isCriticalLogLine(lastFrame)) {
      continue;
    }
    cleaned.push(lastFrame);
  }

  return cleaned;
}

const CRITICAL_PATTERNS: readonly RegExp[] = [
  // Compiler & language diagnostic codes (TypeScript TS####, Rust E####, C# CS####)
  /\b(?:TS|CS)\d{4,5}\b/,
  /\berror\[E\d{4}\]/i,
  // Error / fatal / panic / exception keywords
  /\b(?:error|err!|fatal|panic:|unhandled|exception|segfault|segmentation fault)\b/i,
  /\b(?:TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError|AssertionError|ValueError|KeyError|AttributeError|RuntimeError|ImportError|ModuleNotFoundError|ZeroDivisionError)\b/,
  /\b(?:FAIL|FAILED|FAILURE)\b/,
  /^\s*Traceback\s*\(most recent call last\):/i,
  /The above exception was the direct cause of the following exception/i,
  /During handling of the above exception/i,
  /\bCaused by:/i,
  // Test assertion markers & symbols
  /^\s*(?:Expected|Received|Actual|AssertionError|Difference|Diff)\s*[:\[]/i,
  /^\s*[✖✘×✗]\s+/,
  /^\s*---\s*FAIL:/,
  /^\s*E\s{2,}\S/,
  // Stack trace frames (JS/TS, Python, Rust, Go, Java)
  /^\s+at\s+.+:\d+/,
  /^\s*File\s+"[^"]+",\s+line\s+\d+/,
  /^\s*-->\s*\S+:\d+:\d+/,
  /\b[\w./\\-]+\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|py|go|rs|java|kt|cs|rb|php|c|cpp|h|hpp)(?::\d+(?::\d+)?|\(\d+,\d+\))/,
  // Build / process failure & exit summaries
  /\b(?:exit(?:ed)? with code|exit status|command failed|build failed|compilation failed|ELIFECYCLE|ENOENT|EACCES|ECONNREFUSED|ETIMEDOUT|ERR_ASSERTION)\b/i,
  /\bFound\s+[1-9]\d*\s+error/i,
  /^\s*not ok\s+\d+/i,
  /\bfail(?:ed|ing|ures?)?\s*[:=]\s*[1-9]\d*/i,
  /\b[1-9]\d*\s+fail(?:ed|ing|ures?)\b/i,
];

const CODE_FRAME_LINE = /^\s*(?:\d+\s*\||[|~^>\s]{2,}[~^]+)/;

export function isCriticalLogLine(line: string): boolean {
  if (!line.trim()) return false;
  // Explicit passing-only line guard: don't flag "0 errors" or "0 failed" as critical error
  if (/^\s*(?:✓|✔|PASS\b|ok\s+\d+\s+-|--- PASS:)/i.test(line)) {
    return false;
  }
  if (/\b0\s+errors?\b/i.test(line) && !/\b[1-9]\d*\s+errors?\b/i.test(line) && !/\bFAIL\b/.test(line)) {
    return false;
  }
  for (const pattern of CRITICAL_PATTERNS) {
    if (pattern.test(line)) {
      return true;
    }
  }
  return false;
}

/**
 * Produces a structural signature for a non-critical log line so repeated
 * timestamped/hashed/progress lines collapse into a single summary marker.
 */
function structuralSignature(line: string): string {
  return line
    .trim()
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g, "<TS>")
    .replace(/\b\d{2}:\d{2}:\d{2}(?:\.\d+)?\b/g, "<TIME>")
    .replace(/\b[0-9a-f]{7,64}\b/gi, "<HEX>")
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s|kb|mb|gb|b|%)\b/gi, "<METRIC>")
    .replace(/\b\d+\b/g, "<N>")
    .replace(/\s+/g, " ");
}

function isChatterProgressLine(line: string): boolean {
  const t = line.trim();
  if (!t) return true;
  if (PURE_SPINNER_LINE.test(t)) return true;
  return /^(?:Downloading|Fetching|Resolving|Unpacking|Extracting|Compiling|Bundling|Transforming|Building|Copying|Checking|Waiting|Sending build context|Step \d+\/\d+|#\d+\s+\[|npm http fetch|added \d+ packages|[\[\]0-9/.\s]+%\s+)/i.test(
    t,
  );
}

/**
 * Deterministically trims noisy terminal/CI logs while preserving 100% of
 * critical errors, stack traces, file:line diagnostics, and exit summaries.
 */
export function trimLog(input: string, options: LogTrimOptions = {}): LogTrimResult {
  const maxLines = Math.max(20, options.maxLines ?? 200);
  const contextLines = Math.max(0, options.contextLines ?? 2);
  const headKeepCount = 5;
  const tailKeepCount = 8;

  const stripped = stripAnsi(input);
  const lines = resolveCarriageReturns(stripped);
  const rawLines = input.length === 0 ? 0 : input.replace(/\r\n/g, "\n").split("\n").length;

  if (lines.length === 0) {
    return {
      text: "",
      rawLines: 0,
      outputLines: 0,
      collapsedGroups: 0,
      preservedErrorBlocks: 0,
      stats: computeReductionStats(input, ""),
    };
  }

  // 1. Identify critical lines (errors, stack frames, diagnostics, failure assertions)
  const critical = new Array<boolean>(lines.length).fill(false);
  for (let i = 0; i < lines.length; i++) {
    if (isCriticalLogLine(lines[i])) {
      critical[i] = true;
    }
  }
  // Also preserve code-frame caret/gutter lines immediately following a critical line
  for (let i = 1; i < lines.length; i++) {
    if (critical[i - 1] && CODE_FRAME_LINE.test(lines[i])) {
      critical[i] = true;
    }
  }

  // 2. Mark protected context windows around critical lines, plus head & tail
  const keepExact = new Array<boolean>(lines.length).fill(false);
  let preservedErrorBlocks = 0;
  let inCriticalWindow = false;

  for (let i = 0; i < lines.length; i++) {
    if (critical[i]) {
      if (!inCriticalWindow) {
        preservedErrorBlocks += 1;
        inCriticalWindow = true;
      }
      const start = Math.max(0, i - contextLines);
      const end = Math.min(lines.length - 1, i + contextLines + 1);
      for (let j = start; j <= end; j++) {
        keepExact[j] = true;
      }
    } else if (i > 0 && !keepExact[i]) {
      inCriticalWindow = false;
    }
  }

  // Mark head context (first non-empty lines)
  let headKept = 0;
  for (let i = 0; i < lines.length && headKept < headKeepCount; i++) {
    if (lines[i].trim().length > 0) {
      keepExact[i] = true;
      headKept += 1;
    }
  }

  // Mark tail summary (last non-empty lines)
  let tailKept = 0;
  for (let i = lines.length - 1; i >= 0 && tailKept < tailKeepCount; i--) {
    if (lines[i].trim().length > 0) {
      keepExact[i] = true;
      tailKept += 1;
    }
  }

  // 3. Emit lines, collapsing consecutive identical or structurally repeated non-critical runs
  interface OutputItem {
    text: string;
    isCritical: boolean;
    isTail: boolean;
    isHead: boolean;
  }

  const tailStartIdx = Math.max(0, lines.length - tailKeepCount - 2);
  const items: OutputItem[] = [];
  let collapsedGroups = 0;

  let i = 0;
  while (i < lines.length) {
    if (keepExact[i]) {
      // Even in head/tail, avoid duplicating identical consecutive non-critical lines
      if (
        !critical[i] &&
        items.length > 0 &&
        items[items.length - 1].text === lines[i] &&
        !items[items.length - 1].isCritical
      ) {
        i += 1;
        continue;
      }
      items.push({
        text: lines[i],
        isCritical: critical[i],
        isTail: i >= tailStartIdx,
        isHead: i < headKeepCount + 2,
      });
      i += 1;
      continue;
    }

    // Non-protected middle section: collapse structurally repeated runs or chatter runs
    const runStart = i;
    const firstSig = structuralSignature(lines[i]);
    const isChatterRun = isChatterProgressLine(lines[i]);

    let j = i + 1;
    while (j < lines.length && !keepExact[j]) {
      const nextSig = structuralSignature(lines[j]);
      if (nextSig === firstSig) {
        j += 1;
        continue;
      }
      if (isChatterRun && isChatterProgressLine(lines[j])) {
        j += 1;
        continue;
      }
      break;
    }

    const runLen = j - runStart;
    if (runLen >= 2) {
      collapsedGroups += 1;
      const sample = lines[runStart].trim().slice(0, 90);
      const label = isChatterRun
        ? `[... collapsed ${runLen} progress/chatter lines ...]`
        : `[... repeated ${runLen} similar lines (e.g., "${sample}") ...]`;
      items.push({
        text: label,
        isCritical: false,
        isTail: false,
        isHead: false,
      });
    } else if (lines[runStart].trim().length > 0 && !isChatterProgressLine(lines[runStart])) {
      items.push({
        text: lines[runStart],
        isCritical: false,
        isTail: false,
        isHead: false,
      });
    }

    i = j;
  }

  // Merge adjacent collapse notices into one clean marker
  const mergedItems: OutputItem[] = [];
  let pendingCollapsedTotal = 0;

  const flushPendingCollapsed = (): void => {
    if (pendingCollapsedTotal > 0) {
      mergedItems.push({
        text: `[... collapsed ${pendingCollapsedTotal} repetitive/non-critical lines ...]`,
        isCritical: false,
        isTail: false,
        isHead: false,
      });
      pendingCollapsedTotal = 0;
    }
  };

  for (const item of items) {
    const m = item.text.match(/^\[\.\.\. (?:collapsed|repeated) (\d+) /);
    if (m && !item.isCritical) {
      pendingCollapsedTotal += Number(m[1]);
    } else {
      flushPendingCollapsed();
      mergedItems.push(item);
    }
  }
  flushPendingCollapsed();

  // 4. Enforce maxLines WITHOUT EVER dropping critical lines or tail summary!
  let finalItems = mergedItems;
  if (finalItems.length > maxLines) {
    // First pass: drop non-critical, non-tail, non-head middle items
    const nonMiddleCount = finalItems.filter(
      (it) => it.isCritical || it.isTail || it.isHead,
    ).length;
    if (nonMiddleCount <= maxLines) {
      let extraBudget = maxLines - nonMiddleCount;
      const compacted: OutputItem[] = [];
      let droppedMiddle = 0;
      for (const it of finalItems) {
        if (it.isCritical || it.isTail || it.isHead) {
          if (droppedMiddle > 0) {
            compacted.push({
              text: `[... omitted ${droppedMiddle} non-critical middle line(s) to fit maxLines=${maxLines} ...]`,
              isCritical: false,
              isTail: false,
              isHead: false,
            });
            droppedMiddle = 0;
          }
          compacted.push(it);
        } else if (extraBudget > 1) {
          compacted.push(it);
          extraBudget -= 1;
        } else {
          droppedMiddle += 1;
        }
      }
      if (droppedMiddle > 0) {
        compacted.push({
          text: `[... omitted ${droppedMiddle} non-critical middle line(s) to fit maxLines=${maxLines} ...]`,
          isCritical: false,
          isTail: false,
          isHead: false,
        });
      }
      finalItems = compacted;
    } else {
      // Even critical + head + tail exceeds maxLines: drop non-critical head first,
      // but NEVER drop any critical line or final tail line!
      finalItems = finalItems.filter((it) => it.isCritical || it.isTail);
    }
  }

  const outputText = finalItems.map((it) => it.text).join("\n");
  const stats = computeReductionStats(input, outputText);

  return {
    text: outputText,
    rawLines,
    outputLines: finalItems.length,
    collapsedGroups,
    preservedErrorBlocks,
    stats,
  };
}
