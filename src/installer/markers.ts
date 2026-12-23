import { MARKER_END, MARKER_START } from '../config/constants.js';
import { detectEol, normalizeLineEndings } from './fs-utils.js';

export interface MarkerValidation {
  valid: boolean;
  count: number;
  startIndex: number;
  endIndex: number;
  error?: string;
}

export interface MarkerMergeResult {
  content: string;
  changed: boolean;
  mode: 'created' | 'appended' | 'updated';
}

export interface MarkerRemoveResult {
  content: string;
  removed: boolean;
  emptyAfterRemoval: boolean;
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let idx = 0;
  while (true) {
    const found = haystack.indexOf(needle, idx);
    if (found === -1) {
      break;
    }
    count += 1;
    idx = found + needle.length;
  }
  return count;
}

/**
 * Validates TautKit marker integrity in a text file.
 * Valid states: 0 blocks (unmerged) or 1 well-formed start..end block.
 */
export function validateMarkerBlock(content: string): MarkerValidation {
  const startCount = countOccurrences(content, MARKER_START);
  const endCount = countOccurrences(content, MARKER_END);

  if (startCount === 0 && endCount === 0) {
    return { valid: true, count: 0, startIndex: -1, endIndex: -1 };
  }

  if (startCount !== 1 || endCount !== 1) {
    return {
      valid: false,
      count: Math.max(startCount, endCount),
      startIndex: content.indexOf(MARKER_START),
      endIndex: content.indexOf(MARKER_END),
      error: `Malformed TautKit marker block: found ${startCount} start marker(s) and ${endCount} end marker(s).`,
    };
  }

  const startIndex = content.indexOf(MARKER_START);
  const endIndex = content.indexOf(MARKER_END);

  if (endIndex < startIndex) {
    return {
      valid: false,
      count: 1,
      startIndex,
      endIndex,
      error: `Malformed TautKit marker block: "${MARKER_END}" appears before "${MARKER_START}".`,
    };
  }

  return {
    valid: true,
    count: 1,
    startIndex,
    endIndex: endIndex + MARKER_END.length,
  };
}

export function hasMarkerBlock(content: string): boolean {
  const check = validateMarkerBlock(content);
  return check.valid && check.count === 1;
}

/**
 * Safely inserts or updates a TautKit marker block without altering any user content outside markers.
 */
export function mergeMarkerBlock(
  existingContent: string | null,
  blockBody: string,
  options?: { prefixWhenCreating?: string },
): MarkerMergeResult {
  const trimmedBody = blockBody.trim();

  if (existingContent === null) {
    const prefix = options?.prefixWhenCreating ?? '';
    const wrapped = `${MARKER_START}\n${trimmedBody}\n${MARKER_END}\n`;
    const created = `${prefix}${wrapped}`;
    return {
      content: created,
      changed: true,
      mode: 'created',
    };
  }

  const validation = validateMarkerBlock(existingContent);
  if (!validation.valid) {
    throw new Error(validation.error ?? 'Malformed TautKit marker block.');
  }

  const eol = detectEol(existingContent);
  const normalizedBody = normalizeLineEndings(trimmedBody, eol);
  const wrappedBlock = `${MARKER_START}${eol}${normalizedBody}${eol}${MARKER_END}`;

  if (validation.count === 1) {
    const before = existingContent.slice(0, validation.startIndex);
    const after = existingContent.slice(validation.endIndex);
    const updated = `${before}${wrappedBlock}${after}`;
    return {
      content: updated,
      changed: updated !== existingContent,
      mode: 'updated',
    };
  }

  // Append cleanly while preserving every byte of existingContent
  if (existingContent.length === 0) {
    return {
      content: `${wrappedBlock}${eol}`,
      changed: true,
      mode: 'appended',
    };
  }

  let separator: string;
  if (existingContent.endsWith(`${eol}${eol}`)) {
    separator = '';
  } else if (existingContent.endsWith(eol)) {
    separator = eol;
  } else {
    separator = `${eol}${eol}`;
  }

  const appended = `${existingContent}${separator}${wrappedBlock}${eol}`;
  return {
    content: appended,
    changed: true,
    mode: 'appended',
  };
}

/**
 * Removes ONLY the TautKit marker block (and its immediate surrounding blank separator)
 * while preserving all user-authored text outside the markers.
 */
export function removeMarkerBlock(content: string): MarkerRemoveResult {
  const validation = validateMarkerBlock(content);
  if (!validation.valid) {
    throw new Error(validation.error ?? 'Malformed TautKit marker block.');
  }
  if (validation.count === 0) {
    return {
      content,
      removed: false,
      emptyAfterRemoval: content.trim().length === 0,
    };
  }

  const eol = detectEol(content);
  let before = content.slice(0, validation.startIndex);
  let after = content.slice(validation.endIndex);

  // Consume one trailing newline right after MARKER_END if present
  if (after.startsWith(eol)) {
    after = after.slice(eol.length);
  } else if (after.startsWith('\n')) {
    after = after.slice(1);
  }

  // Trim separator blank lines immediately preceding the block when block was at the end
  if (after.length === 0) {
    while (before.endsWith(`${eol}${eol}`)) {
      before = before.slice(0, -eol.length);
    }
  } else if (before.endsWith(`${eol}${eol}`) && after.startsWith(eol)) {
    after = after.slice(eol.length);
  }

  const result = `${before}${after}`;
  return {
    content: result,
    removed: true,
    emptyAfterRemoval: result.trim().length === 0,
  };
}
