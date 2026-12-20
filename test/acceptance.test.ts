import { test, expect, describe, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const projectRoot = join(import.meta.dir, "..");
const cli = join(projectRoot, "src/index.ts");

function run(args: readonly string[], cwd?: string) {
  const result = Bun.spawnSync(["bun", "run", cli, ...args], { cwd });

  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

async function writeTempProject(dir: string, files: Record<string, string>) {
  await Bun.write(join(dir, "package.json"), '{ "name": "test-proj" }\n');

  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });

    await Bun.write(join(dir, path), content);
  }
}

describe("mutate4ts CLI", () => {
  let nonTsResult: ReturnType<typeof run>;
  let missingScanResult: ReturnType<typeof run>;
  let invalidLinesResult: ReturnType<typeof run>;
  let genericsScanResult: ReturnType<typeof run>;

  beforeAll(() => {
    nonTsResult = run(["--report", "json", "somefile.js"]);

    missingScanResult = run(["--scan", "test/fixtures/does-not-exist.ts"]);

    invalidLinesResult = run(["--lines", "abc", "test/fixtures/sample.ts"]);

    genericsScanResult = run(["--scan", "test/fixtures/generics.ts"]);
  });

  test("ignores a non-TypeScript path in the legacy positional", () => {
    expect(nonTsResult.exitCode).toBe(0);

    const doc = JSON.parse(nonTsResult.stdout);

    expect(doc.files).toEqual([]);
  });

  describe("boolean mutations detected and killed by tests", () => {
    let tempDir: string;
    let stdout: string;
    let exitCode: number;

    beforeAll(async () => {
      tempDir = mkdtempSync(join(tmpdir(), "mutate4ts-bool-"));

      await writeTempProject(tempDir, {
        "src/target.ts": "export function isTrue() { return true; }\n",
        "src/target.test.ts": [
          'import { test, expect } from "bun:test";',
          'import { isTrue } from "./target.ts";',
          'test("isTrue", () => { expect(isTrue()).toBe(true); });',
          "",
        ].join("\n"),
      });

      const result = Bun.spawnSync(
        ["bun", "run", cli, "--test-command", "bun test", "src/target.ts"],
        { cwd: tempDir },
      );

      stdout = result.stdout.toString();

      exitCode = result.exitCode;
    });

    afterAll(() => {
      rmSync(tempDir, { recursive: true, force: true });
    });

    test("KILLED when test catches boolean mutation", () => {
      expect(stdout).toContain("KILLED");
      expect(exitCode).toBe(0);
    });
  });

  describe("exit code 1 when a mutation survives", () => {
    let tempDir: string;
    let stdout: string;
    let exitCode: number;

    beforeAll(async () => {
      tempDir = mkdtempSync(join(tmpdir(), "mutate4ts-survive-"));

      await writeTempProject(tempDir, {
        "src/target.ts": "export function isTrue() { return true; }\n",
        "src/target.test.ts": [
          'import { test } from "bun:test";',
          'import { isTrue } from "./target.ts";',
          'test("isTrue", () => { isTrue(); });',
          "",
        ].join("\n"),
      });

      const result = Bun.spawnSync(
        ["bun", "run", cli, "--test-command", "bun test", "src/target.ts"],
        { cwd: tempDir },
      );

      stdout = result.stdout.toString();

      exitCode = result.exitCode;
    });

    afterAll(() => rmSync(tempDir, { recursive: true, force: true }));

    test("exits 1 and reports SURVIVED", () => {
      expect(stdout).toContain("SURVIVED");
      expect(exitCode).toBe(1);
    });
  });

  describe("exit code 3 when a mutation errors", () => {
    let tempDir: string;
    let stdout: string;
    let exitCode: number;

    beforeAll(async () => {
      tempDir = mkdtempSync(join(tmpdir(), "mutate4ts-error-"));

      await writeTempProject(tempDir, {
        "src/target.ts": "export function isTrue() { return true; }\n",
      });

      const script = join(tempDir, "once.sh");

      await Bun.write(script, '#!/bin/sh\nrm -- "$0"\n');

      chmodSync(script, 0o755);

      const result = Bun.spawnSync(["bun", "run", cli, "--test-command", script, "src/target.ts"], {
        cwd: tempDir,
      });

      stdout = result.stdout.toString();

      exitCode = result.exitCode;
    });

    afterAll(() => rmSync(tempDir, { recursive: true, force: true }));

    test("exits 3 when the test command cannot be spawned after the baseline", () => {
      expect(stdout).toContain("ERROR");
      expect(exitCode).toBe(3);
    });
  });

  describe("exit code 4 when restoring the source fails", () => {
    let tempDir: string;
    let stderr: string;
    let exitCode: number;

    beforeAll(async () => {
      tempDir = mkdtempSync(join(tmpdir(), "mutate4ts-restore-"));

      await writeTempProject(tempDir, {
        "src/target.ts": "export function isTrue() { return true; }\n",
      });

      const script = join(tempDir, "break-restore.sh");

      const body = [
        "#!/bin/sh",
        "if [ -e .baseline-done ]; then rm -f src/target.ts; mkdir src/target.ts; exit 1; fi",
        ": > .baseline-done",
        "",
      ].join("\n");

      await Bun.write(script, body);

      chmodSync(script, 0o755);

      const result = Bun.spawnSync(["bun", "run", cli, "--test-command", script, "src/target.ts"], {
        cwd: tempDir,
      });

      stderr = result.stderr.toString();

      exitCode = result.exitCode;
    });

    afterAll(() => rmSync(tempDir, { recursive: true, force: true }));

    test("exits 4 and names the file that may still be mutated", () => {
      expect(exitCode).toBe(4);
      expect(stderr).toMatch(/^Error: /m);
      expect(stderr).toContain("src/target.ts");
      expect(stderr).toContain("may still contain a mutation");
      expect(stderr).not.toContain("    at ");
    });
  });

  describe("baseline test failure exits with code 2", () => {
    let tempDir: string;
    let stderr: string;
    let exitCode: number;

    beforeAll(async () => {
      tempDir = mkdtempSync(join(tmpdir(), "mutate4ts-fail-"));

      await writeTempProject(tempDir, {
        "src/target.ts": "export function f() { return 1; }\n",
        "src/target.test.ts": [
          'import { test, expect } from "bun:test";',
          'import { f } from "./target.ts";',
          'test("f", () => { expect(1).toBe(2); });',
          "",
        ].join("\n"),
      });

      const result = Bun.spawnSync(
        ["bun", "run", cli, "--test-command", "bun test", "src/target.ts"],
        { cwd: tempDir },
      );

      stderr = result.stderr.toString();

      exitCode = result.exitCode;
    });

    afterAll(() => {
      rmSync(tempDir, { recursive: true, force: true });
    });

    test("exits with code 2, an Error line and no stack trace when baseline tests fail", () => {
      expect(exitCode).toBe(2);
      expect(stderr).toContain("Error: BaselineFailedError");
      expect(stderr).not.toContain("    at ");
    });
  });

  test("skips a missing source file in --scan mode", () => {
    expect(missingScanResult.exitCode).toBe(0);
    expect(missingScanResult.stdout).toContain("No mutation sites found");
  });

  test("rejects invalid --lines value", () => {
    expect(invalidLinesResult.exitCode).toBe(2);
    expect(invalidLinesResult.stderr).toContain("Invalid");
  });

  test("--scan on generics fixture ignores generic angle brackets", () => {
    expect(genericsScanResult.exitCode).toBe(0);

    const siteLines = genericsScanResult.stdout
      .split("\n")
      .filter((l) => l.includes("generics.ts:"));

    const hasCompare = siteLines.some((l) => l.includes("generics.ts:10:"));

    expect(hasCompare).toBe(true);

    const hasGenericAngle = siteLines.some(
      (l) => l.includes("generics.ts:1:") || l.includes("generics.ts:5:"),
    );

    expect(hasGenericAngle).toBe(false);
  });
});
