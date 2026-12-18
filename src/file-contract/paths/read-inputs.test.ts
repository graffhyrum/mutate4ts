import { test, expect, describe, beforeAll, afterAll } from "bun:test";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPathLines, readRenamePairs, readStdinUtf8, pathExists } from "./read-inputs.ts";

function stringReader(text: string) {
  const payload = new TextEncoder().encode(text);
  let sent = false;

  return () => ({
    read: async () => {
      if (sent) return { done: true, value: undefined };

      sent = true;

      return { done: false, value: payload };
    },
  });
}

describe("read inputs", () => {
  test("readStdinUtf8 uses the default stdin reader", async () => {
    expect(await readStdinUtf8()).toBe("");
  });

  test("readStdinUtf8 reassembles multi-chunk stdin", async () => {
    const encoder = new TextEncoder();
    const first = encoder.encode("src/");
    const second = encoder.encode("a.ts\n");
    let step = 0;

    const reader = {
      read: async () => {
        if (step === 0) {
          step = 1;

          return { done: false, value: first };
        }

        if (step === 1) {
          step = 2;

          return { done: false, value: second };
        }

        return { done: true, value: undefined };
      },
    };

    const text = await readStdinUtf8(() => reader);

    expect(text).toBe("src/a.ts\n");
  });

  test("readStdinUtf8 decodes UTF-8 paths", async () => {
    const encoder = new TextEncoder();
    const payload = encoder.encode("src/a.ts\n");
    let consumed = false;

    const reader = {
      read: async () => {
        if (consumed) return { done: true, value: undefined };

        consumed = true;

        return { done: false, value: payload };
      },
    };

    const text = await readStdinUtf8(() => reader);

    expect(text).toBe("src/a.ts\n");
  });

  test("readPathLines uses a supplied stdin reader factory", async () => {
    const paths = await readPathLines("-", "--files-from", stringReader("src/b.ts\n"));

    expect(paths).toEqual(["src/b.ts"]);
  });

  test("readPathLines reads stdin paths", async () => {
    const encoder = new TextEncoder();
    const payload = encoder.encode("src/a.ts\n");
    let consumed = false;

    const reader = {
      read: async () => {
        if (consumed) return { done: true, value: undefined };

        consumed = true;

        return { done: false, value: payload };
      },
    };

    const paths = await readPathLines("-", "--files-from", () => reader);

    expect(paths).toEqual(["src/a.ts"]);
  });

  describe("file path inputs", () => {
    let dir: string;

    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), "m4t-read-in-"));

      writeFileSync(join(dir, "paths.txt"), "a.ts\n");

      writeFileSync(join(dir, "nul.txt"), "a\x00.ts\n");

      writeFileSync(join(dir, "bad-rename.txt"), "only-from\n");
    });

    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    test("rejects BOM and NUL in path lists", async () => {
      await Promise.resolve(
        expect(readPathLines("-", "paths", stringReader("\uFEFFa.ts\n"))).rejects.toThrow("BOM"),
      );

      await Promise.resolve(
        expect(readPathLines(join(dir, "nul.txt"), "paths")).rejects.toThrow("NUL"),
      );
    });

    test("rejects missing files and bad rename lines", async () => {
      await Promise.resolve(
        expect(readPathLines(join(dir, "nope.txt"), "paths")).rejects.toThrow("cannot read"),
      );

      await Promise.resolve(
        expect(readRenamePairs(join(dir, "bad-rename.txt"), "renames")).rejects.toThrow(
          "from<TAB>to",
        ),
      );

      writeFileSync(join(dir, "multi-tab.txt"), "a.ts\tb.ts\textra.ts\n");

      await Promise.resolve(
        expect(readRenamePairs(join(dir, "multi-tab.txt"), "renames")).rejects.toThrow(
          "from<TAB>to",
        ),
      );

      await Promise.resolve(
        expect(readRenamePairs("-", "renames", stringReader("\uFEFFa.ts\tb.ts\n"))).rejects.toThrow(
          "BOM",
        ),
      );
    });

    test("pathExists", async () => {
      expect(await pathExists(join(dir, "paths.txt"))).toBe(true);

      expect(await pathExists(join(dir, "missing.txt"))).toBe(false);
    });
  });
});
