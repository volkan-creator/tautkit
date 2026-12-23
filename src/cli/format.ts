import type {
  DoctorReport,
  OperationResult,
  PlatformAdapter,
  SkillMetadata,
  StatusReport,
} from '../types.js';
import { TOOLKIT_NAME, TOOLKIT_VERSION } from '../config/constants.js';

export function formatMainHelp(): string {
  return [
    `${TOOLKIT_NAME} v${TOOLKIT_VERSION} — Portable AI coding agent skills & deterministic local context utilities`,
    '',
    'Usage:',
    '  tautkit <command> [options]',
    '',
    'Setup & Skill Management:',
    '  init        Initialize TautKit skills & safe marker blocks (default: project-local)',
    '  install     Selectively install additional skills (idempotent)',
    '  list        List available and installed skills with size & token estimates',
    '  status      Show active adapters, installed skills, memory, and overhead',
    '  doctor      Verify manifest checksums, marker blocks, backups, and paths',
    '  update      Safely update installed skills (preserves user edits unless --force)',
    '  uninstall   Reversibly remove installed files & restore pre-install backups',
    '  benchmark   Run deterministic local context & overhead benchmarks',
    '',
    'Deterministic Local Context Utilities:',
    '  map         Build a compact repository tree & exported symbol map',
    '  select      Rank relevant project files for a task query within a token budget',
    '  diff        Summarize git diff (collapses lockfiles & generated noise)',
    '  trim        Collapse repeated terminal/CI log lines while preserving all errors',
    '  failures    Extract failing tests, diffs, and stack frames from noisy test output',
    '  dedup       Detect duplicate context blocks across files or stdin',
    '  budget      Measure byte/line/word counts and token estimates against a limit',
    '  handoff     Generate a compact offline session handoff summary',
    '  memory      Manage explicit project memory (<add|list|show|remove|clear>)',
    '',
    'Global Options:',
    '  -h, --help     Show help for TautKit or a specific subcommand',
    '  -v, --version  Show TautKit version',
    '  --json         Output structured JSON',
    '',
    'Run "tautkit <command> --help" for detailed command options.',
  ].join('\n');
}

export function formatCommandHelp(command: string): string {
  switch (command) {
    case 'init':
      return [
        'Usage: tautkit init [options]',
        '',
        'Initialize TautKit in the current project (default: project-local scope).',
        '',
        'Options:',
        '  --platform <list|auto|all>  Target platforms (agents,claude,codex,antigravity,cursor,gemini,copilot,windsurf)',
        '  --skills <list|core|all>    Skills to install (default: core)',
        '  --scope <local|global>      Install scope (default: local; global requires --yes)',
        '  --dir <path>                Target project directory (local scope only)',
        '  --dry-run                   Preview planned actions without touching disk',
        '  --yes                       Confirm non-interactive/global operations',
        '  --force                     Overwrite user-modified skill files (with backup)',
        '  --json                      Output JSON result',
      ].join('\n');

    case 'install':
      return [
        'Usage: tautkit install [skills...] [options]',
        '',
        'Selectively install skills (merges with existing installation; idempotent).',
        '',
        'Options:',
        '  --platform <list|auto|all>  Target platforms',
        '  --skills <list|core|all>    Comma-separated skill IDs (alternative to positional args)',
        '  --scope <local|global>      Install scope (default: local; global requires --yes)',
        '  --dir <path>                Target project directory (local scope only)',
        '  --dry-run                   Preview planned actions without touching disk',
        '  --yes                       Confirm global operations',
        '  --force                     Overwrite user-modified skill files (with backup)',
        '  --json                      Output JSON result',
      ].join('\n');

    case 'list':
      return [
        'Usage: tautkit list [options]',
        '',
        'List available skills, tier, installed status, byte size, and estimated tokens.',
        '',
        'Options:',
        '  --installed            Show only currently installed skills',
        '  --platform <id>        Filter installed skills by platform',
        '  --scope <local|global> Scope to inspect (default: local)',
        '  --dir <path>           Target project directory',
        '  --json                 Output JSON result',
      ].join('\n');

    case 'status':
      return [
        'Usage: tautkit status [--scope local|global] [--dir <path>] [--json]',
        '',
        'Display active adapters, installed skills, manifest health, memory entries, and overhead.',
      ].join('\n');

    case 'doctor':
      return [
        'Usage: tautkit doctor [--scope local|global] [--dir <path>] [--json]',
        '',
        'Audit manifest integrity, file checksums, marker blocks, backup hashes, and overhead.',
        'Exits with non-zero status when error-level issues are found.',
      ].join('\n');

    case 'update':
      return [
        'Usage: tautkit update [--scope local|global] [--dir <path>] [--dry-run] [--force] [--json]',
        '',
        'Safely update installed skills. Skips user-modified files unless --force is passed (always backs up first).',
      ].join('\n');

    case 'uninstall':
      return [
        'Usage: tautkit uninstall [--scope local|global] [--dir <path>] [--dry-run] [--keep-memory] [--json]',
        '',
        'Reversibly remove installed files, restore pre-install backups, strip TautKit marker blocks,',
        'and remove empty TautKit-created directories without deleting user-authored content.',
      ].join('\n');

    case 'benchmark':
      return [
        'Usage: tautkit benchmark [--output <path>] [--no-exact] [--json]',
        '',
        'Run deterministic offline benchmarks measuring size reduction, retention, security, and runtime.',
      ].join('\n');

    case 'map':
      return [
        'Usage: tautkit map [dir] [--max-files N] [--depth N] [--budget N] [--json]',
        '',
        'Build a compact repository tree and exported symbol map (excludes secrets & build artifacts).',
      ].join('\n');

    case 'select':
      return [
        'Usage: tautkit select <query> [--dir path] [--max-files N] [--budget N] [--changed] [--json]',
        '',
        'Deterministically rank relevant files for a task query within a token budget.',
      ].join('\n');

    case 'diff':
      return [
        'Usage: tautkit diff [--staged] [--file path] [--dir path] [--max-lines N] [--json]',
        '',
        'Summarize unified git diff output (from git, --file, or stdin) while collapsing lockfile churn.',
      ].join('\n');

    case 'trim':
      return [
        'Usage: tautkit trim [file] [--max-lines N] [--context N] [--json]',
        '',
        'Strip ANSI/spinner noise and collapse repeated log lines while preserving all errors & stack frames.',
      ].join('\n');

    case 'failures':
      return [
        'Usage: tautkit failures [file] [--max-lines N] [--json]',
        '',
        'Extract failing tests, assertion diffs, and stack frames from noisy test output (file or stdin).',
      ].join('\n');

    case 'dedup':
      return [
        'Usage: tautkit dedup [files...] [--min-lines N] [--json]',
        '',
        'Detect duplicate or repeated context blocks across files or stdin.',
      ].join('\n');

    case 'budget':
      return [
        'Usage: tautkit budget [files...] [--limit N] [--exact] [--json]',
        '',
        'Measure byte, line, word, heuristic token, and optional exact BPE token counts.',
      ].join('\n');

    case 'handoff':
      return [
        'Usage: tautkit handoff [--dir path] [--note text] [--verify cmd] [--max-commits N] [--json]',
        '',
        'Generate a bounded offline Markdown handoff summary for resuming work.',
      ].join('\n');

    case 'memory':
      return [
        'Usage: tautkit memory <add|list|show|remove|clear> [args...] [--dir path] [--json]',
        '',
        'Subcommands:',
        '  add <text> [--title <title>] [--tags a,b]   Save an explicit project fact (rejects secrets)',
        '  add <title> <content> [--tags a,b]          Save with explicit title and content',
        '  list                                        List saved project memory entries',
        '  show <id>                                   Show a single memory entry',
        '  remove <id>                                 Delete a memory entry by ID',
        '  clear                                       Remove all project memory entries',
      ].join('\n');

    default:
      return formatMainHelp();
  }
}

export function formatOperationResult(
  verb: string,
  result: OperationResult,
): string {
  const lines: string[] = [];
  const header = result.dryRun
    ? `[dry-run] TautKit ${verb} (${result.scope})`
    : `TautKit ${verb} (${result.scope})`;
  lines.push(header);
  lines.push(`Target:    ${result.targetRoot}`);
  if (result.platforms.length > 0) {
    lines.push(`Platforms: ${result.platforms.join(', ')}`);
  }
  if (result.skills.length > 0) {
    lines.push(`Skills:    ${result.skills.join(', ')}`);
  }

  if (result.actions.length > 0) {
    lines.push('');
    lines.push('Actions:');
    for (const action of result.actions) {
      lines.push(`  [${action.type}] ${action.path} — ${action.reason}`);
    }
  }

  if (result.warnings.length > 0) {
    lines.push('');
    lines.push('Warnings:');
    for (const w of result.warnings) {
      lines.push(`  ! ${w}`);
    }
  }

  if (result.errors.length > 0) {
    lines.push('');
    lines.push('Errors:');
    for (const e of result.errors) {
      lines.push(`  x ${e}`);
    }
  }

  return lines.join('\n');
}

export function formatSkillList(
  skills: Array<SkillMetadata & { installed: boolean }>,
  adapters?: PlatformAdapter[],
): string {
  const lines: string[] = [];
  lines.push('Available TautKit Skills:');
  lines.push('');

  if (skills.length === 0) {
    lines.push('  (no matching skills)');
  } else {
    for (const s of skills) {
      const mark = s.installed ? '[installed]' : '[available]';
      lines.push(
        `  ${mark} ${s.id.padEnd(20)} tier=${s.tier.padEnd(8)} ${String(s.byteSize).padStart(5)} B  ~${String(s.estimatedTokens).padStart(4)} est tok`,
      );
      lines.push(`      ${s.description}`);
    }
  }

  if (adapters && adapters.length > 0) {
    lines.push('');
    lines.push('Supported Platform Adapters:');
    for (const a of adapters) {
      lines.push(`  - ${a.id.padEnd(12)} ${a.name} (${a.verificationLevel})`);
    }
  }

  return lines.join('\n');
}

export function formatStatusReport(report: StatusReport): string {
  const lines: string[] = [
    `TautKit Status (${report.scope})`,
    `Target:           ${report.targetRoot}`,
    `Installed:        ${report.installed ? 'yes' : 'no'}`,
  ];

  if (report.installed) {
    lines.push(`Version:          ${report.toolkitVersion ?? 'unknown'}`);
    lines.push(`Platforms:        ${report.platforms.join(', ') || 'none'}`);
    lines.push(`Skills (${report.skills.length}):       ${report.skills.join(', ') || 'none'}`);
    lines.push(`Tracked files:    ${report.trackedFiles}`);
    lines.push(`Manifest health:  ${report.manifestHealthy ? 'healthy' : 'issues detected (run tautkit doctor)'}`);
    lines.push(
      `Context overhead: ${report.totalOverheadBytes} bytes (~${report.totalEstimatedTokens} est tokens, heuristic bytes/4)`,
    );
  }
  lines.push(`Memory entries:   ${report.memoryEntries}`);
  return lines.join('\n');
}

export function formatDoctorReport(report: DoctorReport): string {
  const lines: string[] = [
    `TautKit Doctor (${report.scope})`,
    `Target:           ${report.targetRoot}`,
    `Manifest present: ${report.manifestPresent ? 'yes' : 'no'}`,
    `Checked files:    ${report.checkedFiles}`,
    `Context overhead: ${report.totalOverheadBytes} bytes (~${report.totalEstimatedTokens} est tokens)`,
    `Overall status:   ${report.ok ? 'PASS' : 'FAIL'}`,
  ];

  if (report.issues.length > 0) {
    lines.push('');
    lines.push('Findings:');
    for (const issue of report.issues) {
      const tag = issue.severity.toUpperCase().padEnd(7);
      const loc = issue.path ? ` (${issue.path})` : '';
      lines.push(`  [${tag}] ${issue.code}${loc}: ${issue.message}`);
      if (issue.hint) {
        lines.push(`            Hint: ${issue.hint}`);
      }
    }
  } else {
    lines.push('');
    lines.push('No issues found.');
  }

  return lines.join('\n');
}
