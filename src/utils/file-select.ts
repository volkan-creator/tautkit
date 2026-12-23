import fs from "node:fs";
import path from "node:path";
import { estimateCharsDiv4, estimateTextBudget } from "./budget.js";
import { looksLikeBinaryBuffer, walkRepository } from "./fs-walk.js";
import { extractSymbols } from "./repo-map.js";
import { runGitCommand, toPosixPath } from "./security.js";
import type { FileSelectOptions, FileSelectResult, SelectedFileEntry } from "./types.js";

/**
 * Deterministic relevant-file selector.
 *
 * Scores repository files against a natural-language task/query using:
 *   1. Path & filename token matches
 *   2. Exported symbol matches (recording exact symbol line numbers)
 *   3. BM25-lite / TF-IDF-lite content term frequency (recording matching lines)
 *   4. Optional git-changed file boost (`--changed` or explicit `changedFiles`)
 *   5. Relative import proximity bonus (neighbors of top seed hits)
 *
 * Strictly enforces security exclusions (never reads `.env`, private keys, etc.).
 */

const STOPWORDS = new Set<string>([
  "a",
  "an",
  "the",
  "and",
  "or",
  "but",
  "in",
  "on",
  "at",
  "to",
  "for",
  "of",
  "with",
  "by",
  "from",
  "as",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "this",
  "that",
  "these",
  "those",
  "it",
  "its",
  "we",
  "our",
  "into",
  "about",
  "over",
  "after",
  "before",
  "fix",
  "add",
  "update",
  "change",
  "modify",
  "bug",
  "issue",
  "error",
  "please",
  "need",
  "should",
  "make",
  "check",
  "when",
  "where",
  "how",
  "why",
  "file",
  "files",
  "code",
]);

export function tokenizeIdentifierText(text: string): string[] {
  // Split camelCase boundaries before lowercasing
  const expanded = text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
  const rawTokens = expanded
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);
  return rawTokens;
}

export function extractQueryTerms(query: string): string[] {
  const all = tokenizeIdentifierText(query);
  const filtered = all.filter((t) => !STOPWORDS.has(t));
  const deduped = Array.from(new Set(filtered.length > 0 ? filtered : all));
  return deduped;
}

function getChangedFilesFromGit(rootDir: string): Set<string> {
  const changed = new Set<string>();
  const status = runGitCommand(["status", "--porcelain=v1"], rootDir);
  if (!status.ok) return changed;

  for (const line of status.stdout.split(/\r?\n/)) {
    if (line.length < 4) continue;
    let filePart = line.slice(3).trim();
    const arrowIdx = filePart.indexOf(" -> ");
    if (arrowIdx !== -1) {
      filePart = filePart.slice(arrowIdx + 4);
    }
    if (filePart) {
      changed.add(toPosixPath(filePart.replace(/^"|"$/g, "")));
    }
  }
  return changed;
}

function extractRelativeImports(content: string): string[] {
  const specs: string[] = [];
  // JS/TS import/export ... from './foo' or require('./foo')
  const jsRe = /(?:from\s+["'](\.[^"'\n]+)["']|require\(\s*["'](\.[^"'\n]+)["']\s*\))/g;
  let m: RegExpExecArray | null;
  while ((m = jsRe.exec(content)) !== null) {
    const spec = m[1] || m[2];
    if (spec) specs.push(spec);
  }
  // Python relative imports: from .foo.bar import baz
  const pyRe = /^\s*from\s+(\.[A-Za-z0-9_.]*)\s+import\b/gm;
  while ((m = pyRe.exec(content)) !== null) {
    const dotsAndMod = m[1];
    if (dotsAndMod) {
      const converted = dotsAndMod.replace(/^\.\./, "../").replace(/^\./, "./").replace(/\./g, "/");
      specs.push(converted);
    }
  }
  return specs;
}

function resolveRelativeImportTarget(
  importerRelPosix: string,
  spec: string,
  knownFiles: Set<string>,
): string | null {
  const importerDir = path.posix.dirname(importerRelPosix);
  const normalized = path.posix.normalize(path.posix.join(importerDir, spec));
  if (knownFiles.has(normalized)) return normalized;

  // Strip .js -> .ts ESM convention (common in NodeNext TypeScript)
  const strippedJs = normalized.replace(/\.(mjs|cjs|js)$/, "");
  const candidates = [
    `${normalized}.ts`,
    `${normalized}.tsx`,
    `${normalized}.js`,
    `${normalized}.jsx`,
    `${normalized}.py`,
    `${normalized}/index.ts`,
    `${normalized}/index.js`,
    `${strippedJs}.ts`,
    `${strippedJs}.tsx`,
    `${strippedJs}.mts`,
  ];

  for (const cand of candidates) {
    if (knownFiles.has(cand)) return cand;
  }
  return null;
}

interface ScannedDoc {
  relPath: string;
  bytes: number;
  content: string;
  lines: string[];
  pathTokens: Set<string>;
  symbols: ReturnType<typeof extractSymbols>;
  termFreq: Map<string, number>;
  termLines: Map<string, number[]>;
  tokenLength: number;
  imports: string[];
}

/**
 * Deterministically ranks repository files most relevant to `query`.
 */
export function selectRelevantFiles(
  query: string,
  options: FileSelectOptions = {},
): FileSelectResult {
  const dir = path.resolve(options.dir ?? process.cwd());
  const maxFiles = options.maxFiles ?? 10;
  const budget = options.budget;
  const queryTerms = extractQueryTerms(query);

  const walked = walkRepository(dir, {
    ignoreLockfiles: true,
    ignoreMinified: true,
  });

  const changedSet = new Set<string>();
  if (options.changedFiles) {
    for (const f of options.changedFiles) {
      changedSet.add(toPosixPath(f));
    }
  }
  if (options.changed) {
    for (const f of getChangedFilesFromGit(walked.rootDir)) {
      changedSet.add(f);
    }
  }

  const docs: ScannedDoc[] = [];
  const docFreq = new Map<string, number>();
  const knownFiles = new Set<string>();

  for (const wf of walked.files) {
    let buf: Buffer;
    try {
      buf = fs.readFileSync(wf.absPath);
    } catch {
      continue;
    }
    if (looksLikeBinaryBuffer(buf)) continue;

    const content = buf.toString("utf8");
    const lines = content.split(/\r?\n/);
    const pathTokens = new Set(tokenizeIdentifierText(wf.relPath));
    const symbols = extractSymbols(content, wf.relPath);
    const termFreq = new Map<string, number>();
    const termLines = new Map<string, number[]>();

    // Count only query terms per line for fast O(lines) indexing + exact line hints
    const seenTermsInDoc = new Set<string>();
    const queryTermSet = new Set(queryTerms);

    let totalWords = 0;
    for (let i = 0; i < lines.length; i++) {
      const lineTokens = tokenizeIdentifierText(lines[i]);
      totalWords += lineTokens.length;
      if (queryTermSet.size === 0) continue;

      const matchedOnLine = new Set<string>();
      for (const tok of lineTokens) {
        if (queryTermSet.has(tok)) {
          termFreq.set(tok, (termFreq.get(tok) ?? 0) + 1);
          seenTermsInDoc.add(tok);
          matchedOnLine.add(tok);
        } else {
          // Also allow prefix match for longer query terms (e.g. "auth" -> "authenticate")
          for (const qt of queryTerms) {
            if (qt.length >= 4 && tok.startsWith(qt)) {
              termFreq.set(qt, (termFreq.get(qt) ?? 0) + 0.5);
              seenTermsInDoc.add(qt);
              matchedOnLine.add(qt);
            }
          }
        }
      }

      for (const matchedTerm of matchedOnLine) {
        const list = termLines.get(matchedTerm);
        if (!list) {
          termLines.set(matchedTerm, [i + 1]);
        } else if (list.length < 5) {
          list.push(i + 1);
        }
      }
    }

    for (const term of seenTermsInDoc) {
      docFreq.set(term, (docFreq.get(term) ?? 0) + 1);
    }

    knownFiles.add(wf.relPath);
    docs.push({
      relPath: wf.relPath,
      bytes: wf.bytes,
      content,
      lines,
      pathTokens,
      symbols,
      termFreq,
      termLines,
      tokenLength: Math.max(1, totalWords),
      imports: extractRelativeImports(content),
    });
  }

  const totalDocs = Math.max(1, docs.length);
  const avgDocLen =
    docs.reduce((sum, d) => sum + d.tokenLength, 0) / totalDocs || 1;

  // Build bidirectional relative-import adjacency graph
  const neighbors = new Map<string, Set<string>>();
  for (const doc of docs) {
    for (const spec of doc.imports) {
      const resolved = resolveRelativeImportTarget(doc.relPath, spec, knownFiles);
      if (!resolved || resolved === doc.relPath) continue;
      if (!neighbors.has(doc.relPath)) neighbors.set(doc.relPath, new Set());
      if (!neighbors.has(resolved)) neighbors.set(resolved, new Set());
      neighbors.get(doc.relPath)!.add(resolved);
      neighbors.get(resolved)!.add(doc.relPath);
    }
  }

  interface ScoredCandidate {
    doc: ScannedDoc;
    score: number;
    reasons: string[];
    lineHints: Set<number>;
  }

  const scoredMap = new Map<string, ScoredCandidate>();
  const k1 = 1.2;
  const b = 0.75;

  for (const doc of docs) {
    let score = 0;
    const reasons: string[] = [];
    const lineHints = new Set<number>();

    // 1. Path / filename scoring
    const matchedPathTerms: string[] = [];
    const basenameLower = path.posix.basename(doc.relPath).toLowerCase();
    for (const qt of queryTerms) {
      if (doc.pathTokens.has(qt)) {
        score += basenameLower.includes(qt) ? 14 : 8;
        matchedPathTerms.push(qt);
      } else if (doc.relPath.toLowerCase().includes(qt) && qt.length >= 3) {
        score += 5;
        matchedPathTerms.push(qt);
      }
    }
    if (matchedPathTerms.length > 0) {
      reasons.push(`path matches: ${matchedPathTerms.join(", ")}`);
    }

    // 2. Symbol scoring
    const matchedSymbols: string[] = [];
    for (const sym of doc.symbols) {
      const symTokens = new Set(tokenizeIdentifierText(sym.name));
      const symLower = sym.name.toLowerCase();
      let symHit = false;
      for (const qt of queryTerms) {
        if (symTokens.has(qt)) {
          score += 10;
          symHit = true;
        } else if (qt.length >= 3 && symLower.includes(qt)) {
          score += 5;
          symHit = true;
        }
      }
      if (symHit) {
        matchedSymbols.push(`${sym.name}:${sym.line}`);
        lineHints.add(sym.line);
      }
    }
    if (matchedSymbols.length > 0) {
      reasons.push(`symbols: ${matchedSymbols.slice(0, 4).join(", ")}`);
    }

    // 3. Content BM25-lite scoring
    let bm25Score = 0;
    let distinctContentTerms = 0;
    for (const qt of queryTerms) {
      const tf = doc.termFreq.get(qt) ?? 0;
      if (tf <= 0) continue;
      distinctContentTerms += 1;
      const df = docFreq.get(qt) ?? 1;
      const idf = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5));
      const normTf = (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (doc.tokenLength / avgDocLen)));
      bm25Score += idf * normTf * 4;

      const linesForTerm = doc.termLines.get(qt) ?? [];
      for (const ln of linesForTerm.slice(0, 2)) {
        lineHints.add(ln);
      }
    }
    if (bm25Score > 0) {
      score += bm25Score;
      // Multi-term coverage bonus encourages files touching multiple facets of the query
      if (distinctContentTerms >= 2) {
        score += distinctContentTerms * 3;
      }
      reasons.push(`content match (${distinctContentTerms}/${queryTerms.length} terms)`);
    }

    // 4. Git changed-file boost
    if (changedSet.has(doc.relPath)) {
      score += 8;
      reasons.push("modified in git working tree");
    }

    scoredMap.set(doc.relPath, { doc, score, reasons, lineHints });
  }

  // 5. Relative import proximity boost from top 3 high-confidence seed files
  const seeds = Array.from(scoredMap.values())
    .filter((c) => c.score >= 12)
    .sort((a, b) => b.score - a.score || a.doc.relPath.localeCompare(b.doc.relPath, "en"))
    .slice(0, 3);

  for (const seed of seeds) {
    const adj = neighbors.get(seed.doc.relPath);
    if (!adj) continue;
    const bonus = Math.min(10, Number((seed.score * 0.2).toFixed(2)));
    for (const neighborPath of adj) {
      const target = scoredMap.get(neighborPath);
      if (!target) continue;
      target.score += bonus;
      target.reasons.push(`import neighbor of ${seed.doc.relPath}`);
    }
  }

  // Deterministic ranking: highest score first, then lexicographical path tie-breaker
  const ranked = Array.from(scoredMap.values())
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score || a.doc.relPath.localeCompare(b.doc.relPath, "en"));

  const selected: SelectedFileEntry[] = [];
  let accumulatedFileTokens = 0;

  for (const item of ranked) {
    if (selected.length >= maxFiles) break;
    const fileEstTokens = estimateCharsDiv4(item.doc.content);
    if (
      typeof budget === "number" &&
      budget > 0 &&
      selected.length > 0 &&
      accumulatedFileTokens + fileEstTokens > budget
    ) {
      continue;
    }

    const sortedHints = Array.from(item.lineHints)
      .sort((a, b) => a - b)
      .slice(0, 6);

    selected.push({
      path: item.doc.relPath,
      score: Number(item.score.toFixed(2)),
      reasons: item.reasons,
      lineHints: sortedHints,
      bytes: item.doc.bytes,
      estimatedTokens: fileEstTokens,
    });
    accumulatedFileTokens += fileEstTokens;
  }

  const outLines: string[] = [];
  outLines.push(`# Relevant Files for Query: "${query}"`);
  outLines.push(
    `Selected: ${selected.length} / ${docs.length} scanned files | Est. file tokens: ~${accumulatedFileTokens} (heuristic-chars-div-4)`,
  );
  if (selected.length === 0) {
    outLines.push("");
    outLines.push("No matching files found for the given query.");
  } else {
    outLines.push("");
    for (let i = 0; i < selected.length; i++) {
      const s = selected[i];
      const hints = s.lineHints.length > 0 ? ` [lines: ${s.lineHints.join(", ")}]` : "";
      outLines.push(
        `${i + 1}. ${s.path} (score=${s.score}, ~${s.estimatedTokens} est tokens)${hints}`,
      );
      if (s.reasons.length > 0) {
        outLines.push(`   Why: ${s.reasons.join("; ")}`);
      }
    }
  }

  if (walked.excludedSecrets.length > 0) {
    outLines.push("");
    outLines.push(
      `# Excluded secret/credential files (never read): ${walked.excludedSecrets.join(", ")}`,
    );
  }

  const text = outLines.join("\n");
  const metrics = estimateTextBudget(text);

  return {
    query,
    rootDir: walked.rootDir,
    selected,
    excludedSecrets: walked.excludedSecrets,
    text,
    metrics,
  };
}
