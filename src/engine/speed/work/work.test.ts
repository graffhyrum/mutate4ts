import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mutationSite } from "../../../mutations/types.ts";
import { mutationSpan } from "../../ast/span.ts";
import { computeTimeoutMs } from "../../run/timeout.ts";
import { CoverageIndex } from "../coverage-index/index/index.ts";
import { createSandbox } from "../sandbox/sandbox.ts";
import { buildPlan, hashTests, linesTouched, restoreFile, writeMutant } from "./work.ts";

describe("writeMutant and restoreFile", () => {
  test("a worker copy leaves the original bytes unchanged", async () => {
    const root = tempProject();

    try {
      const original = "export const flag = true;\n";

      mkdirSync(join(root, "src"), { recursive: true });

      await Bun.write(join(root, "src", "target.ts"), original);

      const box = await createSandbox(root);

      try {
        const dest = box.mappedPath("src/target.ts");

        await writeMutant(join(root, "src/target.ts"), dest, "export const flag = false;\n");

        expect(await Bun.file(join(root, "src/target.ts")).text()).toBe(original);

        expect(await Bun.file(dest).text()).toContain("false");

        await restoreFile(dest, original, "src/target.ts");

        expect(await Bun.file(dest).text()).toBe(original);
      } finally {
        await box.remove();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("linesTouched", () => {
  test("a multiline mutation touches every line it spans", () => {
    expect(linesTouched("a\nb\nc", 0, 3)).toEqual([1, 2]);
  });

  test("an empty mutation span touches its containing line", () => {
    expect(linesTouched("a\nb\nc", 2, 2)).toEqual([2]);
  });
});

describe("buildPlan", () => {
  test("covered sites select tests and use the selected-test timeout", async () => {
    const root = tempProject();

    try {
      await Bun.write(join(root, "a.test.ts"), "test('x', () => {});\n");

      const coverage = new CoverageIndex(
        root,
        new Map([["src/t.ts", new Map([[2, ["a.test.ts"]]])]]),
        new Map([["a.test.ts", 400]]),
      );

      const plan = await buildPlan({
        root,
        filePath: "src/t.ts",
        originalSource: "a\nb\n",
        testCommand: ["bun", "test", "--bail=4", "src"],
        timeoutMs: 9999,
        timeoutFactor: 2,
        coverage,
        site: site("src/t.ts", 2, 3),
        sourceHash: "source",
        testHashes: new Map(),
      });

      expect(plan.command).toEqual(["bun", "test", "--bail=1", "a.test.ts"]);
      expect(plan.timeoutMs).toBe(computeTimeoutMs(400, 2));
      expect(plan.uncovered).toBe(false);
      expect(plan.key).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("hashTests", () => {
  test("a reused memo keeps the first hash of a file", async () => {
    const root = tempProject();

    try {
      await Bun.write(join(root, "a.test.ts"), "one\n");

      const memo = new Map<string, string>();

      const first = await hashTests(root, ["a.test.ts"], memo);

      await Bun.write(join(root, "a.test.ts"), "two\n");

      const second = await hashTests(root, ["a.test.ts"], memo);

      expect(second).toBe(first);
      expect(memo.get("a.test.ts")).toBeDefined();

      const missing = await hashTests(root, ["nope.test.ts"], new Map());

      expect(missing).toHaveLength(64);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("writeMutant", () => {
  test("a non-file source and an unwritable destination are FileErrors", async () => {
    const root = tempProject();

    try {
      const dir = join(root, "dir");

      mkdirSync(dir);

      await Promise.resolve(
        expect(writeMutant(dir, join(root, "out.ts"), "x")).rejects.toMatchObject({
          _tag: "FileError",
        }),
      );

      await Promise.resolve(
        expect(
          writeMutant(join(root, "missing.ts"), join(root, "out.ts"), "x"),
        ).rejects.toMatchObject({ _tag: "FileError" }),
      );

      const src = join(root, "src.ts");

      await Bun.write(src, "x");

      await Promise.resolve(
        expect(writeMutant(src, dir, "x")).rejects.toMatchObject({ _tag: "FileError" }),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("restoreFile", () => {
  test("a failed write is a RestoreError", async () => {
    const root = tempProject();

    try {
      const dir = join(root, "dir");

      mkdirSync(dir);

      await Promise.resolve(
        expect(restoreFile(dir, "x", "reported.ts")).rejects.toMatchObject({
          _tag: "RestoreError",
        }),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

function tempProject() {
  return mkdtempSync(join(tmpdir(), "mutate4ts-work-"));
}

function site(filePath: string, start: number, end: number) {
  return mutationSite({
    filePath,
    span: mutationSpan(start, end),
    originalText: "true",
    mutatedText: "false",
    category: { kind: "null-return" },
    description: "d",
    line: 1,
    column: 1,
  });
}
