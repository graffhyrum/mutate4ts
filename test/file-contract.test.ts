import { test, expect, describe, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const projectRoot = join(import.meta.dir, "..");
const cli = join(projectRoot, "src/index.ts");

const PASS_TEST = "bun -e process.exit(0)";

function run(args: readonly string[], cwd: string, stdin?: string) {
  const proc = Bun.spawnSync(["bun", "run", cli, ...args], {
    cwd,
    stdin: stdin ? Buffer.from(stdin, "utf8") : undefined,
  });

  return {
    exitCode: proc.exitCode,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  };
}

function parseReport(stdout: string) {
  return JSON.parse(stdout.trim()) as {
    exitCode: number;
    ok: boolean;
    files: { path: string; violations: number; baseline: number; status: string }[];
    totals: { files: number; violations: number; failed: number };
    tool: string;
    schema: string;
  };
}

async function writeProject(dir: string, files: Record<string, string>) {
  await Bun.write(join(dir, "package.json"), '{ "name": "contract-fixture" }\n');

  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });

    await Bun.write(join(dir, path), content);
  }
}

const DIRTY_TWO = [
  "export function a() {",
  "  return true;",
  "}",
  "export function b() {",
  "  return false;",
  "}",
].join("\n");

const CLEAN = "export type T = { readonly n: number };\n";

function baselinePath(dir: string) {
  return join(dir, ".quality/mutate4ts-baseline.json");
}

type RunResult = ReturnType<typeof run>;

describe("file-list contract", () => {
  describe("empty list and full scan", () => {
    let dir: string;

    let results: {
      legacy: RunResult;
      scopedSingle: RunResult;
      full: RunResult;
      fromStdin: RunResult;
      scopedClean: RunResult;
      scopedDirty: RunResult;
      discovery: RunResult;
    };

    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), "m4t-contract-full-"));

      await writeProject(dir, {
        "src/dirty-a.ts": DIRTY_TWO,
        "src/dirty-b.ts": "export function c() { return 1 > 0; }\n",
        "src/clean.ts": CLEAN,
        "src/clean.test.ts": 'import "./clean.ts";\n',
        "README.md": "# x\n",
      });

      const plainDir = mkdtempSync(join(tmpdir(), "m4t-discovery-"));

      await writeProject(plainDir, {
        "src/clean.ts": CLEAN,
        "src/dirty-a.ts": CLEAN,
        "src/dirty-b.ts": CLEAN,
        "src/clean.test.ts": 'import "./clean.ts";\n',
        "README.md": "# x\n",
      });

      const discovery = run(["--report", "json", "--test-command", PASS_TEST], plainDir);

      rmSync(plainDir, { recursive: true, force: true });

      results = {
        legacy: run(
          ["--report", "json", "--test-command", PASS_TEST, "--lines", "2", "src/dirty-a.ts"],
          dir,
        ),
        scopedSingle: run(
          [
            "--report",
            "json",
            "--test-command",
            PASS_TEST,
            "--lines",
            "2",
            "--files",
            "src/dirty-a.ts",
          ],
          dir,
        ),
        full: run(["--report", "json", "--test-command", PASS_TEST, "--lines", "2"], dir),
        fromStdin: run(
          ["--report", "json", "--test-command", PASS_TEST, "--lines", "2", "--files-from", "-"],
          dir,
          "",
        ),
        scopedClean: run(
          ["--report", "json", "--test-command", PASS_TEST, "--files", "src/clean.ts"],
          dir,
        ),
        scopedDirty: run(
          [
            "--report",
            "json",
            "--test-command",
            PASS_TEST,
            "--lines",
            "2",
            "--files",
            "src/dirty-a.ts",
          ],
          dir,
        ),
        discovery,
      };
    });

    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    test("single dirty file matches legacy one-file run", () => {
      expect(results.scopedSingle.exitCode).toBe(results.legacy.exitCode);

      expect(parseReport(results.scopedSingle.stdout)).toEqual(parseReport(results.legacy.stdout));
    });

    test("empty files-from stdin performs a full scan", () => {
      expect(results.fromStdin.exitCode).toBe(results.full.exitCode);

      expect(parseReport(results.fromStdin.stdout).totals.files).toBe(
        parseReport(results.full.stdout).totals.files,
      );
    });

    test("scoped clean file only", () => {
      expect(results.scopedClean.exitCode).toBe(0);

      const doc = parseReport(results.scopedClean.stdout);

      expect(doc.files.map((f) => f.path)).toEqual(["src/clean.ts"]);
      expect(doc.files.some((f) => f.path.includes("dirty"))).toBe(false);
    });

    test("scoped one dirty file", () => {
      expect(results.scopedDirty.exitCode).toBe(1);

      const doc = parseReport(results.scopedDirty.stdout);

      expect(doc.totals.failed).toBe(1);
      expect(doc.files.some((f) => f.path === "src/dirty-b.ts")).toBe(false);
    });

    test("no-argument run reports discovery set only", () => {
      const doc = parseReport(results.discovery.stdout);
      const paths = doc.files.map((f) => f.path).sort();

      expect(paths).toEqual(["src/clean.ts", "src/dirty-a.ts", "src/dirty-b.ts"]);
      expect(paths).not.toContain("src/clean.test.ts");
      expect(paths).not.toContain("README.md");
    });
  });

  describe("files-from with many paths", () => {
    let dir: string;

    let results: { single: RunResult; many: RunResult; missingOnly: RunResult };

    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), "m4t-contract-2k-"));

      const files: Record<string, string> = { "README.md": "#\n" };

      files["src/f0.ts"] = DIRTY_TWO;

      for (let i = 1; i < 1998; i++) {
        files[`src/f${i}.ts`] = CLEAN;
      }

      await writeProject(dir, files);

      const lines = [
        ...Array.from({ length: 1998 }, (_, i) => `src/f${i}.ts`),
        "src/missing.ts",
        "README.md",
      ];

      results = {
        single: run(
          ["--report", "json", "--test-command", PASS_TEST, "--files", "src/f0.ts", "--lines", "2"],
          dir,
        ),
        many: run(
          ["--report", "json", "--test-command", PASS_TEST, "--lines", "2", "--files-from", "-"],
          dir,
          `${lines.join("\n")}\n`,
        ),
        missingOnly: run(["--report", "json", "--files", "src/missing.ts"], dir),
      };
    });

    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    test("accepts 2000 stdin paths", async () => {
      const doc = parseReport(results.many.stdout);

      expect(doc.files.length).toBe(1998);
      expect(doc.files.some((f) => f.path === "README.md")).toBe(false);
      expect(doc.files.some((f) => f.path === "src/missing.ts")).toBe(false);
      expect(results.many.exitCode).toBe(results.single.exitCode);
    });

    test("missing-only list exits 0 with empty files", () => {
      expect(results.missingOnly.exitCode).toBe(0);
      expect(parseReport(results.missingOnly.stdout).files).toEqual([]);
    });
  });

  describe("shrink-only baseline", () => {
    const base = () => ({
      version: 1,
      files: { "src/a.ts": 2, "src/b.ts": 0 },
    });

    type ShrinkCase = {
      result: RunResult;
      baselineBefore: string;
      baselineAfter: string;
    };

    async function writeBase(dir: string, doc: { version: number; files: Record<string, number> }) {
      await Bun.write(baselinePath(dir), `${JSON.stringify(doc, null, 2)}\n`);
    }

    async function shrinkCase(
      setup: (dir: string) => void | Promise<void>,
      args: (dir: string) => readonly string[],
    ) {
      const dir = mkdtempSync(join(tmpdir(), "m4t-contract-shrink-"));

      await writeProject(dir, {
        "src/a.ts": DIRTY_TWO,
        "src/b.ts": CLEAN,
        "src/c.ts": "export function z() { return true; }\n",
      });

      mkdirSync(join(dir, ".quality"), { recursive: true });

      await setup(dir);

      const baselineBefore = await Bun.file(baselinePath(dir)).text();

      const result = run(args(dir), dir);

      const baselineAfter = await Bun.file(baselinePath(dir)).text();

      rmSync(dir, { recursive: true, force: true });

      return { result, baselineBefore, baselineAfter };
    }

    let cases: {
      atTwo: ShrinkCase;
      atThree: ShrinkCase;
      shrunk: ShrinkCase;
      unlisted: ShrinkCase;
      renamed: ShrinkCase;
    };

    beforeAll(async () => {
      cases = {
        atTwo: await shrinkCase(
          (dir) => writeBase(dir, base()),
          () => ["--report", "json", "--test-command", PASS_TEST, "--lines", "2", "src/a.ts"],
        ),
        atThree: await shrinkCase(
          (dir) => writeBase(dir, base()),
          () => [
            "--report",
            "json",
            "--test-command",
            PASS_TEST,
            "--lines",
            "2,5",
            "--update-baseline",
            "src/a.ts",
          ],
        ),
        shrunk: await shrinkCase(
          async (dir) => {
            await writeBase(dir, { version: 1, files: { "src/a.ts": 4 } });

            await Bun.write(join(dir, "src/a.ts"), "export function a() {\n  return true;\n}\n");
          },
          () => [
            "--report",
            "json",
            "--test-command",
            PASS_TEST,
            "--lines",
            "2",
            "--update-baseline",
            "src/a.ts",
          ],
        ),
        unlisted: await shrinkCase(
          (dir) => writeBase(dir, base()),
          () => [
            "--report",
            "json",
            "--test-command",
            PASS_TEST,
            "--lines",
            "1",
            "--files",
            "src/c.ts",
          ],
        ),
        renamed: await shrinkCase(
          async (dir) => {
            await writeBase(dir, { version: 1, files: { "old.ts": 2 } });

            await Bun.write(join(dir, "new.ts"), DIRTY_TWO);

            const pairs = join(dir, "renames.txt");

            await Bun.write(pairs, "old.ts\tnew.ts\n");
          },
          (dir) => [
            "--report",
            "json",
            "--test-command",
            PASS_TEST,
            "--lines",
            "2",
            "--renames-from",
            join(dir, "renames.txt"),
            "--files",
            "new.ts",
          ],
        ),
      };
    });

    test("a.ts still at 2 violations", () => {
      expect(cases.atTwo.result.exitCode).toBe(0);

      const row = parseReport(cases.atTwo.result.stdout).files[0];

      expect(row).toMatchObject({ path: "src/a.ts", violations: 2, baseline: 2, status: "ok" });
      expect(cases.atTwo.baselineAfter).toContain('"src/a.ts": 2');
    });

    test("a.ts at 3 violations fails and does not update", () => {
      expect(cases.atThree.result.exitCode).toBe(1);
      expect(parseReport(cases.atThree.result.stdout).files[0]?.status).toBe("fail");
      expect(cases.atThree.baselineAfter).toBe(cases.atThree.baselineBefore);
    });

    test("shrink stored count with --update-baseline", () => {
      expect(cases.shrunk.result.exitCode).toBe(0);
      expect(parseReport(cases.shrunk.result.stdout).files[0]?.violations).toBe(2);
      expect(cases.shrunk.baselineAfter).toContain('"src/a.ts": 2');
    });

    test("new file with violation fails without key", () => {
      expect(cases.unlisted.result.exitCode).toBe(1);
    });

    test("rename carry without update-baseline", () => {
      expect(cases.renamed.result.exitCode).toBe(0);

      const row = parseReport(cases.renamed.result.stdout).files[0];

      expect(row?.path).toBe("new.ts");
      expect(row.baseline).toBe(2);
      expect(cases.renamed.baselineAfter).toContain("old.ts");
    });
  });

  describe("unlisted survivor does not fail scoped run", () => {
    let dir: string;
    let result: RunResult;

    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), "m4t-contract-scope-"));

      await writeProject(dir, {
        "src/dirty.ts": DIRTY_TWO,
        "src/clean.ts": CLEAN,
      });

      result = run(
        ["--report", "json", "--test-command", PASS_TEST, "--files", "src/clean.ts"],
        dir,
      );
    });

    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    test("only selected file affects exit", () => {
      expect(result.exitCode).toBe(0);

      expect(parseReport(result.stdout).files).toEqual([
        { path: "src/clean.ts", violations: 0, baseline: 0, status: "ok" },
      ]);
    });
  });

  describe("stdin file list", () => {
    let result: RunResult;
    let firstPath: string | undefined;

    beforeAll(async () => {
      const dir = mkdtempSync(join(tmpdir(), "m4t-stdin-"));

      await writeProject(dir, { "src/a.ts": CLEAN });

      result = run(
        ["--report", "json", "--test-command", PASS_TEST, "--files-from", "-"],
        dir,
        "src/a.ts\n",
      );

      firstPath = parseReport(result.stdout).files[0]?.path;

      rmSync(dir, { recursive: true, force: true });
    });

    test("--files-from - reads stdin paths", () => {
      expect(result.exitCode).toBe(0);
      expect(firstPath).toBe("src/a.ts");
    });
  });
});
