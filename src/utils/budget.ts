import fs from "node:fs";
import path from "node:path";
import { isSecretFile, isSecretPathOrTarget, resolveSafePath, toPosixPath } from "./security.js";
import type {
  BudgetFileItem,
  BudgetOptions,
  BudgetResult,
  ExactTokenizer,
  LabeledTextChunk,
  ReductionStats,
  TextBudgetResult,
} from "./types.js";

/**
 * Context budget estimation utility.
 *
 * Computes exact byte size, UTF-8 character count, line count, word count, and
 * two explicitly labeled deterministic heuristic token estimates:
 *   - "heuristic-chars-div-4": Math.ceil(chars / 4)
 *   - "heuristic-code-aware": lexical segment estimator calibrated for code & logs
 *
 * Optional exact BPE tokenization:
 *   Dynamically loads `js-tiktoken` when available (dev/benchmarks) or accepts
 *   an injected `exactTokenizer` hook. Never fabricates exact token counts when
 *   no tokenizer is available (`exactTokens: null`, `tokenizerName: null`).
 */

export const HEURISTIC_CHARS_DIV_4 = "heuristic-chars-div-4";
export const HEURISTIC_CODE_AWARE = "heuristic-code-aware";

export interface ExtendedBudgetOptions extends BudgetOptions {
  encoding?: "cl100k_base" | "o200k_base";
  exactTokenizer?: ExactTokenizer | null;
}

const cachedTokenizers = new Map<string, ExactTokenizer | null>();

export function estimateCharsDiv4(text: string): number {
  if (text.length === 0) return 0;
  return Math.ceil(text.length / 4);
}

/**
 * Deterministic lexical token estimator tuned for source code, logs, JSON, and prose.
 * Linear-time scan (no nested quantifiers) to stay ReDoS-safe and fast.
 */
export function estimateCodeAwareTokens(text: string): number {
  if (text.length === 0) return 0;

  let tokens = 0;
  const re =
    /[A-Za-z_][A-Za-z0-9_]*|[0-9]+(?:\.[0-9]+)?|[^\x00-\x7F]|[ \t]{2,}|[^\sA-Za-z0-9_]{1,2}|\r?\n/g;
  let match: RegExpExecArray | null;

  while ((match = re.exec(text)) !== null) {
    const part = match[0];
    const code = part.charCodeAt(0);

    if (code > 0x7f) {
      tokens += 1.5;
    } else if (part === "\n" || part === "\r\n") {
      tokens += 0.5;
    } else if (part[0] === " " || part[0] === "\t") {
      tokens += Math.max(1, Math.ceil(part.length / 4));
    } else if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95) {
      if (part.length <= 7) {
        tokens += 1;
      } else {
        const subparts = part.split(/(?=[A-Z])|_/).filter(Boolean).length;
        tokens += Math.max(subparts, Math.ceil(part.length / 5));
      }
    } else if (code >= 48 && code <= 57) {
      tokens += Math.max(1, Math.ceil(part.length / 3));
    } else {
      tokens += 1;
    }
  }

  return Math.max(1, Math.ceil(tokens));
}

export function countLines(text: string): number {
  if (text.length === 0) return 0;
  let lines = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      lines += 1;
    }
  }
  if (text.endsWith("\n")) {
    lines -= 1;
  }
  return Math.max(1, lines);
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function computeReductionStats(rawText: string, processedText: string): ReductionStats {
  const rawBytes = Buffer.byteLength(rawText, "utf8");
  const processedBytes = Buffer.byteLength(processedText, "utf8");
  const sizeReductionPct =
    rawBytes === 0
      ? 0
      : Number((((rawBytes - processedBytes) / rawBytes) * 100).toFixed(2));

  return {
    rawBytes,
    processedBytes,
    sizeReductionPct,
    rawEstimatedTokens: estimateCharsDiv4(rawText),
    processedEstimatedTokens: estimateCharsDiv4(processedText),
    estimationMethod: HEURISTIC_CHARS_DIV_4,
  };
}

/**
 * Attempts to dynamically import optional `js-tiktoken` (devDependency only).
 * Returns `null` when unavailable so runtime keeps zero dependencies.
 */
export async function tryLoadExactTokenizer(
  encoding: "cl100k_base" | "o200k_base" = "cl100k_base",
): Promise<ExactTokenizer | null> {
  if (cachedTokenizers.has(encoding)) {
    return cachedTokenizers.get(encoding) ?? null;
  }

  try {
    const pkgName = "js-tiktoken";
    const mod = (await import(pkgName)) as {
      getEncoding?: (name: string) => { encode: (text: string) => number[] };
    };
    if (typeof mod.getEncoding !== "function") {
      cachedTokenizers.set(encoding, null);
      return null;
    }
    const enc = mod.getEncoding(encoding);
    const tokenizer: ExactTokenizer = {
      name: encoding,
      count(text: string): number {
        if (text.length === 0) return 0;
        return enc.encode(text).length;
      },
    };
    cachedTokenizers.set(encoding, tokenizer);
    return tokenizer;
  } catch {
    cachedTokenizers.set(encoding, null);
    return null;
  }
}

/**
 * Synchronous budget measurement for a single string.
 */
export function estimateTextBudget(
  text: string,
  options?: { limit?: number; exactTokenizer?: ExactTokenizer | null },
): TextBudgetResult {
  const bytes = Buffer.byteLength(text, "utf8");
  const chars = text.length;
  const lines = countLines(text);
  const words = countWords(text);
  const estimatedTokens = estimateCharsDiv4(text);
  const codeAwareEstimatedTokens = estimateCodeAwareTokens(text);

  const tokenizer = options?.exactTokenizer ?? null;
  const exactTokens = tokenizer ? tokenizer.count(text) : null;
  const tokenizerName = tokenizer ? tokenizer.name : null;

  const limit = options?.limit;
  const warnings: string[] = [];
  const referenceTokens = exactTokens ?? codeAwareEstimatedTokens;
  const exceedsLimit = typeof limit === "number" && limit >= 0 && referenceTokens > limit;

  if (exceedsLimit && typeof limit === "number") {
    const basis =
      exactTokens !== null && tokenizerName
        ? `exact ${tokenizerName} tokens (${exactTokens})`
        : `estimated tokens (${codeAwareEstimatedTokens} code-aware / ${estimatedTokens} chars/4)`;
    warnings.push(`Context budget exceeded: ${basis} exceeds limit of ${limit} tokens.`);
  }

  return {
    bytes,
    chars,
    lines,
    words,
    estimatedTokens,
    method: HEURISTIC_CHARS_DIV_4,
    codeAwareEstimatedTokens,
    codeAwareMethod: HEURISTIC_CODE_AWARE,
    exactTokens,
    tokenizerName,
    ...(typeof limit === "number" ? { limit } : {}),
    exceedsLimit,
    warnings,
  };
}

/**
 * Async budget measurement for raw text, file path list, or labeled text chunks.
 * Refuses to read secret/credential files and reports them cleanly as skipped.
 */
export async function estimateBudget(
  inputs: string | Array<string | LabeledTextChunk>,
  options: ExtendedBudgetOptions = {},
): Promise<BudgetResult> {
  const encoding = options.encoding ?? "cl100k_base";
  const includeExact = options.includeExact ?? true;

  let exactTokenizer: ExactTokenizer | null = options.exactTokenizer ?? null;
  if (!exactTokenizer && includeExact) {
    exactTokenizer = await tryLoadExactTokenizer(encoding);
  }

  if (typeof inputs === "string") {
    return estimateTextBudget(inputs, {
      limit: options.limit,
      exactTokenizer,
    });
  }

  const cwd = options.cwd ? path.resolve(options.cwd) : process.cwd();
  const warnings: string[] = [];
  const fileItems: BudgetFileItem[] = [];

  let totalBytes = 0;
  let totalChars = 0;
  let totalLines = 0;
  let totalWords = 0;
  let totalEst = 0;
  let totalCodeAware = 0;
  let totalExact: number | null = exactTokenizer ? 0 : null;

  for (const entry of inputs) {
    if (typeof entry === "string") {
      const normalizedLabel = toPosixPath(entry);
      if (isSecretFile(entry)) {
        fileItems.push({
          path: normalizedLabel,
          bytes: 0,
          chars: 0,
          lines: 0,
          words: 0,
          estimatedTokens: 0,
          codeAwareEstimatedTokens: 0,
          exactTokens: null,
          skipped: true,
          skipReason: "Excluded secret/credential file for safety",
        });
        warnings.push(`Skipped secret/credential file for safety: ${normalizedLabel}`);
        continue;
      }

      const absPath = options.cwd
        ? resolveSafePath(cwd, entry)
        : path.resolve(cwd, entry);

      if (isSecretPathOrTarget(absPath, cwd)) {
        fileItems.push({
          path: normalizedLabel,
          bytes: 0,
          chars: 0,
          lines: 0,
          words: 0,
          estimatedTokens: 0,
          codeAwareEstimatedTokens: 0,
          exactTokens: null,
          skipped: true,
          skipReason: "Excluded secret/credential file for safety",
        });
        warnings.push(`Skipped secret/credential file for safety: ${normalizedLabel}`);
        continue;
      }

      if (!fs.existsSync(absPath)) {
        fileItems.push({
          path: normalizedLabel,
          bytes: 0,
          chars: 0,
          lines: 0,
          words: 0,
          estimatedTokens: 0,
          codeAwareEstimatedTokens: 0,
          exactTokens: null,
          skipped: true,
          skipReason: "File not found",
        });
        warnings.push(`File not found: ${normalizedLabel}`);
        continue;
      }

      const stat = fs.statSync(absPath);
      if (!stat.isFile()) {
        fileItems.push({
          path: normalizedLabel,
          bytes: 0,
          chars: 0,
          lines: 0,
          words: 0,
          estimatedTokens: 0,
          codeAwareEstimatedTokens: 0,
          exactTokens: null,
          skipped: true,
          skipReason: "Not a regular file",
        });
        warnings.push(`Skipped non-file path: ${normalizedLabel}`);
        continue;
      }

      const content = fs.readFileSync(absPath, "utf8");
      const m = estimateTextBudget(content, { exactTokenizer });
      const relLabel = toPosixPath(path.relative(cwd, absPath) || path.basename(absPath));
      fileItems.push({
        path: relLabel,
        bytes: m.bytes,
        chars: m.chars,
        lines: m.lines,
        words: m.words,
        estimatedTokens: m.estimatedTokens,
        codeAwareEstimatedTokens: m.codeAwareEstimatedTokens,
        exactTokens: m.exactTokens,
      });

      totalBytes += m.bytes;
      totalChars += m.chars;
      totalLines += m.lines;
      totalWords += m.words;
      totalEst += m.estimatedTokens;
      totalCodeAware += m.codeAwareEstimatedTokens;
      if (totalExact !== null && m.exactTokens !== null) {
        totalExact += m.exactTokens;
      }
    } else {
      const m = estimateTextBudget(entry.content, { exactTokenizer });
      fileItems.push({
        path: entry.label,
        bytes: m.bytes,
        chars: m.chars,
        lines: m.lines,
        words: m.words,
        estimatedTokens: m.estimatedTokens,
        codeAwareEstimatedTokens: m.codeAwareEstimatedTokens,
        exactTokens: m.exactTokens,
      });

      totalBytes += m.bytes;
      totalChars += m.chars;
      totalLines += m.lines;
      totalWords += m.words;
      totalEst += m.estimatedTokens;
      totalCodeAware += m.codeAwareEstimatedTokens;
      if (totalExact !== null && m.exactTokens !== null) {
        totalExact += m.exactTokens;
      }
    }
  }

  const limit = options.limit;
  const referenceTokens = totalExact ?? totalCodeAware;
  const exceedsLimit = typeof limit === "number" && limit >= 0 && referenceTokens > limit;
  if (exceedsLimit && typeof limit === "number") {
    const basis =
      totalExact !== null && exactTokenizer
        ? `exact ${exactTokenizer.name} tokens (${totalExact})`
        : `estimated tokens (${totalCodeAware} code-aware / ${totalEst} chars/4)`;
    warnings.push(`Context budget exceeded: ${basis} exceeds limit of ${limit} tokens.`);
  }

  return {
    bytes: totalBytes,
    chars: totalChars,
    lines: totalLines,
    words: totalWords,
    estimatedTokens: totalEst,
    method: HEURISTIC_CHARS_DIV_4,
    codeAwareEstimatedTokens: totalCodeAware,
    codeAwareMethod: HEURISTIC_CODE_AWARE,
    exactTokens: totalExact,
    tokenizerName: exactTokenizer ? exactTokenizer.name : null,
    ...(typeof limit === "number" ? { limit } : {}),
    exceedsLimit,
    warnings,
    files: fileItems,
  };
}

export function formatBudgetReport(result: BudgetResult): string {
  const lines: string[] = [];
  lines.push("TautKit Context Budget");
  lines.push("----------------------");
  lines.push(`Bytes:             ${result.bytes.toLocaleString("en-US")}`);
  lines.push(`Characters:        ${result.chars.toLocaleString("en-US")}`);
  lines.push(`Lines:             ${result.lines.toLocaleString("en-US")}`);
  lines.push(`Words:             ${result.words.toLocaleString("en-US")}`);
  lines.push(
    `Estimated tokens:  ${result.estimatedTokens.toLocaleString("en-US")} (${result.method})`,
  );
  lines.push(
    `Code-aware est.:   ${result.codeAwareEstimatedTokens.toLocaleString("en-US")} (${result.codeAwareMethod})`,
  );
  if (result.exactTokens !== null && result.tokenizerName) {
    lines.push(
      `Exact tokens:      ${result.exactTokens.toLocaleString("en-US")} (${result.tokenizerName})`,
    );
  } else {
    lines.push("Exact tokens:      unavailable (optional js-tiktoken not installed)");
  }

  if (typeof result.limit === "number") {
    lines.push(
      `Budget limit:      ${result.limit.toLocaleString("en-US")} (${result.exceedsLimit ? "EXCEEDED" : "OK"})`,
    );
  }

  if (result.files && result.files.length > 0) {
    lines.push("");
    lines.push("Files:");
    for (const f of result.files) {
      if (f.skipped) {
        lines.push(`  - ${f.path}: [SKIPPED] ${f.skipReason ?? "skipped"}`);
      } else {
        const exactSuffix =
          f.exactTokens !== null && result.tokenizerName
            ? `, exact=${f.exactTokens} (${result.tokenizerName})`
            : "";
        lines.push(
          `  - ${f.path}: ${f.bytes} B, ${f.lines} lines, ~${f.estimatedTokens} est / ~${f.codeAwareEstimatedTokens} code-aware${exactSuffix}`,
        );
      }
    }
  }

  if (result.warnings.length > 0) {
    lines.push("");
    lines.push("Warnings:");
    for (const warning of result.warnings) {
      lines.push(`  ! ${warning}`);
    }
  }

  return lines.join("\n");
}
