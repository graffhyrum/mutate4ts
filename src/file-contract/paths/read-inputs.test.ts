import { test, expect, describe } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPathLines, readRenamePairs, readStdinUtf8, pathExists } from "./read-inputs.ts";

function stream(...texts: readonly string[]) {
  const payloads = texts.map((text) => new TextEncoder().encode(text));

  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const payload of payloads) controller.enqueue(payload);

      controller.close();
    },
  });
}

describe("readStdinUtf8", () => {
  test("no chunks", async () => {
    expect(await readStdinUtf8(stream())).toBe("");
  });

  test("one chunk", async () => {
    expect(await readStdinUtf8(stream("src/a.ts\n"))).toBe("src/a.ts\n");
  });

  test("several chunks", async () => {
    expect(await readStdinUtf8(stream("src/", "a.ts\n"))).toBe("src/a.ts\n");
  });

  test("a path outside ASCII", async () => {
    expect(await readStdinUtf8(stream("src/café.ts\n"))).toBe("src/café.ts\n");
  });
});

describe("readPathLines", () => {
  test("paths from stdin", async () => {
    expect(await readPathLines("-", "--files-from", stream("src/b.ts\n"))).toEqual(["src/b.ts"]);
  });

  test("a BOM", async () => {
    await Promise.resolve(
      expect(readPathLines("-", "paths", stream("\uFEFFa.ts\n"))).rejects.toThrow("BOM"),
    );
  });

  test("a NUL", async () => {
    await Promise.resolve(
      expect(readPathLines("-", "paths", stream("a\u0000.ts\n"))).rejects.toThrow("NUL"),
    );
  });

  test("a missing file", async () => {
    const missing = join(tmpdir(), "mutate4ts-read-inputs-missing");

    await Promise.resolve(expect(readPathLines(missing, "paths")).rejects.toThrow("cannot read"));
  });
});

describe("readRenamePairs", () => {
  test("a pair from stdin", async () => {
    expect(await readRenamePairs("-", "renames", stream("old.ts\tnew.ts\n"))).toEqual([
      { from: "old.ts", to: "new.ts" },
    ]);
  });

  test("a BOM", async () => {
    await Promise.resolve(
      expect(readRenamePairs("-", "renames", stream("\uFEFFa.ts\tb.ts\n"))).rejects.toThrow("BOM"),
    );
  });

  test("a line without a tab", async () => {
    await Promise.resolve(
      expect(readRenamePairs("-", "renames", stream("only-from\n"))).rejects.toThrow("from<TAB>to"),
    );
  });

  test("a line with too many tabs", async () => {
    await Promise.resolve(
      expect(readRenamePairs("-", "renames", stream("a.ts\tb.ts\textra.ts\n"))).rejects.toThrow(
        "from<TAB>to",
      ),
    );
  });
});

describe("pathExists", () => {
  test("an existing path", async () => {
    expect(await pathExists(import.meta.path)).toBe(true);
  });

  test("a missing path", async () => {
    expect(await pathExists(join(tmpdir(), "mutate4ts-path-exists-missing"))).toBe(false);
  });
});
