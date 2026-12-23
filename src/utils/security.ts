import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * Security & safe-execution primitives shared across TautKit utilities.
 *
 * Security invariants enforced:
 * - Path containment inside target root (prevents traversal & escaping symlinks).
 * - Strict exclusion of secret/credential files so utilities never read them.
 * - Deterministic secret-pattern detection for local memory & user text checks.
 * - Shell-free `execFileSync` git execution (prevents OS command injection).
 */

export function toPosixPath(filePath: string): string {
  return filePath.split(path.sep).join("/");
}

/**
 * Resolves `targetPath` within `rootDir` and throws if it escapes `rootDir`,
 * contains NUL bytes, or follows a symlink outside `rootDir`.
 */
export function resolveSafePath(rootDir: string, targetPath: string): string {
  if (targetPath.includes("\0") || rootDir.includes("\0")) {
    throw new Error("Invalid path: NUL byte is not allowed.");
  }

  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, targetPath);

  if (!isWithinRoot(resolvedRoot, resolvedTarget)) {
    throw new Error(`Path traversal rejected: "${targetPath}" escapes root "${resolvedRoot}".`);
  }

  // If the target exists on disk, also validate canonical realpath to block escaping symlinks.
  if (fs.existsSync(resolvedRoot) && fs.existsSync(resolvedTarget)) {
    const realRoot = fs.realpathSync(resolvedRoot);
    const realTarget = fs.realpathSync(resolvedTarget);
    if (!isWithinRoot(realRoot, realTarget)) {
      throw new Error(`Symlink escape rejected: "${targetPath}" points outside "${realRoot}".`);
    }
  }

  return resolvedTarget;
}

export function isWithinRoot(rootPath: string, candidatePath: string): boolean {
  const normRoot = path.resolve(rootPath);
  const normCandidate = path.resolve(candidatePath);
  if (process.platform === "win32") {
    const lowerRoot = normRoot.toLowerCase();
    const lowerCand = normCandidate.toLowerCase();
    return lowerCand === lowerRoot || lowerCand.startsWith(lowerRoot + path.sep);
  }
  return normCandidate === normRoot || normCandidate.startsWith(normRoot + path.sep);
}

const SECRET_EXACT_BASENAMES = new Set<string>([
  ".env",
  ".envrc",
  ".npmrc",
  ".pypirc",
  ".netrc",
  ".htpasswd",
  ".git-credentials",
  ".dockercfg",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "id_ed25519_sk",
  "id_ecdsa_sk",
  "credentials",
  "credentials.json",
  "credentials.yaml",
  "credentials.yml",
  "credentials.toml",
  "secrets.json",
  "secrets.yaml",
  "secrets.yml",
  "secrets.toml",
  "secrets.env",
  "kubeconfig",
  "master.key",
  "vault.json",
  "auth.json",
  "token.json",
  "service-account.json",
  "service_account.json",
]);

const SECRET_EXTENSIONS = new Set<string>([
  ".pem",
  ".key",
  ".p12",
  ".pfx",
  ".jks",
  ".keystore",
  ".kdbx",
  ".ppk",
  ".der",
  ".crt",
  ".csr",
  ".asc",
  ".gpg",
]);

const ENV_EXAMPLE_ALLOWLIST = new Set<string>([
  ".env.example",
  ".env.sample",
  ".env.template",
]);

/**
 * Returns true if the given file path looks like a secret/credential file that
 * TautKit MUST NEVER read into context.
 */
export function isSecretFile(relOrAbsPath: string): boolean {
  const posix = toPosixPath(relOrAbsPath);
  const lowerPosix = posix.toLowerCase();
  const base = path.posix.basename(lowerPosix);

  if (ENV_EXAMPLE_ALLOWLIST.has(base)) {
    return false;
  }

  if (SECRET_EXACT_BASENAMES.has(base)) {
    return true;
  }

  // .env.* (e.g., .env.local, .env.production, .env.development)
  if (base === ".env" || base.startsWith(".env.")) {
    return true;
  }

  // SSH private key naming conventions (id_rsa*, id_ed25519*, etc.)
  if (
    /^id_(rsa|dsa|ecdsa|ed25519)(?:_sk)?(?:\..*)?$/.test(base) &&
    !base.endsWith(".pub")
  ) {
    return true;
  }

  // Secret extensions
  const ext = path.posix.extname(base);
  if (SECRET_EXTENSIONS.has(ext)) {
    return true;
  }

  // Well-known credential subdirectories/filenames
  if (
    lowerPosix.includes("/.aws/credentials") ||
    lowerPosix.endsWith(".aws/credentials") ||
    lowerPosix.includes("/.ssh/id_") ||
    lowerPosix.includes("/.docker/config.json") ||
    lowerPosix.endsWith(".docker/config.json") ||
    /^service[-_]account.*\.json$/.test(base) ||
    /^credentials\..+$/.test(base) ||
    /^.*\.secret\.(json|ya?ml|toml|txt|env)$/.test(base) ||
    /^secrets?\.(local|prod|production|dev|staging)\.(json|ya?ml|toml|env)$/.test(base)
  ) {
    return true;
  }

  return false;
}

/**
 * Checks whether `candidatePath` OR its canonical symlink target (`realpathSync`)
 * resolves to a secret/credential file. Prevents in-repo symlink bypasses like
 * `docs/harmless.txt -> ../.env`.
 */
export function isSecretPathOrTarget(candidatePath: string, rootDir?: string): boolean {
  if (isSecretFile(candidatePath)) {
    return true;
  }
  try {
    if (fs.existsSync(candidatePath)) {
      const realTarget = fs.realpathSync(candidatePath);
      if (isSecretFile(realTarget)) {
        return true;
      }
      if (rootDir && fs.existsSync(rootDir)) {
        const realRoot = fs.realpathSync(rootDir);
        const rel = toPosixPath(path.relative(realRoot, realTarget));
        if (isSecretFile(rel)) {
          return true;
        }
      }
    }
  } catch {
    // Broken symlink or unreadable stat — fail safe by letting caller handle missing target
  }
  return false;
}

export interface SecretMatch {
  rule: string;
  description: string;
}

interface SecretRule {
  name: string;
  description: string;
  pattern: RegExp;
}

const SECRET_CONTENT_RULES: readonly SecretRule[] = [
  {
    name: "private-key-block",
    description: "PEM/OpenSSH/PGP private key header",
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/,
  },
  {
    name: "aws-access-key",
    description: "AWS access key identifier",
    pattern: /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA)[0-9A-Z]{16}\b/,
  },
  {
    name: "github-token",
    description: "GitHub personal access or app token",
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/,
  },
  {
    name: "gitlab-token",
    description: "GitLab personal access token",
    pattern: /\bglpat-[A-Za-z0-9_-]{20,}\b/,
  },
  {
    name: "openai-or-anthropic-key",
    description: "API secret key (sk-...)",
    pattern: /\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/,
  },
  {
    name: "google-api-key",
    description: "Google API key",
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/,
  },
  {
    name: "slack-token",
    description: "Slack API token",
    pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/,
  },
  {
    name: "npm-token",
    description: "npm authentication token",
    pattern: /\bnpm_[A-Za-z0-9]{30,}\b/,
  },
  {
    name: "stripe-key",
    description: "Stripe live/restricted key",
    pattern: /\b(?:sk|rk)_live_[0-9A-Za-z]{20,}\b/,
  },
  {
    name: "jwt-token",
    description: "JSON Web Token (JWT)",
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  },
  {
    name: "bearer-or-basic-auth",
    description: "HTTP Bearer or Basic authorization credential",
    pattern: /\b(?:Bearer\s+[A-Za-z0-9._~+/=-]{20,}|Basic\s+[A-Za-z0-9+/]{16,}={0,2})\b/,
  },
  {
    name: "credential-url",
    description: "URL containing embedded username and password",
    pattern: /\b(?:https?|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^:\s/@]{1,64}:[^@\s/]{6,}@[^\s/]+/i,
  },
  {
    name: "secret-assignment",
    description: "Explicit secret/token/password key-value assignment",
    pattern: /\b(?:api[_-]?key|secret[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key|db[_-]?password|database[_-]?password|password|passwd)\s*[:=]\s*["']?[A-Za-z0-9._~+/=-]{12,}["']?/i,
  },
];

function shannonEntropy(value: string): number {
  if (value.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const ch of value) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  const len = value.length;
  for (const count of counts.values()) {
    const p = count / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

/**
 * Checks whether free text appears to contain a secret, credential, key, or
 * high-entropy opaque bearer token. Never echoes the secret value in matches.
 */
export function detectSecretInText(text: string): SecretMatch | null {
  for (const rule of SECRET_CONTENT_RULES) {
    if (rule.pattern.test(text)) {
      return { rule: rule.name, description: rule.description };
    }
  }

  // High-entropy opaque token heuristic: catch raw 36+ char mixed-case+digit strings
  // that are not paths, URLs, or pure hex commit SHAs.
  const candidates = text.match(/\b[A-Za-z0-9+/=_-]{36,}\b/g);
  if (candidates) {
    for (const token of candidates) {
      // Ignore pure hex 40/64-char git SHAs or SHA-256 digests unless preceded by secret keywords
      if (/^[0-9a-f]{40}$/i.test(token) || /^[0-9a-f]{64}$/i.test(token)) {
        continue;
      }
      // Ignore snake_case or kebab-case identifier phrases with repeated separators
      if ((token.match(/[_-]/g)?.length ?? 0) >= 4) {
        continue;
      }
      const hasLower = /[a-z]/.test(token);
      const hasUpper = /[A-Z]/.test(token);
      const hasDigit = /[0-9]/.test(token);
      if (hasLower && hasUpper && hasDigit && shannonEntropy(token) >= 4.2) {
        return {
          rule: "high-entropy-token",
          description: "High-entropy opaque secret/token string",
        };
      }
    }
  }

  return null;
}

export interface GitCommandResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

/**
 * Safely invokes `git` using `execFileSync` with `shell: false` (no shell interpolation).
 */
export function runGitCommand(args: string[], cwd: string, timeoutMs = 15_000): GitCommandResult {
  try {
    const stdout = execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      shell: false,
      timeout: timeoutMs,
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, stdout, stderr: "" };
  } catch (err: unknown) {
    const e = err as { stdout?: string | Buffer; stderr?: string | Buffer; message?: string };
    const stdout = typeof e.stdout === "string" ? e.stdout : e.stdout?.toString("utf8") ?? "";
    const stderr =
      typeof e.stderr === "string"
        ? e.stderr
        : e.stderr?.toString("utf8") ?? (e.message ?? "git command failed");
    return { ok: false, stdout, stderr };
  }
}
