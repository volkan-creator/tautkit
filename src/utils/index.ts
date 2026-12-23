/**
 * Public barrel export for TautKit's deterministic local context utilities.
 * Zero runtime dependencies — pure Node.js standard library.
 */

export {
  computeReductionStats,
  countLines,
  countWords,
  estimateBudget,
  estimateCharsDiv4,
  estimateCodeAwareTokens,
  estimateTextBudget,
  formatBudgetReport,
  HEURISTIC_CHARS_DIV_4,
  HEURISTIC_CODE_AWARE,
  tryLoadExactTokenizer,
} from "./budget.js";
export type { ExtendedBudgetOptions } from "./budget.js";

export { buildRepoMap, extractSymbols } from "./repo-map.js";
export { extractQueryTerms, selectRelevantFiles, tokenizeIdentifierText } from "./file-select.js";
export { getGitDiff, summarizeDiff } from "./diff-summary.js";
export { isCriticalLogLine, resolveCarriageReturns, stripAnsi, trimLog } from "./log-trim.js";
export { extractTestFailures } from "./test-failures.js";
export { detectDuplicates } from "./dedup.js";
export { generateHandoff } from "./handoff.js";
export {
  addMemory,
  clearMemory,
  getMemoryFilePath,
  listMemory,
  MEMORY_REL_PATH,
  removeMemory,
  renderMemory,
  SecretDetectedError,
  showMemory,
} from "./memory.js";
export {
  detectSecretInText,
  isSecretFile,
  isSecretPathOrTarget,
  isWithinRoot,
  resolveSafePath,
  runGitCommand,
  toPosixPath,
} from "./security.js";
export {
  BINARY_EXTENSIONS,
  DEFAULT_IGNORED_DIRS,
  DEFAULT_LOCKFILE_BASENAMES,
  isBinaryExtension,
  isLockfile,
  isMinifiedOrGenerated,
  looksLikeBinaryBuffer,
  parseGitignore,
  walkRepository,
} from "./fs-walk.js";
export type * from "./types.js";
