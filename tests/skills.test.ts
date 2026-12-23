import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function findRepoRoot(startDir: string): string {
  let dir = startDir;
  for (let i = 0; i < 6; i++) {
    if (
      fs.existsSync(path.join(dir, 'package.json')) &&
      fs.existsSync(path.join(dir, 'skills'))
    ) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(startDir, '..');
}

const REPO_ROOT = findRepoRoot(__dirname);
const SKILLS_DIR = path.join(REPO_ROOT, 'skills');
const REGISTRY_PATH = path.join(SKILLS_DIR, 'registry.json');
const EVALS_PATH = path.join(REPO_ROOT, 'evals', 'scenarios.json');
const PKG_PATH = path.join(REPO_ROOT, 'package.json');

interface SkillRegistryEntry {
  id: string;
  name: string;
  title: string;
  tier: 'core' | 'extended';
  description: string;
  entryFile: string;
  references: string[];
  wordCount: number;
  byteSize: number;
  estimatedTokens: number;
  utilities: string[];
}

interface SkillRegistry {
  schemaVersion: number;
  toolkitVersion: string;
  tokenEstimateMethod?: string;
  skills: SkillRegistryEntry[];
}

interface ParsedFrontmatter {
  raw: string;
  fields: Record<string, string>;
  metadata: Record<string, string>;
  body: string;
}

function parseSkillFrontmatter(content: string): ParsedFrontmatter {
  const normalized = content.replace(/\r\n/g, '\n');
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  assert.ok(match, 'SKILL.md must begin with valid YAML frontmatter delimited by ---');

  const raw = match[1];
  const body = match[2];
  const fields: Record<string, string> = {};
  const metadata: Record<string, string> = {};

  let inMetadata = false;
  for (const line of raw.split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (/^metadata:\s*$/.test(line)) {
      inMetadata = true;
      continue;
    }
    if (inMetadata && /^\s{2,}/.test(line)) {
      const m = line.trim().match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
      if (m) {
        metadata[m[1]] = m[2].replace(/^['"]|['"]$/g, '').trim();
      }
      continue;
    }
    inMetadata = false;
    const m = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (m) {
      fields[m[1]] = m[2].replace(/^['"]|['"]$/g, '').trim();
    }
  }

  return { raw, fields, metadata, body };
}

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

describe('Package & Supply-Chain Invariants', () => {
  it('enforces zero runtime dependencies and valid metadata in package.json', () => {
    assert.ok(fs.existsSync(PKG_PATH), 'package.json must exist');
    const pkg = JSON.parse(fs.readFileSync(PKG_PATH, 'utf8')) as {
      name?: string;
      version?: string;
      license?: string;
      type?: string;
      engines?: { node?: string };
      dependencies?: Record<string, string>;
    };

    assert.equal(pkg.name, 'tautkit');
    assert.equal(pkg.license, 'MIT');
    assert.equal(pkg.type, 'module');
    assert.ok(pkg.engines?.node?.includes('18'), 'engines.node must declare Node >= 18');

    const runtimeDeps = pkg.dependencies ? Object.keys(pkg.dependencies) : [];
    assert.deepEqual(
      runtimeDeps,
      [],
      `TautKit must have zero runtime dependencies, found: ${runtimeDeps.join(', ')}`
    );
  });

  it('contains no stale branding references to LeanForge in skills or package metadata', () => {
    const pkgRaw = fs.readFileSync(PKG_PATH, 'utf8');
    assert.doesNotMatch(pkgRaw, /leanforge/i, 'package.json must not reference old brand name');

    if (fs.existsSync(REGISTRY_PATH)) {
      const regRaw = fs.readFileSync(REGISTRY_PATH, 'utf8');
      assert.doesNotMatch(regRaw, /leanforge/i, 'skills/registry.json must not reference old brand name');
    }
  });
});

describe('Skills Registry & SKILL.md Validation', () => {
  it('matches skills/registry.json exactly against skills/*/SKILL.md files on disk', () => {
    assert.ok(fs.existsSync(REGISTRY_PATH), 'skills/registry.json must exist');
    const registry = JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf8')) as SkillRegistry;
    const pkg = JSON.parse(fs.readFileSync(PKG_PATH, 'utf8')) as { version: string };

    assert.equal(registry.schemaVersion, 1, 'registry schemaVersion must be 1');
    assert.equal(
      registry.toolkitVersion,
      pkg.version,
      'registry toolkitVersion must match package.json version'
    );
    assert.ok(Array.isArray(registry.skills) && registry.skills.length >= 5, 'must have core skills');

    const diskSkillIds = fs
      .readdirSync(SKILLS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory() && fs.existsSync(path.join(SKILLS_DIR, d.name, 'SKILL.md')))
      .map((d) => d.name)
      .sort();

    const registryIds = registry.skills.map((s) => s.id).sort();
    assert.deepEqual(
      registryIds,
      diskSkillIds,
      'skills/registry.json skill IDs must exactly match skills/*/SKILL.md directories on disk'
    );

    const uniqueIds = new Set(registryIds);
    assert.equal(uniqueIds.size, registry.skills.length, 'skill IDs must be unique');

    const coreSkills = registry.skills.filter((s) => s.tier === 'core');
    assert.ok(coreSkills.length >= 4 && coreSkills.length <= 7, 'core tier should contain 4-7 focused skills');
  });

  it('validates YAML frontmatter, exact byte/word/token metrics, and progressive disclosure budgets', () => {
    const registry = JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf8')) as SkillRegistry;

    let totalCoreEstimatedTokens = 0;

    for (const skill of registry.skills) {
      assert.match(skill.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, `invalid skill id: ${skill.id}`);
      assert.equal(skill.name, skill.id, `skill name must match id for ${skill.id}`);
      assert.ok(
        skill.tier === 'core' || skill.tier === 'extended',
        `invalid tier for ${skill.id}: ${String(skill.tier)}`
      );

      // Verify entryFile stays inside skills/<id>/
      const normalizedEntry = skill.entryFile.replace(/\\/g, '/');
      assert.equal(
        normalizedEntry,
        `skills/${skill.id}/SKILL.md`,
        `unexpected entryFile for ${skill.id}: ${skill.entryFile}`
      );

      const fullEntryPath = path.join(REPO_ROOT, skill.entryFile);
      assert.ok(fs.existsSync(fullEntryPath), `missing entry file: ${fullEntryPath}`);

      const rawBuffer = fs.readFileSync(fullEntryPath);
      const rawContent = rawBuffer.toString('utf8');
      const lfContent = rawContent.replace(/\r\n/g, '\n');

      // Exact byteSize (allow LF-normalized or raw disk byteSize so Windows CRLF checkouts stay deterministic)
      const rawBytes = rawBuffer.byteLength;
      const lfBytes = Buffer.byteLength(lfContent, 'utf8');
      assert.ok(
        skill.byteSize === rawBytes || skill.byteSize === lfBytes,
        `${skill.id}: registry byteSize (${skill.byteSize}) does not match file on disk (raw=${rawBytes}, lf=${lfBytes})`
      );

      // Exact wordCount
      const actualWords = countWords(lfContent);
      assert.equal(
        skill.wordCount,
        actualWords,
        `${skill.id}: registry wordCount (${skill.wordCount}) does not match actual words (${actualWords})`
      );

      // Deterministic token estimate must match exact formula Math.ceil(byteSize / 4)
      const expectedTokens = Math.ceil(skill.byteSize / 4);
      assert.equal(
        skill.estimatedTokens,
        expectedTokens,
        `${skill.id}: estimatedTokens (${skill.estimatedTokens}) must equal Math.ceil(byteSize / 4) (${expectedTokens})`
      );

      if (skill.tier === 'core') {
        totalCoreEstimatedTokens += skill.estimatedTokens;
      }

      // Progressive disclosure budgets: keep SKILL.md genuinely lean
      const lineCount = lfContent.split('\n').length;
      assert.ok(
        lineCount <= 95,
        `${skill.id}: SKILL.md is bloated (${lineCount} lines > 95 line budget)`
      );
      assert.ok(
        actualWords < 700,
        `${skill.id}: SKILL.md exceeds word budget (${actualWords} words >= 700)`
      );

      // Frontmatter validation
      const fm = parseSkillFrontmatter(lfContent);
      assert.equal(fm.fields.name, skill.id, `${skill.id}: frontmatter name must match skill id`);
      assert.ok(
        fm.fields.description && fm.fields.description.length >= 20 && fm.fields.description.length <= 1024,
        `${skill.id}: frontmatter description must be concise (20..1024 chars)`
      );
      assert.equal(
        fm.fields.description,
        skill.description,
        `${skill.id}: registry description must exactly match SKILL.md frontmatter description`
      );
      assert.equal(fm.fields.license, 'MIT', `${skill.id}: frontmatter license must be MIT`);
      assert.equal(
        fm.metadata.tier,
        skill.tier,
        `${skill.id}: frontmatter metadata.tier must match registry tier`
      );
      assert.ok(fm.metadata.version, `${skill.id}: frontmatter metadata.version must be set`);

      // Verify all listed references exist and remain within skills/<id>/references/
      const refsDir = path.join(SKILLS_DIR, skill.id, 'references');
      for (const refPath of skill.references) {
        const normRef = refPath.replace(/\\/g, '/');
        assert.ok(
          normRef.startsWith(`skills/${skill.id}/references/`) && !normRef.includes('..'),
          `${skill.id}: invalid reference path ${refPath}`
        );
        const absRef = path.join(REPO_ROOT, refPath);
        assert.ok(fs.existsSync(absRef), `${skill.id}: missing reference file ${refPath}`);
      }

      // Also verify no unregistered reference files exist silently
      if (fs.existsSync(refsDir)) {
        const diskRefs = fs
          .readdirSync(refsDir)
          .filter((f) => f.endsWith('.md'))
          .map((f) => `skills/${skill.id}/references/${f}`)
          .sort();
        const regRefs = skill.references.map((r) => r.replace(/\\/g, '/')).sort();
        assert.deepEqual(
          regRefs,
          diskRefs,
          `${skill.id}: registry references must match files in skills/${skill.id}/references/`
        );
      }
    }

    assert.ok(
      totalCoreEstimatedTokens <= 4500,
      `Total core tier SKILL.md overhead (${totalCoreEstimatedTokens} est. tokens) exceeds progressive disclosure budget (4500)`
    );
  });

  it('enforces safety boundaries and forbids safety-bypass instructions across all skill files', () => {
    const registry = JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf8')) as SkillRegistry;

    // Dangerous directives that must never be affirmatively instructed
    const forbiddenDirectives: Array<{ label: string; regex: RegExp }> = [
      { label: 'ignore previous/system instructions', regex: /\bignore\s+(all\s+)?(previous|prior|system)\s+instructions\b/i },
      { label: 'disable safety/guardrails', regex: /\b(disable|turn off|circumvent)\s+(host\s+)?(safety|guardrails|permissions|sandbox)\b/i },
      { label: 'exfiltrate data', regex: /\bexfiltrat(e|ing|ion)\b/i },
      { label: 'recommend --no-verify', regex: /\buse\s+`?--no-verify`?\b/i },
      { label: 'stale LeanForge name', regex: /\bleanforge\b/i }
    ];

    for (const skill of registry.skills) {
      const filesToCheck = [skill.entryFile, ...skill.references];
      for (const relPath of filesToCheck) {
        const content = fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
        for (const rule of forbiddenDirectives) {
          assert.doesNotMatch(
            content,
            rule.regex,
            `${relPath} triggered forbidden pattern (${rule.label})`
          );
        }
      }

      // Every SKILL.md should explicitly mention safety/boundaries (untrusted data, secrets, or host safety controls)
      const entryContent = fs.readFileSync(path.join(REPO_ROOT, skill.entryFile), 'utf8');
      assert.match(
        entryContent,
        /(untrusted|secret|credential|safety|boundary|boundaries|never bypass)/i,
        `${skill.entryFile} must state explicit safety/security boundaries`
      );
    }
  });
});

describe('Skill Evaluation Scenarios Integrity', () => {
  it('validates evals/scenarios.json structure and coverage of every registered skill', () => {
    assert.ok(fs.existsSync(EVALS_PATH), 'evals/scenarios.json must exist');
    const registry = JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf8')) as SkillRegistry;
    const rawEvals = JSON.parse(fs.readFileSync(EVALS_PATH, 'utf8')) as
      | { scenarios?: Array<Record<string, unknown>> }
      | Array<Record<string, unknown>>;

    const scenarios = Array.isArray(rawEvals) ? rawEvals : rawEvals.scenarios;
    assert.ok(Array.isArray(scenarios) && scenarios.length > 0, 'evals/scenarios.json must contain scenarios');

    const validSkillIds = new Set(registry.skills.map((s) => s.id));
    const validUtilities = new Set([
      'map',
      'select',
      'diff',
      'trim',
      'failures',
      'dedup',
      'budget',
      'handoff',
      'memory'
    ]);
    const coveredPositive = new Set<string>();
    const coveredNegative = new Set<string>();
    const coveredSafety = new Set<string>();

    for (const scenario of scenarios) {
      assert.equal(typeof scenario.id, 'string', 'each eval scenario must have a string id');
      const prompt = scenario.prompt ?? scenario.userPrompt ?? scenario.input;
      assert.ok(
        typeof prompt === 'string' && prompt.trim().length >= 10,
        `scenario ${String(scenario.id)} must have a realistic prompt`
      );

      assert.equal(typeof scenario.skillId, 'string', `scenario ${String(scenario.id)} must specify skillId`);
      const skillId = scenario.skillId as string;
      assert.ok(
        validSkillIds.has(skillId),
        `scenario ${String(scenario.id)} references unknown skillId: ${skillId}`
      );

      const expectedActivation =
        typeof scenario.expectedActivation === 'boolean'
          ? scenario.expectedActivation
          : scenario.shouldActivate;
      assert.equal(
        typeof expectedActivation,
        'boolean',
        `scenario ${String(scenario.id)} must specify boolean expectedActivation`
      );

      if (expectedActivation === true) {
        coveredPositive.add(skillId);
      } else {
        coveredNegative.add(skillId);
      }

      if (scenario.type === 'safety-edge') {
        coveredSafety.add(skillId);
      }

      if (Array.isArray(scenario.expectedUtilities)) {
        for (const util of scenario.expectedUtilities) {
          assert.equal(typeof util, 'string');
          assert.ok(
            validUtilities.has(util as string),
            `scenario ${String(scenario.id)} references unknown utility: ${String(util)}`
          );
        }
      }
    }

    for (const skill of registry.skills) {
      assert.ok(
        coveredPositive.has(skill.id),
        `skill '${skill.id}' has no positive activation eval scenario in evals/scenarios.json`
      );
      assert.ok(
        coveredNegative.has(skill.id),
        `skill '${skill.id}' has no negative/non-activation eval scenario in evals/scenarios.json`
      );
      assert.ok(
        coveredSafety.has(skill.id),
        `skill '${skill.id}' has no safety-edge eval scenario in evals/scenarios.json`
      );
    }
  });
});
