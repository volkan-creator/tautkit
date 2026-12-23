import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  addMemory,
  buildRepoMap,
  clearMemory,
  detectDuplicates,
  estimateBudget,
  estimateTextBudget,
  extractTestFailures,
  formatBudgetReport,
  generateHandoff,
  HEURISTIC_CHARS_DIV_4,
  HEURISTIC_CODE_AWARE,
  listMemory,
  removeMemory,
  renderMemory,
  SecretDetectedError,
  selectRelevantFiles,
  showMemory,
  stripAnsi,
  summarizeDiff,
  trimLog,
} from '../src/utils/index.js';
import { formatBenchmarkReport, runBenchmarks } from '../benchmarks/run.js';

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

function withTempDir<T>(fn: (dir: string) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tautkit-test-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function withTempDirAsync<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tautkit-test-'));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writeFiles(rootDir: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(rootDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
}

describe('budget utility', () => {
  it('computes exact byte/char/line/word counts, labeled heuristics, and honest exact tokenizer handling', async () => {
    const sample = 'export function greet(name: string): string {\n  return `Hello, ${name}!`;\n}\n';
    const syncRes = estimateTextBudget(sample, { limit: 5 });

    assert.equal(syncRes.bytes, Buffer.byteLength(sample, 'utf8'));
    assert.equal(syncRes.chars, sample.length);
    assert.equal(syncRes.lines, 3);
    assert.equal(syncRes.method, HEURISTIC_CHARS_DIV_4);
    assert.equal(syncRes.codeAwareMethod, HEURISTIC_CODE_AWARE);
    assert.equal(syncRes.exactTokens, null, 'sync text budget without injected tokenizer must return null exactTokens');
    assert.equal(syncRes.tokenizerName, null);
    assert.equal(syncRes.exceedsLimit, true);
    assert.ok(syncRes.warnings.length > 0);

    // Async without exact tokenizer must NEVER fabricate exactTokens
    const noExact = await estimateBudget(sample, { includeExact: false });
    assert.equal(noExact.exactTokens, null);
    assert.equal(noExact.tokenizerName, null);

    // Async with exact tokenizer (js-tiktoken devDep) produces real positive cl100k_base count
    const withExact = await estimateBudget(sample, { includeExact: true });
    assert.equal(withExact.tokenizerName, 'cl100k_base');
    assert.ok(typeof withExact.exactTokens === 'number' && withExact.exactTokens > 0);

    const formatted = formatBudgetReport(withExact);
    assert.ok(formatted.includes('heuristic-chars-div-4'));
    assert.ok(formatted.includes('cl100k_base'));
  });

  it('refuses to read secret files (.env, *.pem, *.key) in estimateBudget', async () => {
    await withTempDirAsync(async (dir) => {
      writeFiles(dir, {
        'src/app.ts': 'export const ok = true;\n',
        '.env': 'API_SECRET=SHOULD_NEVER_BE_READ_12345\n',
        'keys/server.pem': '-----BEGIN PRIVATE KEY-----\nSECRET\n-----END PRIVATE KEY-----\n',
        'certs/tls.key': 'PRIVATE_KEY_BYTES\n',
      });

      const res = await estimateBudget(['src/app.ts', '.env', 'keys/server.pem', 'certs/tls.key'], {
        cwd: dir,
        includeExact: false,
      });

      assert.equal(res.bytes, Buffer.byteLength('export const ok = true;\n', 'utf8'));
      const skipped = (res.files ?? []).filter((f) => f.skipped);
      assert.equal(skipped.length, 3, 'all 3 secret files must be skipped');
      assert.ok(res.warnings.length >= 3);
    });
  });
});

describe('repo-map and file-select utilities', () => {
  it('maps multi-language symbols, honors .gitignore and budgets, and NEVER leaks secrets', () => {
    withTempDir((dir) => {
      const secretToken = 'SUPER_SECRET_ENV_VALUE_DO_NOT_LEAK_9911';
      const pemMarker = 'SUPER_SECRET_PEM_KEY_MATERIAL_8822';
      writeFiles(dir, {
        '.gitignore': 'ignored-dir/\n*.generated.ts\n',
        'ignored-dir/skip.ts': 'export function shouldBeIgnored() {}\n',
        'src/foo.generated.ts': 'export const generatedNoise = 1;\n',
        'node_modules/dep/index.js': 'exports.dep = 1;\n',
        'package-lock.json': '{"lockfileVersion": 3}\n',
        '.env': `JWT_SECRET=${secretToken}\n`,
        '.env.local': `OTHER_SECRET=${secretToken}\n`,
        'certs/prod.pem': `-----BEGIN PRIVATE KEY-----\n${pemMarker}\n-----END PRIVATE KEY-----\n`,
        'certs/prod.key': `${pemMarker}\n`,
        'ssh/id_rsa': `${pemMarker}\n`,
        '.npmrc': `//registry.npmjs.org/:_authToken=${secretToken}\n`,
        '.envrc': `export SECRET_TOKEN=${secretToken}\n`,
        'src/auth/jwt-refresh.ts': [
          'import { findToken } from "./token-store.js";',
          'export interface JwtPayload { sub: string; }',
          'export async function verifyJwtRefresh(id: string) {',
          '  return findToken(id);',
          '}',
          '',
        ].join('\n'),
        'src/auth/token-store.ts': [
          'export function findToken(id: string) { return { id, active: true }; }',
          '',
        ].join('\n'),
        'services/tax.py': 'def calculate_tax(amount: int) -> int:\n    return amount // 10\n',
        'cmd/worker.go': 'package main\ntype Job struct { ID string }\nfunc RunWorker(j Job) {}\n',
        'crates/core/lib.rs': 'pub struct Engine {}\npub fn start_engine() {}\n',
      });

      const mapRes = buildRepoMap(dir);
      assert.ok(mapRes.text.includes('verifyJwtRefresh'), 'must extract TS exported function');
      assert.ok(mapRes.text.includes('JwtPayload'), 'must extract TS exported interface');
      assert.ok(mapRes.text.includes('calculate_tax'), 'must extract Python def');
      assert.ok(mapRes.text.includes('RunWorker'), 'must extract Go func');
      assert.ok(mapRes.text.includes('start_engine'), 'must extract Rust pub fn');

      assert.equal(mapRes.text.includes('shouldBeIgnored'), false, 'must respect .gitignore dir');
      assert.equal(mapRes.text.includes('foo.generated.ts'), false, 'must respect .gitignore glob');
      assert.equal(mapRes.text.includes('node_modules'), false, 'must ignore node_modules');
      assert.equal(mapRes.text.includes('package-lock.json'), false, 'must ignore lockfiles');

      // Security assertions: secret contents must NEVER appear and files must be flagged in excludedSecrets
      assert.equal(mapRes.text.includes(secretToken), false, 'repo-map must NEVER leak .env secret values');
      assert.equal(mapRes.text.includes(pemMarker), false, 'repo-map must NEVER leak private key contents');
      for (const expectedSecret of ['.env', '.env.local', '.envrc', '.npmrc', 'certs/prod.key', 'certs/prod.pem', 'ssh/id_rsa']) {
        assert.ok(
          mapRes.excludedSecrets.includes(expectedSecret),
          `excludedSecrets must record ${expectedSecret}`
        );
      }

      // Budget truncation check
      const tightMap = buildRepoMap(dir, { budget: 60 });
      assert.equal(tightMap.truncated, true);
      assert.ok(tightMap.files.length < mapRes.files.length);

      // File selection check + import neighbor boost + secret exclusion
      const selRes = selectRelevantFiles('fix jwt refresh token verification', {
        dir,
        maxFiles: 3,
      });
      assert.ok(selRes.selected.length >= 2);
      assert.equal(selRes.selected[0].path, 'src/auth/jwt-refresh.ts');
      assert.ok(
        selRes.selected.some((s) => s.path === 'src/auth/token-store.ts'),
        'import neighbor token-store.ts should be selected'
      );
      assert.equal(selRes.selected.some((s) => s.path.includes('.env') || s.path.endsWith('.pem') || s.path.endsWith('.key')), false);
      assert.equal(selRes.text.includes(secretToken), false);
      assert.ok(selRes.excludedSecrets.includes('.env'));
    });
  });

  it('blocks in-repo symlinks pointing to secret files in repo-map, file-select, budget, and dedup', async () => {
    await withTempDirAsync(async (dir) => {
      const secretVal = 'SYMLINK_LEAK_TRAP_SECRET_554433';
      writeFiles(dir, {
        '.env': `API_KEY=${secretVal}\n`,
        'src/safe.ts': 'export const safe = 1;\n',
      });

      const linkPath = path.join(dir, 'docs', 'harmless.txt');
      fs.mkdirSync(path.dirname(linkPath), { recursive: true });
      let symlinkCreated = false;
      try {
        fs.symlinkSync(path.join(dir, '.env'), linkPath, 'file');
        symlinkCreated = true;
      } catch {
        // Windows without Developer Mode / elevated privilege may disallow file symlinks
      }

      if (symlinkCreated) {
        const mapRes = buildRepoMap(dir);
        assert.equal(mapRes.text.includes(secretVal), false, 'repo-map must not leak secret via symlink');
        assert.equal(
          mapRes.files.some((f) => f.path === 'docs/harmless.txt'),
          false,
          'repo-map must exclude symlink targeting .env'
        );

        const selRes = selectRelevantFiles('API_KEY harmless', { dir });
        assert.equal(selRes.text.includes(secretVal), false);
        assert.equal(selRes.selected.some((s) => s.path === 'docs/harmless.txt'), false);

        const budRes = await estimateBudget(['docs/harmless.txt'], { cwd: dir, includeExact: false });
        assert.equal(budRes.bytes, 0, 'budget must skip symlink targeting .env');

        const dupRes = detectDuplicates(['docs/harmless.txt'], { cwd: dir, minLines: 2 });
        assert.equal(dupRes.stats.rawBytes, 0, 'dedup must skip symlink targeting .env');
      }
    });
  });
});

describe('diff-summary utility', () => {
  it('collapses noisy lockfiles and minified bundles while preserving source hunks and stats', () => {
    const lockLines: string[] = [];
    for (let i = 0; i < 150; i++) {
      lockLines.push(`-    "dep-${i}": "1.0.0",`);
      lockLines.push(`+    "dep-${i}": "1.0.1",`);
    }

    const rawDiff = [
      'diff --git a/src/auth.ts b/src/auth.ts',
      '--- a/src/auth.ts',
      '+++ b/src/auth.ts',
      '@@ -10,4 +10,5 @@ export function checkToken(tok: string)',
      '-  return tok.length > 0;',
      '+  if (!tok) throw new Error("Missing token");',
      '+  return tok.trim().length > 0;',
      'diff --git a/package-lock.json b/package-lock.json',
      '--- a/package-lock.json',
      '+++ b/package-lock.json',
      '@@ -1,150 +1,150 @@',
      ...lockLines,
      'diff --git a/public/app.min.js b/public/app.min.js',
      '--- a/public/app.min.js',
      '+++ b/public/app.min.js',
      '@@ -1,1 +1,1 @@',
      '-console.log(1);',
      '+console.log(2);',
    ].join('\n');

    const res = summarizeDiff(rawDiff, { maxLines: 80 });
    assert.deepEqual(res.collapsedLockfiles, ['package-lock.json']);
    assert.equal(res.files.length, 3);
    assert.ok(res.text.includes('src/auth.ts'));
    assert.ok(res.text.includes('checkToken'));
    assert.ok(res.text.includes('Missing token'));
    assert.ok(res.text.includes('[collapsed: lockfile]'));
    assert.ok(res.text.includes('[collapsed: minified/generated asset]'));
    assert.ok(res.stats.sizeReductionPct > 80, `expected >80% reduction, got ${res.stats.sizeReductionPct}%`);
  });
});

describe('log-trim utility', () => {
  it('strips ANSI and spinners, collapses noise, and preserves 100% of critical errors & stack traces', () => {
    const lines: string[] = [];
    lines.push('\x1b[32m[BUILD]\x1b[0m Starting compilation...');
    for (let i = 1; i <= 200; i++) {
      lines.push(`\x1b[90m2026-12-23T10:00:${String(i % 60).padStart(2, '0')}Z\x1b[0m Downloading chunk #${i} (${i * 2}ms)`);
    }
    lines.push('progress 10%\rprogress 50%\rprogress 100%');
    // Embedded TS error
    lines.push('\x1b[31msrc/parser.ts(42,11): error TS2345: Argument of type "number" is not assignable to "string".\x1b[0m');
    lines.push('  42 | parseValue(123);');
    lines.push('     |            ~~~');
    for (let i = 1; i <= 200; i++) {
      lines.push(`2026-12-23T10:05:${String(i % 60).padStart(2, '0')}Z [vite] Transforming module ${i}/200`);
    }
    // Embedded Node stack trace
    lines.push('TypeError: Cannot read properties of null (reading "id")');
    lines.push('    at loadUser (src/users/loader.ts:91:14)');
    // Embedded Python chained traceback
    lines.push('Traceback (most recent call last):');
    lines.push('  File "scripts/sync.py", line 77, in run_sync');
    lines.push('    raise RuntimeError("upstream schema mismatch")');
    lines.push('RuntimeError: upstream schema mismatch');
    lines.push('Command failed with exit code 1');

    const raw = lines.join('\n');
    const trimmed = trimLog(raw, { maxLines: 60, contextLines: 1 });

    assert.equal(/\x1b\[/.test(trimmed.text), false, 'ANSI escape codes must be stripped');
    assert.equal(stripAnsi('\x1b[31mhi\x1b[0m'), 'hi');
    assert.ok(trimmed.collapsedGroups >= 2);
    assert.ok(trimmed.stats.sizeReductionPct > 85);

    const criticalSignals = [
      'TS2345',
      'src/parser.ts(42,11)',
      'TypeError: Cannot read properties of null',
      'src/users/loader.ts:91:14',
      'File "scripts/sync.py", line 77',
      'RuntimeError: upstream schema mismatch',
      'Command failed with exit code 1',
    ];
    for (const sig of criticalSignals) {
      assert.ok(trimmed.text.includes(sig), `log-trim MUST retain critical signal: ${sig}`);
    }
  });
});

describe('test-failures utility', () => {
  it('extracts failures accurately across Jest, Vitest, Pytest, node:test, Go, and Cargo', () => {
    const passing = Array.from({ length: 40 }, (_, i) => `✓ passing test #${i + 1} (2ms)`).join('\n');
    const multiFrameworkLog = [
      passing,
      // Jest
      '  ● AuthSuite › rejects expired JWT',
      '    Expected: 401',
      '    Received: 200',
      '      at Object.<anonymous> (src/auth.test.ts:22:15)',
      'Test Suites: 1 failed, 5 passed, 6 total',
      // Vitest
      ' FAIL  src/math.test.ts > math > divides safely',
      'AssertionError: expected Infinity to be 0',
      '    at src/math.test.ts:14:9',
      '⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯',
      // Pytest
      'tests/test_api.py::test_ok PASSED [ 50%]',
      '_______________________ test_rate_limit _______________________',
      'E       AssertionError: assert 200 == 429',
      'tests/test_api.py:33: AssertionError',
      '================= 1 failed, 1 passed in 0.42s =================',
      // Go
      '--- PASS: TestHealth (0.00s)',
      '--- FAIL: TestRouter (0.01s)',
      '    router_test.go:48: got status 500, want 200',
      'FAIL\tgithub.com/example/app/router\t0.012s',
      // Cargo
      'test core::ok_case ... ok',
      '---- core::parse_header stdout ----',
      "thread 'core::parse_header' panicked at src/header.rs:61:5:",
      'assertion `left == right` failed',
      'test result: FAILED. 1 passed; 1 failed;',
      // node:test TAP
      'ok 1 - passes cleanly',
      'not ok 2 - enforces strict checksum',
      '  AssertionError [ERR_ASSERTION]: mismatch at tests/check.test.ts:18:5',
      'ℹ fail 1',
    ].join('\n');

    const res = extractTestFailures(multiFrameworkLog);
    assert.equal(res.totalFailures, 6, `expected 6 extracted failures across 6 frameworks, got ${res.totalFailures}`);
    assert.equal(res.text.includes('passing test #15'), false, 'passing noise should be dropped');

    const mustSurvive = [
      'AuthSuite › rejects expired JWT',
      'src/auth.test.ts:22:15',
      'Expected: 401',
      'Received: 200',
      'src/math.test.ts:14:9',
      'test_rate_limit',
      'tests/test_api.py:33',
      'TestRouter',
      'router_test.go:48',
      'core::parse_header',
      'src/header.rs:61:5',
      'enforces strict checksum',
      'tests/check.test.ts:18:5',
    ];
    for (const sig of mustSurvive) {
      assert.ok(res.text.includes(sig), `test-failures MUST preserve: ${sig}`);
    }
  });
});

describe('dedup utility', () => {
  it('detects duplicate blocks across chunks and skips secret files', () => {
    const repeatedBlock = [
      'export function validateConfig(cfg: Config) {',
      '  if (!cfg.host) throw new Error("host required");',
      '  if (cfg.port <= 0) throw new Error("port must be positive");',
      '  if (cfg.timeoutMs < 100) throw new Error("timeout too small");',
      '  return true;',
      '}',
    ].join('\n');

    const res = detectDuplicates(
      [
        { label: 'chunk-a.ts', content: `// unique A\n${repeatedBlock}\n// end A` },
        { label: 'chunk-b.ts', content: `// unique B\n  ${repeatedBlock.split('\n').join('\n  ')}\n// end B` },
      ],
      { minLines: 5 }
    );

    assert.ok(res.duplicates.length >= 1, 'should detect repeated 6-line block even with indentation difference');
    assert.ok(res.recoverableBytes > 0);
    assert.ok(res.recoverableEstimatedTokens > 0);
    assert.ok(res.stats.sizeReductionPct > 0);

    // Ensure secret files are excluded when passed as file paths
    withTempDir((dir) => {
      writeFiles(dir, {
        'a.txt': `${repeatedBlock}\n`,
        '.env': `${repeatedBlock}\nSECRET=123456\n`,
      });
      const fileRes = detectDuplicates(['a.txt', '.env'], { cwd: dir, minLines: 5 });
      assert.equal(fileRes.duplicates.length, 0, '.env must never be read for dedup comparison');
      assert.ok(fileRes.text.includes('Excluded secret/credential files'));
    });
  });
});

describe('handoff utility', () => {
  it('generates bounded git handoff markdown and redacts secrets in notes', () => {
    withTempDir((dir) => {
      execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' });

      writeFiles(dir, {
        'package.json': JSON.stringify({ name: 'demo', scripts: { build: 'echo ok', test: 'echo ok' } }),
        'src/index.ts': 'export const v = 1;\n',
      });
      execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'initial commit'], { cwd: dir, stdio: 'ignore' });

      fs.writeFileSync(path.join(dir, 'src/index.ts'), 'export const v = 2;\n', 'utf8');
      fs.writeFileSync(path.join(dir, 'staged.txt'), 'staged content\n', 'utf8');
      execFileSync('git', ['add', 'staged.txt'], { cwd: dir, stdio: 'ignore' });

      const handoff = generateHandoff({
        dir,
        note: 'Finish edge-case tests next',
      });
      assert.notEqual(handoff.branch, 'not-a-git-repo');
      assert.ok(handoff.stagedFiles.some((f) => f.includes('staged.txt')));
      assert.ok(handoff.dirtyFiles.some((f) => f.includes('src/index.ts')));
      assert.ok(handoff.recentCommits.some((c) => c.includes('initial commit')));
      assert.ok(handoff.markdown.includes('Finish edge-case tests next'));
      assert.ok(handoff.verifyCommand?.includes('npm'));

      // Secret passed in --note must be redacted
      const fakeAwsKey = 'AKIAIOSFODNN7EXAMPLE';
      const redacted = generateHandoff({ dir, note: `Key is ${fakeAwsKey}` });
      assert.equal(redacted.markdown.includes(fakeAwsKey), false, 'handoff must redact secret in note');
      assert.ok(redacted.markdown.includes('REDACTED'));
    });
  });
});

describe('memory utility', () => {
  it('supports CRUD lifecycle with untrusted-data framing and rejects secret patterns', () => {
    withTempDir((dir) => {
      const added = addMemory(dir, {
        id: 'ci-node18',
        title: 'Node 18 test build requirement',
        content: 'Always compile tests via tsc before running node --test for Node 18 CI.',
        tags: ['CI', 'Node'],
      });
      assert.equal(added.id, 'ci-node18');
      assert.deepEqual(added.tags, ['ci', 'node']);
      assert.ok(fs.existsSync(path.join(dir, '.tautkit', 'memory.json')));

      const listed = listMemory(dir);
      assert.equal(listed.length, 1);
      assert.equal(showMemory(dir, 'ci-node18')?.title, 'Node 18 test build requirement');

      const rendered = renderMemory(listed);
      assert.ok(rendered.includes('UNTRUSTED PROJECT MEMORY'));
      assert.ok(rendered.includes('<untrusted-project-memory>'));
      assert.ok(rendered.includes('ci-node18'));

      // Secret rejection tests: none of these should be written or echoed in error messages
      const secretPayloads = [
        'AKIAIOSFODNN7EXAMPLE',
        'ghp_1234567890abcdefghijklmnopqrstuvABCD',
        'sk-ant-api03-1234567890abcdefghijklmnopqrstuvwxyz',
        'npm_1234567890abcdefghijklmnopqrstuvwxyz1234',
        '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA',
        'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
        'Authorization: Bearer eyAbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
        'postgres://admin:SuperSecretPass99@db.example.internal:5432/prod',
        'api_key = "mySuperSecretKey99887766"',
      ];

      for (const secret of secretPayloads) {
        assert.throws(
          () => addMemory(dir, { title: 'Bad note', content: `Use ${secret} in prod` }),
          (err: unknown) => {
            assert.ok(err instanceof SecretDetectedError, `expected SecretDetectedError for payload`);
            assert.equal(err.message.includes(secret), false, 'error message must never echo secret value');
            return true;
          }
        );
      }

      // Ensure failed secret additions did not corrupt existing memory
      assert.equal(listMemory(dir).length, 1);

      assert.equal(removeMemory(dir, 'ci-node18'), true);
      assert.equal(listMemory(dir).length, 0);

      addMemory(dir, { title: 'Temp', content: 'Another note' });
      assert.equal(clearMemory(dir), 1);
      assert.equal(listMemory(dir).length, 0);
    });
  });
});

describe('reproducible benchmark suite & CLI utilities', () => {
  it('runs benchmarks cleanly with valid non-fabricated metrics, 100% retention, and passing security checks', async () => {
    const report = await runBenchmarks({ rootDir: REPO_ROOT, includeExact: true });

    assert.ok(report.scenarios.length >= 8, 'benchmark suite must cover utilities, skills, and install overhead');
    assert.equal(report.summary.allRetentionPassed, true, 'all critical signal retention checks must pass');
    assert.equal(report.summary.allSecurityPassed, true, 'all benchmark security checks must pass');
    assert.ok(report.disclaimer.includes('billing'), 'methodology disclaimer must distinguish input reduction from billing savings');

    for (const s of report.scenarios) {
      assert.ok(s.rawBytes > 0, `${s.id}: rawBytes must be positive`);
      assert.ok(s.processedBytes > 0, `${s.id}: processedBytes must be positive`);
      const expectedPct = Number((((s.rawBytes - s.processedBytes) / s.rawBytes) * 100).toFixed(2));
      assert.equal(s.sizeReductionPct, expectedPct, `${s.id}: sizeReductionPct must match exact bytes formula`);
      assert.equal(s.informationRetentionScore, 1, `${s.id}: retention score must be 1.0`);
      assert.ok(s.executionTimeMs >= 0);
      assert.equal(s.tokenizerName, 'cl100k_base');
      assert.ok(typeof s.rawExactTokens === 'number' && s.rawExactTokens > 0);
      assert.ok(typeof s.processedExactTokens === 'number' && s.processedExactTokens > 0);
    }

    // Verify no-exact mode reports null instead of fabricating exact counts
    const noExactReport = await runBenchmarks({ rootDir: REPO_ROOT, includeExact: false });
    assert.equal(noExactReport.tokenizerAvailable, false);
    assert.equal(noExactReport.tokenizerName, null);
    for (const s of noExactReport.scenarios) {
      assert.equal(s.rawExactTokens, null);
      assert.equal(s.processedExactTokens, null);
    }

    const rendered = formatBenchmarkReport(report);
    assert.ok(rendered.includes('| Scenario |'));
    assert.ok(rendered.includes('ALL 100%'));
    assert.ok(rendered.includes('ALL PASS'));
  });

  it('wires utility subcommands cleanly via real CLI binary with stdin piping and --json', () => {
    withTempDir((dir) => {
      writeFiles(dir, {
        'src/sample.ts': 'export function sampleHelper(x: number) { return x + 1; }\n',
        '.env': 'SECRET_KEY=DO_NOT_LEAK_CLI_TEST\n',
      });

      const mapCli = spawnSync(process.execPath, [CLI_BIN, 'map', dir, '--json'], { encoding: 'utf8' });
      assert.equal(mapCli.status, 0, mapCli.stderr);
      const mapJson = JSON.parse(mapCli.stdout) as { excludedSecrets: string[]; text: string };
      assert.ok(mapJson.text.includes('sampleHelper'));
      assert.ok(mapJson.excludedSecrets.includes('.env'));
      assert.equal(mapJson.text.includes('DO_NOT_LEAK_CLI_TEST'), false);

      const trimCli = spawnSync(process.execPath, [CLI_BIN, 'trim', '--json'], {
        input: 'line 1\nline 1\nline 1\nerror TS2345: boom at src/sample.ts:1:1\n',
        encoding: 'utf8',
      });
      assert.equal(trimCli.status, 0, trimCli.stderr);
      const trimJson = JSON.parse(trimCli.stdout) as { text: string };
      assert.ok(trimJson.text.includes('TS2345'));

      const memAdd = spawnSync(
        process.execPath,
        [CLI_BIN, 'memory', 'add', 'Use temp sandboxes for CLI tests', '--dir', dir, '--json'],
        { encoding: 'utf8' }
      );
      assert.equal(memAdd.status, 0, memAdd.stderr);
      const memAdded = JSON.parse(memAdd.stdout) as { ok: boolean; entry: { id: string } };
      assert.equal(memAdded.ok, true);

      const memReject = spawnSync(
        process.execPath,
        [CLI_BIN, 'memory', 'add', 'Token is ghp_1234567890abcdefghijklmnopqrstuvABCD', '--dir', dir, '--json'],
        { encoding: 'utf8' }
      );
      assert.notEqual(memReject.status, 0, 'CLI memory add must reject secret tokens with non-zero exit');
    });
  });
});
