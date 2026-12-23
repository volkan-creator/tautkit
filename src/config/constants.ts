import type { PlatformId, TautKitConfig } from '../types.js';

export const TOOLKIT_NAME = 'TautKit';
export const TOOLKIT_VERSION = '0.1.0';

export const MARKER_START = '<!-- tautkit:start -->';
export const MARKER_END = '<!-- tautkit:end -->';

export const STATE_DIR_NAME = '.tautkit';
export const MANIFEST_FILENAME = 'manifest.json';
export const BACKUPS_DIR_NAME = 'backups';
export const MEMORY_FILENAME = 'memory.json';
export const CONFIG_FILENAME = 'config.json';

export const VALID_SKILL_ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

export const VALID_PLATFORM_IDS: readonly PlatformId[] = [
  'agents',
  'claude',
  'codex',
  'antigravity',
  'cursor',
  'gemini',
  'copilot',
  'windsurf',
] as const;

export const DEFAULT_CONFIG: TautKitConfig = {
  schemaVersion: 1,
  defaultScope: 'local',
  defaultTier: 'core',
  contextOverheadWarnBytes: 24576,
  contextOverheadWarnTokens: 6000,
};
