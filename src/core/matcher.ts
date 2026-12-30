/**
 * Byte-level exact matching with CRLF normalization for matching only.
 *
 * Ported from AnchorScope v2.0.0 (`src/matcher.rs`):
 *
 * - Normalization (CRLF -> LF) happens in memory, for matching and
 *   hashing only. The file bytes on disk are never normalized.
 * - Matching is exact byte equality; every starting position is
 *   evaluated, so overlapping matches are all reported.
 * - A match must be unique: zero matches -> NO_MATCH, more than one ->
 *   MULTIPLE_MATCHES.
 * - Offsets found in the normalized view are mapped back to offsets in
 *   the original file, and the mapped slice is re-normalized and compared
 *   against the normalized anchor as a sanity check.
 */

import { AnchorEditError } from "./errors.ts";

export interface MatchRange {
  /** Start offset in the (normalized) haystack. */
  start: number;
  /** End offset (exclusive) in the (normalized) haystack. */
  end: number;
}

export interface NormalizedData {
  normalized: Uint8Array;
  /** offsetMap[i] = offset in the original bytes of normalized[i]. */
  offsetMap: number[];
}

const CR = 0x0d;
const LF = 0x0a;

/**
 * Normalize CRLF sequences to LF, recording where each normalized byte
 * came from. Lone CR bytes are preserved as-is.
 */
export function normalizeLineEndings(input: Uint8Array): NormalizedData {
  const normalized: number[] = [];
  const offsetMap: number[] = [];
  let i = 0;
  while (i < input.length) {
    if (input[i] === CR && i + 1 < input.length && input[i + 1] === LF) {
      normalized.push(LF);
      offsetMap.push(i);
      i += 2;
    } else {
      normalized.push(input[i]);
      offsetMap.push(i);
      i += 1;
    }
  }
  return { normalized: new Uint8Array(normalized), offsetMap };
}

/**
 * Find all occurrences of `needle` in `haystack` (exact byte equality,
 * overlapping matches included). An empty needle matches nothing.
 */
export function findAll(haystack: Uint8Array, needle: Uint8Array): MatchRange[] {
  if (needle.length === 0 || needle.length > haystack.length) {
    return [];
  }
  const haystackBuffer = Buffer.isBuffer(haystack) ? haystack : Buffer.from(haystack);
  const needleBuffer = Buffer.isBuffer(needle) ? needle : Buffer.from(needle);
  const matches: MatchRange[] = [];
  let searchFrom = 0;
  for (;;) {
    const pos = haystackBuffer.indexOf(needleBuffer, searchFrom);
    if (pos === -1) break;
    matches.push({ start: pos, end: pos + needle.length });
    // Advance by one byte so overlapping matches are detected.
    searchFrom = pos + 1;
  }
  return matches;
}

/**
 * Map a range in normalized coordinates back to original-byte offsets.
 */
export function resolveMatch(
  normalizedStart: number,
  normalizedEnd: number,
  offsetMap: number[],
  normalizedLength: number,
): { start: number; end: number } {
  const start = offsetMap[normalizedStart];
  const end =
    normalizedEnd >= normalizedLength
      ? offsetMap[offsetMap.length - 1] + 1
      : offsetMap[normalizedEnd];
  return { start, end };
}

/**
 * Verify that re-normalizing `original[start..end]` reproduces
 * `normalizedMatch` exactly. This guards the offset mapping.
 */
export function verifyOffset(
  original: Uint8Array,
  start: number,
  end: number,
  normalizedMatch: Uint8Array,
): boolean {
  const slice = original.subarray(start, end);
  const { normalized } = normalizeLineEndings(slice);
  if (normalized.length !== normalizedMatch.length) return false;
  for (let i = 0; i < normalized.length; i++) {
    if (normalized[i] !== normalizedMatch[i]) return false;
  }
  return true;
}

export interface ResolvedMatch {
  /** The normalized anchor bytes that were matched. */
  normalizedAnchor: Uint8Array;
  /** Match offsets in the original (non-normalized) file. */
  originalStart: number;
  originalEnd: number;
}

/**
 * Match `anchor` against `originalBytes` and return the unique match
 * resolved to original-byte offsets.
 *
 * @throws AnchorEditError NO_MATCH when there is no match (including an
 *         empty anchor)
 * @throws AnchorEditError MULTIPLE_MATCHES when there is more than one
 * @throws AnchorEditError IO_ERROR when offset verification fails
 */
export function matchAnchor(
  originalBytes: Uint8Array,
  anchor: Uint8Array,
): ResolvedMatch {
  const { normalized, offsetMap } = normalizeLineEndings(originalBytes);
  const normalizedAnchor = normalizeLineEndings(anchor).normalized;

  const matches = findAll(normalized, normalizedAnchor);
  if (matches.length === 0) {
    throw AnchorEditError.noMatch();
  }
  if (matches.length > 1) {
    throw AnchorEditError.multipleMatches();
  }

  const match = matches[0];
  const { start, end } = resolveMatch(
    match.start,
    match.end,
    offsetMap,
    normalized.length,
  );

  if (!verifyOffset(originalBytes, start, end, normalizedAnchor)) {
    throw AnchorEditError.io("verify_offset failed");
  }

  return { normalizedAnchor, originalStart: start, originalEnd: end };
}
