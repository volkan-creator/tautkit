import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { InstallManifest, InstallScope } from '../types.js';
import {
  assertSafeSubpath,
  getBackupsDir,
  getManifestPath,
  getStateDir,
  normalizeRelPath,
  toPortableRelative,
} from '../config/paths.js';
import { atomicWriteFile, sha256Buffer } from './fs-utils.js';

export interface BackupRecord {
  backupRelPath: string;
  backupAbsPath: string;
  backupSha256: string;
}

export function createRunStamp(): string {
  const iso = new Date().toISOString().replace(/[:.]/g, '-');
  const hash = crypto.randomBytes(4).toString('hex');
  return `${iso}-${hash}`;
}

export function readManifest(
  targetRoot: string,
  scope: InstallScope,
): InstallManifest | null {
  const manifestPath = getManifestPath(targetRoot, scope);
  if (!fs.existsSync(manifestPath)) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    throw new Error(
      `Corrupted TautKit manifest at "${manifestPath}": ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }

  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    (parsed as InstallManifest).schemaVersion !== 1 ||
    !Array.isArray((parsed as InstallManifest).files)
  ) {
    throw new Error(`Invalid TautKit manifest schema at "${manifestPath}".`);
  }

  return parsed as InstallManifest;
}

export function writeManifest(
  manifest: InstallManifest,
  dryRun: boolean,
): string {
  const manifestPath = getManifestPath(manifest.targetRoot, manifest.scope);
  if (!dryRun) {
    const serialized = `${JSON.stringify(manifest, null, 2)}\n`;
    atomicWriteFile(manifestPath, serialized);
  }
  return manifestPath;
}

/**
 * Saves an exact byte-for-byte backup of `sourceAbsPath` under `.tautkit/backups/<runStamp>/...`.
 */
export function createBackup(
  sourceAbsPath: string,
  targetRoot: string,
  scope: InstallScope,
  runStamp: string,
  dryRun: boolean,
): BackupRecord {
  const safeSrc = assertSafeSubpath(targetRoot, sourceAbsPath);
  const relFromTarget = toPortableRelative(targetRoot, safeSrc);
  const stateDir = getStateDir(targetRoot, scope);
  const backupsDir = getBackupsDir(targetRoot, scope);

  const backupAbsPath = assertSafeSubpath(
    backupsDir,
    path.join(runStamp, ...relFromTarget.split('/')),
  );
  const backupRelPath = normalizeRelPath(
    path.relative(stateDir, backupAbsPath).split(path.sep).join('/'),
  );

  const rawBytes = fs.readFileSync(safeSrc);
  const backupSha256 = sha256Buffer(rawBytes);

  if (!dryRun) {
    atomicWriteFile(backupAbsPath, rawBytes);
  }

  return {
    backupRelPath,
    backupAbsPath,
    backupSha256,
  };
}

export function resolveBackupPath(
  targetRoot: string,
  scope: InstallScope,
  backupRelPath: string,
): string {
  const stateDir = getStateDir(targetRoot, scope);
  const safeRel = normalizeRelPath(backupRelPath);
  return assertSafeSubpath(stateDir, safeRel);
}
