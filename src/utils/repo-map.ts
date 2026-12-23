import fs from "node:fs";
import path from "node:path";
import { countLines, estimateCharsDiv4, estimateTextBudget } from "./budget.js";
import { looksLikeBinaryBuffer, walkRepository } from "./fs-walk.js";
import type { RepoMapFileEntry, RepoMapOptions, RepoMapResult, RepoSymbol } from "./types.js";

/**
 * Compact repository mapping utility.
 *
 * Walks a project directory respecting `.gitignore` + default ignores, NEVER
 * reads secret/credential files (recording them explicitly in `excludedSecrets`),
 * extracts top-level exported symbols/signatures with fast deterministic line
 * scanners (zero AST dependencies), and enforces `--depth`, `--max-files`, and
 * `--budget` token limits.
 */

const TS_JS_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
const PY_EXTS = new Set([".py", ".pyi"]);
const GO_EXTS = new Set([".go"]);
const RUST_EXTS = new Set([".rs"]);
const JVM_CS_EXTS = new Set([".java", ".kt", ".kts", ".cs"]);

function truncateSignature(sig: string, maxLen = 76): string {
  const clean = sig.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return clean.slice(0, maxLen - 3) + "...";
}

/**
 * Fast, deterministic line-oriented symbol extractor for TS/JS, Python, Go, Rust,
 * and Java/Kotlin/C#. Zero external AST dependencies, linear-time regexes.
 */
export function extractSymbols(content: string, filePath: string): RepoSymbol[] {
  const ext = path.posix.extname(filePath.toLowerCase());
  const lines = content.split(/\r?\n/);
  const symbols: RepoSymbol[] = [];
  const seen = new Set<string>();

  const pushSymbol = (kind: string, name: string, line: number, signature?: string): void => {
    const key = `${kind}:${name}:${line}`;
    if (seen.has(key)) return;
    seen.add(key);
    symbols.push({
      kind,
      name,
      line,
      ...(signature ? { signature: truncateSignature(signature) } : {}),
    });
  };

  if (TS_JS_EXTS.has(ext)) {
    const fallbackUnexported: RepoSymbol[] = [];
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const lineNum = i + 1;
      if (!raw || /^\s*(\/\/|\/\*|\*)/.test(raw)) continue;

      // Exported functions
      let m = raw.match(
        /^export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?function\*?\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(\([^)]{0,120}\))?/,
      );
      if (m) {
        pushSymbol("function", m[1], lineNum, `${m[1]}${m[2] ?? "()"}`);
        continue;
      }

      // Exported classes
      m = raw.match(
        /^export\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)/,
      );
      if (m) {
        pushSymbol("class", m[1], lineNum, `class ${m[1]}`);
        continue;
      }

      // Exported interfaces
      m = raw.match(/^export\s+(?:declare\s+)?interface\s+([A-Za-z_$][A-Za-z0-9_$]*)/);
      if (m) {
        pushSymbol("interface", m[1], lineNum, `interface ${m[1]}`);
        continue;
      }

      // Exported type aliases
      m = raw.match(/^export\s+(?:declare\s+)?type\s+([A-Za-z_$][A-Za-z0-9_$]*)/);
      if (m) {
        pushSymbol("type", m[1], lineNum, `type ${m[1]}`);
        continue;
      }

      // Exported enums
      m = raw.match(/^export\s+(?:declare\s+)?(?:const\s+)?enum\s+([A-Za-z_$][A-Za-z0-9_$]*)/);
      if (m) {
        pushSymbol("enum", m[1], lineNum, `enum ${m[1]}`);
        continue;
      }

      // Exported const arrow functions or constants
      m = raw.match(/^export\s+(?:declare\s+)?const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]{1,60})?=\s*(?:async\s*)?(\([^)]{0,100}\))?\s*=>/);
      if (m) {
        pushSymbol("function", m[1], lineNum, `${m[1]}${m[2] ?? "()"}`);
        continue;
      }

      m = raw.match(/^export\s+(?:declare\s+)?const\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/);
      if (m) {
        pushSymbol("const", m[1], lineNum, `const ${m[1]}`);
        continue;
      }

      // CommonJS module.exports / exports.foo
      m = raw.match(/^exports\.([A-Za-z_$][A-Za-z0-9_$]*)\s*=/);
      if (m) {
        pushSymbol("const", m[1], lineNum, `exports.${m[1]}`);
        continue;
      }

      // Unexported top-level functions/classes as fallback when file has no explicit exports
      m = raw.match(/^(?:async\s+)?function\*?\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(\([^)]{0,100}\))?/);
      if (m) {
        fallbackUnexported.push({
          kind: "function",
          name: m[1],
          line: lineNum,
          signature: truncateSignature(`${m[1]}${m[2] ?? "()"}`),
        });
        continue;
      }

      m = raw.match(/^(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)/);
      if (m) {
        fallbackUnexported.push({
          kind: "class",
          name: m[1],
          line: lineNum,
          signature: `class ${m[1]}`,
        });
      }
    }

    if (symbols.length === 0 && fallbackUnexported.length > 0) {
      return fallbackUnexported.slice(0, 20);
    }
    return symbols;
  }

  if (PY_EXTS.has(ext)) {
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const lineNum = i + 1;
      if (!raw || raw.startsWith("#")) continue;

      let m = raw.match(/^class\s+([A-Za-z_][A-Za-z0-9_]*)\s*(\([^)]{0,100}\))?\s*:/);
      if (m) {
        pushSymbol("class", m[1], lineNum, `class ${m[1]}${m[2] ?? ""}`);
        continue;
      }

      m = raw.match(/^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*(\([^)]{0,120}\))?/);
      if (m) {
        pushSymbol("function", m[1], lineNum, `def ${m[1]}${m[2] ?? "()"}`);
        continue;
      }
    }
    return symbols;
  }

  if (GO_EXTS.has(ext)) {
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const lineNum = i + 1;
      if (!raw || raw.startsWith("//")) continue;

      let m = raw.match(
        /^func\s+(?:\([^)]+\)\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*(\([^)]{0,120}\))?/,
      );
      if (m) {
        pushSymbol("function", m[1], lineNum, `func ${m[1]}${m[2] ?? "()"}`);
        continue;
      }

      m = raw.match(/^type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(struct|interface|\S+)/);
      if (m) {
        pushSymbol(m[2] === "interface" ? "interface" : "type", m[1], lineNum, `type ${m[1]} ${m[2]}`);
      }
    }
    return symbols;
  }

  if (RUST_EXTS.has(ext)) {
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const lineNum = i + 1;
      if (!raw || raw.startsWith("//")) continue;

      let m = raw.match(
        /^pub(?:\([^)]+\))?\s+(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*(\([^)]{0,120}\))?/,
      );
      if (m) {
        pushSymbol("function", m[1], lineNum, `pub fn ${m[1]}${m[2] ?? "()"}`);
        continue;
      }

      m = raw.match(
        /^pub(?:\([^)]+\))?\s+(struct|enum|trait|type|mod)\s+([A-Za-z_][A-Za-z0-9_]*)/,
      );
      if (m) {
        pushSymbol(m[1], m[2], lineNum, `pub ${m[1]} ${m[2]}`);
      }
    }
    return symbols;
  }

  if (JVM_CS_EXTS.has(ext)) {
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const lineNum = i + 1;
      const m = raw.match(
        /^\s*public\s+(?:static\s+)?(?:final\s+)?(?:abstract\s+)?(class|interface|enum|record)\s+([A-Za-z_][A-Za-z0-9_]*)/,
      );
      if (m) {
        pushSymbol(m[1], m[2], lineNum, `${m[1]} ${m[2]}`);
      }
    }
  }

  return symbols;
}

function formatCompactSymbolList(symbols: RepoSymbol[], maxSymbols = 8): string {
  if (symbols.length === 0) return "";
  const shown = symbols.slice(0, maxSymbols).map((s) => `${s.kind} ${s.name}`);
  const extra = symbols.length > maxSymbols ? ` (+${symbols.length - maxSymbols} more)` : "";
  return `${shown.join(", ")}${extra}`;
}

/**
 * Generates a compact, deterministic repository map with top-level symbol outlines.
 */
export function buildRepoMap(dir: string, options: RepoMapOptions = {}): RepoMapResult {
  const maxFiles = options.maxFiles ?? 150;
  const maxDepth = options.depth ?? Infinity;
  const tokenBudget = options.budget;

  const walked = walkRepository(dir, {
    maxDepth,
    ignoreLockfiles: true,
    ignoreMinified: true,
  });

  const totalScannedFiles = walked.files.length;
  const candidates = walked.files.slice(0, Math.max(0, maxFiles));
  let truncated = walked.files.length > candidates.length;

  const entries: RepoMapFileEntry[] = [];
  for (const wf of candidates) {
    let rawBuf: Buffer;
    try {
      rawBuf = fs.readFileSync(wf.absPath);
    } catch {
      continue;
    }
    if (looksLikeBinaryBuffer(rawBuf)) {
      continue;
    }
    const content = rawBuf.toString("utf8");
    const lines = countLines(content);
    const symbols = extractSymbols(content, wf.relPath);
    entries.push({
      path: wf.relPath,
      bytes: wf.bytes,
      lines,
      symbols,
    });
  }

  const headerLines = [
    `# Repository Map: ${path.basename(walked.rootDir) || walked.rootDir}`,
    `Scanned files: ${totalScannedFiles} | Excluded secrets: ${walked.excludedSecrets.length}`,
  ];

  const footerLines: string[] = [];
  if (walked.excludedSecrets.length > 0) {
    footerLines.push(
      `# Excluded secret/credential files (never read): ${walked.excludedSecrets.join(", ")}`,
    );
  }

  const bodyLines: string[] = [];
  const includedFiles: RepoMapFileEntry[] = [];

  // Pre-account for header + footer + possible truncation line when budget is active
  const overheadText = [...headerLines, "", ...footerLines, "... (truncated)"].join("\n");
  let runningTokens = estimateCharsDiv4(overheadText);

  let currentDir = "";
  for (const entry of entries) {
    const dirName = path.posix.dirname(entry.path);
    const baseName = path.posix.basename(entry.path);
    const symSummary = formatCompactSymbolList(entry.symbols, 8);

    const pendingLines: string[] = [];
    if (dirName !== currentDir) {
      pendingLines.push(dirName === "." ? "./" : `${dirName}/`);
    }
    const fileLine = symSummary
      ? `  ${baseName} (${entry.lines}L): ${symSummary}`
      : `  ${baseName} (${entry.lines}L)`;
    pendingLines.push(fileLine);

    const additionTokens = estimateCharsDiv4(pendingLines.join("\n") + "\n");
    if (typeof tokenBudget === "number" && tokenBudget > 0 && runningTokens + additionTokens > tokenBudget) {
      // Try shorter line without symbols if we haven't added any files yet or if it fits tightly
      const minimalLine = `  ${baseName} (${entry.lines}L)`;
      const minimalPending = dirName !== currentDir ? [pendingLines[0], minimalLine] : [minimalLine];
      const minimalTokens = estimateCharsDiv4(minimalPending.join("\n") + "\n");
      if (runningTokens + minimalTokens <= tokenBudget) {
        currentDir = dirName;
        bodyLines.push(...minimalPending);
        runningTokens += minimalTokens;
        includedFiles.push(entry);
        continue;
      }
      truncated = true;
      break;
    }

    currentDir = dirName;
    bodyLines.push(...pendingLines);
    runningTokens += additionTokens;
    includedFiles.push(entry);
  }

  const omittedCount = totalScannedFiles - includedFiles.length;
  const finalLines: string[] = [...headerLines, "", ...bodyLines];
  if (truncated && omittedCount > 0) {
    finalLines.push("");
    finalLines.push(
      `[... ${omittedCount} additional file(s) omitted to stay within max-files/budget limits ...]`,
    );
  }
  if (footerLines.length > 0) {
    finalLines.push("");
    finalLines.push(...footerLines);
  }

  const text = finalLines.join("\n");
  const metrics = estimateTextBudget(text);

  return {
    rootDir: walked.rootDir,
    files: includedFiles,
    excludedSecrets: walked.excludedSecrets,
    totalScannedFiles,
    truncated: truncated || omittedCount > 0,
    text,
    metrics,
  };
}
