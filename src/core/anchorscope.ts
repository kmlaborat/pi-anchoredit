/**
 * AnchorScope v2.0.0-compatible read / write primitives.
 *
 * Ported from AnchorScope `src/lib.rs`:
 *
 * - `read` matches an anchor in the file, returns the xxh3_64 hash of the
 *   *normalized* matched scope and the matched (normalized) bytes. The
 *   source file is never modified.
 * - `write` re-reads the file from scratch, matches the anchor, validates
 *   the expected hash format, verifies the hash, and only then replaces
 *   the matched byte range. Evaluation order is strict (see SPEC):
 *   read -> UTF-8 validation -> match -> hash format -> hash compare -> write.
 * - The replacement is written as-is (no normalization) and only the
 *   matched byte range in the original file is replaced; prefix and suffix
 *   bytes are preserved exactly.
 * - Writes are in-place (equivalent to `fs::write` in the Rust version):
 *   they are NOT atomic. A crash mid-write may leave a partial file.
 */

import { readFile, writeFile } from "node:fs/promises";
import { AnchorEditError } from "./errors.ts";
import { xxh3_64Hex } from "./hash.ts";
import { matchAnchor } from "./matcher.ts";

const HASH_FORMAT = /^[0-9a-f]{16}$/;

export interface ReadResult {
  /** xxh3_64 hash of the normalized matched scope, 16 lowercase hex chars. */
  scopeHash: string;
  /** Matched bytes, in normalized (LF-only) form. */
  content: Uint8Array;
}

export interface WriteResult {
  /** Number of bytes written (length of the new file contents). */
  bytesWritten: number;
  /** Hash of the matched scope that was verified before writing. */
  scopeHash: string;
}

interface NodeFsError {
  code?: string;
}

function isPermissionError(error: unknown): boolean {
  const code = (error as NodeFsError | null)?.code;
  return code === "EACCES" || code === "EPERM";
}

async function readFileBytes(filePath: string): Promise<Buffer> {
  try {
    return await readFile(filePath);
  } catch (error) {
    const code = (error as NodeFsError | null)?.code;
    if (code === "ENOENT") throw AnchorEditError.io("file not found");
    if (isPermissionError(error)) throw AnchorEditError.io("permission denied");
    throw AnchorEditError.io("read failure");
  }
}

/**
 * Validate that `bytes` is well-formed UTF-8. The decoded string is
 * discarded: matching and hashing operate on bytes, not on the decoded
 * form. `ignoreBOM: true` keeps a leading BOM as data instead of
 * stripping it, matching Rust's `std::str::from_utf8` behavior.
 */
function assertValidUtf8(bytes: Uint8Array): void {
  try {
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw AnchorEditError.io("invalid UTF-8");
  }
}

/** Locate `anchor` in `filePath` and return its hash and normalized content. */
export async function read(
  filePath: string,
  anchor: Uint8Array,
): Promise<ReadResult> {
  const original = await readFileBytes(filePath);
  assertValidUtf8(original);
  const matched = matchAnchor(original, anchor);
  return {
    scopeHash: xxh3_64Hex(matched.normalizedAnchor),
    content: matched.normalizedAnchor,
  };
}

/**
 * Replace the unique occurrence of `anchor` in `filePath` with
 * `replacement`, but only if the current scope hash equals
 * `expectedHash` (obtained from a prior {@link read}).
 */
export async function write(
  filePath: string,
  anchor: Uint8Array,
  expectedHash: string,
  replacement: Uint8Array,
): Promise<WriteResult> {
  // Re-read from scratch: the file may have changed since the read
  // that produced expectedHash.
  const original = await readFileBytes(filePath);
  assertValidUtf8(original);
  const matched = matchAnchor(original, anchor);

  if (!HASH_FORMAT.test(expectedHash)) {
    throw AnchorEditError.invalidHashFormat();
  }
  const actualHash = xxh3_64Hex(matched.normalizedAnchor);
  if (actualHash !== expectedHash) {
    throw AnchorEditError.hashMismatch();
  }

  const newContent = Buffer.concat([
    original.subarray(0, matched.originalStart),
    Buffer.from(replacement),
    original.subarray(matched.originalEnd),
  ]);

  try {
    await writeFile(filePath, newContent);
  } catch (error) {
    if (isPermissionError(error)) throw AnchorEditError.io("permission denied");
    throw AnchorEditError.io("write failure");
  }

  return { bytesWritten: newContent.length, scopeHash: actualHash };
}
