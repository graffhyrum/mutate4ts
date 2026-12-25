import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { parsedCli } from "../../options/options.ts";
import { prepareMutationRun } from "./prepare.ts";

describe("prepareMutationRun", () => {
  test("a non-bun command runs a baseline with no coverage", async () => {
    const opts = parsedCli({
      testCommand: ["bun", "-e", "process.exit(0)"],
      concurrency: 1,
    });

    const [durationMs, coverage] = await Effect.runPromise(prepareMutationRun(opts));

    expect(durationMs).toBeGreaterThanOrEqual(0);
    expect(coverage).toBeUndefined();
  });

  test("a bun test command collects coverage in the project root", async () => {
    const root = await tinyTestProject();

    const cwd = process.cwd();

    process.chdir(root);

    try {
      const opts = parsedCli({
        testCommand: ["bun", "test", "a.test.ts"],
        concurrency: 1,
      });

      const prepared = await Effect.runPromise(prepareMutationRun(opts));

      expect(prepared[0]).toBe(0);
      expect(Object.keys(prepared[1]?.snapshot().lines() ?? {})).toContain("src/target.ts");
    } finally {
      process.chdir(cwd);

      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a coverage failure is lifted into BaselineFailedError", async () => {
    const root = await tinyTestProject();

    const cwd = process.cwd();

    process.chdir(root);

    try {
      const opts = parsedCli({
        testCommand: ["bun", "test", "does-not-exist.test.ts"],
        concurrency: 1,
      });

      const failure = await Effect.runPromise(Effect.flip(prepareMutationRun(opts)));

      expect(failure._tag).toBe("BaselineFailedError");
    } finally {
      process.chdir(cwd);

      rmSync(root, { recursive: true, force: true });
    }
  });
});

async function tinyTestProject() {
  const root = mkdtempSync(join(tmpdir(), "mutate4ts-prepare-"));

  mkdirSync(join(root, "src"), { recursive: true });

  await Bun.write(
    join(root, "bunfig.toml"),
    ["[test]", "coverage = true", "coverageThreshold = 0.95", 'coverageDir = "cov"', ""].join("\n"),
  );

  await Bun.write(
    join(root, "src", "target.ts"),
    [
      "export function pick(flag: boolean): number {",
      "  if (flag) return 1;",
      "  return 0;",
      "}",
      "",
    ].join("\n"),
  );

  await Bun.write(
    join(root, "a.test.ts"),
    [
      'import { test, expect } from "bun:test";',
      'import { pick } from "./src/target";',
      'test("branch", () => { expect(pick(true)).toBe(1); });',
      "",
    ].join("\n"),
  );

  return root;
}
