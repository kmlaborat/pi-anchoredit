# pi-anchoredit Specification

Version: v2 (TypeScript-only implementation)
Package version: 3.0.0
Status: Current

The key words "MUST", "MUST NOT", "SHOULD", and "MAY" in this document are to
be interpreted as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119).

---

## 1. Overview

**pi-anchoredit** is a pi coding agent extension that provides hash-verified,
targeted file editing. The implementation is **TypeScript only**: the editing
core in `src/core` re-implements the AnchorScope v2.0.0 read/write protocol
and the AnchorEdit `apply` operation natively, with no Rust binary or
external process dependency.

It exposes a single tool to the LLM:

| Tool | Use |
| :--- | :--- |
| `anchoredit_apply` | The only tool needed for file edits |

**Recommended workflow:** Use `anchoredit_apply` for all edits.

### 1.1 Relationship to the Rust reference implementations

The semantics of `src/core` follow AnchorScope v2.0.0 and AnchorEdit v2,
including:

- byte-level exact matching over all positions (overlapping matches count)
- uniqueness requirement (exactly one match)
- CRLF → LF normalization for matching and hashing only (in memory)
- `scope_hash` computed as xxh3_64 (seed 0, default secret) of the
  **normalized** matched scope, rendered as 16 lowercase hex characters
- strict `write` evaluation order (see §3.3)
- error codes and messages (see §4)

The xxh3_64 implementation is a pure-TypeScript port of the scalar
reference algorithm and is verified byte-identical against golden vectors
generated with the Rust `xxhash-rust` crate (see `tests/hash.test.ts`).

### 1.2 Versioning

The implementation generation ("v2") and the package release number are
independent. The package version (`package.json`) is a release number only;
the current release is 3.0.0. The v1 (Rust-binary) implementation is
preserved in Git history and tagged `v1-rust`.

---

## 2. Architecture

```
LLM Agent
  ↓ anchoredit_apply(file, anchor, content)
pi-anchoredit Extension  (extensions/anchoredit/index.ts)
  ↓ apply(filePath, anchorBytes, contentBytes)
Core (src/core, pi-independent)
  ├── apply      (src/core/apply.ts)
  │     ├── read   (src/core/anchorscope.ts)
  │     └── write  (src/core/anchorscope.ts)
  ├── matcher   (src/core/matcher.ts)  — normalization, matching, offset mapping
  ├── hash      (src/core/hash.ts)     — pure TS xxh3_64
  └── errors    (src/core/errors.ts)
  ↓
Source File
```

The extension is a thin adapter: it resolves the file path, serializes
access per file with `withFileMutationQueue`, encodes `anchor`/`content`
as UTF-8 bytes, and maps core errors to tool errors. All byte-level
matching, hashing, and writing is performed by the core. The core MUST NOT
import anything from pi or from the extension layer.

```
src/
  core/
    errors.ts       — AnchorEditError (codes: NO_MATCH, MULTIPLE_MATCHES,
                       HASH_MISMATCH, INVALID_HASH_FORMAT, IO_ERROR)
    hash.ts          — xxh3_64 / xxh3_64Hex
    matcher.ts       — normalizeLineEndings, findAll, matchAnchor, ...
    anchorscope.ts   — read / write
    apply.ts         — apply
    index.ts         — public core API
extensions/anchoredit/index.ts — pi adapter only
tests/                       — node:test suites (no runtime dependencies)
```

### 2.1 Testing and type checking

- `npm test` — Node built-in `node:test` suites covering the hash golden
  vectors, matcher, read/write, and apply.
- `npm run typecheck` — `tsc --noEmit` (strict).
- The package has **no runtime dependencies**. Runtime code imports only
  Node built-in modules (`node:fs`, `node:path`, `node:child_process`,
  `node:util`) plus the pi host API (`withFileMutationQueue`; the
  `ExtensionAPI` and `TSchema` imports are type-only and erased at
  runtime). Tool parameters are written as plain JSON Schema instead of
  TypeBox, which pi validates as JSON Schema regardless of the builder.
- TypeScript and `@types/node` are development-only (used by
  `npm run typecheck`); pi does not install `devDependencies`.
  Host-provided packages (`@earendil-works/pi-coding-agent`,
  `typebox`) are declared as `peerDependencies`.

---

## 3. Core Semantics (Normative)

### 3.1 Matching

1. The file MUST be valid UTF-8; otherwise `IO_ERROR: invalid UTF-8`.
   A leading BOM is data (not stripped).
2. CRLF sequences are normalized to LF **in memory only**, for both the
   file and the anchor. Lone CR bytes are not converted. The bytes on
   disk outside the matched scope are never normalized.
3. Matching is exact byte equality of the normalized forms. **Every**
   starting position is evaluated, including overlapping matches. There
   is no fuzzy matching, trimming, regex, or early termination.
4. The match MUST be unique:
   - zero matches (including an empty anchor) → `NO_MATCH`
   - more than one match → `MULTIPLE_MATCHES`
5. Normalized offsets MUST be mapped back to original-byte offsets via
   the normalization offset map, and the mapped slice MUST be
   re-normalized and compared against the normalized anchor as a sanity
   check (`IO_ERROR: verify_offset failed` otherwise; unreachable in
   practice).

### 3.2 Hash

`scope_hash` is `xxh3_64` of the **normalized matched scope**, rendered
as 16 lowercase hex characters. It is deterministic for identical byte
sequences and identical across the Rust reference and this implementation.

### 3.3 Read and write

`read(filePath, anchor)`:

1. Read the file (`IO_ERROR: file not found` / `permission denied` /
   `read failure`).
2. Validate UTF-8.
3. Match the anchor (see §3.1).
4. Return `{ scopeHash, content }` where `content` is the matched bytes
   in normalized (LF-only) form. The file MUST NOT be modified.

`write(filePath, anchor, expectedHash, replacement)`, in strict order:

1. Re-read the file from scratch and validate UTF-8.
2. Match the anchor (match-count errors take precedence over hash errors).
3. Validate `expectedHash` format: exactly 16 lowercase hex characters,
   otherwise `INVALID_HASH_FORMAT`.
4. Compute the scope hash; if it differs from `expectedHash`, return
   `HASH_MISMATCH` without writing.
5. Write `prefix + replacement + suffix`, where `prefix` and `suffix`
   are the original file bytes outside the matched range and
   `replacement` is written **as-is** (no normalization).

### 3.4 Apply

`apply(filePath, anchor, replacement)` performs two phases:

1. `read` to obtain the scope hash.
2. `write` with that hash, which re-reads, re-matches, and re-verifies
   before writing.

The second phase protects against an external process modifying the file
between the two reads: if the anchor disappeared or was duplicated, the
write fails with `NO_MATCH` / `MULTIPLE_MATCHES` instead of overwriting
blindly, and changes outside the anchor are preserved rather than
clobbered. (The scope hash is a function of the matched anchor bytes, so
it guards against a wrong expected hash, not against anchor content
changes.)

**Writes are in-place and NOT atomic.** The file is rewritten in place
(equivalent to `fs::write` in the Rust version). A crash or process kill
mid-write may leave a partial file. This is intentional v1 compatibility;
atomic write (temp file + rename) would change symlink/hardlink
behavior and is out of scope for v2.

---

## 4. Error Model

Errors are surfaced as `AnchorEditError` with a stable `code` and message:

| Error | Meaning |
| :--- | :--- |
| `NO_MATCH` | Zero occurrences of the anchor, or empty anchor |
| `MULTIPLE_MATCHES` | Anchor matches at more than one position |
| `HASH_MISMATCH` | Computed hash differs from the expected hash |
| `INVALID_HASH_FORMAT` | Expected hash is not 16 lowercase hex characters |
| `IO_ERROR: file not found` | Target file does not exist |
| `IO_ERROR: permission denied` | Insufficient file system permissions |
| `IO_ERROR: invalid UTF-8` | File content is not valid UTF-8 |
| `IO_ERROR: read failure` | File could not be read |
| `IO_ERROR: write failure` | File could not be written |
| `IO_ERROR: verify_offset failed` | Internal offset-mapping inconsistency |

The extension converts core errors to tool errors as
`anchoredit_apply: <core message>`, preserving the error code.

---

## 5. Extension API (Normative)

### 5.1 anchoredit_apply

The primary and only tool for all file edits. The LLM does not need to
manage `scope_hash`.

**Parameters:**

| Parameter | Type | Description |
| :--- | :--- | :--- |
| `file` | string | Path to the file to edit |
| `anchor` | string | Exact byte sequence to match. Must appear exactly once in the file. |
| `content` | string | Complete replacement for the matched anchor text. |

**Output on success:**

```
OK: written N bytes
```

`N` is the byte length of the new file contents.

**Error conditions:**

| Error | Cause | Agent action |
| :--- | :--- | :--- |
| `NO_MATCH` | anchor not found in file | Read the file and revise the anchor |
| `MULTIPLE_MATCHES` | anchor not unique | Use a longer anchor with more context |
| `HASH_MISMATCH` | expected hash did not match the scope | Retry anchoredit_apply |
| `IO_ERROR` | file not found, permission denied, invalid UTF-8, read/write failure | Check file path, permissions, and encoding |

### 5.2 Path Resolution

- Windows absolute paths (`C:\...`) pass through unchanged.
- A leading-`/` path (Git Bash / MSYS2 / Cygwin mount style) is first
  resolved against `ctx.cwd`; if the file exists there it is used.
  Only if it does not exist, and only on Windows, `cygpath -w` is tried
  (argument-based, no shell). If that fails, the original path is kept
  and the core reports its own `IO_ERROR`.
- Relative paths are resolved against the agent's current working
  directory (`ctx.cwd`).

### 5.3 File Mutation Safety

`anchoredit_apply` wraps the whole read-modify-write window in
`withFileMutationQueue` keyed by the resolved path, serializing
concurrent tool calls on the same file. This prevents interleaving
between pi tool calls; it does not protect against external processes
(that is what the two-phase `apply` in §3.4 is for).

### 5.4 Cancellation

If the tool call is aborted before execution starts, the extension
rejects with `anchoredit_apply: aborted`. Once the core starts reading
or writing, the abort signal is not propagated into the file operations
(Node's `fs/promises` does not accept an abort signal); the operation
completes or fails on its own.

---

## 6. Skill (Informative)

The `skills/anchoredit/SKILL.md` file provides LLM-facing guidance for
using this extension. It is loaded automatically by pi when the package
is installed.

### 6.1 When to Use anchoredit_apply

Use `anchoredit_apply` when line numbers are meaningless: the file is
minified, single-line, or generated/packed data, or the target is a
substring inside a long line (e.g. one value in a single-line JSON
blob). For ordinary multi-line code where the change aligns with
whole lines, prefer a line-anchored tool (e.g. hashline `replace`).

`anchoredit_apply` provides:

- Hash verification before writing
- Exact byte-level matching (no fuzzy replacement)
- Zero modification outside the matched scope
### 6.2 Choosing an Anchor

The anchor must be an exact byte sequence that appears **exactly once**
in the file.

Good anchors:

- A unique function signature with its opening brace
- A unique comment followed by the code below it
- A block of code that includes enough context to be unique

Bad anchors:

- A single common word (e.g. `width`) — causes `MULTIPLE_MATCHES`
- An empty string — causes `NO_MATCH`
- A string that does not exist in the file — causes `NO_MATCH`

If `MULTIPLE_MATCHES` is returned, widen the anchor to include more
surrounding context.

### 6.3 Constructing content

`content` is the **complete replacement** for the matched anchor text.

- The entire anchor is replaced by `content`
- Content outside the anchor is never modified
- The agent is responsible for correctness of the replacement
- `content` may be empty, which deletes the matched range

### 6.4 Error Handling

| Error | Action |
| :--- | :--- |
| `NO_MATCH` | Read the file, verify the anchor exists, revise |
| `MULTIPLE_MATCHES` | Add more surrounding context to the anchor |
| `HASH_MISMATCH` | File was modified concurrently — retry |
| `IO_ERROR` | Check file path, permissions, and UTF-8 encoding |

---

## 7. Non-Goals

- Anchor discovery or scope localization
- Multi-file operations
- Version history or snapshots
- Semantic understanding of file content
- AST parsing or language awareness
- Atomic writes (see §3.4)
- Binary (non-UTF-8) file editing

---

## 8. Guarantees

1. Every edit targets exactly one uniquely identified scope.
2. No edit is applied when the re-read file no longer contains exactly
   one matching anchor.
3. Zero modification occurs outside the matched anchor scope; prefix
   and suffix bytes (including CRLF) are preserved exactly.
4. File mutation is serialized per file path within pi tool calls.
5. Hashes are byte-identical to AnchorScope v2.0.0 / AnchorEdit v2.

---

## 9. References

- AnchorScope v2.0.0 (Rust reference): https://github.com/kmlaborat/AnchorScope
- AnchorEdit v2 (Rust reference): https://github.com/kmlaborat/AnchorEdit
- xxHash reference implementation: https://github.com/Cyan4973/xxHash
