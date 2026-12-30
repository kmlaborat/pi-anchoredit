import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  findAll,
  matchAnchor,
  normalizeLineEndings,
  resolveMatch,
  verifyOffset,
} from "../src/core/matcher.ts";
import { AnchorEditError } from "../src/core/errors.ts";

const enc = new TextEncoder();

describe("normalizeLineEndings", () => {
  it("converts CRLF to LF and records original offsets", () => {
    const { normalized, offsetMap } = normalizeLineEndings(enc.encode("a\r\nb"));
    assert.deepEqual(normalized, enc.encode("a\nb"));
    assert.deepEqual(offsetMap, [0, 1, 3]);
  });

  it("preserves lone CR bytes", () => {
    const { normalized, offsetMap } = normalizeLineEndings(enc.encode("a\rb"));
    assert.deepEqual(normalized, enc.encode("a\rb"));
    assert.deepEqual(offsetMap, [0, 1, 2]);
  });

  it("handles a trailing CR without LF", () => {
    const { normalized } = normalizeLineEndings(enc.encode("x\r"));
    assert.deepEqual(normalized, enc.encode("x\r"));
  });

  it("handles empty input", () => {
    const { normalized, offsetMap } = normalizeLineEndings(new Uint8Array([]));
    assert.equal(normalized.length, 0);
    assert.deepEqual(offsetMap, []);
  });
});

describe("findAll", () => {
  it("returns no matches for an empty needle", () => {
    assert.deepEqual(findAll(enc.encode("abc"), new Uint8Array([])), []);
  });

  it("detects overlapping matches", () => {
    assert.deepEqual(findAll(enc.encode("aaa"), enc.encode("aa")), [
      { start: 0, end: 2 },
      { start: 1, end: 3 },
    ]);
  });

  it("finds all occurrences", () => {
    assert.deepEqual(findAll(enc.encode("x.y.x.y."), enc.encode("x.y")), [
      { start: 0, end: 3 },
      { start: 4, end: 7 },
    ]);
  });

  it("returns no matches when the needle is longer than the haystack", () => {
    assert.deepEqual(findAll(enc.encode("ab"), enc.encode("abc")), []);
  });
});

describe("resolveMatch", () => {
  it("maps offsets through CRLF pairs", () => {
    const { offsetMap } = normalizeLineEndings(enc.encode("a\r\nb\r\nc"));
    // normalized: a \n b \n c  ->  offsets 0,1,3,4,6
    assert.deepEqual(resolveMatch(0, 1, offsetMap, 5), { start: 0, end: 1 });
    assert.deepEqual(resolveMatch(2, 3, offsetMap, 5), { start: 3, end: 4 });
    // End at the very end of the normalized data consumes the last byte.
    assert.deepEqual(resolveMatch(4, 5, offsetMap, 5), { start: 6, end: 7 });
    assert.deepEqual(resolveMatch(0, 5, offsetMap, 5), { start: 0, end: 7 });
  });
});

describe("verifyOffset", () => {
  it("accepts a correct mapping and rejects a wrong one", () => {
    const original = enc.encode("pre\r\nANCHOR\r\npost");
    assert.equal(verifyOffset(original, 5, 11, enc.encode("ANCHOR")), true);
    assert.equal(verifyOffset(original, 4, 10, enc.encode("ANCHOR")), false);
  });
});

describe("matchAnchor", () => {
  it("matches an anchor against a CRLF file, resolving to original offsets", () => {
    const original = enc.encode("line1\r\nTARGET\r\nline3\r\n");
    const matched = matchAnchor(original, enc.encode("TARGET"));
    assert.equal(matched.originalStart, 7);
    assert.equal(matched.originalEnd, 13);
    assert.deepEqual(matched.normalizedAnchor, enc.encode("TARGET"));
  });

  it("matches a CRLF anchor against an LF file", () => {
    const matched = matchAnchor(enc.encode("a\nb\nc"), enc.encode("a\r\nb"));
    assert.equal(matched.originalStart, 0);
    assert.equal(matched.originalEnd, 3);
  });

  it("throws NO_MATCH when the anchor is absent", () => {
    assert.throws(
      () => matchAnchor(enc.encode("hello"), enc.encode("world")),
      (error: unknown) =>
        error instanceof AnchorEditError && error.code === "NO_MATCH",
    );
  });

  it("throws NO_MATCH for an empty anchor", () => {
    assert.throws(
      () => matchAnchor(enc.encode("hello"), new Uint8Array([])),
      (error: unknown) =>
        error instanceof AnchorEditError && error.code === "NO_MATCH",
    );
  });

  it("throws MULTIPLE_MATCHES for repeated anchors", () => {
    assert.throws(
      () => matchAnchor(enc.encode("dup dup"), enc.encode("dup")),
      (error: unknown) =>
        error instanceof AnchorEditError && error.code === "MULTIPLE_MATCHES",
    );
  });

  it("throws MULTIPLE_MATCHES for overlapping matches", () => {
    assert.throws(
      () => matchAnchor(enc.encode("aaa"), enc.encode("aa")),
      (error: unknown) =>
        error instanceof AnchorEditError && error.code === "MULTIPLE_MATCHES",
    );
  });

  it("matches an anchor at the end of the file (CRLF)", () => {
    const original = enc.encode("start\r\nEND");
    const matched = matchAnchor(original, enc.encode("END"));
    assert.equal(matched.originalStart, 7);
    assert.equal(matched.originalEnd, 10);
  });
});
