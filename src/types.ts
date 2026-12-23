/**
 * Shared TypeScript types for TautKit CLI, Installer, Platform Adapters,
 * Context Utilities, and Reproducible Benchmarks.
 */

export type SkillTier = 'core' | 'extended';

export interface SkillMetadata {
  id: string;
  name: string;
  title: string;
  tier: SkillTier;
  description: string;
  entryFile: string;
  references: string[];
  wordCount: number;
  byteSize: number;
  estimatedTokens: number;
  utilities: string[];
  version?: string;
  license?: string;
}

export interface SkillRegistry {
  schemaVersion: number;
  toolkitVersion: string;
  tokenEstimateMethod?: string;
  skills: SkillMetadata[];
}

export interface SkillFrontmatter {
  name: string;
  description: string;
  license?: string;
  compatibility?: string;
  metadata?: Record<string, string>;
  'allowed-tools'?: string;
}

export type PlatformId =
  | 'agents'
  | 'claude'
  | 'codex'
  | 'antigravity'
  | 'cursor'
  | 'gemini'
  | 'copilot'
  | 'windsurf';

export type InstallScope = 'local' | 'global';

export type VerificationLevel =
  | 'sandbox-tested'
  | 'locally-verified-host'
  | 'documented-official-path';

export type InstructionFormat =
  | 'markdown-block'
  | 'cursor-mdc'
  | 'windsurf-rule';

export interface PlatformAdapter {
  readonly id: PlatformId;
  readonly name: string;
  readonly description: string;
  readonly verificationLevel: VerificationLevel;
  readonly officialDocsUrl: string;
  readonly instructionFormat: InstructionFormat;
  /** Returns true if existing project markers indicate this platform is in use. */
  detect(projectRoot: string): boolean;
  /** Directory where `<skillId>/SKILL.md` folders are installed. */
  getSkillDir(targetRoot: string, scope: InstallScope): string;
  /** Instruction file merged with TautKit markers, or null if none for this scope. */
  getInstructionFile(targetRoot: string, scope: InstallScope): string | null;
  /** Renders the concise managed block inserted between TautKit markers. */
  renderInstructionBlock(skills: SkillMetadata[]): string;
}

export type ManifestFileKind =
  | 'skill-file'
  | 'instruction-merged'
  | 'instruction-created';

export interface ManifestFileEntry {
  /** Forward-slash path relative to targetRoot (project root for local, homedir for global). */
  relativePath: string;
  kind: ManifestFileKind;
  skillId?: string;
  platforms: PlatformId[];
  /** SHA-256 hex digest of the file content written by TautKit. */
  sha256: string;
  /** Whether a file already existed at this path prior to TautKit installation. */
  existedBefore: boolean;
  /** Backup path relative to the TautKit state directory (.tautkit/ or ~/.tautkit/). */
  backupPath?: string;
  /** SHA-256 hex digest of the backed-up pre-install file content. */
  backupSha256?: string;
}

export interface InstallManifest {
  schemaVersion: 1;
  toolkitVersion: string;
  scope: InstallScope;
  targetRoot: string;
  installedAt: string;
  updatedAt: string;
  platforms: PlatformId[];
  skills: string[];
  files: ManifestFileEntry[];
  /** Relative paths of directories created by TautKit, safe to remove if empty on uninstall. */
  createdDirectories: string[];
}

export type PlannedActionType =
  | 'create'
  | 'update'
  | 'merge'
  | 'backup'
  | 'remove-file'
  | 'remove-block'
  | 'restore-backup'
  | 'remove-dir'
  | 'skip';

export interface PlannedAction {
  type: PlannedActionType;
  path: string;
  reason: string;
  skillId?: string;
  platform?: PlatformId;
}

export interface InstallOptions {
  targetRoot: string;
  scope: InstallScope;
  platforms?: PlatformId[] | 'auto';
  skills?: string[] | 'core' | 'all';
  dryRun?: boolean;
  yes?: boolean;
  force?: boolean;
  sourceRoot?: string;
}

export interface UpdateOptions {
  targetRoot: string;
  scope: InstallScope;
  dryRun?: boolean;
  force?: boolean;
  sourceRoot?: string;
}

export interface UninstallOptions {
  targetRoot: string;
  scope: InstallScope;
  dryRun?: boolean;
  keepMemory?: boolean;
}

export interface OperationResult {
  ok: boolean;
  dryRun: boolean;
  scope: InstallScope;
  targetRoot: string;
  platforms: PlatformId[];
  skills: string[];
  actions: PlannedAction[];
  warnings: string[];
  errors: string[];
  manifestPath: string;
}

export type DoctorIssueSeverity = 'error' | 'warning' | 'info';

export interface DoctorIssue {
  code: string;
  severity: DoctorIssueSeverity;
  message: string;
  path?: string;
  hint?: string;
}

export interface DoctorReport {
  ok: boolean;
  scope: InstallScope;
  targetRoot: string;
  manifestPresent: boolean;
  manifestPath: string;
  checkedFiles: number;
  issues: DoctorIssue[];
  totalOverheadBytes: number;
  totalEstimatedTokens: number;
}

export interface StatusReport {
  installed: boolean;
  scope: InstallScope;
  targetRoot: string;
  manifestPath: string;
  toolkitVersion: string | null;
  platforms: PlatformId[];
  skills: string[];
  trackedFiles: number;
  manifestHealthy: boolean;
  memoryEntries: number;
  totalOverheadBytes: number;
  totalEstimatedTokens: number;
  installedAt: string | null;
  updatedAt: string | null;
}

export interface TautKitConfig {
  schemaVersion: 1;
  defaultScope: InstallScope;
  defaultTier: SkillTier;
  contextOverheadWarnBytes: number;
  contextOverheadWarnTokens: number;
}

/* ========================================================================== *
 * Context Utilities & Benchmarks Contracts (owned by src/utils & benchmarks) *
 * Aligned with @context's API design in board #6                             *
 * ========================================================================== */

export interface ExactTokenizer {
  readonly name: string;
  count(text: string): number;
}

export interface LabeledTextChunk {
  label: string;
  content: string;
}

export interface ReductionStats {
  rawBytes: number;
  processedBytes: number;
  sizeReductionPct: number;
  rawEstimatedTokens: number;
  processedEstimatedTokens: number;
  estimationMethod: string;
}

export interface TextBudgetResult {
  bytes: number;
  chars: number;
  lines: number;
  words: number;
  estimatedTokens: number;
  method: string;
  codeAwareEstimatedTokens: number;
  codeAwareMethod: string;
  exactTokens: number | null;
  tokenizerName: string | null;
  limit?: number;
  exceedsLimit: boolean;
  warnings: string[];
}

export interface BudgetFileItem {
  path: string;
  bytes: number;
  chars: number;
  lines: number;
  words: number;
  estimatedTokens: number;
  codeAwareEstimatedTokens: number;
  exactTokens: number | null;
  skipped?: boolean;
  skipReason?: string;
}

export interface BudgetResult extends TextBudgetResult {
  files?: BudgetFileItem[];
}

export interface BudgetOptions {
  limit?: number;
  includeExact?: boolean;
  cwd?: string;
}

export interface RepoSymbol {
  kind: string;
  name: string;
  line: number;
  signature?: string;
}

export interface RepoMapFileEntry {
  path: string;
  bytes: number;
  lines: number;
  symbols: RepoSymbol[];
}

export interface RepoMapOptions {
  maxFiles?: number;
  depth?: number;
  budget?: number;
}

export interface RepoMapResult {
  rootDir: string;
  files: RepoMapFileEntry[];
  excludedSecrets: string[];
  totalScannedFiles: number;
  truncated: boolean;
  text: string;
  metrics: TextBudgetResult;
}

export interface FileSelectOptions {
  dir?: string;
  maxFiles?: number;
  budget?: number;
  changed?: boolean;
  changedFiles?: string[];
}

export interface SelectedFileEntry {
  path: string;
  score: number;
  reasons: string[];
  lineHints: number[];
  bytes: number;
  estimatedTokens: number;
}

export interface FileSelectResult {
  query: string;
  rootDir: string;
  selected: SelectedFileEntry[];
  excludedSecrets: string[];
  text: string;
  metrics: TextBudgetResult;
}

export interface DiffSummaryOptions {
  maxLines?: number;
  staged?: boolean;
  cwd?: string;
}

export interface DiffFileSummary {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  additions: number;
  deletions: number;
  collapsed: boolean;
  collapseReason?: string;
  hunks: string[];
  lines: string[];
}

export interface DiffSummaryResult {
  files: DiffFileSummary[];
  collapsedLockfiles: string[];
  text: string;
  stats: ReductionStats;
}

export interface LogTrimOptions {
  maxLines?: number;
  contextLines?: number;
}

export interface LogTrimResult {
  text: string;
  rawLines: number;
  outputLines: number;
  collapsedGroups: number;
  preservedErrorBlocks: number;
  stats: ReductionStats;
}

export interface TestFailureEntry {
  framework: string;
  testName: string;
  file?: string;
  line?: number;
  message: string;
  details: string[];
}

export interface TestFailuresOptions {
  maxLines?: number;
}

export interface TestFailuresResult {
  framework: string;
  failures: TestFailureEntry[];
  summaryLines: string[];
  totalFailures: number;
  text: string;
  stats: ReductionStats;
}

export interface DedupOptions {
  minLines?: number;
  cwd?: string;
}

export interface DuplicateOccurrence {
  source: string;
  startLine: number;
  endLine: number;
}

export interface DuplicateGroup {
  hash: string;
  lineCount: number;
  bytes: number;
  estimatedTokens: number;
  preview: string;
  occurrences: DuplicateOccurrence[];
}

export interface DedupResult {
  duplicates: DuplicateGroup[];
  recoverableBytes: number;
  recoverableEstimatedTokens: number;
  text: string;
  stats: ReductionStats;
}

export interface HandoffOptions {
  dir?: string;
  note?: string;
  verifyCommand?: string;
  maxCommits?: number;
}

export interface HandoffResult {
  branch: string;
  dirtyFiles: string[];
  stagedFiles: string[];
  recentCommits: string[];
  diffStat: string;
  note?: string;
  verifyCommand?: string;
  markdown: string;
  stats: TextBudgetResult;
}

export interface MemoryEntry {
  id: string;
  title: string;
  content: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface MemoryStore {
  schemaVersion: 1;
  updatedAt: string;
  entries: MemoryEntry[];
}

export interface MemoryAddInput {
  id?: string;
  title: string;
  content: string;
  tags?: string[];
}

export interface BenchmarkRetentionCheck {
  signal: string;
  retained: boolean;
}

export interface BenchmarkSecurityCheck {
  check: string;
  passed: boolean;
}

export interface BenchmarkScenarioResult {
  id: string;
  name: string;
  category: string;
  rawBytes: number;
  processedBytes: number;
  sizeReductionPct: number;
  rawEstimatedTokens: number;
  processedEstimatedTokens: number;
  estimationMethod: string;
  rawExactTokens: number | null;
  processedExactTokens: number | null;
  tokenizerName: string | null;
  informationRetentionScore: number;
  retentionChecks: BenchmarkRetentionCheck[];
  securityChecks: BenchmarkSecurityCheck[];
  executionTimeMs: number;
  memoryDeltaKb: number;
  rssMb: number;
}

export interface BenchmarkOptions {
  rootDir?: string;
  outputPath?: string;
  includeExact?: boolean;
}

export interface BenchmarkReport {
  toolkitVersion: string;
  generatedAt: string;
  nodeVersion: string;
  platform: string;
  tokenizerAvailable: boolean;
  tokenizerName: string | null;
  disclaimer: string;
  scenarios: BenchmarkScenarioResult[];
  summary: {
    totalScenarios: number;
    allRetentionPassed: boolean;
    allSecurityPassed: boolean;
    averageSizeReductionPct: number;
    totalExecutionTimeMs: number;
  };
}
