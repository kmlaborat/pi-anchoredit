import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { xxh3_64Hex } from "../src/core/hash.ts";

const enc = new TextEncoder();

function pattern(length: number, fn: (i: number) => number): Uint8Array {
  return Uint8Array.from({ length }, (_value, index) => fn(index));
}

/**
 * Golden vectors generated with the Rust `xxhash-rust` 0.8 crate
 * (feature `xxh3`), the exact dependency AnchorScope v2.0.0 uses.
 * The TS implementation must produce identical hashes, including
 * across every length branch (0-16, 17-128, 129-240, >240).
 */
const VECTORS: ReadonlyArray<{
  name: string;
  input: Uint8Array;
  expected: string;
}> = [
  { name: "empty", input: new Uint8Array([]), expected: "2d06800538d394c2" },
  { name: "one-a", input: enc.encode("a"), expected: "e6c632b61e964e1f" },
  { name: "two-ab", input: enc.encode("ab"), expected: "a873719c24d5735c" },
  { name: "three-abc", input: enc.encode("abc"), expected: "78af5f94892f3950" },
  { name: "four-abcd", input: enc.encode("abcd"), expected: "6497a96f53a89890" },
  { name: "eight", input: enc.encode("abcdefgh"), expected: "6f45a76842a96483" },
  { name: "nine", input: enc.encode("abcdefghi"), expected: "e0dde4fc174590a0" },
  { name: "sixteen", input: enc.encode("0123456789abcdef"), expected: "64439946d8fa212d" },
  { name: "seventeen", input: enc.encode("0123456789abcdefg"), expected: "d2e63ed5466f5c32" },
  { name: "32", input: pattern(32, (i) => i), expected: "3523581fe96e4c05" },
  { name: "33", input: pattern(33, (i) => i), expected: "e68c56ba88991e58" },
  { name: "64", input: pattern(64, (i) => i), expected: "6187eb9089b0ed55" },
  { name: "65", input: pattern(65, (i) => i), expected: "6928c76ce90422d0" },
  { name: "96", input: pattern(96, (i) => i), expected: "278a3e12ea046dfb" },
  { name: "97", input: pattern(97, (i) => i), expected: "e7220282dc4e14f4" },
  { name: "128", input: pattern(128, (i) => i), expected: "85c6174c7ff4c46b" },
  { name: "129", input: pattern(129, (i) => i % 256), expected: "ec7642b431ba3e5a" },
  { name: "130", input: pattern(130, (i) => i % 256), expected: "4d3224b100908a87" },
  { name: "240", input: pattern(240, (i) => i % 256), expected: "375a384d957fe865" },
  { name: "241", input: pattern(241, (i) => i % 256), expected: "02e8cd95421c6d02" },
  { name: "242", input: pattern(242, (i) => i % 256), expected: "ddcb33c494051832" },
  { name: "256", input: pattern(256, (i) => i % 256), expected: "9408a4433b952d71" },
  { name: "300", input: pattern(300, (i) => i % 256), expected: "d44052f5a3485425" },
  { name: "512", input: pattern(512, (i) => i % 256), expected: "1059105ad19bfa09" },
  { name: "1000", input: pattern(1000, (i) => i % 251), expected: "33ef703fb2b20ed1" },
  {
    name: "4096",
    input: pattern(4096, (i) => (i * 7 + 3) % 256),
    expected: "d7428746842be37e",
  },
  {
    name: "10000",
    input: pattern(10000, (i) => (i * 31 + 7) % 256),
    expected: "441f01d9711bebed",
  },
  {
    name: "fn-sig",
    input: enc.encode(
      "fn calculate_area(width: f64, height: f64) -> f64 {\n    width * height\n}",
    ),
    expected: "7eebf351baac3a1a",
  },
  { name: "crlf", input: enc.encode("line1\r\nline2\r\nline3"), expected: "33a3db2f65d510e0" },
  { name: "lone-cr", input: enc.encode("a\rb\rc"), expected: "16f40ad885a5b13f" },
  { name: "zeros-64", input: new Uint8Array(64), expected: "2ffb6918c12c256e" },
  {
    name: "ff-100",
    input: new Uint8Array(100).fill(0xff),
    expected: "13547f0e31d7b095",
  },
  { name: "pattern-129", input: pattern(129, (i) => i % 3), expected: "6b4233117765fcf6" },
  { name: "pattern-241", input: pattern(241, (i) => i % 5), expected: "5d991a304384e7c2" },
  { name: "pattern-1000", input: pattern(1000, (i) => i % 7), expected: "77894e05a89a1262" },
  { name: "utf8-japanese", input: enc.encode("こんにちは世界"), expected: "0c92e7864f8fd7bb" },
  { name: "utf8-emoji", input: enc.encode("a😀b"), expected: "c46d381e82812269" },
];

describe("xxh3_64Hex", () => {
  for (const vector of VECTORS) {
    it(`${vector.name} (len ${vector.input.length})`, () => {
      assert.equal(xxh3_64Hex(vector.input), vector.expected);
    });
  }

  it("always returns 16 lowercase hex characters", () => {
    for (const vector of VECTORS) {
      assert.match(xxh3_64Hex(vector.input), /^[0-9a-f]{16}$/);
    }
  });
});
