import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function findRepoRoot(startDir: string): string {
  let dir = startDir;
  for (let i = 0; i < 6; i++) {
    if (
      fs.existsSync(path.join(dir, 'package.json')) &&
      fs.existsSync(path.join(dir, 'bin', 'tautkit.js'))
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
const CLI_BIN = path.join(REPO_ROOT, 'bin', 'tautkit.js');

interface CliRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runCli(args: string[], cwd: string, input?: string): CliRunResult {
  const res = spawnSync(process.execPath, [CLI_BIN, ...args], {
    cwd,
    input,
    encoding: 'utf8',
    env: {
      ...process.env,
      NO_COLOR: '1'
    }
  });
  if (res.error) {
    throw res.error;
  }
  return {
    status: res.status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? ''
  };
}

function withSandbox(fn: (sandboxDir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tautkit-test-'));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function listTree(rootDir: string, baseDir = rootDir): string[] {
  const out: string[] = [];
  if (!fs.existsSync(rootDir)) return out;
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const abs = path.join(rootDir, entry.name);
    const rel = path.relative(baseDir, abs).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      out.push(`${rel}/`);
      out.push(...listTree(abs, baseDir));
    } else {
      out.push(rel);
    }
  }
  return out.sort();
}

describe('CLI & Installer End-to-End Sandboxed Integration Tests', () => {
  it('supports fresh init, list, status, and doctor in an empty sandbox', () => {
    withSandbox((sandbox) => {
      const initRes = runCli(['init', '--json'], sandbox);
      assert.equal(initRes.status, 0, `init failed: ${initRes.stderr}\n${initRes.stdout}`);
      const initJson = JSON.parse(initRes.stdout) as {
        ok: boolean;
        platforms: string[];
        skills: string[];
        manifestPath: string;
      };

      assert.equal(initJson.ok, true);
      assert.ok(initJson.platforms.includes('agents'), 'empty repo should default to universal agents adapter');
      assert.ok(initJson.skills.length >= 4, 'fresh init should install core tier skills');
      assert.ok(fs.existsSync(path.join(sandbox, '.tautkit', 'manifest.json')), 'manifest must exist');
      assert.ok(fs.existsSync(path.join(sandbox, 'AGENTS.md')), 'AGENTS.md must be created');

      const agentsMd = fs.readFileSync(path.join(sandbox, 'AGENTS.md'), 'utf8');
      assert.ok(agentsMd.includes('<!-- tautkit:start -->'), 'AGENTS.md must have start marker');
      assert.ok(agentsMd.includes('<!-- tautkit:end -->'), 'AGENTS.md must have end marker');

      for (const skillId of initJson.skills) {
        assert.ok(
          fs.existsSync(path.join(sandbox, '.agents', 'skills', skillId, 'SKILL.md')),
          `installed core skill ${skillId} must exist in .agents/skills/`
        );
      }

      const listRes = runCli(['list', '--installed', '--json'], sandbox);
      assert.equal(listRes.status, 0, `list failed: ${listRes.stderr}`);
      const listJson = JSON.parse(listRes.stdout) as unknown;
      assert.ok(listJson, 'list --json must return valid JSON');

      const statusRes = runCli(['status', '--json'], sandbox);
      assert.equal(statusRes.status, 0, `status failed: ${statusRes.stderr}`);
      const statusJson = JSON.parse(statusRes.stdout) as {
        installed: boolean;
        manifestHealthy: boolean;
        skills: string[];
        trackedFiles: number;
      };
      assert.equal(statusJson.installed, true);
      assert.equal(statusJson.manifestHealthy, true);
      assert.deepEqual([...statusJson.skills].sort(), [...initJson.skills].sort());
      assert.ok(statusJson.trackedFiles > 0);

      const doctorRes = runCli(['doctor', '--json'], sandbox);
      assert.equal(doctorRes.status, 0, `doctor failed: ${doctorRes.stderr}\n${doctorRes.stdout}`);
      const doctorJson = JSON.parse(doctorRes.stdout) as {
        ok: boolean;
        manifestPresent: boolean;
        checkedFiles: number;
        issues: Array<{ severity: string }>;
      };
      assert.equal(doctorJson.ok, true);
      assert.equal(doctorJson.manifestPresent, true);
      assert.ok(doctorJson.checkedFiles > 0);
      assert.equal(
        doctorJson.issues.filter((i) => i.severity === 'error').length,
        0,
        'fresh install should have zero doctor errors'
      );
    });
  });

  it('safely backs up and merges pre-existing AGENTS.md and CLAUDE.md without losing a single user byte', () => {
    withSandbox((sandbox) => {
      const originalAgents = [
        '# Team Engineering Guidelines',
        '',
        'Never push directly to main.',
        'Custom unicode check: cafe — delta -> 42.',
        ''
      ].join('\n');

      const originalClaude = [
        '# Claude Project Rules',
        '',
        '- Always run `npm run lint` before submitting.',
        '- Preserve legacy API v1 routes.',
        ''
      ].join('\n');

      const unrelatedUserFile = 'important user data\nline 2\n';

      fs.writeFileSync(path.join(sandbox, 'AGENTS.md'), originalAgents, 'utf8');
      fs.writeFileSync(path.join(sandbox, 'CLAUDE.md'), originalClaude, 'utf8');
      fs.writeFileSync(path.join(sandbox, 'NOTES.txt'), unrelatedUserFile, 'utf8');

      // Auto-detect should pick up both agents and claude
      const initRes = runCli(['init', '--json'], sandbox);
      assert.equal(initRes.status, 0, `init failed: ${initRes.stderr}\n${initRes.stdout}`);
      const initJson = JSON.parse(initRes.stdout) as { ok: boolean; platforms: string[] };
      assert.equal(initJson.ok, true);
      assert.ok(initJson.platforms.includes('agents'), 'should detect AGENTS.md -> agents');
      assert.ok(initJson.platforms.includes('claude'), 'should detect CLAUDE.md -> claude');

      // Both files must contain every byte of original user text + TautKit markers
      const mergedAgents = fs.readFileSync(path.join(sandbox, 'AGENTS.md'), 'utf8');
      const mergedClaude = fs.readFileSync(path.join(sandbox, 'CLAUDE.md'), 'utf8');

      assert.ok(mergedAgents.includes(originalAgents.trimEnd()), 'AGENTS.md must preserve original user content');
      assert.ok(mergedAgents.includes('<!-- tautkit:start -->'));
      assert.ok(mergedAgents.includes('<!-- tautkit:end -->'));

      assert.ok(mergedClaude.includes(originalClaude.trimEnd()), 'CLAUDE.md must preserve original user content');
      assert.ok(mergedClaude.includes('<!-- tautkit:start -->'));
      assert.ok(mergedClaude.includes('<!-- tautkit:end -->'));

      // Backups must exist in .tautkit/backups
      const backupsDir = path.join(sandbox, '.tautkit', 'backups');
      assert.ok(fs.existsSync(backupsDir), '.tautkit/backups must be created before modifying existing files');

      // Uninstall must restore exact pre-install bytes and preserve unrelated files
      const uninstallRes = runCli(['uninstall', '--json'], sandbox);
      assert.equal(uninstallRes.status, 0, `uninstall failed: ${uninstallRes.stderr}\n${uninstallRes.stdout}`);

      assert.equal(
        fs.readFileSync(path.join(sandbox, 'AGENTS.md'), 'utf8'),
        originalAgents,
        'AGENTS.md must be restored byte-for-byte on uninstall'
      );
      assert.equal(
        fs.readFileSync(path.join(sandbox, 'CLAUDE.md'), 'utf8'),
        originalClaude,
        'CLAUDE.md must be restored byte-for-byte on uninstall'
      );
      assert.equal(
        fs.readFileSync(path.join(sandbox, 'NOTES.txt'), 'utf8'),
        unrelatedUserFile,
        'unrelated user file must remain untouched'
      );
      assert.equal(
        fs.existsSync(path.join(sandbox, '.agents')),
        false,
        'empty .agents directory created by tautkit should be removed on uninstall'
      );
      assert.equal(
        fs.existsSync(path.join(sandbox, '.claude')),
        false,
        'empty .claude directory created by tautkit should be removed on uninstall'
      );
      assert.equal(
        fs.existsSync(path.join(sandbox, '.tautkit', 'manifest.json')),
        false,
        'manifest should be removed on uninstall'
      );
    });
  });

  it('preserves post-install user edits outside markers on uninstall', () => {
    withSandbox((sandbox) => {
      const initial = '# Project Notes\n\nInitial line.\n';
      fs.writeFileSync(path.join(sandbox, 'AGENTS.md'), initial, 'utf8');

      const initRes = runCli(['init', '--platform', 'agents', '--json'], sandbox);
      assert.equal(initRes.status, 0, `init failed: ${initRes.stderr}`);

      // User adds a new note AFTER install outside the marker block
      const postInstallNote = '\n## Added Later By User\nDo not lose this section.\n';
      const current = fs.readFileSync(path.join(sandbox, 'AGENTS.md'), 'utf8');
      fs.writeFileSync(path.join(sandbox, 'AGENTS.md'), `${current}${postInstallNote}`, 'utf8');

      const uninstallRes = runCli(['uninstall', '--json'], sandbox);
      assert.equal(uninstallRes.status, 0, `uninstall failed: ${uninstallRes.stderr}`);

      const afterUninstall = fs.readFileSync(path.join(sandbox, 'AGENTS.md'), 'utf8');
      assert.ok(afterUninstall.includes('Initial line.'), 'original user content must remain');
      assert.ok(
        afterUninstall.includes('Do not lose this section.'),
        'post-install user edits outside markers must NOT be overwritten by stale backup'
      );
      assert.equal(afterUninstall.includes('<!-- tautkit:start -->'), false, 'start marker must be removed');
      assert.equal(afterUninstall.includes('<!-- tautkit:end -->'), false, 'end marker must be removed');
    });
  });

  it('is idempotent across repeated init and install invocations', () => {
    withSandbox((sandbox) => {
      fs.writeFileSync(path.join(sandbox, 'AGENTS.md'), '# Existing\n\nKeep me.\n', 'utf8');

      const r1 = runCli(['init', '--platform', 'agents', '--json'], sandbox);
      assert.equal(r1.status, 0, `first init failed: ${r1.stderr}`);
      const agentsAfter1 = fs.readFileSync(path.join(sandbox, 'AGENTS.md'), 'utf8');
      const manifestAfter1 = JSON.parse(
        fs.readFileSync(path.join(sandbox, '.tautkit', 'manifest.json'), 'utf8')
      ) as { files: Array<{ relativePath: string; backupPath?: string; backupSha256?: string }> };

      const r2 = runCli(['init', '--platform', 'agents', '--json'], sandbox);
      assert.equal(r2.status, 0, `second init failed: ${r2.stderr}`);
      const agentsAfter2 = fs.readFileSync(path.join(sandbox, 'AGENTS.md'), 'utf8');

      const r3 = runCli(['install', 'smart-debug', '--platform', 'agents', '--json'], sandbox);
      assert.equal(r3.status, 0, `repeated install failed: ${r3.stderr}`);
      const agentsAfter3 = fs.readFileSync(path.join(sandbox, 'AGENTS.md'), 'utf8');

      assert.equal(agentsAfter2, agentsAfter1, 'repeated init must produce identical AGENTS.md');
      assert.equal(agentsAfter3, agentsAfter1, 're-installing an existing skill must not duplicate markers');

      const startCount = (agentsAfter3.match(/<!-- tautkit:start -->/g) ?? []).length;
      const endCount = (agentsAfter3.match(/<!-- tautkit:end -->/g) ?? []).length;
      assert.equal(startCount, 1, 'must have exactly one start marker');
      assert.equal(endCount, 1, 'must have exactly one end marker');

      // Ensure original pre-install backup metadata was not clobbered by the already-merged content
      const manifestAfter2 = JSON.parse(
        fs.readFileSync(path.join(sandbox, '.tautkit', 'manifest.json'), 'utf8')
      ) as { files: Array<{ relativePath: string; backupPath?: string; backupSha256?: string }> };
      const origEntry1 = manifestAfter1.files.find((f) => f.relativePath === 'AGENTS.md');
      const origEntry2 = manifestAfter2.files.find((f) => f.relativePath === 'AGENTS.md');
      assert.ok(origEntry1?.backupSha256, 'first init must record original backup SHA-256');
      assert.equal(
        origEntry2?.backupSha256,
        origEntry1?.backupSha256,
        'repeated init must preserve original pre-install backup SHA-256'
      );

      // Doctor must remain healthy
      const doc = runCli(['doctor', '--json'], sandbox);
      assert.equal(doc.status, 0, `doctor failed after repeated init: ${doc.stderr}\n${doc.stdout}`);
    });
  });

  it('supports selective skill install (install smart-debug)', () => {
    withSandbox((sandbox) => {
      const res = runCli(['install', 'smart-debug', '--platform', 'agents', '--json'], sandbox);
      assert.equal(res.status, 0, `selective install failed: ${res.stderr}\n${res.stdout}`);

      const installedDir = path.join(sandbox, '.agents', 'skills');
      const dirs = fs.readdirSync(installedDir);
      assert.deepEqual(dirs, ['smart-debug'], 'only smart-debug should be installed');
      assert.ok(fs.existsSync(path.join(installedDir, 'smart-debug', 'SKILL.md')));
    });
  });

  it('produces zero filesystem changes under --dry-run across init, install, update, and uninstall', () => {
    withSandbox((sandbox) => {
      fs.writeFileSync(path.join(sandbox, 'README.local.md'), 'hello\n', 'utf8');
      const beforeInitTree = listTree(sandbox);

      const dryInit = runCli(['init', '--dry-run', '--json'], sandbox);
      assert.equal(dryInit.status, 0, `init --dry-run failed: ${dryInit.stderr}`);
      assert.deepEqual(listTree(sandbox), beforeInitTree, 'init --dry-run must make zero filesystem changes');

      const dryInstall = runCli(['install', 'smart-debug', '--dry-run', '--json'], sandbox);
      assert.equal(dryInstall.status, 0, `install --dry-run failed: ${dryInstall.stderr}`);
      assert.deepEqual(listTree(sandbox), beforeInitTree, 'install --dry-run must make zero filesystem changes');

      // Perform real init, then verify update --dry-run and uninstall --dry-run make zero changes
      const realInit = runCli(['init', '--platform', 'agents', '--json'], sandbox);
      assert.equal(realInit.status, 0, `real init failed: ${realInit.stderr}`);
      const afterInitTree = listTree(sandbox);
      const manifestBefore = fs.readFileSync(path.join(sandbox, '.tautkit', 'manifest.json'), 'utf8');

      const dryUpdate = runCli(['update', '--dry-run', '--json'], sandbox);
      assert.equal(dryUpdate.status, 0, `update --dry-run failed: ${dryUpdate.stderr}`);
      assert.deepEqual(listTree(sandbox), afterInitTree, 'update --dry-run must not modify filesystem');
      assert.equal(
        fs.readFileSync(path.join(sandbox, '.tautkit', 'manifest.json'), 'utf8'),
        manifestBefore
      );

      const dryUninstall = runCli(['uninstall', '--dry-run', '--json'], sandbox);
      assert.equal(dryUninstall.status, 0, `uninstall --dry-run failed: ${dryUninstall.stderr}`);
      assert.deepEqual(listTree(sandbox), afterInitTree, 'uninstall --dry-run must not modify filesystem');
      assert.equal(
        fs.readFileSync(path.join(sandbox, '.tautkit', 'manifest.json'), 'utf8'),
        manifestBefore
      );
    });
  });

  it('update respects user-edited skill files by default and backs them up before --force', () => {
    withSandbox((sandbox) => {
      const initRes = runCli(['install', 'smart-debug', '--platform', 'agents', '--json'], sandbox);
      assert.equal(initRes.status, 0, `install failed: ${initRes.stderr}`);

      const skillPath = path.join(sandbox, '.agents', 'skills', 'smart-debug', 'SKILL.md');
      const originalSkill = fs.readFileSync(skillPath, 'utf8');
      const userEdited = `${originalSkill}\n<!-- custom user note -->\n`;
      fs.writeFileSync(skillPath, userEdited, 'utf8');

      // Doctor should notice modified file
      const docRes = runCli(['doctor', '--json'], sandbox);
      const docJson = JSON.parse(docRes.stdout) as { issues: Array<{ code: string; path?: string }> };
      assert.ok(docJson.issues.length > 0, 'doctor should report user-modified tracked skill');

      // Default update without --force must NOT overwrite user-edited file
      const updateSafe = runCli(['update', '--json'], sandbox);
      assert.equal(updateSafe.status, 0, `safe update failed: ${updateSafe.stderr}`);
      assert.equal(
        fs.readFileSync(skillPath, 'utf8'),
        userEdited,
        'update without --force must preserve user-edited skill file'
      );

      // Update with --force must back up user-edited version and restore canonical skill
      const updateForce = runCli(['update', '--force', '--json'], sandbox);
      assert.equal(updateForce.status, 0, `force update failed: ${updateForce.stderr}`);
      assert.equal(
        fs.readFileSync(skillPath, 'utf8'),
        originalSkill,
        'update --force must update skill to canonical version'
      );

      // Confirm backup contains the user-edited content
      const backupsRoot = path.join(sandbox, '.tautkit', 'backups');
      assert.ok(fs.existsSync(backupsRoot), 'update --force must create backup directory');
      const backupFiles = listTree(backupsRoot).filter((p) => !p.endsWith('/'));
      const foundBackup = backupFiles.some((rel) => {
        const content = fs.readFileSync(path.join(backupsRoot, rel), 'utf8');
        return content.includes('<!-- custom user note -->');
      });
      assert.ok(foundBackup, 'update --force must back up user-edited skill before overwriting');
    });
  });

  it('rejects path traversal and invalid skill IDs without writing outside sandbox', () => {
    withSandbox((sandbox) => {
      const evilInputs = [
        '../evil',
        '..\\evil',
        '../../etc/passwd',
        '/absolute/path',
        'smart-debug/../../escape',
        'nonexistent-skill-id'
      ];

      for (const badId of evilInputs) {
        const res = runCli(['install', badId, '--platform', 'agents', '--json'], sandbox);
        assert.notEqual(
          res.status,
          0,
          `malicious/invalid skill id '${badId}' must exit non-zero (got stdout: ${res.stdout})`
        );
      }

      // Sandbox must remain clean — no partial files created
      assert.deepEqual(listTree(sandbox), [], 'failed security-rejected installs must not create files');
    });
  });

  it('supports multi-platform adapters (cursor, copilot, gemini, windsurf) cleanly in sandbox', () => {
    withSandbox((sandbox) => {
      const res = runCli(
        ['init', '--platform', 'cursor,copilot,gemini,windsurf', '--skills', 'smart-debug', '--json'],
        sandbox
      );
      assert.equal(res.status, 0, `multi-platform init failed: ${res.stderr}\n${res.stdout}`);

      assert.ok(fs.existsSync(path.join(sandbox, '.cursor', 'skills', 'smart-debug', 'SKILL.md')));
      assert.ok(fs.existsSync(path.join(sandbox, '.cursor', 'rules', 'tautkit.mdc')));
      assert.ok(fs.existsSync(path.join(sandbox, '.github', 'skills', 'smart-debug', 'SKILL.md')));
      assert.ok(fs.existsSync(path.join(sandbox, '.github', 'copilot-instructions.md')));
      assert.ok(fs.existsSync(path.join(sandbox, '.gemini', 'skills', 'smart-debug', 'SKILL.md')));
      assert.ok(fs.existsSync(path.join(sandbox, 'GEMINI.md')));
      assert.ok(fs.existsSync(path.join(sandbox, '.windsurf', 'skills', 'smart-debug', 'SKILL.md')));
      assert.ok(fs.existsSync(path.join(sandbox, '.windsurf', 'rules', 'tautkit.md')));

      const cursorMdc = fs.readFileSync(path.join(sandbox, '.cursor', 'rules', 'tautkit.mdc'), 'utf8');
      assert.match(cursorMdc, /^---[\s\S]*alwaysApply:\s*false[\s\S]*---/, 'cursor .mdc must use alwaysApply: false');

      const doc = runCli(['doctor', '--json'], sandbox);
      assert.equal(doc.status, 0, `doctor failed on multi-platform install: ${doc.stderr}\n${doc.stdout}`);

      const un = runCli(['uninstall', '--json'], sandbox);
      assert.equal(un.status, 0, `uninstall failed on multi-platform install: ${un.stderr}`);
      assert.deepEqual(listTree(sandbox), [], 'full multi-platform uninstall in fresh dir must leave directory clean');
    });
  });

  it('preserves CRLF line endings on merge and restores CRLF files byte-for-byte on uninstall', () => {
    withSandbox((sandbox) => {
      const crlfAgents = '# Windows Notes\r\n\r\nKeep CRLF intact.\r\n';
      fs.writeFileSync(path.join(sandbox, 'AGENTS.md'), crlfAgents, 'utf8');

      const initRes = runCli(['init', '--platform', 'agents', '--json'], sandbox);
      assert.equal(initRes.status, 0, `init failed: ${initRes.stderr}`);
      const merged = fs.readFileSync(path.join(sandbox, 'AGENTS.md'), 'utf8');
      assert.ok(merged.includes('Keep CRLF intact.\r\n'), 'CRLF user content must be preserved');
      assert.ok(merged.includes('<!-- tautkit:start -->\r\n'), 'merged marker block should adopt file CRLF');

      const unRes = runCli(['uninstall', '--json'], sandbox);
      assert.equal(unRes.status, 0, `uninstall failed: ${unRes.stderr}`);
      assert.equal(
        fs.readFileSync(path.join(sandbox, 'AGENTS.md'), 'utf8'),
        crlfAgents,
        'CRLF AGENTS.md must be restored byte-for-byte on uninstall'
      );
    });
  });

  it('refuses --scope global without --yes and preserves memory with uninstall --keep-memory', () => {
    withSandbox((sandbox) => {
      const globalDenied = runCli(['init', '--scope', 'global', '--json'], sandbox);
      assert.notEqual(globalDenied.status, 0, '--scope global without --yes must fail safely');

      const globalDry = runCli(['init', '--scope', 'global', '--dry-run', '--json'], sandbox);
      assert.equal(globalDry.status, 0, `--scope global --dry-run must succeed: ${globalDry.stderr}`);

      // Test --keep-memory
      const initRes = runCli(['init', '--platform', 'agents', '--skills', 'smart-debug', '--json'], sandbox);
      assert.equal(initRes.status, 0, initRes.stderr);

      const memRes = runCli(['memory', 'add', 'Keep this note across uninstall', '--json'], sandbox);
      assert.equal(memRes.status, 0, memRes.stderr);
      const memFile = path.join(sandbox, '.tautkit', 'memory.json');
      assert.ok(fs.existsSync(memFile));

      const unKeep = runCli(['uninstall', '--keep-memory', '--json'], sandbox);
      assert.equal(unKeep.status, 0, unKeep.stderr);
      assert.ok(fs.existsSync(memFile), 'uninstall --keep-memory must preserve .tautkit/memory.json');
      assert.equal(fs.existsSync(path.join(sandbox, '.tautkit', 'manifest.json')), false);
    });
  });

  it('fails closed with zero partial skill writes when target instruction file has malformed markers', () => {
    withSandbox((sandbox) => {
      const malformed = '# Broken File\n\n<!-- tautkit:start -->\nmissing end marker\n';
      fs.writeFileSync(path.join(sandbox, 'AGENTS.md'), malformed, 'utf8');

      const initRes = runCli(['init', '--platform', 'agents', '--json'], sandbox);
      assert.notEqual(initRes.status, 0, 'init must fail on malformed marker block');

      assert.equal(
        fs.readFileSync(path.join(sandbox, 'AGENTS.md'), 'utf8'),
        malformed,
        'malformed AGENTS.md must remain untouched'
      );
      assert.equal(
        fs.existsSync(path.join(sandbox, '.agents')),
        false,
        'failed init must NOT leave orphaned .agents/skills/ files on disk'
      );
      assert.equal(
        fs.existsSync(path.join(sandbox, '.tautkit')),
        false,
        'failed init must NOT leave partial .tautkit/ artifacts on disk'
      );
    });
  });

  it('keeps manifest.skills and manifest.files consistent when re-running init with a smaller skill subset', () => {
    withSandbox((sandbox) => {
      const r1 = runCli(['init', '--platform', 'agents', '--skills', 'core', '--json'], sandbox);
      assert.equal(r1.status, 0, r1.stderr);

      const r2 = runCli(['init', '--platform', 'agents', '--skills', 'smart-debug', '--json'], sandbox);
      assert.equal(r2.status, 0, r2.stderr);

      const manifest = JSON.parse(
        fs.readFileSync(path.join(sandbox, '.tautkit', 'manifest.json'), 'utf8')
      ) as { skills: string[]; files: Array<{ kind: string; skillId?: string }> };

      const skillIdsInFiles = new Set(
        manifest.files.filter((f) => f.kind === 'skill-file' && f.skillId).map((f) => f.skillId!)
      );
      assert.deepEqual(
        Array.from(skillIdsInFiles).sort(),
        [...manifest.skills].sort(),
        'manifest.files skill IDs must exactly match manifest.skills after re-running init'
      );
    });
  });
});
