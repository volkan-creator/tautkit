import fs from "node:fs";
import path from "node:path";
import { isSecretFile, isWithinRoot, toPosixPath } from "./security.js";

/**
 * Deterministic repository walker with .gitignore support, sensible default
 * ignores, binary/lockfile filtering, symlink escape protection, and strict
 * secret-file exclusion.
 */

export const DEFAULT_IGNORED_DIRS = new Set<string>([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".turbo",
  ".cache",
  ".parcel-cache",
  ".vite",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  "target",
  "vendor",
  ".idea",
  ".vscode",
  ".tautkit",
]);

export const DEFAULT_LOCKFILE_BASENAMES = new Set<string>([
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lockb",
  "bun.lock",
  "cargo.lock",
  "gemfile.lock",
  "poetry.lock",
  "pipfile.lock",
  "composer.lock",
  "go.sum",
  "flake.lock",
  "pubspec.lock",
  "podfile.lock",
]);

export const BINARY_EXTENSIONS = new Set<string>([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".bmp",
  ".tiff",
  ".svgz",
  ".pdf",
  ".zip",
  ".tar",
  ".gz",
  ".tgz",
  ".bz2",
  ".xz",
  ".7z",
  ".rar",
  ".wasm",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".o",
  ".a",
  ".class",
  ".jar",
  ".war",
  ".pyc",
  ".pyo",
  ".mp3",
  ".mp4",
  ".wav",
  ".ogg",
  ".webm",
  ".mov",
  ".avi",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".sqlite",
  ".db",
  ".bin",
  ".dat",
  ".DS_Store",
]);

export function isLockfile(filePath: string): boolean {
  const base = path.posix.basename(toPosixPath(filePath)).toLowerCase();
  return DEFAULT_LOCKFILE_BASENAMES.has(base);
}

export function isMinifiedOrGenerated(filePath: string): boolean {
  const base = path.posix.basename(toPosixPath(filePath)).toLowerCase();
  return (
    base.endsWith(".min.js") ||
    base.endsWith(".min.css") ||
    base.endsWith(".bundle.js") ||
    base.endsWith(".chunk.js") ||
    base.endsWith(".js.map") ||
    base.endsWith(".css.map") ||
    base.endsWith(".d.ts.map")
  );
}

export function isBinaryExtension(filePath: string): boolean {
  const ext = path.posix.extname(toPosixPath(filePath)).toLowerCase();
  return BINARY_EXTENSIONS.has(ext);
}

/**
 * Checks first 4 KB for NUL bytes to avoid loading binary files with unknown extensions.
 */
export function looksLikeBinaryBuffer(buf: Buffer): boolean {
  const limit = Math.min(buf.length, 4096);
  for (let i = 0; i < limit; i++) {
    if (buf[i] === 0) {
      return true;
    }
  }
  return false;
}

interface GitignoreRule {
  negated: boolean;
  dirOnly: boolean;
  baseDirRel: string; // POSIX relative directory of the .gitignore file ("" for root)
  regex: RegExp;
}

function escapeRegexChar(ch: string): string {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function globToRegexSource(pattern: string): string {
  let out = "";
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        if (pattern[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 3;
          continue;
        }
        out += ".*";
        i += 2;
        continue;
      }
      out += "[^/]*";
      i += 1;
      continue;
    }
    if (ch === "?") {
      out += "[^/]";
      i += 1;
      continue;
    }
    if (ch === "[") {
      const end = pattern.indexOf("]", i + 1);
      if (end !== -1) {
        const cls = pattern.slice(i + 1, end).replace(/^!/, "^");
        out += `[${cls}]`;
        i = end + 1;
        continue;
      }
    }
    out += escapeRegexChar(ch);
    i += 1;
  }
  return out;
}

export function parseGitignore(content: string, baseDirRel = ""): GitignoreRule[] {
  const rules: GitignoreRule[] = [];
  const lines = content.split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    let negated = false;
    let pattern = trimmed;
    if (pattern.startsWith("!")) {
      negated = true;
      pattern = pattern.slice(1);
    } else if (pattern.startsWith("\\#") || pattern.startsWith("\\!")) {
      pattern = pattern.slice(1);
    }

    let dirOnly = false;
    if (pattern.endsWith("/")) {
      dirOnly = true;
      pattern = pattern.slice(0, -1);
    }

    if (!pattern) continue;

    const anchored = pattern.startsWith("/");
    if (anchored) {
      pattern = pattern.slice(1);
    }

    const hasSlash = pattern.includes("/");
    const body = globToRegexSource(pattern);

    let regexStr: string;
    if (anchored || hasSlash) {
      // Relative to the directory containing the .gitignore
      regexStr = `^${body}(?:/.*)?$`;
    } else {
      // Matches at any nesting level inside baseDirRel
      regexStr = `^(?:.*/)?${body}(?:/.*)?$`;
    }

    rules.push({
      negated,
      dirOnly,
      baseDirRel,
      regex: new RegExp(regexStr),
    });
  }

  return rules;
}

function isIgnoredByRules(relPosixPath: string, isDir: boolean, rules: GitignoreRule[]): boolean {
  let ignored = false;
  for (const rule of rules) {
    let scopedPath = relPosixPath;
    if (rule.baseDirRel !== "") {
      const prefix = rule.baseDirRel + "/";
      if (!relPosixPath.startsWith(prefix)) {
        continue;
      }
      scopedPath = relPosixPath.slice(prefix.length);
    }
    if (rule.dirOnly && !isDir) {
      // A directory-only rule still ignores files inside that directory
      const parts = scopedPath.split("/");
      let matchedParentDir = false;
      for (let i = 1; i < parts.length; i++) {
        const parentRel = parts.slice(0, i).join("/");
        if (rule.regex.test(parentRel)) {
          matchedParentDir = true;
          break;
        }
      }
      if (!matchedParentDir) continue;
    } else if (!rule.regex.test(scopedPath)) {
      continue;
    }
    ignored = !rule.negated;
  }
  return ignored;
}

export interface WalkOptions {
  maxDepth?: number;
  ignoreLockfiles?: boolean;
  ignoreMinified?: boolean;
  maxFileBytes?: number;
}

export interface WalkedFile {
  relPath: string; // POSIX relative path
  absPath: string;
  bytes: number;
  depth: number;
}

export interface WalkResult {
  rootDir: string;
  files: WalkedFile[];
  excludedSecrets: string[];
  skippedLargeFiles: string[];
  skippedBinaryFiles: number;
}

/**
 * Deterministically walks `rootDir` in sorted lexicographical order.
 * NEVER opens or reads secret files; records them in `excludedSecrets`.
 */
export function walkRepository(rootDir: string, options: WalkOptions = {}): WalkResult {
  const resolvedRoot = path.resolve(rootDir);
  if (!fs.existsSync(resolvedRoot)) {
    throw new Error(`Directory does not exist: ${resolvedRoot}`);
  }
  const realRoot = fs.realpathSync(resolvedRoot);
  const maxDepth = options.maxDepth ?? Infinity;
  const ignoreLockfiles = options.ignoreLockfiles ?? true;
  const ignoreMinified = options.ignoreMinified ?? true;
  const maxFileBytes = options.maxFileBytes ?? 512 * 1024;

  const files: WalkedFile[] = [];
  const excludedSecrets: string[] = [];
  const skippedLargeFiles: string[] = [];
  let skippedBinaryFiles = 0;
  const visitedRealDirs = new Set<string>([realRoot]);

  function visit(currentAbs: string, currentRelPosix: string, depth: number, inheritedRules: GitignoreRule[]): void {
    let rules = inheritedRules;
    const gitignorePath = path.join(currentAbs, ".gitignore");
    if (fs.existsSync(gitignorePath)) {
      try {
        const stat = fs.lstatSync(gitignorePath);
        if (stat.isFile() && stat.size <= 256 * 1024) {
          const parsed = parseGitignore(fs.readFileSync(gitignorePath, "utf8"), currentRelPosix);
          if (parsed.length > 0) {
            rules = [...inheritedRules, ...parsed];
          }
        }
      } catch {
        // Ignore unreadable .gitignore
      }
    }

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentAbs, { withFileTypes: true });
    } catch {
      return;
    }

    // Deterministic sorting: directories and files sorted lexicographically by name.
    entries.sort((a, b) => a.name.localeCompare(b.name, "en"));

    for (const entry of entries) {
      const name = entry.name;
      const entryAbs = path.join(currentAbs, name);
      const entryRelPosix = currentRelPosix ? `${currentRelPosix}/${name}` : name;

      // Always check secret exclusion BEFORE touching/following the entry!
      if (isSecretFile(entryRelPosix)) {
        excludedSecrets.push(entryRelPosix);
        continue;
      }

      if (entry.isSymbolicLink()) {
        // Guard against symlink loops, escapes outside realRoot, and in-repo symlinks to secret files.
        try {
          const targetReal = fs.realpathSync(entryAbs);
          if (!isWithinRoot(realRoot, targetReal)) {
            continue;
          }
          const targetRelFromRoot = toPosixPath(path.relative(realRoot, targetReal));
          if (isSecretFile(targetReal) || isSecretFile(targetRelFromRoot)) {
            excludedSecrets.push(entryRelPosix);
            continue;
          }
          const st = fs.statSync(targetReal);
          if (st.isDirectory()) {
            if (DEFAULT_IGNORED_DIRS.has(name) || isIgnoredByRules(entryRelPosix, true, rules)) {
              continue;
            }
            if (depth < maxDepth && !visitedRealDirs.has(targetReal)) {
              visitedRealDirs.add(targetReal);
              visit(entryAbs, entryRelPosix, depth + 1, rules);
            }
          } else if (st.isFile()) {
            handleFile(entryAbs, entryRelPosix, st.size, depth, rules);
          }
        } catch {
          // Broken symlink — skip safely
        }
        continue;
      }

      if (entry.isDirectory()) {
        if (DEFAULT_IGNORED_DIRS.has(name)) {
          continue;
        }
        if (isIgnoredByRules(entryRelPosix, true, rules)) {
          continue;
        }
        if (depth < maxDepth) {
          try {
            const realDir = fs.realpathSync(entryAbs);
            if (!visitedRealDirs.has(realDir) && isWithinRoot(realRoot, realDir)) {
              visitedRealDirs.add(realDir);
              visit(entryAbs, entryRelPosix, depth + 1, rules);
            }
          } catch {
            // Skip unreadable directory
          }
        }
        continue;
      }

      if (entry.isFile()) {
        try {
          const st = fs.statSync(entryAbs);
          handleFile(entryAbs, entryRelPosix, st.size, depth, rules);
        } catch {
          // Skip unreadable file
        }
      }
    }
  }

  function handleFile(
    absPath: string,
    relPosix: string,
    size: number,
    depth: number,
    rules: GitignoreRule[],
  ): void {
    if (isIgnoredByRules(relPosix, false, rules)) {
      return;
    }
    if (ignoreLockfiles && isLockfile(relPosix)) {
      return;
    }
    if (ignoreMinified && isMinifiedOrGenerated(relPosix)) {
      return;
    }
    if (isBinaryExtension(relPosix)) {
      skippedBinaryFiles += 1;
      return;
    }
    if (size > maxFileBytes) {
      skippedLargeFiles.push(relPosix);
      return;
    }
    files.push({
      relPath: relPosix,
      absPath,
      bytes: size,
      depth,
    });
  }

  visit(resolvedRoot, "", 0, []);

  return {
    rootDir: resolvedRoot,
    files,
    excludedSecrets: excludedSecrets.sort((a, b) => a.localeCompare(b, "en")),
    skippedLargeFiles: skippedLargeFiles.sort((a, b) => a.localeCompare(b, "en")),
    skippedBinaryFiles,
  };
}
