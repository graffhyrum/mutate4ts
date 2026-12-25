import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSandbox } from "./sandbox.ts";

describe("createSandbox", () => {
  test("nested source coverage is kept but root coverage output is dropped", async () => {
    const root = mkdtempSync(join(tmpdir(), "mutate4ts-sandbox-"));

    try {
      mkdirSync(join(root, "src", "coverage"), { recursive: true });

      mkdirSync(join(root, "coverage"), { recursive: true });

      mkdirSync(join(root, ".git"), { recursive: true });

      await Bun.write(join(root, "src", "coverage", "resolve.ts"), "export const ok = 1;\n");

      await Bun.write(join(root, "coverage", "lcov.info"), "stale report");

      await Bun.write(join(root, ".git", "HEAD"), "ref: refs/heads/main\n");

      const box = await createSandbox(root);

      try {
        expect(await Bun.file(join(box.root, "src", "coverage", "resolve.ts")).exists()).toBe(true);

        expect(await Bun.file(join(box.root, "coverage", "lcov.info")).exists()).toBe(false);

        expect(await Bun.file(join(box.root, ".git", "HEAD")).exists()).toBe(false);
      } finally {
        await box.remove();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
