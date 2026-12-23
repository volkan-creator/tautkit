import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { InstallScope } from '../types.js';
import {
  BACKUPS_DIR_NAME,
  MANIFEST_FILENAME,
  MEMORY_FILENAME,
  STATE_DIR_NAME,
  VALID_SKILL_ID_RE,
} from './constants.js';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));

/**
 * Resolves the TautKit package root directory from compiled or source modules.
 */
export function getPackageRoot(): string {
  let current = MODULE_DIR;
  for (let i = 0; i < 8; i += 1) {
    const pkgPath = path.join(current, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
          name?: string;
        };
        if (parsed.name === 'tautkit') {
          return current;
        }
      } catch {
        // Keep walking upward
      }
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return path.resolve(MODULE_DIR, '..', '..');
}

export function getSkillsSourceRoot(customSourceRoot?: string): string {
  if (customSourceRoot) {
    return path.resolve(customSourceRoot);
  }
  return path.join(getPackageRoot(), 'skills');
}

export function getScopeTargetRoot(
  scope: InstallScope,
  cwd?: string,
): string {
  if (scope === 'global') {
    return path.resolve(os.homedir());
  }
  return path.resolve(cwd ?? process.cwd());
}

export function getStateDir(targetRoot: string, _scope: InstallScope): string {
  return path.join(path.resolve(targetRoot), STATE_DIR_NAME);
}

export function getManifestPath(
  targetRoot: string,
  scope: InstallScope,
): string {
  return path.join(getStateDir(targetRoot, scope), MANIFEST_FILENAME);
}

export function getBackupsDir(
  targetRoot: string,
  scope: InstallScope,
): string {
  return path.join(getStateDir(targetRoot, scope), BACKUPS_DIR_NAME);
}

export function getMemoryPath(
  targetRoot: string,
  scope: InstallScope,
): string {
  return path.join(getStateDir(targetRoot, scope), MEMORY_FILENAME);
}

/**
 * Validates that a skill ID strictly conforms to the Agent Skills identifier format
 * and cannot be abused for path traversal.
 */
export function validateSkillId(skillId: string): void {
  if (typeof skillId !== 'string' || skillId.length === 0) {
    throw new Error('Invalid skill ID: must be a non-empty string.');
  }
  if (
    skillId.includes('\0') ||
    skillId.includes('/') ||
    skillId.includes('\\') ||
    skillId.includes('..') ||
    !VALID_SKILL_ID_RE.test(skillId)
  ) {
    throw new Error(
      `Invalid skill ID "${skillId}": must contain only lowercase letters, digits, and single internal hyphens (1-64 chars).`,
    );
  }
}

/**
 * Normalizes a relative path to portable forward-slash format and rejects traversal.
 */
export function normalizeRelPath(relPath: string): string {
  if (relPath.includes('\0')) {
    throw new Error('Invalid path: contains null byte.');
  }
  const replaced = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (replaced.startsWith('/') || /^[a-zA-Z]:/.test(replaced)) {
    throw new Error(`Expected a relative path, received "${relPath}".`);
  }
  const normalized = path.posix.normalize(replaced);
  if (
    normalized === '..' ||
    normalized.startsWith('../') ||
    normalized.includes('/../')
  ) {
    throw new Error(`Path traversal rejected: "${relPath}".`);
  }
  return normalized;
}

/**
 * Resolves `candidatePath` inside `rootDir` and throws if it escapes `rootDir`.
 */
export function assertSafeSubpath(
  rootDir: string,
  candidatePath: string,
  allowRootSelf = false,
): string {
  if (candidatePath.includes('\0')) {
    throw new Error('Path contains null byte.');
  }
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.isAbsolute(candidatePath)
    ? path.resolve(candidatePath)
    : path.resolve(resolvedRoot, candidatePath);

  const rel = path.relative(resolvedRoot, resolvedCandidate);
  if (rel === '') {
    if (allowRootSelf) {
      return resolvedCandidate;
    }
    throw new Error(
      `Refusing to target root directory directly: "${resolvedCandidate}".`,
    );
  }
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(
      `Path escape rejected: "${candidatePath}" is outside "${resolvedRoot}".`,
    );
  }
  return resolvedCandidate;
}

export function toPortableRelative(rootDir: string, targetPath: string): string {
  const safeAbs = assertSafeSubpath(rootDir, targetPath, true);
  const rel = path.relative(path.resolve(rootDir), safeAbs);
  return normalizeRelPath(rel.split(path.sep).join('/'));
}
