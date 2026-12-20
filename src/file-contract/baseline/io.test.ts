import { test, expect, describe, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBaselineFile, writeBaselineIfChanged } from "./document.ts";
import { applyRenamesInMemory, serializeBaseline, buildSeedBaseline } from "./transform.ts";
import { readPathLines, readRenamePairs } from "../paths/read-inputs.ts";
import { buildUpdatedBaseline } from "./update.ts";
import { UsageError } from "../paths/path-key.ts";
import { baselineFiles } from "../report/types.ts";

describe("file-contract baseline IO", () => {
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "m4t-base-io-"));

    await Bun.write(join(dir, "new.ts"), "export const x = 1;\n");
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("drops zero counts when reading baseline", async () => {
    const path = join(dir, "zero.json");

    await Bun.write(path, JSON.stringify({ version: 1, files: { "a.ts": 0, "b.ts": 2 } }));

    const doc = await readBaselineFile(path);

    expect(doc === null ? undefined : baselineFiles(doc)).toEqual({ "b.ts": 2 });
  });

  test("rejects baseline file with UTF-8 BOM", async () => {
    const path = join(dir, "bom-baseline.json");

    await Bun.write(path, '\uFEFF{"version":1,"files":{}}');

    await Promise.resolve(expect(readBaselineFile(path)).rejects.toThrow("BOM"));
  });

  test("missing baseline file returns null", async () => {
    const missing = join(dir, "missing-baseline.json");

    expect(await readBaselineFile(missing)).toBeNull();
  });

  test("reads and writes canonical baseline", async () => {
    const path = join(dir, "base.json");
    const doc = { version: 1 as const, files: { "src/a.ts": 2 } };

    await writeBaselineIfChanged(path, doc);

    const before = await Bun.file(path).text();

    await writeBaselineIfChanged(path, doc);

    const after = await Bun.file(path).text();

    expect(after).toBe(before);

    const parsed = await readBaselineFile(path);

    expect(parsed).toEqual(doc);
    expect(serializeBaseline(doc)).toContain('"version": 1');

    const sorted = serializeBaseline({
      version: 1,
      files: { "b.ts": 1, "a.ts": 2 },
    });

    expect(sorted.indexOf('"a.ts"')).toBeLessThan(sorted.indexOf('"b.ts"'));
  });

  test("serializeBaseline sorts keys by UTF-16 code-unit order", () => {
    const json = serializeBaseline({
      version: 1,
      files: { a: 1, _x: 2, B: 3 },
    });

    const posB = json.indexOf('"B"');
    const posUnderscore = json.indexOf('"_x"');
    const posA = json.indexOf('"a"');

    expect(posB).toBeLessThan(posUnderscore);
    expect(posUnderscore).toBeLessThan(posA);
  });

  test("rejects invalid baseline bytes", async () => {
    const path = join(dir, "bad.json");

    await Bun.write(path, "{not json");

    await Promise.resolve(expect(readBaselineFile(path)).rejects.toThrow(UsageError));
  });

  test("applyRenamesInMemory applies sorted rename batches", async () => {
    const cwd = process.cwd();

    process.chdir(dir);

    await Bun.write(join(dir, "new-a.ts"), "export const a = 1;\n");

    await Bun.write(join(dir, "new-b.ts"), "export const b = 1;\n");

    try {
      const next = await applyRenamesInMemory({ version: 1, files: { "a.ts": 1, "b.ts": 2 } }, [
        { from: "b.ts", to: "new-b.ts" },
        { from: "a.ts", to: "new-a.ts" },
      ]);

      expect(baselineFiles(next)).toEqual({ "new-a.ts": 1, "new-b.ts": 2 });
    } finally {
      process.chdir(cwd);
    }
  });

  test("applyRenamesInMemory noops without rename pairs", async () => {
    const doc = { version: 1 as const, files: { "a.ts": 1 } };

    const next = await applyRenamesInMemory(doc, []);

    expect(next).toEqual(doc);
  });

  test("applyRenamesInMemory skips renames for keys outside baseline", async () => {
    const cwd = process.cwd();

    process.chdir(dir);

    try {
      const next = await applyRenamesInMemory({ version: 1, files: {} }, [
        { from: "missing.ts", to: "new.ts" },
      ]);

      expect(baselineFiles(next)).toEqual({});
    } finally {
      process.chdir(cwd);
    }
  });

  test("applyRenamesInMemory moves keys", async () => {
    const cwd = process.cwd();

    process.chdir(dir);

    try {
      const baseline = { version: 1 as const, files: { "old.ts": 2 } };

      const next = await applyRenamesInMemory(baseline, [{ from: "old.ts", to: "new.ts" }]);

      expect(baselineFiles(next)).toEqual({ "new.ts": 2 });
    } finally {
      process.chdir(cwd);
    }
  });

  test("readPathLines skips empty lines", async () => {
    const path = join(dir, "paths.txt");

    await Bun.write(path, "a.ts\n\nb.ts\r\n");

    const lines = await readPathLines(path, "paths");

    expect(lines).toEqual(["a.ts", "b.ts"]);
  });

  test("readRenamePairs parses tab lines", async () => {
    const path = join(dir, "renames.txt");

    await Bun.write(path, "old.ts\tnew.ts\n");

    const pairs = await readRenamePairs(path, "renames");

    expect(pairs).toEqual([{ from: "old.ts", to: "new.ts" }]);
  });

  test("buildUpdatedBaseline shrinks counts", async () => {
    const baseline = { version: 1 as const, files: { "src/a.ts": 4 } };
    const violations = new Map([["src/a.ts", 2]]);

    const unknown = await buildUpdatedBaseline(
      baseline,
      violations,
      new Set(["src/other.ts"]),
      false,
    );

    expect(baselineFiles(unknown)["src/a.ts"]).toBe(4);

    const next = await buildUpdatedBaseline(baseline, violations, new Set(["src/a.ts"]), false);

    expect(baselineFiles(next)["src/a.ts"]).toBe(2);

    const seed = buildSeedBaseline(violations);

    expect(baselineFiles(seed)["src/a.ts"]).toBe(2);
  });

  test("buildUpdatedBaseline drops zero and skips unknown keys", async () => {
    const baseline = { version: 1 as const, files: { "src/a.ts": 4, "src/other.ts": 1 } };
    const violations = new Map([["src/a.ts", 0]]);

    const next = await buildUpdatedBaseline(baseline, violations, new Set(["src/a.ts"]), false);

    expect(baselineFiles(next)["src/a.ts"]).toBeUndefined();
    expect(baselineFiles(next)["src/other.ts"]).toBe(1);
  });

  test("buildUpdatedBaseline prunes missing files on full scan", async () => {
    const cwd = process.cwd();

    process.chdir(dir);

    try {
      await Bun.write(join(dir, "gone.ts"), "export const g = 1;\n");

      const baseline = {
        version: 1 as const,
        files: { "new.ts": 2, "missing.ts": 3, "gone.ts": 1 },
      };

      await Bun.$`rm -f ${join(dir, "gone.ts")}`;

      const violations = new Map([["new.ts", 1]]);

      const next = await buildUpdatedBaseline(baseline, violations, new Set(["new.ts"]), true);

      expect(baselineFiles(next)).toEqual({ "new.ts": 1 });
    } finally {
      process.chdir(cwd);
    }
  });

  test("baseline validation errors", async () => {
    const nullPath = join(dir, "null.json");

    await Bun.write(nullPath, "null");

    await Promise.resolve(expect(readBaselineFile(nullPath)).rejects.toThrow("invalid shape"));

    const versionPath = join(dir, "shape.json");

    await Bun.write(versionPath, JSON.stringify({ version: 2, files: {} }));

    await Promise.resolve(
      expect(readBaselineFile(versionPath)).rejects.toThrow("unsupported version"),
    );

    const filesPath = join(dir, "files.json");

    await Bun.write(filesPath, JSON.stringify({ version: 1, files: [] }));

    await Promise.resolve(expect(readBaselineFile(filesPath)).rejects.toThrow("invalid files map"));

    const missingFiles = join(dir, "missing-files.json");

    await Bun.write(missingFiles, JSON.stringify({ version: 1 }));

    await Promise.resolve(
      expect(readBaselineFile(missingFiles)).rejects.toThrow("invalid files map"),
    );

    const keyPath = join(dir, "key.json");

    await Bun.write(keyPath, JSON.stringify({ version: 1, files: { "": 1 } }));

    await Promise.resolve(expect(readBaselineFile(keyPath)).rejects.toThrow("invalid key"));

    const countPath = join(dir, "count.json");

    await Bun.write(countPath, JSON.stringify({ version: 1, files: { "a.ts": -1 } }));

    await Promise.resolve(expect(readBaselineFile(countPath)).rejects.toThrow("invalid count"));
  });

  test("rename errors and chained renames", async () => {
    const cwd = process.cwd();

    process.chdir(dir);

    try {
      await Promise.resolve(
        expect(
          applyRenamesInMemory({ version: 1, files: { "a.ts": 1 } }, [
            { from: "a.ts", to: "b.ts" },
            { from: "b.ts", to: "a.ts" },
          ]),
        ).rejects.toThrow("cycle"),
      );

      await Promise.resolve(
        expect(
          applyRenamesInMemory({ version: 1, files: {} }, [{ from: "nope.ts", to: "new.ts" }]),
        ).resolves.toBeDefined(),
      );

      await Bun.write(join(dir, "dup.ts"), "export const d = 1;\n");

      await Promise.resolve(
        expect(
          applyRenamesInMemory({ version: 1, files: { "old.ts": 1, "dup.ts": 2 } }, [
            { from: "old.ts", to: "dup.ts" },
          ]),
        ).rejects.toThrow("already has a baseline key"),
      );

      await Promise.resolve(
        expect(
          applyRenamesInMemory({ version: 1, files: { "old.ts": 1 } }, [
            { from: "old.ts", to: "missing.ts" },
          ]),
        ).rejects.toThrow("does not exist"),
      );

      await Promise.resolve(
        expect(
          applyRenamesInMemory({ version: 1, files: {} }, [
            { from: "x.ts", to: "new.ts" },
            { from: "y.ts", to: "new.ts" },
          ]),
        ).rejects.toThrow("duplicate"),
      );
    } finally {
      process.chdir(cwd);
    }
  });
});
