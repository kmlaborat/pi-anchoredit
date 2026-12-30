import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply } from "../src/core/apply.ts";
import { AnchorEditError } from "../src/core/errors.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "anchoredit-apply-test-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("apply", () => {
  it("replaces a unique anchor and returns the byte count", async () => {
    const path = join(dir, "calc.rs");
    await writeFile(
      path,
      "fn calculate_area(width: f64, height: f64) -> f64 {\n    width * height\n}",
    );
    const result = await apply(
      path,
      enc.encode("    width * height"),
      enc.encode("    if width < 0.0 { return 0.0; }\n    width * height"),
    );
    assert.equal(
      dec.decode(await readFile(path)),
      "fn calculate_area(width: f64, height: f64) -> f64 {\n    if width < 0.0 { return 0.0; }\n    width * height\n}",
    );
    assert.equal(result.bytesWritten, (await readFile(path)).length);
    assert.match(result.scopeHash, /^[0-9a-f]{16}$/);
  });

  it("leaves bytes outside the anchor untouched in a CRLF file", async () => {
    const path = join(dir, "win.txt");
    await writeFile(path, "one\r\nTWO\r\nthree\r\n");
    await apply(path, enc.encode("TWO"), enc.encode("2"));
    assert.deepEqual(await readFile(path), Buffer.from("one\r\n2\r\nthree\r\n"));
  });

  it("propagates NO_MATCH and leaves the file untouched", async () => {
    const path = join(dir, "a.txt");
    await writeFile(path, "hello");
    await assert.rejects(
      apply(path, enc.encode("absent"), enc.encode("x")),
      (error: unknown) =>
        error instanceof AnchorEditError && error.code === "NO_MATCH",
    );
    assert.equal(dec.decode(await readFile(path)), "hello");
  });

  it("propagates MULTIPLE_MATCHES and leaves the file untouched", async () => {
    const path = join(dir, "a.txt");
    await writeFile(path, "same same");
    await assert.rejects(
      apply(path, enc.encode("same"), enc.encode("x")),
      (error: unknown) =>
        error instanceof AnchorEditError && error.code === "MULTIPLE_MATCHES",
    );
    assert.equal(dec.decode(await readFile(path)), "same same");
  });

  it("propagates IO_ERROR for a missing file", async () => {
    await assert.rejects(
      apply(join(dir, "missing.txt"), enc.encode("x"), enc.encode("y")),
      (error: unknown) =>
        error instanceof AnchorEditError &&
        error.code === "IO_ERROR" &&
        error.message === "IO_ERROR: file not found",
    );
  });

  it("accepts anchors and replacements starting with '-' (Rust CLI clap bug regression)", async () => {
    // The Rust CLI parsed a separate `--anchor -foo` value as a flag
    // (clap: "unexpected argument '-f' found"). The TypeScript core
    // takes byte arrays directly, so leading hyphens must just work.
    const path = join(dir, "a.txt");
    await writeFile(path, "alpha\n-dash-anchor\nbeta\n");
    await apply(path, enc.encode("-dash-anchor"), enc.encode("--new-replacement"));
    assert.equal(dec.decode(await readFile(path)), "alpha\n--new-replacement\nbeta\n");
  });
});
