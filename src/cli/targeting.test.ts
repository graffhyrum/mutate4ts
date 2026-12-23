import { test, expect, describe, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveFileSelection } from "./targeting.ts";
import { parsedCli } from "./options/options.ts";

const baseOpts = parsedCli;

describe("resolveFileSelection", () => {
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "m4t-target-"));

    await Bun.write(join(dir, "package.json"), "{}\n");

    mkdirSync(join(dir, "src"), { recursive: true });

    await Bun.write(join(dir, "src/a.ts"), "export const x = 1;\n");

    await Bun.write(join(dir, "src/a.test.ts"), 'import "./a.ts";\n');
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("scoped via --files", async () => {
    const cwd = process.cwd();

    process.chdir(dir);

    try {
      const sel = await resolveFileSelection(baseOpts({ filesFlags: ["src/a.ts"] }));

      expect(sel.mode).toBe("scoped");
      expect(sel.targetKeys).toEqual(["src/a.ts"]);
    } finally {
      process.chdir(cwd);
    }
  });

  test("full scan with no targeting", async () => {
    const cwd = process.cwd();

    process.chdir(dir);

    try {
      const sel = await resolveFileSelection(baseOpts());

      expect(sel.mode).toBe("full");
      expect(sel.legacySourcePresent).toBe(false);
      expect(sel.targetKeys).toContain("src/a.ts");
    } finally {
      process.chdir(cwd);
    }
  });

  test("legacy source file joins scoped list", async () => {
    const cwd = process.cwd();

    process.chdir(dir);

    try {
      const sel = await resolveFileSelection(
        baseOpts({ filesFlags: [], legacySourceFile: "src/a.ts" }),
      );

      expect(sel.legacySourcePresent).toBe(true);
      expect(sel.targetKeys).toEqual(["src/a.ts"]);
    } finally {
      process.chdir(cwd);
    }
  });

  test("--files-from a path list lists paths", async () => {
    const cwd = process.cwd();

    process.chdir(dir);

    await Bun.write(join(dir, "file-list.txt"), "src/a.ts\n");

    try {
      const sel = await resolveFileSelection(baseOpts({ filesFrom: "file-list.txt" }));

      expect(sel.mode).toBe("scoped");
      expect(sel.targetKeys).toEqual(["src/a.ts"]);
    } finally {
      process.chdir(cwd);
    }
  });

  test("--files-from file with only blank lines triggers full scan", async () => {
    await Bun.write(join(dir, "blanks.txt"), "\n\n\r\n");

    const cwd = process.cwd();

    process.chdir(dir);

    try {
      const sel = await resolveFileSelection(baseOpts({ filesFrom: "blanks.txt" }));

      expect(sel.mode).toBe("full");
    } finally {
      process.chdir(cwd);
    }
  });

  test("--files and --files-from combine into one scoped list", async () => {
    await Bun.write(join(dir, "src/b.ts"), "export const y = 2;\n");

    await Bun.write(join(dir, "combo.txt"), "src/b.ts\n");

    const cwd = process.cwd();

    process.chdir(dir);

    try {
      const sel = await resolveFileSelection(
        baseOpts({ filesFlags: ["src/a.ts"], filesFrom: "combo.txt" }),
      );

      expect(sel.mode).toBe("scoped");
      expect(sel.targetKeys).toEqual(["src/a.ts", "src/b.ts"]);
    } finally {
      process.chdir(cwd);
    }
  });

  test("--files-from file and empty file triggers full scan", async () => {
    await Bun.write(join(dir, "list.txt"), "src/a.ts\n");

    await Bun.write(join(dir, "empty.txt"), "");

    const cwd = process.cwd();

    process.chdir(dir);

    try {
      const fromFile = await resolveFileSelection(baseOpts({ filesFrom: "list.txt" }));

      expect(fromFile.mode).toBe("scoped");
      expect(fromFile.targetKeys).toEqual(["src/a.ts"]);

      const empty = await resolveFileSelection(baseOpts({ filesFrom: "empty.txt" }));

      expect(empty.mode).toBe("full");
    } finally {
      process.chdir(cwd);
    }
  });
});
