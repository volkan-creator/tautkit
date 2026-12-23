import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { computeReductionStats, estimateCharsDiv4 } from "./budget.js";
import { isSecretFile, isSecretPathOrTarget, resolveSafePath, toPosixPath } from "./security.js";
import type {
  DedupOptions,
  DedupResult,
  DuplicateGroup,
  DuplicateOccurrence,
  LabeledTextChunk,
} from "./types.js";

/**
 * Duplicate context detection utility.
 *
 * Scans multiple files, labeled chunks, or raw text using SHA-256 hashing over
 * normalized sliding windows, then greedily merges adjacent matching windows
 * into maximal non-overlapping duplicate blocks and reports exact bytes and
 * estimated tokens recoverable.
 */

interface PreparedSource {
  label: string;
  rawLines: string[];
  normLines: string[];
}

function normalizeLine(line: string): string {
  return line.replace(/\r$/, "").trim();
}

function hashLines(lines: string[]): string {
  return crypto
    .createHash("sha256")
    .update(lines.join("\n"), "utf8")
    .digest("hex")
    .slice(0, 16);
}

interface RawPos {
  sourceIdx: number;
  lineIdx: number; // 0-indexed start line
}

function overlapsExisting(
  occupied: Map<number, Array<[number, number]>>,
  sourceIdx: number,
  start: number,
  end: number,
): boolean {
  const ranges = occupied.get(sourceIdx);
  if (!ranges) return false;
  for (const [s, e] of ranges) {
    if (start <= e && end >= s) {
      return true;
    }
  }
  return false;
}

function markOccupied(
  occupied: Map<number, Array<[number, number]>>,
  sourceIdx: number,
  start: number,
  end: number,
): void {
  let ranges = occupied.get(sourceIdx);
  if (!ranges) {
    ranges = [];
    occupied.set(sourceIdx, ranges);
  }
  ranges.push([start, end]);
}

/**
 * Detects duplicate or near-duplicate context blocks across files or text chunks.
 */
export function detectDuplicates(
  inputs: string | Array<string | LabeledTextChunk>,
  options: DedupOptions = {},
): DedupResult {
  const minLines = Math.max(2, options.minLines ?? 5);
  const cwd = options.cwd ? path.resolve(options.cwd) : process.cwd();

  const sources: PreparedSource[] = [];
  const excludedSecrets: string[] = [];

  if (typeof inputs === "string") {
    const rawLines = inputs.replace(/\r\n/g, "\n").split("\n");
    sources.push({
      label: "<input>",
      rawLines,
      normLines: rawLines.map(normalizeLine),
    });
  } else {
    for (const item of inputs) {
      if (typeof item === "string") {
        if (isSecretFile(item)) {
          excludedSecrets.push(toPosixPath(item));
          continue;
        }
        const absPath = options.cwd
          ? resolveSafePath(cwd, item)
          : path.resolve(cwd, item);
        if (isSecretPathOrTarget(absPath, cwd)) {
          excludedSecrets.push(toPosixPath(item));
          continue;
        }
        const content = fs.readFileSync(absPath, "utf8");
        const rawLines = content.replace(/\r\n/g, "\n").split("\n");
        const relLabel = toPosixPath(path.relative(cwd, absPath) || path.basename(absPath));
        sources.push({
          label: relLabel,
          rawLines,
          normLines: rawLines.map(normalizeLine),
        });
      } else {
        const rawLines = item.content.replace(/\r\n/g, "\n").split("\n");
        sources.push({
          label: item.label,
          rawLines,
          normLines: rawLines.map(normalizeLine),
        });
      }
    }
  }

  const combinedRawText = sources.map((s) => s.rawLines.join("\n")).join("\n");

  // 1. Index every non-trivial `minLines` window by normalized hash
  const windowMap = new Map<string, RawPos[]>();

  for (let sIdx = 0; sIdx < sources.length; sIdx++) {
    const src = sources[sIdx];
    if (src.normLines.length < minLines) continue;

    for (let lIdx = 0; lIdx <= src.normLines.length - minLines; lIdx++) {
      const slice = src.normLines.slice(lIdx, lIdx + minLines);
      // Skip windows that are mostly blank or trivial delimiter lines (e.g. `}`, `{`, `---`)
      const meaningful = slice.filter((l) => l.length >= 4 && !/^[\s{}\[\]();,\-]+$/.test(l));
      if (meaningful.length < Math.max(2, Math.ceil(minLines * 0.6))) {
        continue;
      }
      const h = hashLines(slice);
      let list = windowMap.get(h);
      if (!list) {
        list = [];
        windowMap.set(h, list);
      }
      list.push({ sourceIdx: sIdx, lineIdx: lIdx });
    }
  }

  // 2. Extend duplicate seed windows greedily to maximal matching length
  interface CandidateBlock {
    lineCount: number;
    positions: RawPos[];
    sampleRaw: string[];
    normSlice: string[];
  }

  const candidates: CandidateBlock[] = [];
  for (const positions of windowMap.values()) {
    if (positions.length < 2) continue;

    // Filter out self-overlapping occurrences within the same source closer than minLines
    const nonSelfOverlap: RawPos[] = [];
    for (const pos of positions) {
      const prev = nonSelfOverlap[nonSelfOverlap.length - 1];
      if (prev && prev.sourceIdx === pos.sourceIdx && pos.lineIdx < prev.lineIdx + minLines) {
        continue;
      }
      nonSelfOverlap.push(pos);
    }
    if (nonSelfOverlap.length < 2) continue;

    // Extend forward while ALL occurrences share the identical normalized next line
    // and don't collide with another occurrence's start
    let extLen = minLines;
    while (true) {
      let canExtend = true;
      let expectedLine: string | null = null;
      for (let p = 0; p < nonSelfOverlap.length; p++) {
        const pos = nonSelfOverlap[p];
        const src = sources[pos.sourceIdx];
        const nextIdx = pos.lineIdx + extLen;
        if (nextIdx >= src.normLines.length) {
          canExtend = false;
          break;
        }
        // Prevent running into the next occurrence in the same source
        const nextPos = nonSelfOverlap[p + 1];
        if (nextPos && nextPos.sourceIdx === pos.sourceIdx && nextIdx >= nextPos.lineIdx) {
          canExtend = false;
          break;
        }
        const candLine = src.normLines[nextIdx];
        if (expectedLine === null) {
          expectedLine = candLine;
        } else if (candLine !== expectedLine) {
          canExtend = false;
          break;
        }
      }
      if (!canExtend) break;
      extLen += 1;
    }

    const first = nonSelfOverlap[0];
    const sampleRaw = sources[first.sourceIdx].rawLines.slice(
      first.lineIdx,
      first.lineIdx + extLen,
    );
    const normSlice = sources[first.sourceIdx].normLines.slice(
      first.lineIdx,
      first.lineIdx + extLen,
    );

    candidates.push({
      lineCount: extLen,
      positions: nonSelfOverlap,
      sampleRaw,
      normSlice,
    });
  }

  // Sort longest / highest recoverable bytes first so maximal blocks claim lines before sub-windows
  candidates.sort((a, b) => {
    const bytesA = Buffer.byteLength(a.sampleRaw.join("\n"), "utf8") * (a.positions.length - 1);
    const bytesB = Buffer.byteLength(b.sampleRaw.join("\n"), "utf8") * (b.positions.length - 1);
    return bytesB - bytesA || b.lineCount - a.lineCount;
  });

  const occupied = new Map<number, Array<[number, number]>>();
  const duplicates: DuplicateGroup[] = [];
  let recoverableBytes = 0;
  let recoverableChars = 0;

  // Keep track of redundant line ranges to compute deduplicated output size accurately
  const redundantLinesPerSource = new Map<number, Set<number>>();

  for (const cand of candidates) {
    const freePositions = cand.positions.filter(
      (p) => !overlapsExisting(occupied, p.sourceIdx, p.lineIdx, p.lineIdx + cand.lineCount - 1),
    );
    if (freePositions.length < 2) continue;

    for (const p of freePositions) {
      markOccupied(occupied, p.sourceIdx, p.lineIdx, p.lineIdx + cand.lineCount - 1);
    }

    const blockText = cand.sampleRaw.join("\n");
    const blockBytes = Buffer.byteLength(blockText, "utf8");
    const blockChars = blockText.length;
    const redundantCopies = freePositions.length - 1;

    recoverableBytes += blockBytes * redundantCopies;
    recoverableChars += blockChars * redundantCopies;

    // Mark redundant copies (all except first occurrence) for deduplicated view
    for (let k = 1; k < freePositions.length; k++) {
      const p = freePositions[k];
      let lineSet = redundantLinesPerSource.get(p.sourceIdx);
      if (!lineSet) {
        lineSet = new Set<number>();
        redundantLinesPerSource.set(p.sourceIdx, lineSet);
      }
      for (let ln = p.lineIdx; ln < p.lineIdx + cand.lineCount; ln++) {
        lineSet.add(ln);
      }
    }

    const occurrences: DuplicateOccurrence[] = freePositions.map((p) => ({
      source: sources[p.sourceIdx].label,
      startLine: p.lineIdx + 1,
      endLine: p.lineIdx + cand.lineCount,
    }));

    const previewLine =
      cand.sampleRaw.find((l) => l.trim().length > 0)?.trim().slice(0, 80) ?? "";

    duplicates.push({
      hash: hashLines(cand.normSlice),
      lineCount: cand.lineCount,
      bytes: blockBytes,
      estimatedTokens: estimateCharsDiv4(blockText),
      preview: previewLine,
      occurrences,
    });
  }

  // Deterministic final sort
  duplicates.sort(
    (a, b) =>
      b.bytes * (b.occurrences.length - 1) - a.bytes * (a.occurrences.length - 1) ||
      a.hash.localeCompare(b.hash, "en"),
  );

  // Build deduplicated text to compute honest ReductionStats
  const dedupedChunks: string[] = [];
  for (let sIdx = 0; sIdx < sources.length; sIdx++) {
    const redundantSet = redundantLinesPerSource.get(sIdx);
    const keptLines: string[] = [];
    let skippedRun = 0;
    for (let lIdx = 0; lIdx < sources[sIdx].rawLines.length; lIdx++) {
      if (redundantSet?.has(lIdx)) {
        skippedRun += 1;
      } else {
        if (skippedRun > 0) {
          keptLines.push(`[... deduplicated ${skippedRun} repeated line(s) ...]`);
          skippedRun = 0;
        }
        keptLines.push(sources[sIdx].rawLines[lIdx]);
      }
    }
    if (skippedRun > 0) {
      keptLines.push(`[... deduplicated ${skippedRun} repeated line(s) ...]`);
    }
    dedupedChunks.push(keptLines.join("\n"));
  }
  const deduplicatedText = dedupedChunks.join("\n");
  const recoverableEstimatedTokens = Math.ceil(recoverableChars / 4);

  const reportLines: string[] = [];
  reportLines.push("# Duplicate Context Report");
  reportLines.push(
    `Sources scanned: ${sources.length} | Duplicate blocks: ${duplicates.length} | Recoverable: ${recoverableBytes.toLocaleString("en-US")} bytes (~${recoverableEstimatedTokens} est tokens, heuristic-chars-div-4)`,
  );

  if (duplicates.length === 0) {
    reportLines.push("");
    reportLines.push(`No duplicate blocks of >= ${minLines} lines detected.`);
  } else {
    reportLines.push("");
    for (let idx = 0; idx < duplicates.length; idx++) {
      const d = duplicates[idx];
      const wastedBytes = d.bytes * (d.occurrences.length - 1);
      const locs = d.occurrences
        .map((o) => `${o.source}:${o.startLine}-${o.endLine}`)
        .join(", ");
      reportLines.push(
        `${idx + 1}. [${d.hash}] ${d.lineCount} lines x ${d.occurrences.length} copies (recoverable: ${wastedBytes} B / ~${Math.ceil((wastedBytes) / 4)} est tokens)`,
      );
      reportLines.push(`   Locations: ${locs}`);
      if (d.preview) {
        reportLines.push(`   Preview:   "${d.preview}"`);
      }
    }
  }

  if (excludedSecrets.length > 0) {
    reportLines.push("");
    reportLines.push(
      `# Excluded secret/credential files (never read): ${excludedSecrets.join(", ")}`,
    );
  }

  const text = reportLines.join("\n");
  // Report reduction stats comparing raw combined context vs deduplicated context
  const stats = computeReductionStats(combinedRawText, deduplicatedText);

  return {
    duplicates,
    recoverableBytes,
    recoverableEstimatedTokens,
    text,
    stats,
  };
}
