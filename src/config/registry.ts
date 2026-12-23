import fs from 'node:fs';
import path from 'node:path';
import type { SkillMetadata, SkillRegistry } from '../types.js';
import { TOOLKIT_VERSION } from './constants.js';
import {
  assertSafeSubpath,
  getPackageRoot,
  getSkillsSourceRoot,
  normalizeRelPath,
  validateSkillId,
} from './paths.js';

export interface ResolvedSkillFile {
  srcAbs: string;
  relWithinSkill: string;
}

/**
 * Loads and validates skills/registry.json from the TautKit package (or custom source root).
 */
export function loadSkillRegistry(sourceRoot?: string): SkillRegistry {
  const skillsDir = getSkillsSourceRoot(sourceRoot);
  const registryPath = path.join(skillsDir, 'registry.json');

  if (!fs.existsSync(registryPath)) {
    throw new Error(
      `Skill registry not found at "${registryPath}". Ensure TautKit's skills/ directory is intact.`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
  } catch (err) {
    throw new Error(
      `Failed to parse skill registry at "${registryPath}": ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }

  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !Array.isArray((parsed as SkillRegistry).skills)
  ) {
    throw new Error(`Malformed skill registry at "${registryPath}".`);
  }

  const registry = parsed as SkillRegistry;
  const seen = new Set<string>();

  for (const skill of registry.skills) {
    validateSkillId(skill.id);
    if (seen.has(skill.id)) {
      throw new Error(`Duplicate skill ID "${skill.id}" in registry.json.`);
    }
    seen.add(skill.id);

    if (skill.tier !== 'core' && skill.tier !== 'extended') {
      throw new Error(
        `Invalid tier "${String(skill.tier)}" for skill "${skill.id}".`,
      );
    }
  }

  return {
    schemaVersion: registry.schemaVersion ?? 1,
    toolkitVersion: registry.toolkitVersion ?? TOOLKIT_VERSION,
    tokenEstimateMethod: registry.tokenEstimateMethod,
    skills: registry.skills,
  };
}

/**
 * Resolves a requested set of skills ('core', 'all', or explicit skill IDs)
 * while validating every skill ID against path traversal and unknown names.
 */
export function resolveRequestedSkills(
  registry: SkillRegistry,
  selection: string[] | 'core' | 'all' | undefined,
): SkillMetadata[] {
  const byId = new Map<string, SkillMetadata>();
  for (const skill of registry.skills) {
    byId.set(skill.id, skill);
  }

  if (!selection || selection === 'core') {
    return registry.skills.filter((s) => s.tier === 'core');
  }

  if (selection === 'all') {
    return [...registry.skills];
  }

  const resolved: SkillMetadata[] = [];
  const added = new Set<string>();

  for (const rawToken of selection) {
    const token = rawToken.trim();
    if (!token) {
      continue;
    }
    if (token === 'core') {
      for (const s of registry.skills) {
        if (s.tier === 'core' && !added.has(s.id)) {
          added.add(s.id);
          resolved.push(s);
        }
      }
      continue;
    }
    if (token === 'all') {
      for (const s of registry.skills) {
        if (!added.has(s.id)) {
          added.add(s.id);
          resolved.push(s);
        }
      }
      continue;
    }

    // Security check before map lookup so path traversal attempts get an explicit security error
    validateSkillId(token);

    const match = byId.get(token);
    if (!match) {
      const available = registry.skills.map((s) => s.id).join(', ');
      throw new Error(
        `Unknown skill "${token}". Available skills: ${available}`,
      );
    }
    if (!added.has(match.id)) {
      added.add(match.id);
      resolved.push(match);
    }
  }

  if (resolved.length === 0) {
    throw new Error('No skills selected for installation.');
  }

  return resolved;
}

/**
 * Recursively collects all regular files belonging to a skill directory,
 * refusing symlinks or paths that escape the skill directory.
 */
export function collectSkillSourceFiles(
  skill: SkillMetadata,
  sourceRoot?: string,
): ResolvedSkillFile[] {
  validateSkillId(skill.id);
  const skillsDir = getSkillsSourceRoot(sourceRoot);
  const skillDir = assertSafeSubpath(skillsDir, skill.id);

  if (!fs.existsSync(skillDir)) {
    // Fallback: try entryFile relative to packageRoot if custom structure
    const pkgRoot = getPackageRoot();
    const fallbackEntry = assertSafeSubpath(pkgRoot, skill.entryFile);
    if (!fs.existsSync(fallbackEntry)) {
      throw new Error(
        `Skill directory not found for "${skill.id}" at "${skillDir}".`,
      );
    }
    return [{ srcAbs: fallbackEntry, relWithinSkill: 'SKILL.md' }];
  }

  const results: ResolvedSkillFile[] = [];

  function walk(currentDir: string): void {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (entry.name.startsWith('.')) {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      const stat = fs.lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        throw new Error(
          `Refusing to install symbolic link inside skill "${skill.id}": "${fullPath}".`,
        );
      }
      assertSafeSubpath(skillDir, fullPath);
      if (stat.isDirectory()) {
        walk(fullPath);
      } else if (stat.isFile()) {
        const rel = normalizeRelPath(
          path.relative(skillDir, fullPath).split(path.sep).join('/'),
        );
        results.push({ srcAbs: fullPath, relWithinSkill: rel });
      }
    }
  }

  walk(skillDir);

  if (!results.some((f) => f.relWithinSkill === 'SKILL.md')) {
    throw new Error(
      `Skill "${skill.id}" is missing required SKILL.md at "${skillDir}".`,
    );
  }

  return results;
}
