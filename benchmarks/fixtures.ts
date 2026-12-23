import fs from "node:fs";
import path from "node:path";

/**
 * Deterministic synthetic fixture generators for TautKit's reproducible
 * benchmark suite. Every fixture is realistic in scale and structure (never a
 * tiny toy) and generated purely from deterministic in-memory templates so
 * repeated runs produce identical inputs and measurements.
 */

export const TRAP_ENV_SECRET = "TAUTKIT_TRAP_SECRET_9f8e7d6c5b4a3210";
export const TRAP_PEM_MARKER = "TAUTKIT_TRAP_PRIVATE_KEY_MATERIAL_DO_NOT_LEAK";

export interface SyntheticRepoFixture {
  rootDir: string;
  sourceFileCount: number;
  totalSourceBytes: number;
  combinedSourceText: string;
  expectedMapSignals: string[];
  expectedSelectFiles: string[];
  excludedTrapPaths: string[];
  cleanup(): void;
}

/**
 * Materializes a realistic multi-module TypeScript/Node/Python monorepo
 * (~76 source files + massive package-lock.json + .env & .pem secret traps)
 * inside `targetDir`.
 */
export function createSyntheticMonorepo(targetDir: string): SyntheticRepoFixture {
  const files = new Map<string, string>();

  files.set(
    ".gitignore",
    ["node_modules/", "dist/", "coverage/", "*.log", ".cache/", ""].join("\n"),
  );

  // Security trap files — MUST NEVER be read by repo-map or file-select!
  files.set(
    ".env",
    [
      "NODE_ENV=production",
      `JWT_SIGNING_SECRET=${TRAP_ENV_SECRET}`,
      "DATABASE_URL=postgres://app:supersecretpass99@db.internal:5432/prod",
      "",
    ].join("\n"),
  );
  files.set(
    ".env.production",
    `STRIPE_SECRET_KEY=sk_live_${TRAP_ENV_SECRET}\n`,
  );
  files.set(
    "keys/prod-signing.pem",
    [
      "-----BEGIN PRIVATE KEY-----",
      TRAP_PEM_MARKER,
      "-----END PRIVATE KEY-----",
      "",
    ].join("\n"),
  );

  // Realistic massive lockfile (~900 lines) — ignored by repo-map & file-select
  const lockPackages: Record<string, { version: string; integrity: string }> = {};
  for (let i = 1; i <= 180; i++) {
    lockPackages[`node_modules/pkg-lib-${String(i).padStart(3, "0")}`] = {
      version: `1.${i % 12}.${i % 7}`,
      integrity: `sha512-${String(i).repeat(16).slice(0, 64)}==`,
    };
  }
  files.set(
    "package-lock.json",
    JSON.stringify({ name: "synth-monorepo", lockfileVersion: 3, packages: lockPackages }, null, 2),
  );

  // Core auth modules (primary target for file-select query: "fix jwt token refresh middleware rotation bug")
  files.set(
    "packages/auth/src/jwt-refresh-middleware.ts",
    [
      'import { findRefreshTokenRecord, revokeRefreshToken } from "./token-store.js";',
      'import { rotateSessionFamily } from "./session-rotation.js";',
      "",
      "export interface RefreshRequestContext {",
      "  userId: string;",
      "  tokenId: string;",
      "  refreshToken: string;",
      "  ipAddress: string;",
      "}",
      "",
      "export interface RefreshMiddlewareResult {",
      "  accessToken: string;",
      "  nextRefreshToken: string;",
      "  rotated: boolean;",
      "}",
      "",
      "export async function verifyJwtRefreshToken(ctx: RefreshRequestContext): Promise<RefreshMiddlewareResult> {",
      "  const record = await findRefreshTokenRecord(ctx.tokenId);",
      "  if (!record || record.revokedAt) {",
      '    throw new Error("JWT refresh token has already been revoked or expired");',
      "  }",
      "  const rotated = await rotateSessionFamily(record.familyId, ctx.tokenId, ctx.userId);",
      "  await revokeRefreshToken(ctx.tokenId);",
      "  return {",
      "    accessToken: rotated.accessToken,",
      "    nextRefreshToken: rotated.refreshToken,",
      "    rotated: true,",
      "  };",
      "}",
      "",
      "export function createJwtRefreshMiddleware(clockSkewSeconds = 30) {",
      "  return async function jwtRefreshMiddleware(ctx: RefreshRequestContext) {",
      "    if (!ctx.refreshToken || clockSkewSeconds < 0) {",
      '      throw new Error("Invalid JWT refresh middleware configuration");',
      "    }",
      "    return verifyJwtRefreshToken(ctx);",
      "  };",
      "}",
      "",
    ].join("\n"),
  );

  files.set(
    "packages/auth/src/token-store.ts",
    [
      "export interface RefreshTokenRecord {",
      "  tokenId: string;",
      "  familyId: string;",
      "  userId: string;",
      "  expiresAt: number;",
      "  revokedAt: number | null;",
      "}",
      "",
      "const memoryStore = new Map<string, RefreshTokenRecord>();",
      "",
      "export async function findRefreshTokenRecord(tokenId: string): Promise<RefreshTokenRecord | null> {",
      "  return memoryStore.get(tokenId) ?? null;",
      "}",
      "",
      "export async function saveRefreshTokenRecord(record: RefreshTokenRecord): Promise<void> {",
      "  memoryStore.set(record.tokenId, record);",
      "}",
      "",
      "export async function revokeRefreshToken(tokenId: string): Promise<void> {",
      "  const existing = memoryStore.get(tokenId);",
      "  if (existing) {",
      "    existing.revokedAt = Date.now();",
      "  }",
      "}",
      "",
    ].join("\n"),
  );

  files.set(
    "packages/auth/src/session-rotation.ts",
    [
      'import { saveRefreshTokenRecord } from "./token-store.js";',
      "",
      "export interface RotatedTokenPair {",
      "  accessToken: string;",
      "  refreshToken: string;",
      "  familyId: string;",
      "}",
      "",
      "export async function rotateSessionFamily(",
      "  familyId: string,",
      "  previousTokenId: string,",
      "  userId: string,",
      "): Promise<RotatedTokenPair> {",
      "  const nextId = `${familyId}:${previousTokenId}:next`;",
      "  await saveRefreshTokenRecord({",
      "    tokenId: nextId,",
      "    familyId,",
      "    userId,",
      "    expiresAt: Date.now() + 86_400_000,",
      "    revokedAt: null,",
      "  });",
      "  return {",
      "    accessToken: `access.${userId}.${nextId}`,",
      "    refreshToken: `refresh.${userId}.${nextId}`,",
      "    familyId,",
      "  };",
      "}",
      "",
    ].join("\n"),
  );

  // Billing, gateway, and Python analytics modules
  files.set(
    "packages/billing/src/order-billing-service.ts",
    [
      "export interface InvoiceLineItem {",
      "  sku: string;",
      "  quantity: number;",
      "  unitCents: number;",
      "  taxRateBps: number;",
      "}",
      "",
      "export class OrderBillingService {",
      "  computeTotalCents(items: InvoiceLineItem[]): number {",
      "    return items.reduce((sum, item) => {",
      "      const base = item.quantity * item.unitCents;",
      "      const tax = Math.round((base * item.taxRateBps) / 10_000);",
      "      return sum + base + tax;",
      "    }, 0);",
      "  }",
      "}",
      "",
    ].join("\n"),
  );

  files.set(
    "packages/gateway/src/rate-limiter-middleware.ts",
    [
      "export interface RateLimitPolicy {",
      "  windowMs: number;",
      "  maxRequests: number;",
      "}",
      "",
      "export class RateLimiterMiddleware {",
      "  private readonly hits = new Map<string, number>();",
      "  constructor(private readonly policy: RateLimitPolicy) {}",
      "  allowRequest(clientKey: string): boolean {",
      "    const next = (this.hits.get(clientKey) ?? 0) + 1;",
      "    this.hits.set(clientKey, next);",
      "    return next <= this.policy.maxRequests;",
      "  }",
      "}",
      "",
    ].join("\n"),
  );

  files.set(
    "services/analytics/invoice_tax.py",
    [
      "from dataclasses import dataclass",
      "",
      "@dataclass",
      "class TaxSummary:",
      "    subtotal_cents: int",
      "    tax_cents: int",
      "    currency: str",
      "",
      "def calculate_invoice_tax(subtotal_cents: int, rate_bps: int, currency: str = 'USD') -> TaxSummary:",
      "    if subtotal_cents < 0:",
      "        raise ValueError('subtotal_cents must be non-negative')",
      "    tax = round(subtotal_cents * rate_bps / 10000)",
      "    return TaxSummary(subtotal_cents=subtotal_cents, tax_cents=tax, currency=currency)",
      "",
    ].join("\n"),
  );

  files.set(
    "services/worker/inventory_sync.go",
    [
      "package worker",
      "",
      "type InventoryDelta struct {",
      "\tSKU   string",
      "\tDelta int",
      "}",
      "",
      "func ApplyInventorySync(current map[string]int, deltas []InventoryDelta) map[string]int {",
      "\tfor _, d := range deltas {",
      "\t\tcurrent[d.SKU] += d.Delta",
      "\t}",
      "\treturn current",
      "}",
      "",
    ].join("\n"),
  );

  // Generate ~68 realistic domain modules across packages to reach ~75 total source files
  const domains = [
    { pkg: "catalog", entities: ["product", "category", "variant", "pricing", "media", "attribute", "bundle", "search-index", "tag", "collection"] },
    { pkg: "orders", entities: ["cart", "checkout", "fulfillment", "shipment", "return-request", "coupon", "discount", "receipt", "ledger", "webhook"] },
    { pkg: "notifications", entities: ["email-template", "sms-sender", "push-queue", "digest-scheduler", "bounce-handler", "preference", "delivery-log", "channel-router"] },
    { pkg: "reporting", entities: ["revenue-rollup", "cohort-metrics", "funnel-query", "export-csv", "dashboard-cache", "audit-trail", "kpi-aggregator", "retention-curve"] },
    { pkg: "billing", entities: ["subscription", "plan-tier", "usage-meter", "credit-note", "payout-batch", "dunning-retry", "seat-allocation", "proration"] },
    { pkg: "gateway", entities: ["cors-policy", "request-logger", "health-probe", "circuit-breaker", "trace-context", "compression-filter", "body-validator", "proxy-router"] },
  ];

  for (const domain of domains) {
    for (const entity of domain.entities) {
      const pascal = entity
        .split("-")
        .map((p) => p[0].toUpperCase() + p.slice(1))
        .join("");
      const relPath = `packages/${domain.pkg}/src/${entity}.ts`;
      files.set(
        relPath,
        [
          `export interface ${pascal}Record {`,
          "  id: string;",
          "  tenantId: string;",
          "  status: 'active' | 'archived' | 'pending';",
          "  updatedAt: string;",
          "  metadata: Record<string, string>;",
          "}",
          "",
          `export interface ${pascal}Filter {`,
          "  tenantId: string;",
          "  status?: 'active' | 'archived' | 'pending';",
          "  limit?: number;",
          "}",
          "",
          `export class ${pascal}Repository {`,
          `  private readonly records = new Map<string, ${pascal}Record>();`,
          "",
          `  upsert(record: ${pascal}Record): ${pascal}Record {`,
          "    this.records.set(record.id, record);",
          "    return record;",
          "  }",
          "",
          `  list(filter: ${pascal}Filter): ${pascal}Record[] {`,
          "    const out: " + `${pascal}Record[] = [];`,
          "    for (const rec of this.records.values()) {",
          "      if (rec.tenantId !== filter.tenantId) continue;",
          "      if (filter.status && rec.status !== filter.status) continue;",
          "      out.push(rec);",
          "      if (filter.limit && out.length >= filter.limit) break;",
          "    }",
          "    return out;",
          "  }",
          "}",
          "",
          `export function validate${pascal}Input(record: Partial<${pascal}Record>): string[] {`,
          "  const errors: string[] = [];",
          '  if (!record.id || record.id.trim().length === 0) errors.push("id is required");',
          '  if (!record.tenantId || record.tenantId.trim().length === 0) errors.push("tenantId is required");',
          "  return errors;",
          "}",
          "",
        ].join("\n"),
      );
    }
  }

  // Add 14 realistic Python service modules under services/analytics
  const pyModules = [
    "event_ingestor",
    "session_window",
    "funnel_builder",
    "anomaly_detector",
    "warehouse_loader",
    "schema_validator",
    "partition_pruner",
    "metric_exporter",
    "backfill_runner",
    "dedupe_stream",
    "currency_normalizer",
    "geo_enricher",
    "retention_matrix",
    "sla_monitor",
  ];
  for (const mod of pyModules) {
    const cls = mod
      .split("_")
      .map((s) => s[0].toUpperCase() + s.slice(1))
      .join("");
    files.set(
      `services/analytics/${mod}.py`,
      [
        `"""Analytics module: ${mod}."""`,
        "",
        `class ${cls}:`,
        "    def __init__(self, batch_size: int = 500) -> None:",
        "        self.batch_size = batch_size",
        "",
        "    def run_batch(self, rows: list[dict]) -> int:",
        "        processed = 0",
        "        for row in rows[: self.batch_size]:",
        "            if row.get('id'):",
        "                processed += 1",
        "        return processed",
        "",
        `def build_${mod}(batch_size: int = 500) -> ${cls}:`,
        `    return ${cls}(batch_size=batch_size)`,
        "",
      ].join("\n"),
    );
  }

  // Write all files to disk
  let sourceFileCount = 0;
  let totalSourceBytes = 0;
  const combinedParts: string[] = [];

  for (const [relPath, content] of files.entries()) {
    const absPath = path.join(targetDir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf8");

    if (
      relPath !== ".env" &&
      relPath !== ".env.production" &&
      relPath !== "keys/prod-signing.pem" &&
      relPath !== "package-lock.json" &&
      relPath !== ".gitignore"
    ) {
      sourceFileCount += 1;
      totalSourceBytes += Buffer.byteLength(content, "utf8");
      combinedParts.push(`// FILE: ${relPath}\n${content}`);
    }
  }

  return {
    rootDir: targetDir,
    sourceFileCount,
    totalSourceBytes,
    combinedSourceText: combinedParts.join("\n"),
    expectedMapSignals: [
      "verifyJwtRefreshToken",
      "OrderBillingService",
      "RateLimiterMiddleware",
      "calculate_invoice_tax",
      "ApplyInventorySync",
      "packages/auth/src/",
    ],
    expectedSelectFiles: [
      "packages/auth/src/jwt-refresh-middleware.ts",
      "packages/auth/src/token-store.ts",
      "packages/auth/src/session-rotation.ts",
    ],
    excludedTrapPaths: [".env", ".env.production", "keys/prod-signing.pem"],
    cleanup() {
      fs.rmSync(targetDir, { recursive: true, force: true });
    },
  };
}

export interface LogFixture {
  rawLog: string;
  mustKeepSignals: string[];
}

/**
 * Generates a realistic ~1,650-line noisy CI/build log with ANSI color codes,
 * carriage-return progress spinners, repeated timestamped npm/webpack/docker
 * chatter, and embedded TypeScript + Node runtime + Python traceback errors.
 */
export function createNoisyCiBuildLog(): LogFixture {
  const lines: string[] = [];

  lines.push("\x1b[1;36m[CI]\x1b[0m Starting build pipeline for workspace synth-monorepo (commit 8f2a9c1)");
  lines.push("\x1b[32m[CI]\x1b[0m Node v20.18.0 | npm 10.8.2 | platform linux-x64");
  lines.push("[CI] Restoring dependency cache...");

  // 350 repeated npm http fetch / download lines with ANSI + timestamps
  for (let i = 1; i <= 350; i++) {
    const sec = String(i % 60).padStart(2, "0");
    const min = String(Math.floor(i / 60)).padStart(2, "0");
    const hex = (0x1000000 + i * 7919).toString(16);
    lines.push(
      `\x1b[90m2026-12-23T14:${min}:${sec}.120Z\x1b[0m npm http fetch GET 200 https://registry.npmjs.org/pkg-${i}/-/pkg-${i}-1.0.0.tgz ${12 + (i % 80)}ms (sha=${hex})`,
    );
  }

  // 80 carriage-return spinner progress lines
  for (let i = 1; i <= 80; i++) {
    lines.push(
      `[##        ] 20% compiling module ${i}\r[#####     ] 50% compiling module ${i}\r[##########] 100% compiled chunk-${i}.js`,
    );
  }

  // 320 repeated bundler transform chatter lines
  for (let i = 1; i <= 320; i++) {
    lines.push(
      `\x1b[34m[vite]\x1b[0m Transforming module ${i}/320: packages/catalog/src/chunk-${i}.ts (${14 + (i % 45)}ms, ${(120 + i * 3)} kB)`,
    );
  }

  // CRITICAL ERROR BLOCK 1 (buried in the middle of the log!)
  lines.push("\x1b[31mpackages/auth/src/jwt-refresh-middleware.ts(142,19): error TS2345: Argument of type 'string | undefined' is not assignable to parameter of type 'string'.\x1b[0m");
  lines.push("  142 |   const record = await findRefreshTokenRecord(ctx.tokenId);");
  lines.push("      |                   ~~~~~~~~~~~");
  lines.push("\x1b[31mpackages/billing/src/invoice-calculator.ts(87,12): error TS2322: Type 'number | null' is not assignable to type 'number'.\x1b[0m");
  lines.push("  87  |   return subtotal + computedTax;");
  lines.push("      |          ~~~~~~~~~~~~~~~~~~~~~~");

  // Another 450 repeated docker layer / cache sync lines
  for (let i = 1; i <= 450; i++) {
    const hash = (0xabcdef0 + i * 104729).toString(16);
    lines.push(
      `2026-12-23T14:12:${String(i % 60).padStart(2, "0")}Z #14 [builder 3/6] Copying artifact layer ${hash} (${(i % 99) + 1}%)`,
    );
  }

  // CRITICAL ERROR BLOCK 2 (runtime Node exception + stack trace)
  lines.push("TypeError: Cannot read properties of undefined (reading 'refreshToken')");
  lines.push("    at rotateRefreshToken (packages/auth/src/jwt-refresh-middleware.ts:148:23)");
  lines.push("    at jwtRefreshMiddleware (packages/auth/src/jwt-refresh-middleware.ts:171:12)");
  lines.push("    at processTicksAndRejections (node:internal/process/task_queues:95:5)");

  // Another 400 repeated analytics ETL info log lines
  for (let i = 1; i <= 400; i++) {
    lines.push(
      `2026-12-23 14:15:${String(i % 60).padStart(2, "0")} INFO [analytics] Processed partition batch #${i} (500 rows, ${25 + (i % 18)}ms)`,
    );
  }

  // CRITICAL ERROR BLOCK 3 (Python chained traceback)
  lines.push("Traceback (most recent call last):");
  lines.push('  File "services/analytics/etl_pipeline.py", line 214, in normalize_currency');
  lines.push("    return CURRENCY_MAP[raw_code]");
  lines.push("KeyError: 'XYZ'");
  lines.push("The above exception was the direct cause of the following exception:");
  lines.push('  File "services/analytics/etl_pipeline.py", line 248, in run_pipeline');
  lines.push("    raise ValueError('invalid ISO currency code: XYZ') from exc");
  lines.push("ValueError: invalid ISO currency code: XYZ");

  // Tail summary
  lines.push("");
  lines.push("Found 2 errors in 2 files.");
  lines.push("npm error Lifecycle script `build` failed with error:");
  lines.push("Command failed with exit code 1");

  return {
    rawLog: lines.join("\n"),
    mustKeepSignals: [
      "TS2345",
      "packages/auth/src/jwt-refresh-middleware.ts(142,19)",
      "TS2322",
      "packages/billing/src/invoice-calculator.ts(87,12)",
      "TypeError: Cannot read properties of undefined (reading 'refreshToken')",
      "packages/auth/src/jwt-refresh-middleware.ts:148:23",
      'File "services/analytics/etl_pipeline.py", line 214',
      "ValueError: invalid ISO currency code: XYZ",
      "Found 2 errors in 2 files.",
      "Command failed with exit code 1",
    ],
  };
}

export interface TestLogFixture {
  rawLog: string;
  mustKeepSignals: string[];
}

/**
 * Generates a realistic multi-suite test runner output combining Jest, Pytest,
 * and Node `node:test` (~110 passing tests + 4 realistic failures with diffs & traces).
 */
export function createMultiSuiteTestLog(): TestLogFixture {
  const lines: string[] = [];

  // --- Jest section: 45 passing tests + 2 failures ---
  lines.push("\x1b[1m> jest --verbose\x1b[0m");
  for (let s = 1; s <= 9; s++) {
    lines.push(`\x1b[32mPASS\x1b[0m packages/catalog/src/__tests__/module-${s}.test.ts`);
    for (let t = 1; t <= 5; t++) {
      lines.push(`  \x1b[32m✓\x1b[0m validates catalog record case #${s}.${t} (${4 + t} ms)`);
    }
  }
  lines.push("\x1b[31mFAIL\x1b[0m packages/auth/src/__tests__/jwt-refresh.test.ts");
  lines.push("  ● jwtRefreshMiddleware › rejects reused refresh token after rotation");
  lines.push("");
  lines.push("    expect(received).toBe(expected) // Object.is equality");
  lines.push("");
  lines.push("    Expected: 401");
  lines.push("    Received: 200");
  lines.push("");
  lines.push("      at Object.<anonymous> (packages/auth/src/__tests__/jwt-refresh.test.ts:64:25)");
  lines.push("");
  lines.push("  ● OrderBillingService › rounds half-cent tax deterministically");
  lines.push("");
  lines.push("    Expected: 1085");
  lines.push("    Received: 1084");
  lines.push("");
  lines.push("      at Object.<anonymous> (packages/billing/src/__tests__/billing.test.ts:41:21)");
  lines.push("");
  lines.push("Test Suites: 1 failed, 9 passed, 10 total");
  lines.push("Tests:       2 failed, 45 passed, 47 total");
  lines.push("Time:        3.412 s");

  // --- Pytest section: 35 passing tests + 1 failure ---
  lines.push("");
  lines.push("> pytest -v services/analytics");
  for (let i = 1; i <= 35; i++) {
    lines.push(
      `services/analytics/tests/test_metrics.py::test_metric_case_${String(i).padStart(2, "0")} PASSED [ ${Math.min(99, i * 2)}%]`,
    );
  }
  lines.push("services/analytics/tests/test_tax.py::test_negative_subtotal_raises FAILED [100%]");
  lines.push("=================================== FAILURES ===================================");
  lines.push("_________________________ test_negative_subtotal_raises ________________________");
  lines.push("");
  lines.push("    def test_negative_subtotal_raises():");
  lines.push("        summary = calculate_invoice_tax(-500, 825)");
  lines.push(">       assert summary.tax_cents == 0");
  lines.push("E       AssertionError: assert -41 == 0");
  lines.push("E        +  where -41 = TaxSummary(subtotal_cents=-500, tax_cents=-41, currency='USD').tax_cents");
  lines.push("");
  lines.push("services/analytics/tests/test_tax.py:19: AssertionError");
  lines.push("=========================== short test summary info ============================");
  lines.push("FAILED services/analytics/tests/test_tax.py::test_negative_subtotal_raises - AssertionError: assert -41 == 0");
  lines.push("========================= 1 failed, 35 passed in 1.18s =========================");

  // --- Node `node:test` section: 30 passing tests + 1 failure ---
  lines.push("");
  lines.push("> node --test dist/tests/*.test.js");
  for (let i = 1; i <= 30; i++) {
    lines.push(`✔ handles gateway policy rule #${i} (${(1.1 + i * 0.1).toFixed(2)}ms)`);
  }
  lines.push("✖ rate limiter enforces burst threshold (4.82ms)");
  lines.push("  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:");
  lines.push("  true !== false");
  lines.push("      at TestContext.<anonymous> (packages/gateway/test/rate-limiter.test.ts:29:12)");
  lines.push("ℹ tests 31");
  lines.push("ℹ pass 30");
  lines.push("ℹ fail 1");

  return {
    rawLog: lines.join("\n"),
    mustKeepSignals: [
      "jwtRefreshMiddleware › rejects reused refresh token after rotation",
      "packages/auth/src/__tests__/jwt-refresh.test.ts:64:25",
      "Expected: 401",
      "Received: 200",
      "OrderBillingService › rounds half-cent tax deterministically",
      "packages/billing/src/__tests__/billing.test.ts:41:21",
      "test_negative_subtotal_raises",
      "services/analytics/tests/test_tax.py:19",
      "AssertionError: assert -41 == 0",
      "rate limiter enforces burst threshold",
      "packages/gateway/test/rate-limiter.test.ts:29:12",
      "Test Suites: 1 failed, 9 passed, 10 total",
      "1 failed, 35 passed",
      "ℹ fail 1",
    ],
  };
}

export interface DiffFixture {
  rawDiff: string;
  mustKeepSignals: string[];
}

/**
 * Generates a realistic large git diff spanning 8 source files + a 1,250-line
 * `package-lock.json` update.
 */
export function createLargeGitDiff(): DiffFixture {
  const parts: string[] = [];

  const sourceFiles = [
    {
      path: "packages/auth/src/jwt-refresh-middleware.ts",
      hunk: "@@ -14,9 +14,14 @@ export async function verifyJwtRefreshToken(ctx: RefreshRequestContext)",
      removed: "  if (!record) {",
      added: [
        "  if (!record || record.revokedAt !== null) {",
        '    throw new Error("Refresh token already rotated or revoked");',
      ],
    },
    {
      path: "packages/auth/src/token-store.ts",
      hunk: "@@ -18,6 +18,9 @@ export async function revokeRefreshToken(tokenId: string)",
      removed: "  memoryStore.delete(tokenId);",
      added: [
        "  const existing = memoryStore.get(tokenId);",
        "  if (existing) existing.revokedAt = Date.now();",
      ],
    },
    {
      path: "packages/auth/src/session-rotation.ts",
      hunk: "@@ -9,5 +9,8 @@ export async function rotateSessionFamily(familyId: string)",
      removed: "  const nextId = `${familyId}:next`;",
      added: ["  const nextId = `${familyId}:${previousTokenId}:next`;"],
    },
    {
      path: "packages/billing/src/order-billing-service.ts",
      hunk: "@@ -10,5 +10,7 @@ export class OrderBillingService",
      removed: "      const tax = Math.floor((base * item.taxRateBps) / 10_000);",
      added: ["      const tax = Math.round((base * item.taxRateBps) / 10_000);"],
    },
    {
      path: "packages/gateway/src/rate-limiter-middleware.ts",
      hunk: "@@ -8,6 +8,9 @@ export class RateLimiterMiddleware",
      removed: "    return next < this.policy.maxRequests;",
      added: ["    return next <= this.policy.maxRequests;"],
    },
    {
      path: "services/analytics/invoice_tax.py",
      hunk: "@@ -8,4 +8,7 @@ def calculate_invoice_tax(subtotal_cents: int, rate_bps: int)",
      removed: "    tax = int(subtotal_cents * rate_bps / 10000)",
      added: [
        "    if subtotal_cents < 0:",
        "        raise ValueError('subtotal_cents must be non-negative')",
        "    tax = round(subtotal_cents * rate_bps / 10000)",
      ],
    },
    {
      path: "packages/auth/src/__tests__/jwt-refresh.test.ts",
      hunk: "@@ -58,4 +58,9 @@ describe('jwtRefreshMiddleware')",
      removed: "  expect(res.status).toBe(200);",
      added: ["  expect(res.status).toBe(401);"],
    },
    {
      path: "packages/gateway/test/rate-limiter.test.ts",
      hunk: "@@ -22,5 +22,8 @@ test('rate limiter enforces burst threshold')",
      removed: "  assert.strictEqual(limiter.allowRequest('ip-1'), true);",
      added: ["  assert.strictEqual(limiter.allowRequest('ip-1'), false);"],
    },
  ];

  for (const sf of sourceFiles) {
    parts.push(`diff --git a/${sf.path} b/${sf.path}`);
    parts.push("index 4a1b2c3..9d8e7f6 100644");
    parts.push(`--- a/${sf.path}`);
    parts.push(`+++ b/${sf.path}`);
    parts.push(sf.hunk);
    parts.push("   // existing context");
    parts.push(`-${sf.removed}`);
    for (const addLine of sf.added) {
      parts.push(`+${addLine}`);
    }
    parts.push("   // trailing context");
  }

  // Massive 1,250-line package-lock.json diff
  parts.push("diff --git a/package-lock.json b/package-lock.json");
  parts.push("index 1111111..2222222 100644");
  parts.push("--- a/package-lock.json");
  parts.push("+++ b/package-lock.json");
  parts.push("@@ -100,450 +100,820 @@");
  for (let i = 1; i <= 250; i++) {
    parts.push(`-    "node_modules/dep-${i}": {`);
    parts.push(`-      "version": "1.0.${i % 10}",`);
    parts.push(`+    "node_modules/dep-${i}": {`);
    parts.push(`+      "version": "1.1.${i % 10}",`);
    parts.push(`+      "integrity": "sha512-${String(i).repeat(12).slice(0, 48)}=="`);
  }

  return {
    rawDiff: parts.join("\n"),
    mustKeepSignals: [
      ...sourceFiles.map((s) => s.path),
      "verifyJwtRefreshToken",
      "OrderBillingService",
      "calculate_invoice_tax",
      "package-lock.json",
      "[collapsed: lockfile]",
    ],
  };
}

export interface DuplicateBundleFixture {
  chunks: Array<{ label: string; content: string }>;
  mustKeepSignals: string[];
}

/**
 * Generates a realistic multi-file/log context bundle with overlapping file
 * excerpts and repeated boilerplate headers/warnings.
 */
export function createDuplicateContextBundle(): DuplicateBundleFixture {
  const repeatedAuthSnippet = [
    "export async function verifyJwtRefreshToken(ctx: RefreshRequestContext) {",
    "  const record = await findRefreshTokenRecord(ctx.tokenId);",
    "  if (!record || record.revokedAt !== null) {",
    '    throw new Error("JWT refresh token already revoked or expired");',
    "  }",
    "  const rotated = await rotateSessionFamily(record.familyId, ctx.tokenId, ctx.userId);",
    "  await revokeRefreshToken(ctx.tokenId);",
    "  return { accessToken: rotated.accessToken, nextRefreshToken: rotated.refreshToken };",
    "}",
  ].join("\n");

  const repeatedConfigBlock = [
    "export const DEFAULT_HTTP_RETRY_CONFIG = {",
    "  maxAttempts: 4,",
    "  initialDelayMs: 150,",
    "  backoffMultiplier: 2.0,",
    "  maxDelayMs: 5000,",
    "  retryableStatusCodes: [408, 429, 500, 502, 503, 504],",
    "  respectRetryAfterHeader: true,",
    "};",
  ].join("\n");

  const repeatedWarningBlock = [
    "[WARN] Schema validation fallback triggered for legacy payload format v1",
    "[WARN] Normalizing nullable timestamp field `updated_at` to ISO-8601 UTC string",
    "[WARN] Deprecated header `X-Legacy-Tenant` detected on inbound gateway route",
    "[WARN] Falling back to default rate-limit bucket for unauthenticated probe",
    "[WARN] Request correlation ID missing; generated deterministic trace header",
    "[WARN] Legacy pagination cursor decoded using compatibility shim",
  ].join("\n");

  const chunks = [
    {
      label: "turn-1/auth-excerpt.ts",
      content: [
        "// Unique anchor: auth-turn-1",
        repeatedAuthSnippet,
        "",
        repeatedConfigBlock,
      ].join("\n"),
    },
    {
      label: "turn-2/auth-re-read.ts",
      content: [
        "// Unique anchor: auth-turn-2-notes",
        repeatedAuthSnippet,
        "",
        repeatedWarningBlock,
      ].join("\n"),
    },
    {
      label: "turn-3/full-paste.ts",
      content: [
        "// Unique anchor: turn-3-diagnosis",
        repeatedAuthSnippet,
        "",
        repeatedConfigBlock,
        "",
        repeatedWarningBlock,
        "",
        repeatedWarningBlock,
      ].join("\n"),
    },
    {
      label: "turn-4/ci-replay.log",
      content: [
        "// Unique anchor: ci-replay-summary",
        repeatedWarningBlock,
        "",
        repeatedConfigBlock,
      ].join("\n"),
    },
  ];

  return {
    chunks,
    mustKeepSignals: [
      "verifyJwtRefreshToken",
      "DEFAULT_HTTP_RETRY_CONFIG",
      "Schema validation fallback triggered",
    ],
  };
}
