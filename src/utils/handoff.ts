import fs from "node:fs";
import path from "node:path";
import { estimateTextBudget } from "./budget.js";
import { detectSecretInText, runGitCommand, toPosixPath } from "./security.js";
import type { HandoffOptions, HandoffResult } from "./types.js";

/**
 * Offline, bounded session handoff Markdown generator.
 *
 * Captures current git branch, dirty/staged file summaries, last N commits,
 * bounded diff stat, optional user note, and recommended verification command
 * so a new agent session can resume cleanly without re-reading the repository.
 */

function detectDefaultVerifyCommand(rootDir: string): string | undefined {
  const pkgPath = path.join(rootDir, "package.json");
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
        scripts?: Record<string, string>;
      };
      if (pkg.scripts) {
        if (pkg.scripts.build && pkg.scripts.test) return "npm run build && npm test";
        if (pkg.scripts.test) return "npm test";
        if (pkg.scripts.build) return "npm run build";
        if (pkg.scripts.typecheck) return "npm run typecheck";
      }
    } catch {
      // Ignore invalid package.json
    }
  }
  if (fs.existsSync(path.join(rootDir, "pyproject.toml")) || fs.existsSync(path.join(rootDir, "pytest.ini"))) {
    return "pytest";
  }
  if (fs.existsSync(path.join(rootDir, "Cargo.toml"))) {
    return "cargo test";
  }
  if (fs.existsSync(path.join(rootDir, "go.mod"))) {
    return "go test ./...";
  }
  return undefined;
}

function boundLines(text: string, maxLines: number): string {
  const lines = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0);
  if (lines.length <= maxLines) return lines.join("\n");
  const omitted = lines.length - maxLines;
  return [...lines.slice(0, maxLines), `... (${omitted} additional line(s) omitted)`].join("\n");
}

/**
 * Generates a compact, deterministic Markdown handoff snapshot for `options.dir`.
 */
export function generateHandoff(options: HandoffOptions = {}): HandoffResult {
  const rootDir = path.resolve(options.dir ?? process.cwd());
  const maxCommits = Math.max(1, Math.min(20, options.maxCommits ?? 5));
  const maxFilesShown = 25;

  const branchRes = runGitCommand(["rev-parse", "--abbrev-ref", "HEAD"], rootDir);
  const isGitRepo = branchRes.ok;
  const branch = isGitRepo ? branchRes.stdout.trim() || "HEAD" : "not-a-git-repo";

  const stagedFiles: string[] = [];
  const dirtyFiles: string[] = [];
  const recentCommits: string[] = [];
  let diffStat = "";

  if (isGitRepo) {
    const statusRes = runGitCommand(["status", "--porcelain=v1"], rootDir);
    if (statusRes.ok) {
      for (const rawLine of statusRes.stdout.split(/\r?\n/)) {
        if (rawLine.length < 4) continue;
        const indexStatus = rawLine[0];
        const workTreeStatus = rawLine[1];
        const filePath = toPosixPath(rawLine.slice(3).trim().replace(/^"|"$/g, ""));

        if (indexStatus === "?" && workTreeStatus === "?") {
          dirtyFiles.push(`${filePath} (untracked)`);
          continue;
        }
        if (indexStatus !== " ") {
          stagedFiles.push(`${indexStatus} ${filePath}`);
        }
        if (workTreeStatus !== " ") {
          dirtyFiles.push(`${workTreeStatus} ${filePath}`);
        }
      }
    }

    const logRes = runGitCommand(
      ["log", `-n`, String(maxCommits), "--pretty=format:%h %s (%ad)", "--date=short"],
      rootDir,
    );
    if (logRes.ok && logRes.stdout.trim()) {
      for (const line of logRes.stdout.trim().split(/\r?\n/)) {
        if (line.trim()) recentCommits.push(line.trim());
      }
    }

    const unstagedStat = runGitCommand(["diff", "--stat"], rootDir);
    const stagedStat = runGitCommand(["diff", "--staged", "--stat"], rootDir);
    const statParts: string[] = [];
    if (stagedStat.ok && stagedStat.stdout.trim()) {
      statParts.push("Staged:\n" + boundLines(stagedStat.stdout, 15));
    }
    if (unstagedStat.ok && unstagedStat.stdout.trim()) {
      statParts.push("Unstaged:\n" + boundLines(unstagedStat.stdout, 15));
    }
    diffStat = statParts.join("\n\n");
  }

  let safeNote = options.note?.trim();
  if (safeNote) {
    const secretHit = detectSecretInText(safeNote);
    if (secretHit) {
      safeNote = `[REDACTED: suspected ${secretHit.rule} removed for safety]`;
    } else if (safeNote.length > 1000) {
      safeNote = safeNote.slice(0, 997) + "...";
    }
  }

  const verifyCommand = options.verifyCommand?.trim() || detectDefaultVerifyCommand(rootDir);

  const md: string[] = [];
  md.push(`# Session Handoff — ${path.basename(rootDir) || rootDir}`);
  md.push("");
  md.push(`- **Branch:** \`${branch}\``);
  md.push(`- **Staged files:** ${stagedFiles.length}`);
  md.push(`- **Dirty / untracked files:** ${dirtyFiles.length}`);
  if (verifyCommand) {
    md.push(`- **Next verification command:** \`${verifyCommand}\``);
  }

  if (safeNote) {
    md.push("");
    md.push("## Note");
    md.push(safeNote);
  }

  md.push("");
  md.push("## Working Tree");
  if (!isGitRepo) {
    md.push("Directory is not a git repository.");
  } else if (stagedFiles.length === 0 && dirtyFiles.length === 0) {
    md.push("Clean working tree.");
  } else {
    if (stagedFiles.length > 0) {
      md.push("### Staged");
      for (const f of stagedFiles.slice(0, maxFilesShown)) {
        md.push(`- \`${f}\``);
      }
      if (stagedFiles.length > maxFilesShown) {
        md.push(`- ... (${stagedFiles.length - maxFilesShown} more staged file(s))`);
      }
    }
    if (dirtyFiles.length > 0) {
      md.push("### Unstaged / Untracked");
      for (const f of dirtyFiles.slice(0, maxFilesShown)) {
        md.push(`- \`${f}\``);
      }
      if (dirtyFiles.length > maxFilesShown) {
        md.push(`- ... (${dirtyFiles.length - maxFilesShown} more file(s))`);
      }
    }
  }

  if (diffStat) {
    md.push("");
    md.push("## Diff Stat");
    md.push("```text");
    md.push(diffStat);
    md.push("```");
  }

  if (recentCommits.length > 0) {
    md.push("");
    md.push(`## Recent Commits (last ${recentCommits.length})`);
    for (const c of recentCommits) {
      md.push(`- ${c}`);
    }
  }

  const markdown = md.join("\n");
  const stats = estimateTextBudget(markdown);

  return {
    branch,
    dirtyFiles,
    stagedFiles,
    recentCommits,
    diffStat,
    ...(safeNote ? { note: safeNote } : {}),
    ...(verifyCommand ? { verifyCommand } : {}),
    markdown,
    stats,
  };
}
