import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PlannedAction } from '../types.js';
import { assertSafeSubpath, toPortableRelative } from '../config/paths.js';

export function sha256Buffer(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function sha256File(filePath: string): string {
  return sha256Buffer(fs.readFileSync(filePath));
}

export function detectEol(content: string): '\r\n' | '\n' {
  const crlf = content.indexOf('\r\n');
  if (crlf !== -1) {
    return '\r\n';
  }
  return '\n';
}

export function normalizeLineEndings(content: string, eol: '\r\n' | '\n'): string {
  const lf = content.replace(/\r\n/g, '\n');
  return eol === '\r\n' ? lf.replace(/\n/g, '\r\n') : lf;
}

/**
 * Atomically writes a file via a same-directory temp file and rename.
 */
export function atomicWriteFile(filePath: string, content: Buffer | string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });

  const suffix = `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.tautkit-tmp-${suffix}`);

  try {
    fs.writeFileSync(tmpPath, content);
    try {
      fs.renameSync(tmpPath, filePath);
    } catch (renameErr) {
      // Fallback for rare Windows antivirus/lock races on rename over existing target
      const code = (renameErr as NodeJS.ErrnoException).code;
      if (code === 'EPERM' || code === 'EACCES' || code === 'EXDEV') {
        fs.writeFileSync(filePath, content);
      } else {
        throw renameErr;
      }
    }
  } finally {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // Best-effort cleanup
      }
    }
  }
}

/**
 * Ensures `dirPath` exists inside `targetRoot` and records every newly created
 * directory (relative to `targetRoot`) so uninstall can safely clean up empty
 * directories without ever deleting pre-existing user directories.
 */
export function ensureDirTracked(
  dirPath: string,
  targetRoot: string,
  createdDirs: Set<string>,
  dryRun: boolean,
): void {
  const resolvedRoot = path.resolve(targetRoot);
  const resolvedDir = assertSafeSubpath(resolvedRoot, dirPath, true);
  if (resolvedDir === resolvedRoot) {
    return;
  }

  const chain: string[] = [];
  let cursor = resolvedDir;
  while (cursor !== resolvedRoot) {
    chain.push(cursor);
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
  chain.reverse();

  for (const dir of chain) {
    if (!fs.existsSync(dir)) {
      const rel = toPortableRelative(resolvedRoot, dir);
      createdDirs.add(rel);
      if (!dryRun) {
        fs.mkdirSync(dir, { recursive: true });
      }
    }
  }
}

/**
 * Removes empty directories listed in `relDirs`, deepest first, strictly inside `targetRoot`.
 */
export function removeEmptyDirs(
  relDirs: string[],
  targetRoot: string,
  dryRun: boolean,
  actions: PlannedAction[],
): void {
  const unique = Array.from(new Set(relDirs)).filter(
    (d) => d.length > 0 && d !== '.',
  );
  // Sort deepest paths first
  unique.sort((a, b) => {
    const depthDiff = b.split('/').length - a.split('/').length;
    return depthDiff !== 0 ? depthDiff : b.localeCompare(a);
  });

  const plannedRemoved = new Set<string>();

  for (const rel of unique) {
    let absDir: string;
    try {
      absDir = assertSafeSubpath(targetRoot, rel);
    } catch {
      continue;
    }

    if (!fs.existsSync(absDir)) {
      continue;
    }
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(absDir);
    } catch {
      continue;
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      continue;
    }

    const children = fs.readdirSync(absDir);
    const remainingChildren = children.filter((child) => {
      const childRel = `${rel}/${child}`;
      return !plannedRemoved.has(childRel);
    });

    if (remainingChildren.length === 0) {
      actions.push({
        type: 'remove-dir',
        path: rel,
        reason: 'Remove empty directory created by TautKit',
      });
      plannedRemoved.add(rel);
      if (!dryRun) {
        try {
          fs.rmdirSync(absDir);
        } catch {
          // Directory became non-empty or locked; do not force-remove
        }
      }
    }
  }
}

export function isDirEmpty(dirPath: string): boolean {
  if (!fs.existsSync(dirPath)) {
    return true;
  }
  return fs.readdirSync(dirPath).length === 0;
}
