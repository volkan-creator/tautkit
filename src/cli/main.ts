import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { InstallScope, PlatformId } from '../types.js';
import { TOOLKIT_VERSION } from '../config/constants.js';
import { getPackageRoot, getScopeTargetRoot } from '../config/paths.js';
import { loadSkillRegistry } from '../config/registry.js';
import {
  getAllAdapters,
  isValidPlatformId,
  parsePlatformList,
} from '../adapters/platforms.js';
import {
  getStatus,
  initProject,
  installSkills,
  readManifest,
  runDoctor,
  uninstallProject,
  updateInstalled,
} from '../installer/index.js';
import { loadBenchmarksModule, loadUtilsModule } from './bridge.js';
import {
  formatCommandHelp,
  formatDoctorReport,
  formatMainHelp,
  formatOperationResult,
  formatSkillList,
  formatStatusReport,
} from './format.js';
import { readStdinIfPiped } from './stdin.js';

export interface CliIO {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const DEFAULT_IO: CliIO = {
  stdout: (text) => process.stdout.write(`${text}\n`),
  stderr: (text) => process.stderr.write(`${text}\n`),
};

function parseScope(raw: string | undefined): InstallScope {
  if (!raw || raw === 'local') {
    return 'local';
  }
  if (raw === 'global') {
    return 'global';
  }
  throw new Error(`Invalid --scope "${raw}". Expected "local" or "global".`);
}

function parsePositiveInt(
  raw: string | undefined,
  flagName: string,
): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`Invalid ${flagName} "${raw}": must be a positive integer.`);
  }
  return n;
}

function parseSkillSelection(
  rawFlag: string | undefined,
  positionals: string[],
  defaultValue: 'core' | 'all' | undefined,
): string[] | 'core' | 'all' | undefined {
  const combined: string[] = [];
  if (rawFlag) {
    for (const part of rawFlag.split(',')) {
      const trimmed = part.trim();
      if (trimmed) {
        combined.push(trimmed);
      }
    }
  }
  for (const pos of positionals) {
    for (const part of pos.split(',')) {
      const trimmed = part.trim();
      if (trimmed) {
        combined.push(trimmed);
      }
    }
  }

  if (combined.length === 0) {
    return defaultValue;
  }
  if (combined.length === 1 && (combined[0] === 'core' || combined[0] === 'all')) {
    return combined[0];
  }
  return combined;
}

function emitOutput(
  io: CliIO,
  jsonMode: boolean,
  data: unknown,
  formattedText: string,
): void {
  if (jsonMode) {
    io.stdout(JSON.stringify(data, null, 2));
  } else {
    io.stdout(formattedText);
  }
}

async function handleInit(args: string[], io: CliIO): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      platform: { type: 'string' },
      skills: { type: 'string' },
      scope: { type: 'string' },
      dir: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      yes: { type: 'boolean', short: 'y', default: false },
      force: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
  });

  if (values.help) {
    io.stdout(formatCommandHelp('init'));
    return 0;
  }

  const scope = parseScope(values.scope);
  const targetRoot = getScopeTargetRoot(scope, values.dir);
  const platforms = parsePlatformList(values.platform);
  const skills = parseSkillSelection(values.skills, [], 'core');

  const result = initProject({
    targetRoot,
    scope,
    platforms,
    skills,
    dryRun: Boolean(values['dry-run']),
    yes: Boolean(values.yes),
    force: Boolean(values.force),
  });

  emitOutput(io, Boolean(values.json), result, formatOperationResult('init', result));
  return result.ok ? 0 : 1;
}

async function handleInstall(args: string[], io: CliIO): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      platform: { type: 'string' },
      skills: { type: 'string' },
      scope: { type: 'string' },
      dir: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      yes: { type: 'boolean', short: 'y', default: false },
      force: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: true,
  });

  if (values.help) {
    io.stdout(formatCommandHelp('install'));
    return 0;
  }

  const scope = parseScope(values.scope);
  const targetRoot = getScopeTargetRoot(scope, values.dir);
  const platforms = parsePlatformList(values.platform);
  const skills = parseSkillSelection(values.skills, positionals, 'core');

  const result = installSkills({
    targetRoot,
    scope,
    platforms,
    skills,
    dryRun: Boolean(values['dry-run']),
    yes: Boolean(values.yes),
    force: Boolean(values.force),
  });

  emitOutput(
    io,
    Boolean(values.json),
    result,
    formatOperationResult('install', result),
  );
  return result.ok ? 0 : 1;
}

async function handleList(args: string[], io: CliIO): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      installed: { type: 'boolean', default: false },
      platform: { type: 'string' },
      scope: { type: 'string' },
      dir: { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
  });

  if (values.help) {
    io.stdout(formatCommandHelp('list'));
    return 0;
  }

  const scope = parseScope(values.scope);
  const targetRoot = getScopeTargetRoot(scope, values.dir);
  const registry = loadSkillRegistry();
  const manifest = readManifest(targetRoot, scope);

  let platformFilter: PlatformId | undefined;
  if (values.platform) {
    const p = values.platform.trim().toLowerCase();
    if (!isValidPlatformId(p)) {
      throw new Error(`Unknown platform "${values.platform}".`);
    }
    platformFilter = p;
  }

  const installedIds = new Set<string>(manifest?.skills ?? []);
  let rows = registry.skills.map((skill) => {
    const installedForPlatform = platformFilter
      ? Boolean(
          manifest?.files.some(
            (f) =>
              f.skillId === skill.id && f.platforms.includes(platformFilter!),
          ),
        )
      : installedIds.has(skill.id);

    return {
      ...skill,
      installed: installedForPlatform,
    };
  });

  if (values.installed) {
    rows = rows.filter((r) => r.installed);
  }

  const adapters = getAllAdapters();
  const payload = {
    toolkitVersion: registry.toolkitVersion,
    scope,
    targetRoot,
    installedPlatforms: manifest?.platforms ?? [],
    skills: rows,
    adapters: adapters.map((a) => ({
      id: a.id,
      name: a.name,
      verificationLevel: a.verificationLevel,
      officialDocsUrl: a.officialDocsUrl,
    })),
  };

  emitOutput(
    io,
    Boolean(values.json),
    payload,
    formatSkillList(rows, values.installed ? undefined : adapters),
  );
  return 0;
}

async function handleStatus(args: string[], io: CliIO): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      scope: { type: 'string' },
      dir: { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
  });

  if (values.help) {
    io.stdout(formatCommandHelp('status'));
    return 0;
  }

  const scope = parseScope(values.scope);
  const targetRoot = getScopeTargetRoot(scope, values.dir);
  const report = getStatus(targetRoot, scope);

  emitOutput(io, Boolean(values.json), report, formatStatusReport(report));
  return 0;
}

async function handleDoctor(args: string[], io: CliIO): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      scope: { type: 'string' },
      dir: { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
  });

  if (values.help) {
    io.stdout(formatCommandHelp('doctor'));
    return 0;
  }

  const scope = parseScope(values.scope);
  const targetRoot = getScopeTargetRoot(scope, values.dir);
  const report = runDoctor(targetRoot, scope);

  emitOutput(io, Boolean(values.json), report, formatDoctorReport(report));
  return report.ok ? 0 : 1;
}

async function handleUpdate(args: string[], io: CliIO): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      scope: { type: 'string' },
      dir: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
  });

  if (values.help) {
    io.stdout(formatCommandHelp('update'));
    return 0;
  }

  const scope = parseScope(values.scope);
  const targetRoot = getScopeTargetRoot(scope, values.dir);
  const result = updateInstalled({
    targetRoot,
    scope,
    dryRun: Boolean(values['dry-run']),
    force: Boolean(values.force),
  });

  emitOutput(
    io,
    Boolean(values.json),
    result,
    formatOperationResult('update', result),
  );
  return result.ok ? 0 : 1;
}

async function handleUninstall(args: string[], io: CliIO): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      scope: { type: 'string' },
      dir: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      'keep-memory': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
  });

  if (values.help) {
    io.stdout(formatCommandHelp('uninstall'));
    return 0;
  }

  const scope = parseScope(values.scope);
  const targetRoot = getScopeTargetRoot(scope, values.dir);
  const result = uninstallProject({
    targetRoot,
    scope,
    dryRun: Boolean(values['dry-run']),
    keepMemory: Boolean(values['keep-memory']),
  });

  emitOutput(
    io,
    Boolean(values.json),
    result,
    formatOperationResult('uninstall', result),
  );
  return result.ok ? 0 : 1;
}

async function handleBenchmark(args: string[], io: CliIO): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      output: { type: 'string' },
      'no-exact': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
  });

  if (values.help) {
    io.stdout(formatCommandHelp('benchmark'));
    return 0;
  }

  const bench = await loadBenchmarksModule();
  const report = await bench.runBenchmarks({
    rootDir: getPackageRoot(),
    outputPath: values.output,
    includeExact: !values['no-exact'],
  });

  emitOutput(
    io,
    Boolean(values.json),
    report,
    bench.formatBenchmarkReport(report),
  );
  return report.summary.allRetentionPassed && report.summary.allSecurityPassed
    ? 0
    : 1;
}

async function handleMap(args: string[], io: CliIO): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      'max-files': { type: 'string' },
      depth: { type: 'string' },
      budget: { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: true,
  });

  if (values.help) {
    io.stdout(formatCommandHelp('map'));
    return 0;
  }

  const targetDir = positionals[0] ?? process.cwd();
  const utils = await loadUtilsModule();
  const result = utils.buildRepoMap(targetDir, {
    maxFiles: parsePositiveInt(values['max-files'], '--max-files'),
    depth: parsePositiveInt(values.depth, '--depth'),
    budget: parsePositiveInt(values.budget, '--budget'),
  });

  emitOutput(io, Boolean(values.json), result, result.text);
  return 0;
}

async function handleSelect(args: string[], io: CliIO): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      dir: { type: 'string' },
      'max-files': { type: 'string' },
      budget: { type: 'string' },
      changed: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: true,
  });

  if (values.help) {
    io.stdout(formatCommandHelp('select'));
    return 0;
  }

  const query = positionals.join(' ').trim();
  if (!query) {
    throw new Error('Missing required <query>. Usage: tautkit select "<query>"');
  }

  const utils = await loadUtilsModule();
  const result = utils.selectRelevantFiles(query, {
    dir: values.dir ?? process.cwd(),
    maxFiles: parsePositiveInt(values['max-files'], '--max-files'),
    budget: parsePositiveInt(values.budget, '--budget'),
    changed: Boolean(values.changed),
  });

  emitOutput(io, Boolean(values.json), result, result.text);
  return 0;
}

async function handleDiff(args: string[], io: CliIO): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      staged: { type: 'boolean', default: false },
      file: { type: 'string' },
      dir: { type: 'string' },
      'max-lines': { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
  });

  if (values.help) {
    io.stdout(formatCommandHelp('diff'));
    return 0;
  }

  const utils = await loadUtilsModule();
  const maxLines = parsePositiveInt(values['max-lines'], '--max-lines');
  const cwd = values.dir ? path.resolve(values.dir) : process.cwd();

  let rawDiff: string;
  if (values.file) {
    rawDiff = fs.readFileSync(path.resolve(values.file), 'utf8');
  } else {
    const stdinText = await readStdinIfPiped();
    if (stdinText !== null && stdinText.length > 0) {
      rawDiff = stdinText;
    } else {
      rawDiff = utils.getGitDiff({ staged: Boolean(values.staged), cwd });
    }
  }

  const result = utils.summarizeDiff(rawDiff, {
    maxLines,
    staged: Boolean(values.staged),
    cwd,
  });

  emitOutput(io, Boolean(values.json), result, result.text);
  return 0;
}

async function handleTrim(args: string[], io: CliIO): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      'max-lines': { type: 'string' },
      context: { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: true,
  });

  if (values.help) {
    io.stdout(formatCommandHelp('trim'));
    return 0;
  }

  let input: string | null = null;
  if (positionals[0]) {
    input = fs.readFileSync(path.resolve(positionals[0]), 'utf8');
  } else {
    input = await readStdinIfPiped();
  }

  if (input === null) {
    throw new Error('Provide a file path or pipe text via stdin. Usage: tautkit trim [file]');
  }

  const utils = await loadUtilsModule();
  const result = utils.trimLog(input, {
    maxLines: parsePositiveInt(values['max-lines'], '--max-lines'),
    contextLines: parsePositiveInt(values.context, '--context'),
  });

  emitOutput(io, Boolean(values.json), result, result.text);
  return 0;
}

async function handleFailures(args: string[], io: CliIO): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      'max-lines': { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: true,
  });

  if (values.help) {
    io.stdout(formatCommandHelp('failures'));
    return 0;
  }

  let input: string | null = null;
  if (positionals[0]) {
    input = fs.readFileSync(path.resolve(positionals[0]), 'utf8');
  } else {
    input = await readStdinIfPiped();
  }

  if (input === null) {
    throw new Error(
      'Provide a file path or pipe test output via stdin. Usage: tautkit failures [file]',
    );
  }

  const utils = await loadUtilsModule();
  const result = utils.extractTestFailures(input, {
    maxLines: parsePositiveInt(values['max-lines'], '--max-lines'),
  });

  emitOutput(io, Boolean(values.json), result, result.text);
  return 0;
}

async function handleDedup(args: string[], io: CliIO): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      'min-lines': { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: true,
  });

  if (values.help) {
    io.stdout(formatCommandHelp('dedup'));
    return 0;
  }

  let inputs: string[] | Array<{ label: string; content: string }>;
  if (positionals.length > 0) {
    inputs = [...positionals];
  } else {
    const stdinText = await readStdinIfPiped();
    if (stdinText === null) {
      throw new Error(
        'Provide one or more file paths or pipe input via stdin. Usage: tautkit dedup [files...]',
      );
    }
    inputs = [{ label: 'stdin', content: stdinText }];
  }

  const utils = await loadUtilsModule();
  const result = utils.detectDuplicates(inputs, {
    minLines: parsePositiveInt(values['min-lines'], '--min-lines'),
    cwd: process.cwd(),
  });

  emitOutput(io, Boolean(values.json), result, result.text);
  return 0;
}

async function handleBudget(args: string[], io: CliIO): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      limit: { type: 'string' },
      exact: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: true,
  });

  if (values.help) {
    io.stdout(formatCommandHelp('budget'));
    return 0;
  }

  let inputs: string[] | Array<{ label: string; content: string }>;
  if (positionals.length > 0) {
    inputs = [...positionals];
  } else {
    const stdinText = await readStdinIfPiped();
    if (stdinText === null) {
      throw new Error(
        'Provide one or more file paths or pipe text via stdin. Usage: tautkit budget [files...]',
      );
    }
    inputs = [{ label: 'stdin', content: stdinText }];
  }

  const utils = await loadUtilsModule();
  const result = await utils.estimateBudget(inputs, {
    limit: parsePositiveInt(values.limit, '--limit'),
    includeExact: Boolean(values.exact),
    cwd: process.cwd(),
  });

  emitOutput(
    io,
    Boolean(values.json),
    result,
    utils.formatBudgetReport(result),
  );
  return 0;
}

async function handleHandoff(args: string[], io: CliIO): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      dir: { type: 'string' },
      note: { type: 'string' },
      verify: { type: 'string' },
      'max-commits': { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
  });

  if (values.help) {
    io.stdout(formatCommandHelp('handoff'));
    return 0;
  }

  const utils = await loadUtilsModule();
  const result = utils.generateHandoff({
    dir: values.dir ?? process.cwd(),
    note: values.note,
    verifyCommand: values.verify,
    maxCommits: parsePositiveInt(values['max-commits'], '--max-commits'),
  });

  emitOutput(io, Boolean(values.json), result, result.markdown);
  return 0;
}

async function handleMemory(args: string[], io: CliIO): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      dir: { type: 'string' },
      title: { type: 'string' },
      tags: { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: true,
  });

  if (values.help || positionals.length === 0) {
    io.stdout(formatCommandHelp('memory'));
    return positionals.length === 0 && !values.help ? 1 : 0;
  }

  const subcommand = positionals[0];
  const rest = positionals.slice(1);
  const dir = values.dir ? path.resolve(values.dir) : process.cwd();
  const jsonMode = Boolean(values.json);
  const utils = await loadUtilsModule();

  switch (subcommand) {
    case 'add': {
      let title: string;
      let content: string;
      if (rest.length === 0) {
        throw new Error(
          'Missing memory content. Usage: tautkit memory add "<text>" [--title "<title>"]',
        );
      } else if (rest.length === 1) {
        content = rest[0].trim();
        title =
          values.title?.trim() ||
          (content.length > 60 ? `${content.slice(0, 57)}...` : content);
      } else {
        title = values.title?.trim() || rest[0].trim();
        content = values.title ? rest.join(' ').trim() : rest.slice(1).join(' ').trim();
      }
      const tags = values.tags
        ? values.tags
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean)
        : [];
      const entry = utils.addMemory(dir, { title, content, tags });
      emitOutput(
        io,
        jsonMode,
        { ok: true, action: 'add', entry },
        `Saved memory entry "${entry.id}": ${entry.title}`,
      );
      return 0;
    }

    case 'list': {
      const entries = utils.listMemory(dir);
      emitOutput(
        io,
        jsonMode,
        { ok: true, action: 'list', entries },
        utils.renderMemory(entries),
      );
      return 0;
    }

    case 'show': {
      const id = rest[0];
      if (!id) {
        throw new Error('Missing entry ID. Usage: tautkit memory show <id>');
      }
      const entry = utils.showMemory(dir, id);
      if (!entry) {
        const msg = `Memory entry "${id}" not found.`;
        emitOutput(io, jsonMode, { ok: false, action: 'show', message: msg }, msg);
        return 1;
      }
      emitOutput(
        io,
        jsonMode,
        { ok: true, action: 'show', entry },
        utils.renderMemory([entry]),
      );
      return 0;
    }

    case 'remove':
    case 'rm':
    case 'delete': {
      const id = rest[0];
      if (!id) {
        throw new Error('Missing entry ID. Usage: tautkit memory remove <id>');
      }
      const removed = utils.removeMemory(dir, id);
      const msg = removed
        ? `Removed memory entry "${id}".`
        : `Memory entry "${id}" not found.`;
      emitOutput(
        io,
        jsonMode,
        { ok: removed, action: 'remove', id, message: msg },
        msg,
      );
      return removed ? 0 : 1;
    }

    case 'clear': {
      const removedCount = utils.clearMemory(dir);
      const msg = `Cleared ${removedCount} project memory entry(ies).`;
      emitOutput(
        io,
        jsonMode,
        { ok: true, action: 'clear', removedCount, message: msg },
        msg,
      );
      return 0;
    }

    default:
      throw new Error(
        `Unknown memory subcommand "${subcommand}". Expected: add, list, show, remove, clear.`,
      );
  }
}

export async function runCli(
  argv: string[],
  io: CliIO = DEFAULT_IO,
): Promise<number> {
  if (argv.length === 0) {
    io.stdout(formatMainHelp());
    return 0;
  }

  const first = argv[0];
  if (first === '-h' || first === '--help' || first === 'help') {
    if (first === 'help' && argv[1]) {
      io.stdout(formatCommandHelp(argv[1]));
    } else {
      io.stdout(formatMainHelp());
    }
    return 0;
  }
  if (first === '-v' || first === '--version') {
    io.stdout(TOOLKIT_VERSION);
    return 0;
  }

  const rest = argv.slice(1);
  const jsonRequested = rest.includes('--json');

  try {
    switch (first) {
      case 'init':
        return await handleInit(rest, io);
      case 'install':
        return await handleInstall(rest, io);
      case 'list':
        return await handleList(rest, io);
      case 'status':
        return await handleStatus(rest, io);
      case 'doctor':
        return await handleDoctor(rest, io);
      case 'update':
        return await handleUpdate(rest, io);
      case 'uninstall':
        return await handleUninstall(rest, io);
      case 'benchmark':
        return await handleBenchmark(rest, io);
      case 'map':
        return await handleMap(rest, io);
      case 'select':
        return await handleSelect(rest, io);
      case 'diff':
        return await handleDiff(rest, io);
      case 'trim':
        return await handleTrim(rest, io);
      case 'failures':
        return await handleFailures(rest, io);
      case 'dedup':
        return await handleDedup(rest, io);
      case 'budget':
        return await handleBudget(rest, io);
      case 'handoff':
        return await handleHandoff(rest, io);
      case 'memory':
        return await handleMemory(rest, io);
      default: {
        const msg = `Unknown command "${first}". Run "tautkit --help" for usage.`;
        if (jsonRequested) {
          io.stdout(JSON.stringify({ ok: false, error: msg }, null, 2));
        } else {
          io.stderr(`Error: ${msg}`);
        }
        return 1;
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (jsonRequested) {
      io.stdout(JSON.stringify({ ok: false, error: message }, null, 2));
    } else {
      io.stderr(`Error: ${message}`);
    }
    return 1;
  }
}
