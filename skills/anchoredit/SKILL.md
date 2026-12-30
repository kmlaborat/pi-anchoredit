---
name: anchoredit
description: "Byte-level, hash-verified file editing with anchoredit_apply for targets where line numbers are meaningless: minified or single-line files, large single-line JSON/config blobs, generated or packed data, and edits inside a long line. Prefer line-anchored tools (e.g. hashline replace) for ordinary multi-line code where the edit aligns with whole lines."
---

# anchoredit

`anchoredit_apply` edits a file by an exact byte-sequence anchor (not by
line number). It verifies the file state before writing and guarantees
zero modification outside the matched scope.

## When to Use anchoredit (instead of line-anchored tools)

Line-anchored tools (e.g. hashline `replace`) work well when edits align
with whole lines. Use `anchoredit_apply` instead when line structure
does not describe the edit:

- **No meaningful line structure** — the file is a single line, or
  lines are minified/generated/packed data, so line numbers are
  meaningless.
- **The target is inside a long line** — e.g. one value inside a
  10 KB single-line JSON blob. A line-based replace would have to
  reproduce the whole line; anchoredit replaces only the substring.
- **The anchor is a unique byte sequence** but surrounding line
  context is not a useful unit (inline structures, serialized formats).

For ordinary multi-line source code where the change aligns with whole
lines, prefer the line-anchored tool. Use `anchoredit_apply` only for
the cases above.

## Core Concept

```
anchor = the exact text you want to replace
content = the new text that replaces it
```

The anchor must appear **exactly once** in the file.
The entire anchor is replaced by content.
Nothing outside the anchor is touched.
CRLF line endings are normalized for matching only; bytes outside the
anchor are preserved exactly as they are on disk.

## Primary Tool: anchoredit_apply

```
anchoredit_apply(
  file: path to the file,
  anchor: exact text to match (must be unique in the file),
  content: complete replacement for the matched text
)
```

### Example

File contains:
```rust
fn calculate_area(width: f64, height: f64) -> f64 {
    width * height
}
```
To add validation:
```
anchoredit_apply(
  file: "src/calculator.rs",
  anchor: "fn calculate_area(width: f64, height: f64) -> f64 {\n    width * height\n}",
  content: "fn calculate_area(width: f64, height: f64) -> f64 {\n    if width < 0.0 || height < 0.0 {\n        return 0.0;\n    }\n    width * height\n}"
)
```

## Choosing a Good Anchor

The anchor must be **unique** in the file. If in doubt, use a longer anchor
that includes more surrounding context.

**Good anchors:**
- A unique function signature with its opening brace
- A unique comment followed by code
- A block large enough to be unmistakable

**Bad anchors:**
- A single common word → causes MULTIPLE_MATCHES
- A string that doesn't exist → causes NO_MATCH
- An empty string → causes NO_MATCH

## Error Handling

| Error | Cause | Action |
| :--- | :--- | :--- |
| `NO_MATCH` | anchor not found in file | Read the file, verify anchor exists, revise |
| `MULTIPLE_MATCHES` | anchor appears more than once | Use a longer, more specific anchor |
| `HASH_MISMATCH` | file state did not match the expected scope hash | Retry anchoredit_apply |
| `IO_ERROR` | file not found, permission denied, invalid UTF-8, or read/write failure | Check file path and encoding |

## Anti-Patterns

- **Don't** use a short or common string as anchor (e.g., a single variable name)
- **Don't** modify anchor between attempts — revise it based on the error
- **Don't** use anchoredit_apply for ordinary whole-line edits in
  multi-line code when a line-anchored tool fits — use the line-based
  tool instead

## References

- Specification: [docs/SPEC.md](../../docs/SPEC.md)
