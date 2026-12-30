import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { read, write } from "../src/core/anchorscope.ts";
import { AnchorEditError } from "../src/core/errors.ts";
import { xxh3_64Hex } from "../src/core/hash.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "anchoredit-test-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function makeFile(name: string, content: string | Uint8Array): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, content);
  return path;
}

function assertAnchorError(
  error: unknown,
  code: AnchorEditError["code"],
  message?: string,
): boolean {
  if (!(error instanceof AnchorEditError)) return false;
  if (error.code !== code) return false;
  return message === undefined || error.message === message;
}

describe("read", () => {
  it("returns the scope hash and normalized matched content", async () => {
    const path = await makeFile("a.txt", "prefix\r\nTARGET\r\nsuffix");
    const result = await read(path, enc.encode("TARGET"));
    assert.equal(result.scopeHash, xxh3_64Hex(enc.encode("TARGET")));
    assert.deepEqual(result.content, enc.encode("TARGET"));
  });

  it("hashes the normalized (LF) form of a CRLF anchor", async () => {
    const path = await makeFile("a.txt", "a\r\nb\r\nc");
    const result = await read(path, enc.encode("a\r\nb"));
    assert.equal(result.scopeHash, xxh3_64Hex(enc.encode("a\nb")));
    assert.deepEqual(result.content, enc.encode("a\nb"));
  });

  it("does not modify the file", async () => {
    const path = await makeFile("a.txt", "keep me");
    await read(path, enc.encode("keep"));
    assert.equal(dec.decode(await readFile(path)), "keep me");
  });

  it("throws NO_MATCH when the anchor is absent", async () => {
    const path = await makeFile("a.txt", "hello");
    await assert.rejects(
      read(path, enc.encode("missing")),
      (error: unknown) => assertAnchorError(error, "NO_MATCH", "NO_MATCH"),
    );
  });

  it("throws MULTIPLE_MATCHES when the anchor repeats", async () => {
    const path = await makeFile("a.txt", "x x x");
    await assert.rejects(
      read(path, enc.encode("x")),
      (error: unknown) =>
        assertAnchorError(error, "MULTIPLE_MATCHES", "MULTIPLE_MATCHES"),
    );
  });

  it("throws IO_ERROR: file not found for a missing file", async () => {
    await assert.rejects(
      read(join(dir, "nope.txt"), enc.encode("x")),
      (error: unknown) =>
        assertAnchorError(error, "IO_ERROR", "IO_ERROR: file not found"),
    );
  });

  it("throws IO_ERROR: invalid UTF-8 for non-UTF-8 bytes", async () => {
    const path = await makeFile("a.txt", new Uint8Array([0xff, 0xfe, 0xfd]));
    await assert.rejects(
      read(path, enc.encode("x")),
      (error: unknown) =>
        assertAnchorError(error, "IO_ERROR", "IO_ERROR: invalid UTF-8"),
    );
  });

  it("accepts a BOM as data (UTF-8, not stripped)", async () => {
    const path = await makeFile(
      "a.txt",
      new Uint8Array([0xef, 0xbb, 0xbf, 0x78]),
    );
    const result = await read(path, new Uint8Array([0xef, 0xbb, 0xbf, 0x78]));
    assert.equal(result.scopeHash, xxh3_64Hex(new Uint8Array([0xef, 0xbb, 0xbf, 0x78])));
  });
});

describe("write", () => {
  it("replaces only the matched range and reports bytes written", async () => {
    const path = await makeFile("a.txt", "pre OLD post");
    const { scopeHash } = await read(path, enc.encode("OLD"));
    const result = await write(path, enc.encode("OLD"), scopeHash, enc.encode("NEW"));
    assert.equal(dec.decode(await readFile(path)), "pre NEW post");
    assert.equal(result.bytesWritten, Buffer.byteLength("pre NEW post"));
    assert.equal(result.scopeHash, scopeHash);
  });

  it("preserves CRLF bytes outside the matched scope", async () => {
    const path = await makeFile("a.txt", "line1\r\nTARGET\r\nline3\r\n");
    const { scopeHash } = await read(path, enc.encode("TARGET"));
    await write(path, enc.encode("TARGET"), scopeHash, enc.encode("REPLACED"));
    assert.deepEqual(
      await readFile(path),
      Buffer.from("line1\r\nREPLACED\r\nline3\r\n"),
    );
  });

  it("writes the replacement as-is (CRLF replacement stays CRLF)", async () => {
    const path = await makeFile("a.txt", "A\nB");
    const { scopeHash } = await read(path, enc.encode("A\nB"));
    await write(path, enc.encode("A\nB"), scopeHash, enc.encode("X\r\nY"));
    assert.deepEqual(await readFile(path), Buffer.from("X\r\nY"));
  });

  it("supports an empty replacement (deletion)", async () => {
    const path = await makeFile("a.txt", "keep REMOVE keep");
    const { scopeHash } = await read(path, enc.encode("REMOVE"));
    await write(path, enc.encode("REMOVE"), scopeHash, new Uint8Array([]));
    assert.equal(dec.decode(await readFile(path)), "keep  keep");
  });

  it("throws HASH_MISMATCH when the expected hash does not match the scope", async () => {
    const path = await makeFile("a.txt", "pre OLD post");
    const { scopeHash } = await read(path, enc.encode("OLD"));
    // A well-formed but wrong hash (flip the last hex digit).
    const wrongHash =
      scopeHash.slice(0, -1) + (scopeHash.endsWith("0") ? "1" : "0");
    await assert.rejects(
      write(path, enc.encode("OLD"), wrongHash, enc.encode("NEW")),
      (error: unknown) =>
        assertAnchorError(error, "HASH_MISMATCH", "HASH_MISMATCH"),
    );
    // The file must be left untouched.
    assert.equal(dec.decode(await readFile(path)), "pre OLD post");
  });

  it("preserves external changes outside the anchor made between read and write", async () => {
    const path = await makeFile("a.txt", "pre OLD post");
    const { scopeHash } = await read(path, enc.encode("OLD"));
    // External process edits only the suffix; the anchor is unchanged.
    await writeFile(path, "pre OLD post (external edit)");
    await write(path, enc.encode("OLD"), scopeHash, enc.encode("NEW"));
    assert.equal(
      dec.decode(await readFile(path)),
      "pre NEW post (external edit)",
    );
  });

  it("throws NO_MATCH when the anchor vanished between read and write", async () => {
    const path = await makeFile("a.txt", "pre OLD post");
    const { scopeHash } = await read(path, enc.encode("OLD"));
    await writeFile(path, "pre GONE post");
    await assert.rejects(
      write(path, enc.encode("OLD"), scopeHash, enc.encode("NEW")),
      (error: unknown) => assertAnchorError(error, "NO_MATCH", "NO_MATCH"),
    );
  });

  it("throws INVALID_HASH_FORMAT for malformed hashes (checked after matching)", async () => {
    const path = await makeFile("a.txt", "pre OLD post");
    for (const bad of ["", "xyz", "ABCDEF0123456789", "0123456789abcde", "0123456789abcdef0", "0123456789abcdeg"]) {
      await assert.rejects(
        write(path, enc.encode("OLD"), bad, enc.encode("NEW")),
        (error: unknown) =>
          assertAnchorError(error, "INVALID_HASH_FORMAT", "INVALID_HASH_FORMAT"),
        `expected INVALID_HASH_FORMAT for ${JSON.stringify(bad)}`,
      );
    }
  });

  it("returns a match-count error before hash-format validation", async () => {
    const path = await makeFile("a.txt", "pre OLD post");
    // Anchor absent AND hash malformed: NO_MATCH wins (strict evaluation order).
    await assert.rejects(
      write(path, enc.encode("missing"), "not-a-hash", enc.encode("NEW")),
      (error: unknown) => assertAnchorError(error, "NO_MATCH", "NO_MATCH"),
    );
  });

  it("throws IO_ERROR: file not found for a missing file", async () => {
    await assert.rejects(
      write(join(dir, "nope.txt"), enc.encode("x"), "0000000000000000", enc.encode("y")),
      (error: unknown) =>
        assertAnchorError(error, "IO_ERROR", "IO_ERROR: file not found"),
    );
  });
});
