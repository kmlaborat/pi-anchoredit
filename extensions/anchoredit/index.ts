/**
 * AnchorEdit Extension for pi (v2: TypeScript-only).
 *
 * Registers `anchoredit_apply`, a single high-level tool for hash-verified
 * targeted file editing. The edit itself is performed by the pi-independent
 * core in `src/core` (AnchorScope-compatible read/write + AnchorEdit
 * apply); this file only adapts the pi tool interface to that core.
 * No external binary is required.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import { withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { apply, isAnchorEditError } from "../../src/core/index.ts";

const execFileAsync = promisify(execFile);
const textEncoder = new TextEncoder();

/**
 * Resolve a tool-supplied file path to the path the core should use.
 *
 * On Windows, paths like "/tmp/file.rs" (Git Bash / Cygwin / MSYS2 mount
 * style) are not understood natively: Node resolves them as "C:\tmp\..."
 * instead of the bash-mount temp directory. Strategy:
 * 1. A Windows absolute path (C:\...) passes through unchanged.
 * 2. A leading "/" path is first resolved against `cwd`; if the file
 *    exists there it is used as-is. Only when it does not exist, and only
 *    on Windows, `cygpath -w` translates the mount prefix (e.g. /tmp ->
 *    the real temp directory). The call is argument-based (no shell), so
 *    no quoting is needed.
 * 3. Relative paths resolve against `cwd`.
 * 4. If nothing resolves to an existing file, the original path is kept
 *    so the core reports its own IO_ERROR.
 */
async function resolveFilePath(file: string, cwd: string): Promise<string> {
  if (process.platform === "win32" && /^[a-zA-Z]:[\\/]/.test(file)) {
    return file;
  }

  if (file.startsWith("/")) {
    const native = resolve(cwd, file);
    if (existsSync(native)) {
      return native;
    }
    if (process.platform === "win32") {
      try {
        const { stdout } = await execFileAsync("cygpath", ["-w", file]);
        const converted = stdout.trim();
        if (converted) {
          return converted;
        }
      } catch {
        // cygpath unavailable — fall through to the original path.
      }
    }
    return file;
  }

  return resolve(cwd, file);
}

export default function (pi: ExtensionAPI) {
  // ---------------------------------------------------------------------------
  // Tool: anchoredit_apply
  // ---------------------------------------------------------------------------
  pi.registerTool({
    name: "anchoredit_apply",
    label: "AnchorEdit Apply",
    description:
      "Apply a hash-verified, targeted edit to a file using an exact anchor string. This is the primary tool for all file edits. Internally verifies the file state before writing and guarantees zero modification outside the matched scope.",
    promptSnippet:
      "Apply a precise, hash-verified edit to a specific part of a file",
    promptGuidelines: [
      "Use anchoredit_apply when the edit is inside a long line, or the file has no meaningful line structure (minified, single-line JSON/config, generated or packed data). For ordinary whole-line edits in multi-line code, prefer a line-anchored tool (e.g. hashline replace).",
      "anchor must be an exact byte sequence that appears exactly once in the file.",
      "content is the complete replacement for the matched anchor text.",
      "If NO_MATCH is returned, the anchor does not exist in the file — read the file and revise the anchor.",
      "If MULTIPLE_MATCHES is returned, the anchor is not unique — use a longer anchor with more context.",
    ],
    // Plain JSON Schema. Pi validates tool arguments as JSON Schema
    // regardless of which library built the schema, so no TypeBox
    // runtime dependency is needed. (TSchema is imported type-only.)
    parameters: {
      type: "object",
      properties: {
        file: {
          type: "string",
          description: "Path to the file to edit",
        },
        anchor: {
          type: "string",
          description: "Exact text to match in the file. Must appear exactly once.",
        },
        content: {
          type: "string",
          description: "Complete replacement for the matched anchor text.",
        },
      },
      required: ["file", "anchor", "content"],
    } as unknown as TSchema,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      // params is typed via the JSON Schema cast above; narrow it here.
      const { file, anchor, content } = params as {
        file: string;
        anchor: string;
        content: string;
      };
      if (signal?.aborted) {
        throw new Error("anchoredit_apply: aborted");
      }

      const filePath = await resolveFilePath(file, ctx.cwd);

      // Queue the whole read-modify-write window on the target path so
      // concurrent pi tool calls cannot interleave on the same file.
      return withFileMutationQueue(filePath, async () => {
        try {
          const result = await apply(
            filePath,
            textEncoder.encode(anchor),
            textEncoder.encode(content),
          );
          return {
            content: [
              { type: "text", text: `OK: written ${result.bytesWritten} bytes` },
            ],
            details: {},
          };
        } catch (error) {
          if (isAnchorEditError(error)) {
            // Preserve the core error code (NO_MATCH, MULTIPLE_MATCHES,
            // HASH_MISMATCH, IO_ERROR: ...) in the tool error message.
            throw new Error(`anchoredit_apply: ${error.message}`);
          }
          throw error;
        }
      });
    },
  });
}
