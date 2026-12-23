import fs from 'node:fs';
import path from 'node:path';
import type {
  DoctorIssue,
  DoctorReport,
  InstallManifest,
  InstallOptions,
  InstallScope,
  ManifestFileEntry,
  OperationResult,
  PlannedAction,
  PlatformAdapter,
  PlatformId,
  SkillMetadata,
  StatusReport,
  UninstallOptions,
  UpdateOptions,
} from '../types.js';
import {
  DEFAULT_CONFIG,
  TOOLKIT_VERSION,
} from '../config/constants.js';
import {
  assertSafeSubpath,
  getBackupsDir,
  getManifestPath,
  getMemoryPath,
  getStateDir,
  toPortableRelative,
} from '../config/paths.js';
import {
  collectSkillSourceFiles,
  loadSkillRegistry,
  resolveRequestedSkills,
} from '../config/registry.js';
import {
  getAdapter,
  getNewInstructionFilePrefix,
  resolvePlatforms,
} from '../adapters/platforms.js';
import {
  atomicWriteFile,
  ensureDirTracked,
  isDirEmpty,
  removeEmptyDirs,
  sha256Buffer,
  sha256File,
} from './fs-utils.js';
import {
  hasMarkerBlock,
  mergeMarkerBlock,
  removeMarkerBlock,
  validateMarkerBlock,
} from './markers.js';
import {
  createBackup,
  createRunStamp,
  readManifest,
  resolveBackupPath,
  writeManifest,
} from './manifest.js';

interface SkillFilePlan {
  relPath: string;
  absPath: string;
  srcAbs: string;
  skillId: string;
  platforms: PlatformId[];
}

interface InstructionFilePlan {
  relPath: string;
  absPath: string;
  adapter: PlatformAdapter;
  platforms: PlatformId[];
}

function mergePlatformLists(a: PlatformId[], b: PlatformId[]): PlatformId[] {
  const set = new Set<PlatformId>([...a, ...b]);
  return Array.from(set);
}

function mergeStringLists(a: string[], b: string[]): string[] {
  const set = new Set<string>([...a, ...b]);
  return Array.from(set);
}

function countMemoryEntries(targetRoot: string, scope: InstallScope): number {
  const memPath = getMemoryPath(targetRoot, scope);
  if (!fs.existsSync(memPath)) {
    return 0;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(memPath, 'utf8')) as {
      entries?: unknown[];
    };
    return Array.isArray(parsed.entries) ? parsed.entries.length : 0;
  } catch {
    return 0;
  }
}

function measureInstalledOverhead(
  manifest: InstallManifest,
): { totalBytes: number; estimatedTokens: number } {
  let totalBytes = 0;
  for (const entry of manifest.files) {
    // Measure progressive-disclosure surface: SKILL.md entry files + instruction files
    const isEntrySkill =
      entry.kind === 'skill-file' &&
      (entry.relativePath.endsWith('/SKILL.md') ||
        entry.relativePath === 'SKILL.md');
    const isInstruction =
      entry.kind === 'instruction-merged' ||
      entry.kind === 'instruction-created';
    if (!isEntrySkill && !isInstruction) {
      continue;
    }
    try {
      const abs = assertSafeSubpath(manifest.targetRoot, entry.relativePath);
      if (fs.existsSync(abs)) {
        totalBytes += fs.statSync(abs).size;
      }
    } catch {
      // Skip invalid paths; doctor reports them
    }
  }
  return {
    totalBytes,
    estimatedTokens: Math.ceil(totalBytes / 4),
  };
}

/**
 * Core installation engine shared by `init` and selective `install`.
 * When `additive` is true (selective `install`), merges with already-installed
 * platforms and skills recorded in the manifest instead of replacing them.
 */
function executeInstall(
  options: InstallOptions,
  additive: boolean,
): OperationResult {
  const targetRoot = path.resolve(options.targetRoot);
  const scope = options.scope;
  const dryRun = Boolean(options.dryRun);
  const manifestPath = getManifestPath(targetRoot, scope);
  const actions: PlannedAction[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];

  // Safety guard: global installations are strictly opt-in and require explicit confirmation (--yes)
  if (scope === 'global' && !dryRun && !options.yes) {
    errors.push(
      'Global installation modifies your home directory and requires explicit confirmation (--yes). Re-run with --scope global --yes or preview first with --scope global --dry-run.',
    );
    return {
      ok: false,
      dryRun,
      scope,
      targetRoot,
      platforms: [],
      skills: [],
      actions,
      warnings,
      errors,
      manifestPath,
    };
  }

  if (scope === 'global') {
    warnings.push(
      `Global scope active: writing into user home directory "${targetRoot}".`,
    );
  }

  const registry = loadSkillRegistry(options.sourceRoot);
  const existingManifest = readManifest(targetRoot, scope);

  const requestedPlatforms =
    additive && existingManifest && (!options.platforms || options.platforms === 'auto')
      ? existingManifest.platforms
      : resolvePlatforms(options.platforms, targetRoot, scope);

  const activePlatforms =
    additive && existingManifest
      ? mergePlatformLists(existingManifest.platforms, requestedPlatforms)
      : requestedPlatforms;

  const requestedSkills = resolveRequestedSkills(registry, options.skills);
  const skillById = new Map<string, SkillMetadata>(
    registry.skills.map((s) => [s.id, s]),
  );

  const activeSkillIds =
    additive && existingManifest
      ? mergeStringLists(
          existingManifest.skills,
          requestedSkills.map((s) => s.id),
        )
      : requestedSkills.map((s) => s.id);

  const activeSkills: SkillMetadata[] = [];
  for (const id of activeSkillIds) {
    const meta = skillById.get(id);
    if (meta) {
      activeSkills.push(meta);
    } else {
      warnings.push(`Previously installed skill "${id}" is not in current registry.`);
    }
  }

  // Deduplicate target skill file paths across platforms (e.g., agents + codex + antigravity share .agents/skills/)
  const skillPlans = new Map<string, SkillFilePlan>();
  for (const platformId of activePlatforms) {
    const adapter = getAdapter(platformId);
    const skillDirAbs = assertSafeSubpath(
      targetRoot,
      adapter.getSkillDir(targetRoot, scope),
    );

    for (const skill of activeSkills) {
      const sourceFiles = collectSkillSourceFiles(skill, options.sourceRoot);
      for (const sf of sourceFiles) {
        const destAbs = assertSafeSubpath(
          skillDirAbs,
          path.join(skill.id, ...sf.relWithinSkill.split('/')),
        );
        const relPath = toPortableRelative(targetRoot, destAbs);
        const existing = skillPlans.get(relPath);
        if (existing) {
          if (!existing.platforms.includes(platformId)) {
            existing.platforms.push(platformId);
          }
        } else {
          skillPlans.set(relPath, {
            relPath,
            absPath: destAbs,
            srcAbs: sf.srcAbs,
            skillId: skill.id,
            platforms: [platformId],
          });
        }
      }
    }
  }

  // Deduplicate target instruction file paths across platforms (e.g., AGENTS.md)
  const instructionPlans = new Map<string, InstructionFilePlan>();
  for (const platformId of activePlatforms) {
    const adapter = getAdapter(platformId);
    const instrAbs = adapter.getInstructionFile(targetRoot, scope);
    if (!instrAbs) {
      continue;
    }
    const safeInstrAbs = assertSafeSubpath(targetRoot, instrAbs);
    const relPath = toPortableRelative(targetRoot, safeInstrAbs);
    const existing = instructionPlans.get(relPath);
    if (existing) {
      if (!existing.platforms.includes(platformId)) {
        existing.platforms.push(platformId);
      }
    } else {
      instructionPlans.set(relPath, {
        relPath,
        absPath: safeInstrAbs,
        adapter,
        platforms: [platformId],
      });
    }
  }

  // Pre-validate all target instruction files BEFORE touching the filesystem (fail closed!)
  for (const plan of instructionPlans.values()) {
    if (!fs.existsSync(plan.absPath)) {
      continue;
    }
    const existingContent = fs.readFileSync(plan.absPath, 'utf8');
    const validation = validateMarkerBlock(existingContent);
    if (!validation.valid) {
      errors.push(
        `Cannot safely merge "${plan.relPath}": ${
          validation.error ?? 'Malformed TautKit marker block.'
        }`,
      );
    }
  }

  if (errors.length > 0) {
    return {
      ok: false,
      dryRun,
      scope,
      targetRoot,
      platforms: activePlatforms,
      skills: activeSkillIds,
      actions,
      warnings,
      errors,
      manifestPath,
    };
  }

  const runStamp = createRunStamp();
  const createdDirs = new Set<string>(existingManifest?.createdDirectories ?? []);
  const previousFilesByPath = new Map<string, ManifestFileEntry>(
    (existingManifest?.files ?? []).map((f) => [f.relativePath, f]),
  );
  const updatedFilesMap = new Map<string, ManifestFileEntry>(previousFilesByPath);
  let anyFileChanged = false;

  // 0. On non-additive `init`, cleanly prune previously tracked TautKit skill files that are
  // no longer selected so manifest.skills and manifest.files never drift out of sync.
  if (!additive && existingManifest) {
    const prunedSkillDirs = new Set<string>();
    for (const prevEntry of existingManifest.files) {
      if (prevEntry.kind !== 'skill-file') {
        continue;
      }
      if (skillPlans.has(prevEntry.relativePath)) {
        continue;
      }

      let absPath: string;
      try {
        absPath = assertSafeSubpath(targetRoot, prevEntry.relativePath);
      } catch {
        continue;
      }

      if (!fs.existsSync(absPath)) {
        updatedFilesMap.delete(prevEntry.relativePath);
        anyFileChanged = true;
        continue;
      }

      const diskSha = sha256File(absPath);
      if (diskSha !== prevEntry.sha256 && !options.force) {
        warnings.push(
          `Kept user-modified deselected skill file "${prevEntry.relativePath}". Pass --force to prune it (with backup).`,
        );
        actions.push({
          type: 'skip',
          path: prevEntry.relativePath,
          reason: 'Preserved user-modified deselected skill file (use --force to prune)',
          skillId: prevEntry.skillId,
        });
        continue;
      }

      if (prevEntry.existedBefore && prevEntry.backupPath) {
        const backupAbs = resolveBackupPath(targetRoot, scope, prevEntry.backupPath);
        if (fs.existsSync(backupAbs)) {
          const backupBuf = fs.readFileSync(backupAbs);
          if (!prevEntry.backupSha256 || sha256Buffer(backupBuf) === prevEntry.backupSha256) {
            actions.push({
              type: 'restore-backup',
              path: prevEntry.relativePath,
              reason: `Restore pre-install file for deselected skill "${prevEntry.skillId ?? 'skill'}"`,
              skillId: prevEntry.skillId,
            });
            if (!dryRun) {
              atomicWriteFile(absPath, backupBuf);
            }
            updatedFilesMap.delete(prevEntry.relativePath);
            anyFileChanged = true;
            continue;
          }
        }
      }

      if (diskSha !== prevEntry.sha256 && options.force) {
        const backup = createBackup(absPath, targetRoot, scope, runStamp, dryRun);
        actions.push({
          type: 'backup',
          path: prevEntry.relativePath,
          reason: `Backed up user-modified deselected skill file to ${backup.backupRelPath}`,
          skillId: prevEntry.skillId,
        });
      }

      actions.push({
        type: 'remove-file',
        path: prevEntry.relativePath,
        reason: `Prune deselected skill file (${prevEntry.skillId ?? 'skill'})`,
        skillId: prevEntry.skillId,
      });
      if (!dryRun) {
        fs.unlinkSync(absPath);
      }
      updatedFilesMap.delete(prevEntry.relativePath);
      anyFileChanged = true;

      // Track parent directories created by TautKit for empty-dir cleanup
      let dirRel = path.posix.dirname(prevEntry.relativePath);
      while (dirRel && dirRel !== '.' && createdDirs.has(dirRel)) {
        prunedSkillDirs.add(dirRel);
        dirRel = path.posix.dirname(dirRel);
      }
    }

    if (prunedSkillDirs.size > 0) {
      removeEmptyDirs(Array.from(prunedSkillDirs), targetRoot, dryRun, actions);
      if (!dryRun) {
        for (const dirRel of prunedSkillDirs) {
          try {
            const absDir = assertSafeSubpath(targetRoot, dirRel);
            if (!fs.existsSync(absDir)) {
              createdDirs.delete(dirRel);
            }
          } catch {
            // ignore
          }
        }
      }
    }
  }

  // 1. Install or update skill files
  for (const plan of skillPlans.values()) {
    const sourceBuf = fs.readFileSync(plan.srcAbs);
    const sourceSha = sha256Buffer(sourceBuf);
    const prevEntry = previousFilesByPath.get(plan.relPath);
    const existsOnDisk = fs.existsSync(plan.absPath);

    if (existsOnDisk) {
      const diskSha = sha256File(plan.absPath);
      if (diskSha === sourceSha) {
        actions.push({
          type: 'skip',
          path: plan.relPath,
          reason: 'Skill file already up to date',
          skillId: plan.skillId,
          platform: plan.platforms[0],
        });
        updatedFilesMap.set(plan.relPath, {
          relativePath: plan.relPath,
          kind: 'skill-file',
          skillId: plan.skillId,
          platforms: mergePlatformLists(prevEntry?.platforms ?? [], plan.platforms),
          sha256: sourceSha,
          existedBefore: prevEntry ? prevEntry.existedBefore : true,
          backupPath: prevEntry?.backupPath,
          backupSha256: prevEntry?.backupSha256,
        });
        continue;
      }

      // If user modified a previously installed skill file and --force is not set, preserve user edit
      if (prevEntry && diskSha !== prevEntry.sha256 && !options.force) {
        warnings.push(
          `Skipped user-modified skill file "${plan.relPath}". Pass --force to overwrite (a backup will be created).`,
        );
        actions.push({
          type: 'skip',
          path: plan.relPath,
          reason: 'Preserved user-modified skill file (use --force to overwrite)',
          skillId: plan.skillId,
          platform: plan.platforms[0],
        });
        continue;
      }

      // Back up before modifying
      const backup = createBackup(
        plan.absPath,
        targetRoot,
        scope,
        runStamp,
        dryRun,
      );
      actions.push({
        type: 'backup',
        path: plan.relPath,
        reason: `Backed up existing file to ${backup.backupRelPath}`,
        skillId: plan.skillId,
      });

      if (!dryRun) {
        atomicWriteFile(plan.absPath, sourceBuf);
      }
      anyFileChanged = true;

      actions.push({
        type: 'update',
        path: plan.relPath,
        reason: `Updated skill "${plan.skillId}"`,
        skillId: plan.skillId,
        platform: plan.platforms[0],
      });

      updatedFilesMap.set(plan.relPath, {
        relativePath: plan.relPath,
        kind: 'skill-file',
        skillId: plan.skillId,
        platforms: mergePlatformLists(prevEntry?.platforms ?? [], plan.platforms),
        sha256: sourceSha,
        // Preserve original pre-install existence & backup for faithful uninstall
        existedBefore: prevEntry ? prevEntry.existedBefore : true,
        backupPath: prevEntry?.backupPath ?? backup.backupRelPath,
        backupSha256: prevEntry?.backupSha256 ?? backup.backupSha256,
      });
    } else {
      ensureDirTracked(path.dirname(plan.absPath), targetRoot, createdDirs, dryRun);
      if (!dryRun) {
        atomicWriteFile(plan.absPath, sourceBuf);
      }
      anyFileChanged = true;

      actions.push({
        type: 'create',
        path: plan.relPath,
        reason: `Installed skill "${plan.skillId}"`,
        skillId: plan.skillId,
        platform: plan.platforms[0],
      });

      updatedFilesMap.set(plan.relPath, {
        relativePath: plan.relPath,
        kind: 'skill-file',
        skillId: plan.skillId,
        platforms: plan.platforms,
        sha256: sourceSha,
        existedBefore: prevEntry?.existedBefore ?? false,
        backupPath: prevEntry?.backupPath,
        backupSha256: prevEntry?.backupSha256,
      });
    }
  }

  // 2. Safely merge or create instruction files inside TautKit HTML comment markers
  for (const plan of instructionPlans.values()) {
    const prevEntry = previousFilesByPath.get(plan.relPath);
    const existsOnDisk = fs.existsSync(plan.absPath);
    const existingContent = existsOnDisk
      ? fs.readFileSync(plan.absPath, 'utf8')
      : null;

    const blockBody = plan.adapter.renderInstructionBlock(activeSkills);
    const prefixWhenCreating = getNewInstructionFilePrefix(plan.adapter);

    let merged;
    try {
      merged = mergeMarkerBlock(existingContent, blockBody, {
        prefixWhenCreating,
      });
    } catch (err) {
      errors.push(
        `Cannot safely merge "${plan.relPath}": ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      continue;
    }

    const mergedBuf = Buffer.from(merged.content, 'utf8');
    const mergedSha = sha256Buffer(mergedBuf);

    if (!merged.changed) {
      actions.push({
        type: 'skip',
        path: plan.relPath,
        reason: 'Managed marker block already up to date',
        platform: plan.platforms[0],
      });
      updatedFilesMap.set(plan.relPath, {
        relativePath: plan.relPath,
        kind: prevEntry?.kind ?? 'instruction-merged',
        platforms: mergePlatformLists(prevEntry?.platforms ?? [], plan.platforms),
        sha256: mergedSha,
        existedBefore: prevEntry ? prevEntry.existedBefore : true,
        backupPath: prevEntry?.backupPath,
        backupSha256: prevEntry?.backupSha256,
      });
      continue;
    }

    let backupPath = prevEntry?.backupPath;
    let backupSha256 = prevEntry?.backupSha256;

    if (existsOnDisk) {
      // Always create a backup before modifying an existing instruction file
      const backup = createBackup(
        plan.absPath,
        targetRoot,
        scope,
        runStamp,
        dryRun,
      );
      actions.push({
        type: 'backup',
        path: plan.relPath,
        reason: `Backed up existing file to ${backup.backupRelPath}`,
        platform: plan.platforms[0],
      });
      // Retain original pre-install backup pointer if this file was already tracked
      if (!prevEntry?.backupPath) {
        backupPath = backup.backupRelPath;
        backupSha256 = backup.backupSha256;
      }
    } else {
      ensureDirTracked(path.dirname(plan.absPath), targetRoot, createdDirs, dryRun);
    }

    if (!dryRun) {
      atomicWriteFile(plan.absPath, mergedBuf);
    }
    anyFileChanged = true;

    actions.push({
      type: existsOnDisk ? 'merge' : 'create',
      path: plan.relPath,
      reason: existsOnDisk
        ? 'Merged TautKit marker block preserving existing user content'
        : 'Created instruction file with TautKit marker block',
      platform: plan.platforms[0],
    });

    updatedFilesMap.set(plan.relPath, {
      relativePath: plan.relPath,
      kind: existsOnDisk ? 'instruction-merged' : 'instruction-created',
      platforms: mergePlatformLists(prevEntry?.platforms ?? [], plan.platforms),
      sha256: mergedSha,
      existedBefore: prevEntry ? prevEntry.existedBefore : existsOnDisk,
      backupPath,
      backupSha256,
    });
  }

  if (errors.length > 0) {
    return {
      ok: false,
      dryRun,
      scope,
      targetRoot,
      platforms: activePlatforms,
      skills: activeSkillIds,
      actions,
      warnings,
      errors,
      manifestPath,
    };
  }

  const finalFiles = Array.from(updatedFilesMap.values()).sort((a, b) =>
    a.relativePath.localeCompare(b.relativePath),
  );
  const trackedSkillIds = new Set<string>();
  for (const f of finalFiles) {
    if (f.kind === 'skill-file' && f.skillId) {
      trackedSkillIds.add(f.skillId);
    }
  }
  const finalSkillIds = mergeStringLists(
    activeSkillIds.filter((id) => trackedSkillIds.has(id)),
    Array.from(trackedSkillIds),
  );
  const trackedPlatformIds = new Set<PlatformId>();
  for (const f of finalFiles) {
    for (const p of f.platforms) {
      trackedPlatformIds.add(p);
    }
  }
  const finalPlatforms = mergePlatformLists(
    activePlatforms,
    Array.from(trackedPlatformIds),
  );

  const now = new Date().toISOString();
  const nextManifest: InstallManifest = {
    schemaVersion: 1,
    toolkitVersion: registry.toolkitVersion || TOOLKIT_VERSION,
    scope,
    targetRoot,
    installedAt: existingManifest?.installedAt ?? now,
    updatedAt: anyFileChanged || !existingManifest ? now : existingManifest.updatedAt,
    platforms: finalPlatforms,
    skills: finalSkillIds,
    files: finalFiles,
    createdDirectories: Array.from(createdDirs).sort(),
  };

  writeManifest(nextManifest, dryRun);

  return {
    ok: true,
    dryRun,
    scope,
    targetRoot,
    platforms: finalPlatforms,
    skills: finalSkillIds,
    actions,
    warnings,
    errors,
    manifestPath,
  };
}

export function initProject(options: InstallOptions): OperationResult {
  return executeInstall(options, false);
}

export function installSkills(options: InstallOptions): OperationResult {
  return executeInstall(options, true);
}

/**
 * Safely updates installed skills and instruction blocks.
 * Preserves user-modified skill files unless `--force` is passed (always creating a backup first).
 */
export function updateInstalled(options: UpdateOptions): OperationResult {
  const targetRoot = path.resolve(options.targetRoot);
  const scope = options.scope;
  const dryRun = Boolean(options.dryRun);
  const manifestPath = getManifestPath(targetRoot, scope);

  const existingManifest = readManifest(targetRoot, scope);
  if (!existingManifest) {
    return {
      ok: false,
      dryRun,
      scope,
      targetRoot,
      platforms: [],
      skills: [],
      actions: [],
      warnings: [],
      errors: [
        `No TautKit installation found at "${manifestPath}". Run "tautkit init" first.`,
      ],
      manifestPath,
    };
  }

  return executeInstall(
    {
      targetRoot,
      scope,
      platforms: existingManifest.platforms,
      skills: existingManifest.skills,
      dryRun,
      force: Boolean(options.force),
      yes: true, // Already installed in this scope
      sourceRoot: options.sourceRoot,
    },
    false,
  );
}

/**
 * Reversibly removes every installed file tracked in the manifest, strips ONLY TautKit
 * marker blocks from merged files (or restores exact pre-install backups when unchanged outside markers),
 * removes empty TautKit-created directories, and never deletes user-authored content.
 */
export function uninstallProject(options: UninstallOptions): OperationResult {
  const targetRoot = path.resolve(options.targetRoot);
  const scope = options.scope;
  const dryRun = Boolean(options.dryRun);
  const keepMemory = Boolean(options.keepMemory);
  const manifestPath = getManifestPath(targetRoot, scope);
  const actions: PlannedAction[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];

  const manifest = readManifest(targetRoot, scope);
  if (!manifest) {
    warnings.push(
      `No TautKit installation found for scope "${scope}" at "${targetRoot}". Nothing to uninstall.`,
    );
    return {
      ok: true,
      dryRun,
      scope,
      targetRoot,
      platforms: [],
      skills: [],
      actions,
      warnings,
      errors,
      manifestPath,
    };
  }

  for (const entry of manifest.files) {
    let absPath: string;
    try {
      absPath = assertSafeSubpath(targetRoot, entry.relativePath);
    } catch (err) {
      errors.push(
        `Refusing unsafe manifest path "${entry.relativePath}": ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      continue;
    }

    const existsOnDisk = fs.existsSync(absPath);

    if (entry.kind === 'skill-file') {
      if (!existsOnDisk) {
        actions.push({
          type: 'skip',
          path: entry.relativePath,
          reason: 'Skill file already absent',
          skillId: entry.skillId,
        });
        continue;
      }

      if (entry.existedBefore && entry.backupPath) {
        const backupAbs = resolveBackupPath(targetRoot, scope, entry.backupPath);
        if (fs.existsSync(backupAbs)) {
          const backupBuf = fs.readFileSync(backupAbs);
          if (entry.backupSha256 && sha256Buffer(backupBuf) !== entry.backupSha256) {
            warnings.push(
              `Backup checksum mismatch for "${entry.relativePath}"; skipped restoring backup.`,
            );
            continue;
          }
          actions.push({
            type: 'restore-backup',
            path: entry.relativePath,
            reason: `Restore pre-install file from ${entry.backupPath}`,
            skillId: entry.skillId,
          });
          if (!dryRun) {
            atomicWriteFile(absPath, backupBuf);
          }
          continue;
        }
      }

      const diskSha = sha256File(absPath);
      if (diskSha !== entry.sha256) {
        warnings.push(
          `Removed user-modified skill file "${entry.relativePath}" tracked by TautKit.`,
        );
      }

      actions.push({
        type: 'remove-file',
        path: entry.relativePath,
        reason: `Remove installed skill file (${entry.skillId ?? 'skill'})`,
        skillId: entry.skillId,
      });
      if (!dryRun) {
        fs.unlinkSync(absPath);
      }
      continue;
    }

    // Instruction files: preserve 100% of user content, restoring exact backup ONLY when
    // content outside the TautKit marker block still matches the pre-install backup.
    if (!existsOnDisk) {
      actions.push({
        type: 'skip',
        path: entry.relativePath,
        reason: 'Instruction file already absent',
      });
      continue;
    }

    const currentText = fs.readFileSync(absPath, 'utf8');
    const validation = validateMarkerBlock(currentText);
    if (!validation.valid) {
      warnings.push(
        `Could not strip markers from "${entry.relativePath}" (${validation.error}); left file untouched to avoid data loss.`,
      );
      actions.push({
        type: 'skip',
        path: entry.relativePath,
        reason: 'Malformed marker block; preserved file untouched',
      });
      continue;
    }

    if (validation.count === 0) {
      actions.push({
        type: 'skip',
        path: entry.relativePath,
        reason: 'TautKit marker block already absent; preserved user file',
      });
      continue;
    }

    const stripped = removeMarkerBlock(currentText);

    if (entry.existedBefore && entry.backupPath) {
      const backupAbs = resolveBackupPath(targetRoot, scope, entry.backupPath);
      if (fs.existsSync(backupAbs)) {
        const backupBuf = fs.readFileSync(backupAbs);
        const backupChecksumOk =
          !entry.backupSha256 || sha256Buffer(backupBuf) === entry.backupSha256;
        if (!backupChecksumOk) {
          warnings.push(
            `Backup checksum mismatch for "${entry.relativePath}"; falling back to marker-block removal.`,
          );
        } else {
          const backupText = backupBuf.toString('utf8');
          const normStripped = stripped.content.replace(/\r\n/g, '\n').trimEnd();
          const normBackup = backupText.replace(/\r\n/g, '\n').trimEnd();
          if (normStripped === normBackup) {
            actions.push({
              type: 'restore-backup',
              path: entry.relativePath,
              reason: `Restore exact pre-install file from ${entry.backupPath}`,
            });
            if (!dryRun) {
              atomicWriteFile(absPath, backupBuf);
            }
            continue;
          }
        }
      }
    }

    if (!entry.existedBefore) {
      const defaultPrefixes = entry.platforms.map((pid) =>
        getNewInstructionFilePrefix(getAdapter(pid)).replace(/\r\n/g, '\n').trim(),
      );
      const strippedTrimmed = stripped.content.replace(/\r\n/g, '\n').trim();
      const onlyGeneratedHeader =
        strippedTrimmed.length === 0 ||
        defaultPrefixes.some((p) => p.length > 0 && strippedTrimmed === p);

      if (onlyGeneratedHeader) {
        actions.push({
          type: 'remove-file',
          path: entry.relativePath,
          reason: 'Remove TautKit-created instruction file',
        });
        if (!dryRun) {
          fs.unlinkSync(absPath);
        }
        continue;
      }
    }

    actions.push({
      type: 'remove-block',
      path: entry.relativePath,
      reason: 'Remove TautKit marker block while preserving user content',
    });
    if (!dryRun) {
      atomicWriteFile(absPath, stripped.content);
    }
  }

  // Clean up empty directories created by TautKit
  removeEmptyDirs(manifest.createdDirectories, targetRoot, dryRun, actions);

  // Clean up .tautkit state directory (manifest, backups, and optional memory)
  const stateDir = getStateDir(targetRoot, scope);
  const backupsDir = getBackupsDir(targetRoot, scope);
  const memoryPath = getMemoryPath(targetRoot, scope);

  if (fs.existsSync(manifestPath)) {
    actions.push({
      type: 'remove-file',
      path: toPortableRelative(targetRoot, manifestPath),
      reason: 'Remove TautKit installation manifest',
    });
    if (!dryRun) {
      fs.unlinkSync(manifestPath);
    }
  }

  if (fs.existsSync(backupsDir)) {
    actions.push({
      type: 'remove-dir',
      path: toPortableRelative(targetRoot, backupsDir),
      reason: 'Remove TautKit backup snapshots',
    });
    if (!dryRun) {
      fs.rmSync(backupsDir, { recursive: true, force: true });
    }
  }

  if (!keepMemory && fs.existsSync(memoryPath)) {
    actions.push({
      type: 'remove-file',
      path: toPortableRelative(targetRoot, memoryPath),
      reason: 'Remove local project memory (pass --keep-memory to retain)',
    });
    if (!dryRun) {
      fs.unlinkSync(memoryPath);
    }
  } else if (keepMemory && fs.existsSync(memoryPath)) {
    actions.push({
      type: 'skip',
      path: toPortableRelative(targetRoot, memoryPath),
      reason: 'Preserved local project memory (--keep-memory)',
    });
  }

  if (fs.existsSync(stateDir)) {
    if (!dryRun) {
      if (isDirEmpty(stateDir)) {
        fs.rmdirSync(stateDir);
        actions.push({
          type: 'remove-dir',
          path: toPortableRelative(targetRoot, stateDir),
          reason: 'Remove empty .tautkit state directory',
        });
      }
    } else if (!keepMemory || !fs.existsSync(memoryPath)) {
      actions.push({
        type: 'remove-dir',
        path: toPortableRelative(targetRoot, stateDir),
        reason: 'Remove .tautkit state directory if empty',
      });
    }
  }

  return {
    ok: errors.length === 0,
    dryRun,
    scope,
    targetRoot,
    platforms: manifest.platforms,
    skills: manifest.skills,
    actions,
    warnings,
    errors,
    manifestPath,
  };
}

export function getStatus(
  targetRoot: string,
  scope: InstallScope,
): StatusReport {
  const resolvedRoot = path.resolve(targetRoot);
  const manifestPath = getManifestPath(resolvedRoot, scope);
  const memoryEntries = countMemoryEntries(resolvedRoot, scope);

  let manifest: InstallManifest | null = null;
  let manifestHealthy = true;

  try {
    manifest = readManifest(resolvedRoot, scope);
  } catch {
    manifestHealthy = false;
  }

  if (!manifest) {
    return {
      installed: false,
      scope,
      targetRoot: resolvedRoot,
      manifestPath,
      toolkitVersion: null,
      platforms: [],
      skills: [],
      trackedFiles: 0,
      manifestHealthy,
      memoryEntries,
      totalOverheadBytes: 0,
      totalEstimatedTokens: 0,
      installedAt: null,
      updatedAt: null,
    };
  }

  const overhead = measureInstalledOverhead(manifest);
  const doctor = runDoctor(resolvedRoot, scope);

  return {
    installed: true,
    scope,
    targetRoot: resolvedRoot,
    manifestPath,
    toolkitVersion: manifest.toolkitVersion,
    platforms: manifest.platforms,
    skills: manifest.skills,
    trackedFiles: manifest.files.length,
    manifestHealthy: doctor.ok,
    memoryEntries,
    totalOverheadBytes: overhead.totalBytes,
    totalEstimatedTokens: overhead.estimatedTokens,
    installedAt: manifest.installedAt,
    updatedAt: manifest.updatedAt,
  };
}

/**
 * Validates manifest integrity, file existence, SHA-256 checksums, marker blocks,
 * backup integrity, safe paths, and context overhead thresholds.
 */
export function runDoctor(
  targetRoot: string,
  scope: InstallScope,
): DoctorReport {
  const resolvedRoot = path.resolve(targetRoot);
  const manifestPath = getManifestPath(resolvedRoot, scope);
  const issues: DoctorIssue[] = [];

  let manifest: InstallManifest | null = null;
  try {
    manifest = readManifest(resolvedRoot, scope);
  } catch (err) {
    issues.push({
      code: 'MANIFEST_INVALID',
      severity: 'error',
      message: err instanceof Error ? err.message : String(err),
      path: manifestPath,
      hint: 'Re-run "tautkit init" or repair .tautkit/manifest.json.',
    });
    return {
      ok: false,
      scope,
      targetRoot: resolvedRoot,
      manifestPresent: fs.existsSync(manifestPath),
      manifestPath,
      checkedFiles: 0,
      issues,
      totalOverheadBytes: 0,
      totalEstimatedTokens: 0,
    };
  }

  if (!manifest) {
    issues.push({
      code: 'MANIFEST_MISSING',
      severity: 'error',
      message: `No TautKit installation manifest found at "${manifestPath}".`,
      path: manifestPath,
      hint: 'Run "tautkit init" to install TautKit in this directory.',
    });
    return {
      ok: false,
      scope,
      targetRoot: resolvedRoot,
      manifestPresent: false,
      manifestPath,
      checkedFiles: 0,
      issues,
      totalOverheadBytes: 0,
      totalEstimatedTokens: 0,
    };
  }

  let checkedFiles = 0;

  for (const entry of manifest.files) {
    checkedFiles += 1;

    let absPath: string;
    try {
      absPath = assertSafeSubpath(resolvedRoot, entry.relativePath);
    } catch (err) {
      issues.push({
        code: 'UNSAFE_PATH',
        severity: 'error',
        message: err instanceof Error ? err.message : String(err),
        path: entry.relativePath,
      });
      continue;
    }

    if (!fs.existsSync(absPath)) {
      issues.push({
        code: 'FILE_MISSING',
        severity: 'error',
        message: `Tracked file is missing on disk: "${entry.relativePath}".`,
        path: entry.relativePath,
        hint: 'Run "tautkit update" or "tautkit init" to restore missing files.',
      });
      continue;
    }

    const diskSha = sha256File(absPath);

    if (entry.kind === 'skill-file') {
      if (diskSha !== entry.sha256) {
        issues.push({
          code: 'SKILL_MODIFIED',
          severity: 'warning',
          message: `Installed skill file "${entry.relativePath}" was modified locally after installation.`,
          path: entry.relativePath,
          hint: 'This is safe; "tautkit update" will preserve your edits unless you pass --force.',
        });
      }
    } else {
      const content = fs.readFileSync(absPath, 'utf8');
      const markerCheck = validateMarkerBlock(content);
      if (!markerCheck.valid) {
        issues.push({
          code: 'MARKER_CORRUPT',
          severity: 'error',
          message: `Malformed TautKit marker block in "${entry.relativePath}": ${markerCheck.error}`,
          path: entry.relativePath,
          hint: 'Repair the <!-- tautkit:start --> ... <!-- tautkit:end --> markers manually or restore from backup.',
        });
      } else if (!hasMarkerBlock(content)) {
        issues.push({
          code: 'MARKER_MISSING',
          severity: 'error',
          message: `Expected TautKit marker block is missing from "${entry.relativePath}".`,
          path: entry.relativePath,
          hint: 'Run "tautkit update" to re-insert the managed block.',
        });
      } else if (diskSha !== entry.sha256) {
        issues.push({
          code: 'INSTRUCTION_MODIFIED',
          severity: 'info',
          message: `Instruction file "${entry.relativePath}" has user edits outside or inside TautKit markers.`,
          path: entry.relativePath,
        });
      }
    }

    if (entry.backupPath) {
      try {
        const backupAbs = resolveBackupPath(resolvedRoot, scope, entry.backupPath);
        if (!fs.existsSync(backupAbs)) {
          issues.push({
            code: 'BACKUP_MISSING',
            severity: 'error',
            message: `Recorded backup file is missing: "${entry.backupPath}".`,
            path: entry.backupPath,
          });
        } else if (entry.backupSha256) {
          const actualBackupSha = sha256File(backupAbs);
          if (actualBackupSha !== entry.backupSha256) {
            issues.push({
              code: 'BACKUP_CHECKSUM_MISMATCH',
              severity: 'error',
              message: `Backup checksum mismatch for "${entry.backupPath}".`,
              path: entry.backupPath,
            });
          }
        }
      } catch (err) {
        issues.push({
          code: 'BACKUP_PATH_INVALID',
          severity: 'error',
          message: err instanceof Error ? err.message : String(err),
          path: entry.backupPath,
        });
      }
    }
  }

  const overhead = measureInstalledOverhead(manifest);
  if (
    overhead.totalBytes > DEFAULT_CONFIG.contextOverheadWarnBytes ||
    overhead.estimatedTokens > DEFAULT_CONFIG.contextOverheadWarnTokens
  ) {
    issues.push({
      code: 'OVERHEAD_HIGH',
      severity: 'warning',
      message: `Installed entry skill & instruction footprint is ${overhead.totalBytes} bytes (~${overhead.estimatedTokens} estimated tokens), above the ${DEFAULT_CONFIG.contextOverheadWarnTokens}-token advisory threshold.`,
      hint: 'Consider uninstalling unused extended skills to keep context lean.',
    });
  }

  const hasError = issues.some((i) => i.severity === 'error');
  return {
    ok: !hasError,
    scope,
    targetRoot: resolvedRoot,
    manifestPresent: true,
    manifestPath,
    checkedFiles,
    issues,
    totalOverheadBytes: overhead.totalBytes,
    totalEstimatedTokens: overhead.estimatedTokens,
  };
}
