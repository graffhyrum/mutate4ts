import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Exit } from "effect";
import { mutationSite } from "../../mutations/types.ts";
import { mutationSpan } from "../ast/span.ts";
import { MemoryGate } from "../speed/budget/budget.ts";
import { MemorySnapshot } from "../speed/budget/memory.ts";
import { CoverageIndex } from "../speed/coverage-index/index/index.ts";
import { executeMutations } from "./execute.ts";

describe("executeMutations", () => {
  test("uncovered mutants survive without running tests", async () => {
    const root = tempProject();

    try {
      const original = "export const flag = true;\n";
      const filePath = join(root, "target.ts");

      await Bun.write(filePath, original);

      const start = original.indexOf("true");
      const target = site(filePath, start, start + 4);

      const results = await Effect.runPromise(
        executeMutations({
          sites: [target],
          filePath,
          originalSource: original,
          testCommand: ["bun", "test", "missing.test.ts"],
          timeoutMs: 5000,
          onProgress: () => undefined,
          projectRoot: root,
          coverage: new CoverageIndex(root, new Map(), new Map()),
        }),
      );

      expect(results[0]?.outcome.status).toBe("survived");
      expect(results[0]?.noCoverage).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a directory source path is reported as an error", async () => {
    const root = tempProject();

    try {
      const dir = join(root, "target.ts");

      mkdirSync(dir);

      const results = await Effect.runPromise(
        executeMutations({
          sites: [site(dir, 0, 4)],
          filePath: dir,
          originalSource: "true",
          testCommand: ["bun", "test"],
          timeoutMs: 5000,
          onProgress: () => undefined,
          projectRoot: root,
        }),
      );

      expect(results[0]?.outcome.status).toBe("error");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a failing test command is reported as killed", async () => {
    const root = tempProject();

    try {
      const filePath = join(root, "target.ts");

      await Bun.write(filePath, "a\nb\n");

      const results = await Effect.runPromise(
        executeMutations({
          sites: [site(filePath, 0, 1)],
          filePath,
          originalSource: "a\nb\n",
          testCommand: ["false"],
          timeoutMs: 5000,
          onProgress: () => undefined,
          projectRoot: root,
        }),
      );

      expect(results[0]?.outcome.status).toBe("killed");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a sibling abort does not report its cancelled mutant as killed", async () => {
    const root = tempProject();
    let snapshots = 0;
    const progress: string[] = [];

    const gate = new MemoryGate({
      perWorkerKb: 1,
      reserveKb: 0,
      maxWaitMs: 1,
      snapshot: async () => new MemorySnapshot(snapshots++ === 0 ? 2 : 1, 2, 2),
    });

    try {
      const filePath = join(root, "target.ts");

      await Bun.write(filePath, "ab");

      const exit = await Effect.runPromiseExit(
        executeMutations({
          sites: [site(filePath, 0, 1), site(filePath, 1, 2)],
          filePath,
          originalSource: "ab",
          testCommand: ["bun", "-e", "await Bun.sleep(5000)"],
          timeoutMs: 10_000,
          onProgress: (_current, _total, result) => progress.push(result.outcome.status),
          concurrency: 2,
          projectRoot: root,
          gate,
        }),
      );

      expect(Exit.isFailure(exit)).toBe(true);
      expect(progress).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a worker with no memory capacity fails the run", async () => {
    const root = tempProject();

    try {
      const filePath = join(root, "target.ts");

      await Bun.write(filePath, "a\nb\n");

      const gate = new MemoryGate({
        perWorkerKb: 1024,
        reserveKb: Number.MAX_SAFE_INTEGER,
        maxWaitMs: 1,
      });

      await gate.acquire();

      const exit = await Effect.runPromiseExit(
        executeMutations({
          sites: [site(filePath, 0, 1)],
          filePath,
          originalSource: "a\nb\n",
          testCommand: ["true"],
          timeoutMs: 5000,
          onProgress: () => undefined,
          projectRoot: root,
          gate,
        }),
      );

      expect(Exit.isFailure(exit)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

function tempProject() {
  return mkdtempSync(join(tmpdir(), "mutate4ts-execute-"));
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
