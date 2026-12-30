/**
 * AnchorEdit `apply` operation.
 *
 * Ported from AnchorEdit `src/apply.rs`: a single entry point that
 * performs a hash-verified replacement in two phases.
 *
 * 1. `read` locates the anchor and computes the scope hash.
 * 2. `write` re-reads the file, re-matches the anchor, and verifies the
 *    hash before writing.
 *
 * The second phase re-reads the file from scratch, so an external
 * process editing the file between the two reads is handled safely:
 * if the anchor disappeared or was duplicated, the write fails with
 * `NO_MATCH` / `MULTIPLE_MATCHES` instead of overwriting blindly,
 * and changes outside the anchor are preserved rather than clobbered.
 * (The scope hash itself is a function of the matched anchor bytes,
 * so it guards against a wrong expected hash, not against anchor
 * content changes.) Concurrency between pi tool calls is handled by
 * the extension layer (`withFileMutationQueue`).
 */

import { read, write } from "./anchorscope.ts";

export interface ApplyResult {
  /** Number of bytes written (length of the new file contents). */
  bytesWritten: number;
  /** Hash of the matched scope that was verified before writing. */
  scopeHash: string;
}

/**
 * Replace the unique occurrence of `anchor` in `filePath` with
 * `replacement`, verifying the file state before writing.
 */
export async function apply(
  filePath: string,
  anchor: Uint8Array,
  replacement: Uint8Array,
): Promise<ApplyResult> {
  const { scopeHash } = await read(filePath, anchor);
  return write(filePath, anchor, scopeHash, replacement);
}
