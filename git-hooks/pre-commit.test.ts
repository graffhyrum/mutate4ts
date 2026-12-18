import { expect, test, describe, beforeAll } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { bunSpawn, spawnEnv, writeSelectionFiles } from "./spawn.ts";
import { commandRows, extensionOf, main, runPreCommit } from "./pre-commit.ts";
import { exclusive } from "./lock.test-utils.ts";

type Metric = {
  readonly timestamp: string;
  readonly hook: string;
  readonly durationMs: number;
  readonly fileCount: number;
  readonly exitCode: number;
  readonly failedStep: string | null;
};

type Spawn = (argv: readonly string[]) => Promise<readonly [number, string, string]>;

const selected = JSON.stringify({
  schema: "ts-quality/file-selector/v1",
  files: ["README.md", "src/a.ts"],
  renames: [{ from: "src/old.ts", to: "src/a.ts" }],
  deletes: [],
});

test("extensionOf reads the last suffix and ignores dotfiles", () => {
  expect(extensionOf("src/a.ts")).toBe(".ts");
  expect(extensionOf("src/a.test.ts")).toBe(".ts");
  expect(extensionOf("Makefile")).toBe("");
  expect(extensionOf(".gitignore")).toBe("");
  expect(extensionOf("dir\\file.tsx")).toBe(".tsx");
});

test("commandRows checks format files and source gates", () => {
  const formatOnly = commandRows(["README.md"]);

  expect(formatOnly.map((row) => row[0])).toEqual(["fmt"]);
  expect(formatOnly[0]).toContain("README.md");

  const full = commandRows(["README.md", "src/a.ts"], "files.txt", "renames.txt");

  expect(full.map((row) => row[0])).toEqual(["fmt", "lint", "stepdown-rule", "rule-validator"]);

  expect(full[2]).toEqual([
    "stepdown-rule",
    "stepdown-rule",
    "analyze",
    "--files-from",
    "files.txt",
    "--renames-from",
    "renames.txt",
  ]);

  const noRename = commandRows(["src/a.ts"], "files.txt");

  expect(noRename[2]).toEqual([
    "stepdown-rule",
    "stepdown-rule",
    "analyze",
    "--files-from",
    "files.txt",
  ]);

  expect(commandRows(["logo.svg"])).toEqual([]);
});

test("a partially staged path fails before file-selector", async () => {
  const seen: string[] = [];
  const errors: string[] = [];

  const metric = await run(async (argv) => {
    seen.push(argv[0] ?? "");

    return [0, "MM src/a.ts\n", ""];
  }, errors);

  expect(metric.exitCode).toBe(1);
  expect(seen).toEqual(["git"]);
  expect(errors.join("")).toContain("src/a.ts is staged and has unstaged edits");
  expect(metric.failedStep).toBe("partial-staging");
  expect(metric.fileCount).toBe(1);
});

test("git status and file-selector failures are recorded", async () => {
  const statusErrors: string[] = [];

  const status = await run(async () => [4, "", "status broke\n"], statusErrors);

  expect(status.exitCode).toBe(4);
  expect(status.failedStep).toBe("status");
  expect(statusErrors).toEqual(["status broke\n"]);

  const emptyErrors: string[] = [];

  const quiet = await run(async () => [4, "", ""], emptyErrors);

  expect(quiet.exitCode).toBe(4);
  expect(emptyErrors).toEqual([]);

  const selectorErrors: string[] = [];

  const selector = await run(async (argv) => {
    if (argv[0] === "git") return [0, "", ""];

    return [2, "", "file-selector: not a repository\n"];
  }, selectorErrors);

  expect(selector.exitCode).toBe(2);
  expect(selector.failedStep).toBe("file-selector");
  expect(selectorErrors).toEqual(["file-selector: not a repository\n"]);
});

test("invalid selector json exits 2", async () => {
  const errors: string[] = [];

  const metric = await run(async (argv) => {
    if (argv[0] === "git") return [0, "", ""];

    return [0, "not-json", ""];
  }, errors);

  expect(metric.exitCode).toBe(2);
  expect(metric.failedStep).toBe("file-selector");
  expect(errors.join("")).toContain("file-selector:");
});

test("an empty selection exits 0 without gates", async () => {
  const seen: string[] = [];

  const metric = await run(async (argv) => {
    seen.push(argv[0] ?? "");

    if (argv[0] === "git") return [0, "", ""];

    return [0, emptySelection(), ""];
  });

  expect(metric.exitCode).toBe(0);
  expect(metric.fileCount).toBe(0);
  expect(metric.failedStep).toBeNull();
  expect(seen).toEqual(["git", "file-selector"]);
});

test("staged sources run fmt, lint, stepdown, and rule-validator", async () => {
  const argvSeen: string[][] = [];

  const metric = await run(
    async (argv) => {
      argvSeen.push([...argv]);

      if (argv[0] === "git") return [0, "", ""];

      if (argv[0] === "file-selector") return [0, selected, ""];

      return [0, "", ""];
    },
    [],
    async (files, renames) => {
      expect(files).toContain("src/a.ts");
      expect(files).not.toContain("README.md");
      expect(renames).toBe("src/old.ts\tsrc/a.ts\n");

      return ["files.txt", "renames.txt"];
    },
  );

  expect(metric.exitCode).toBe(0);
  expect(metric.fileCount).toBe(2);
  expect(metric.failedStep).toBeNull();

  expect(argvSeen.map((argv) => argv[0])).toEqual([
    "git",
    "file-selector",
    "bun",
    "oxlint",
    "stepdown-rule",
    "rule-validator",
  ]);
});

test("a failing fmt stops later gates", async () => {
  const seen: string[] = [];
  const out: string[] = [];

  const metric = await run(
    async (argv) => {
      seen.push(argv[0] ?? "");

      if (argv[0] === "git") return [0, "", ""];

      if (argv[0] === "file-selector") return [0, selected, ""];

      return [5, "fmt-out", "fmt-err"];
    },
    [],
    async () => ["files.txt", "renames.txt"],
    out,
  );

  expect(metric.exitCode).toBe(5);
  expect(metric.failedStep).toBe("fmt");
  expect(seen).toEqual(["git", "file-selector", "bun"]);
  expect(out).toEqual(["fmt-out"]);
});

test("a markdown-only selection checks format and skips source gates", async () => {
  const seen: string[] = [];

  const metric = await run(async (argv) => {
    seen.push(argv[0] ?? "");

    if (argv[0] === "git") return [0, "", ""];

    return [0, selection(["README.md"]), ""];
  });

  expect(metric.exitCode).toBe(0);
  expect(seen).toEqual(["git", "file-selector", "bun"]);
});

test("writeSelectionFiles and bunSpawn talk to the filesystem", async () => {
  const [filesPath, renamesPath] = await writeSelectionFiles("src/a.ts\n", "");

  expect(await Bun.file(filesPath).text()).toBe("src/a.ts\n");

  expect(await Bun.file(renamesPath).text()).toBe("");

  const [code, stdout] = await bunSpawn(["bun", "-e", "process.stdout.write('hi')"]);

  expect(code).toBe(0);
  expect(stdout).toBe("hi");
});

test("spawnEnv prepends the local bin and keeps Windows Path", () => {
  const bin = spawnEnv({ PATH: "/usr/bin", OPTIONAL: undefined }).PATH ?? "";

  expect(bin.endsWith(`${path.delimiter}/usr/bin`)).toBe(true);
  expect(bin.includes("node_modules")).toBe(true);

  const again = spawnEnv({ PATH: bin });

  expect(again.PATH).toBe(bin);

  const windows = spawnEnv({ Path: "C:\\bin" });

  expect(windows.Path?.includes("node_modules")).toBe(true);
  expect(windows.PATH).toBeUndefined();

  const empty = spawnEnv({});

  expect(empty.PATH?.includes("node_modules")).toBe(true);
});

describe("main on a real repository", () => {
  let partialStageExit: number;
  let formatFailureExit: number;
  let cleanExit: number;
  let cleanRecord: Metric;

  beforeAll(async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "mutate4ts-commit-"));

    try {
      await git(["init", "-q", "-b", "main"], dir);

      const file = path.join(dir, "a.ts");

      await Bun.write(file, "export const value = 1;\n");

      await git(["add", "--", "a.ts"], dir);

      await Bun.write(file, "export const value = 2;\n");

      partialStageExit = await inDir(dir, main);

      await git(["add", "--", "a.ts"], dir);

      await Bun.write(file, "export const value=1\n");

      await git(["add", "--", "a.ts"], dir);

      formatFailureExit = await inDir(dir, main);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }

    const cleanDir = await mkdtemp(path.join(tmpdir(), "mutate4ts-commit-"));

    try {
      await git(["init", "-q", "-b", "main"], cleanDir);

      await exclusive(async () => {
        const cwd = process.cwd();

        process.chdir(cleanDir);

        try {
          cleanExit = await main();
        } finally {
          process.chdir(cwd);
        }
      });

      const text = await Bun.file(path.join(cleanDir, ".vet-metrics.jsonl")).text();

      cleanRecord = metricOf(JSON.parse(text));
    } finally {
      await rm(cleanDir, { recursive: true, force: true });
    }
  });

  test("main reports a partial stage and a format failure", () => {
    expect(partialStageExit).toBe(1);
    expect(formatFailureExit).toBe(1);
  });

  test("main records a clean index", () => {
    expect(cleanExit).toBe(0);
    expect(cleanRecord.hook).toBe("pre-commit");
    expect(cleanRecord.exitCode).toBe(0);
    expect(cleanRecord.fileCount).toBe(0);
    expect(cleanRecord.failedStep).toBeNull();
  });
});

async function run(
  spawn: Spawn,
  errors: string[] = [],
  writeLists: (files: string, renames: string) => Promise<readonly [string, string]> = async () => [
    "files.txt",
    "renames.txt",
  ],
  out: string[] = [],
) {
  const records: unknown[] = [];

  const code = await runPreCommit({
    spawn,
    writeLists,
    writeErr: (text) => {
      errors.push(text);
    },
    writeOut: (text) => {
      out.push(text);
    },
    record: async (entry) => {
      records.push(entry);
    },
    now: sequence(1_000, 5),
  });

  const entry = records[0];

  if (entry === undefined) throw new Error("missing metric");

  expect(records).toHaveLength(1);

  const metric = metricOf(entry);

  expect(metric.hook).toBe("pre-commit");
  expect(metric.exitCode).toBe(code);
  expect(metric.durationMs).toBe(5);

  return metric;
}

function metricOf(value: unknown) {
  const parsed: unknown = JSON.parse(JSON.stringify(value));

  if (!isMetric(parsed)) throw new Error("metric");

  return parsed;
}

function isMetric(value: unknown): value is Metric {
  if (typeof value !== "object" || value === null) return false;

  return (
    "timestamp" in value &&
    "hook" in value &&
    "durationMs" in value &&
    "fileCount" in value &&
    "exitCode" in value &&
    "failedStep" in value
  );
}

function sequence(start: number, step: number) {
  let tick = start;

  return () => {
    tick += step;

    return tick;
  };
}

function emptySelection() {
  return selection([]);
}

function selection(files: readonly string[]) {
  return JSON.stringify({
    schema: "ts-quality/file-selector/v1",
    files,
    renames: [],
    deletes: [],
  });
}

async function inDir(dir: string, body: () => Promise<number>) {
  return exclusive(async () => {
    const cwd = process.cwd();

    process.chdir(dir);

    try {
      return await body();
    } finally {
      process.chdir(cwd);
    }
  });
}

async function git(args: readonly string[], cwd: string) {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });

  const code = await proc.exited;

  if (code !== 0) throw new Error(await new Response(proc.stderr).text());
}
