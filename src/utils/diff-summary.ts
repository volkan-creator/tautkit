import { computeReductionStats } from "./budget.js";
import { isLockfile, isMinifiedOrGenerated } from "./fs-walk.js";
import { runGitCommand } from "./security.js";
import type { DiffFileSummary, DiffSummaryOptions, DiffSummaryResult } from "./types.js";

/**
 * Unified git diff summarization utility.
 *
 * Parses standard unified `git diff` output, collapses noisy lockfiles and
 * minified/generated assets to single-line stats, preserves changed file stats,
 * hunk/function headers, and prioritized changed lines within a max-line budget,
 * and reports exact reduction metrics.
 */

export function getGitDiff(options: { staged?: boolean; cwd?: string } = {}): string {
  const cwd = options.cwd ?? process.cwd();
  const args = options.staged ? ["diff", "--staged"] : ["diff"];
  const result = runGitCommand(args, cwd);
  if (!result.ok) {
    throw new Error(`Unable to read git diff: ${result.stderr.trim() || "not a git repository"}`);
  }
  return result.stdout;
}

interface ParsedFileDiff {
  path: string;
  oldPath?: string;
  status: "added" | "modified" | "deleted" | "renamed";
  isBinary: boolean;
  additions: number;
  deletions: number;
  rawLineCount: number;
  hunks: string[];
  changedAndHeaderLines: string[];
}

function parseUnifiedDiff(diffText: string): ParsedFileDiff[] {
  const rawLines = diffText.split(/\r?\n/);
  const files: ParsedFileDiff[] = [];
  let current: ParsedFileDiff | null = null;

  for (const line of rawLines) {
    if (line.startsWith("diff --git ")) {
      if (current) files.push(current);
      const m = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
      const oldPath = m ? m[1] : undefined;
      const newPath = m ? m[2] : line.slice("diff --git ".length).trim();
      current = {
        path: newPath,
        oldPath,
        status: "modified",
        isBinary: false,
        additions: 0,
        deletions: 0,
        rawLineCount: 1,
        hunks: [],
        changedAndHeaderLines: [],
      };
      continue;
    }

    if (!current) {
      // Handle standalone unified diffs that start with `--- a/...` without `diff --git`
      if (line.startsWith("--- ")) {
        current = {
          path: line.slice(4).replace(/^a\//, "").trim(),
          status: "modified",
          isBinary: false,
          additions: 0,
          deletions: 0,
          rawLineCount: 1,
          hunks: [],
          changedAndHeaderLines: [],
        };
      }
      continue;
    }

    current.rawLineCount += 1;

    if (line.startsWith("new file mode ")) {
      current.status = "added";
      continue;
    }
    if (line.startsWith("deleted file mode ")) {
      current.status = "deleted";
      continue;
    }
    if (line.startsWith("rename from ")) {
      current.status = "renamed";
      current.oldPath = line.slice("rename from ".length).trim();
      continue;
    }
    if (line.startsWith("rename to ")) {
      current.status = "renamed";
      current.path = line.slice("rename to ".length).trim();
      continue;
    }
    if (line.startsWith("+++ b/")) {
      current.path = line.slice("+++ b/".length).trim();
      continue;
    }
    if (line.startsWith("Binary files ") || line === "GIT binary patch") {
      current.isBinary = true;
      continue;
    }
    if (line.startsWith("@@ ")) {
      current.hunks.push(line);
      current.changedAndHeaderLines.push(line);
      continue;
    }
    if (line.startsWith("+") && !line.startsWith("+++")) {
      current.additions += 1;
      current.changedAndHeaderLines.push(line);
      continue;
    }
    if (line.startsWith("-") && !line.startsWith("---")) {
      current.deletions += 1;
      current.changedAndHeaderLines.push(line);
      continue;
    }
  }

  if (current) {
    files.push(current);
  }
  return files;
}

function getCollapseReason(file: ParsedFileDiff): string | null {
  if (file.isBinary) return "binary file";
  if (isLockfile(file.path)) return "lockfile";
  if (isMinifiedOrGenerated(file.path)) return "minified/generated asset";
  if (file.path.endsWith(".snap") && file.rawLineCount > 80) return "large snapshot";
  return null;
}

/**
 * Summarizes unified diff text (or reads directly from `git diff` if given options).
 */
export function summarizeDiff(
  diffTextOrOptions: string | DiffSummaryOptions,
  options?: DiffSummaryOptions,
): DiffSummaryResult {
  const opts: DiffSummaryOptions =
    typeof diffTextOrOptions === "string" ? (options ?? {}) : diffTextOrOptions;
  const rawDiff =
    typeof diffTextOrOptions === "string"
      ? diffTextOrOptions
      : getGitDiff({ staged: opts.staged, cwd: opts.cwd });

  const maxLines = Math.max(20, opts.maxLines ?? 160);
  const parsed = parseUnifiedDiff(rawDiff);

  const collapsedLockfiles: string[] = [];
  let totalAdditions = 0;
  let totalDeletions = 0;

  const nonCollapsed = parsed.filter((f) => getCollapseReason(f) === null);
  const headerOverhead = 6 + parsed.length * 2;
  const remainingBudget = Math.max(16, maxLines - headerOverhead);
  const perFileBudget =
    nonCollapsed.length > 0
      ? Math.max(6, Math.floor(remainingBudget / nonCollapsed.length))
      : 0;

  const summaries: DiffFileSummary[] = [];

  for (const file of parsed) {
    totalAdditions += file.additions;
    totalDeletions += file.deletions;

    const collapseReason = getCollapseReason(file);
    if (collapseReason !== null) {
      if (collapseReason === "lockfile") {
        collapsedLockfiles.push(file.path);
      }
      summaries.push({
        path: file.path,
        status: file.status,
        additions: file.additions,
        deletions: file.deletions,
        collapsed: true,
        collapseReason,
        hunks: [],
        lines: [],
      });
      continue;
    }

    // Prioritize hunk headers first, then fill with changed lines up to perFileBudget
    const selectedLines: string[] = [];
    if (file.changedAndHeaderLines.length <= perFileBudget) {
      selectedLines.push(...file.changedAndHeaderLines);
    } else {
      const hunkSet = new Set(file.hunks);
      let used = 0;
      const maxHunks = Math.min(file.hunks.length, Math.max(2, Math.floor(perFileBudget / 2)));
      let hunksSeen = 0;
      for (const l of file.changedAndHeaderLines) {
        if (hunkSet.has(l)) {
          if (hunksSeen < maxHunks && used < perFileBudget) {
            selectedLines.push(l);
            used += 1;
            hunksSeen += 1;
          }
          continue;
        }
        if (used < perFileBudget - 1) {
          selectedLines.push(l);
          used += 1;
        }
      }
      const omitted = file.changedAndHeaderLines.length - selectedLines.length;
      if (omitted > 0) {
        selectedLines.push(`... (${omitted} additional changed line(s) omitted)`);
      }
    }

    summaries.push({
      path: file.path,
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      collapsed: false,
      hunks: file.hunks,
      lines: selectedLines,
    });
  }

  const out: string[] = [];
  if (summaries.length === 0) {
    out.push("# Git Diff Summary");
    out.push("No diff changes detected.");
  } else {
    out.push("# Git Diff Summary");
    out.push(
      `Files changed: ${summaries.length} (+${totalAdditions} / -${totalDeletions}) | Collapsed noisy files: ${summaries.filter((s) => s.collapsed).length}`,
    );
    out.push("");
    out.push("## File Overview");
    for (const s of summaries) {
      const tag = s.status[0].toUpperCase();
      if (s.collapsed) {
        out.push(
          `  [${tag}] ${s.path} (+${s.additions} / -${s.deletions}) [collapsed: ${s.collapseReason}]`,
        );
      } else {
        out.push(`  [${tag}] ${s.path} (+${s.additions} / -${s.deletions})`);
      }
    }

    const detailed = summaries.filter((s) => !s.collapsed && s.lines.length > 0);
    if (detailed.length > 0) {
      out.push("");
      out.push("## Key Changes");
      for (const s of detailed) {
        out.push(`--- ${s.path} (+${s.additions} / -${s.deletions}) ---`);
        for (const l of s.lines) {
          out.push(l);
        }
      }
    }
  }

  const text = out.join("\n");
  const stats = computeReductionStats(rawDiff, text);

  return {
    files: summaries,
    collapsedLockfiles,
    text,
    stats,
  };
}
