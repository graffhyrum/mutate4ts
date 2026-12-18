import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { appendMetric } from "./metrics.ts";
import { bunSpawn, main, runPushHook, type Spawn } from "./pre-push.ts";
import { exclusive } from "./lock.test-utils.ts";

test("a push hook runs vet and records the result", async () => {
  const seen: string[][] = [];
  const records: unknown[] = [];
  let tick = 1_000;

  const spawn: Spawn = async (argv) => {
    seen.push([...argv]);

    return 0;
  };

  expect(
    await runPushHook(
      "pre-push",
      spawn,
      async (entry) => {
        records.push(entry);
      },
      () => {
        tick += 5;

        return tick;
      },
    ),
  ).toBe(0);

  expect(seen).toEqual([["bun", "run", "vet"]]);

  expect(records).toEqual([
    {
      timestamp: new Date(1_010).toISOString(),
      hook: "pre-push",
      durationMs: 5,
      exitCode: 0,
    },
  ]);
});

test("a failing vet is recorded and returned", async () => {
  const records: {
    timestamp: string;
    hook: string;
    durationMs: number;
    exitCode: number;
  }[] = [];

  expect(
    await runPushHook(
      "pre-merge-commit",
      async () => 7,
      async (entry) => {
        records.push(entry);
      },
      () => 50,
    ),
  ).toBe(7);

  expect(records).toEqual([
    {
      timestamp: new Date(50).toISOString(),
      hook: "pre-merge-commit",
      durationMs: 0,
      exitCode: 7,
    },
  ]);
});

test("main writes an unknown hook name to stderr", async () => {
  expect(await main(["bun", "pre-push.ts", "nope"])).toBe(2);
});

test("main rejects a missing or unknown hook name", async () => {
  const errors: string[] = [];
  let calls = 0;

  const spawn: Spawn = async () => {
    calls += 1;

    return 0;
  };

  const writeErr = (text: string) => {
    errors.push(text);
  };

  expect(await main(["bun", "pre-push.ts"], spawn, writeErr)).toBe(2);

  expect(await main(["bun", "pre-push.ts", "pre-commit"], spawn, writeErr)).toBe(2);

  expect(calls).toBe(0);

  expect(errors).toEqual([
    "pre-push: expected hook name pre-push or pre-merge-commit\n",
    "pre-push: expected hook name pre-push or pre-merge-commit\n",
  ]);
});

test("main runs the named hook", async () => {
  const seen: string[] = [];

  expect(
    await main(["bun", "pre-push.ts", "pre-merge-commit"], async (argv) => {
      seen.push(argv.join(" "));

      return 0;
    }),
  ).toBe(0);

  expect(seen).toEqual(["bun run vet"]);
});

test("bunSpawn returns the process status", async () => {
  expect(await bunSpawn(["bun", "-e", "process.exit(3)"])).toBe(3);

  expect(await bunSpawn(["bun", "-e", "process.exit(0)"])).toBe(0);
});

test("appendMetric writes JSONL and repairs a missing newline", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "mutate4ts-metrics-"));

  try {
    const file = path.join(dir, ".vet-metrics.jsonl");

    await appendMetric(file, {
      timestamp: "t",
      hook: "pre-push",
      durationMs: 3,
      exitCode: 0,
    });

    await appendMetric(file, {
      timestamp: "u",
      hook: "pre-commit",
      durationMs: 4,
      fileCount: 2,
      exitCode: 1,
      failedStep: "lint",
    });

    expect(await Bun.file(file).text()).toBe(
      '{"timestamp":"t","hook":"pre-push","durationMs":3,"exitCode":0}\n{"timestamp":"u","hook":"pre-commit","durationMs":4,"fileCount":2,"exitCode":1,"failedStep":"lint"}\n',
    );

    await Bun.write(file, '{"hook":"pre-push"}');

    await appendMetric(file, {
      timestamp: "v",
      hook: "pre-push",
      durationMs: 1,
      exitCode: 0,
    });

    expect(await Bun.file(file).text()).toBe(
      '{"hook":"pre-push"}\n{"timestamp":"v","hook":"pre-push","durationMs":1,"exitCode":0}\n',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the default recorder writes .vet-metrics.jsonl", async () => {
  await exclusive(async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "mutate4ts-push-"));

    const cwd = process.cwd();

    process.chdir(dir);

    try {
      expect(await runPushHook("pre-push", async () => 0)).toBe(0);

      const text = await Bun.file(path.join(dir, ".vet-metrics.jsonl")).text();

      const record = JSON.parse(text) as { hook: string; exitCode: number };

      expect(record.hook).toBe("pre-push");
      expect(record.exitCode).toBe(0);
    } finally {
      process.chdir(cwd);

      await rm(dir, { recursive: true, force: true });
    }
  });
});
