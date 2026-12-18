import { test, expect, describe, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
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

function writeTempProject(dir: string, files: Record<string, string>): void {
  writeFileSync(join(dir, "package.json"), '{ "name": "test-proj" }\n');
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

describe("mutate4ts CLI", () => {
  test("ignores a non-TypeScript path in the legacy positional", () => {
    const result = run(["--report", "json", "somefile.js"]);
    expect(result.exitCode).toBe(0);
    const doc = JSON.parse(result.stdout);
    expect(doc.files).toEqual([]);
  });

  describe("boolean mutations detected and killed by tests", () => {
    let tempDir: string;

    beforeAll(() => {
      tempDir = mkdtempSync(join(tmpdir(), "mutate4ts-bool-"));
      writeTempProject(tempDir, {
        "src/target.ts": "export function isTrue() { return true; }\n",
        "src/target.test.ts": [
          'import { test, expect } from "bun:test";',
          'import { isTrue } from "./target.ts";',
          'test("isTrue", () => { expect(isTrue()).toBe(true); });',
          "",
        ].join("\n"),
      });
    });

    afterAll(() => {
      rmSync(tempDir, { recursive: true, force: true });
    });

    test("KILLED when test catches boolean mutation", () => {
      const result = Bun.spawnSync(
        ["bun", "run", cli, "--test-command", "bun test", "src/target.ts"],
        { cwd: tempDir },
      );
      const stdout = result.stdout.toString();
      expect(stdout).toContain("KILLED");
      expect(result.exitCode).toBe(0);
    });
  });

  describe("exit code 1 when a mutation survives", () => {
    let tempDir: string;

    beforeAll(() => {
      tempDir = mkdtempSync(join(tmpdir(), "mutate4ts-survive-"));
      writeTempProject(tempDir, {
        "src/target.ts": "export function isTrue() { return true; }\n",
        // The test calls the function but asserts nothing, so mutants survive.
        "src/target.test.ts": [
          'import { test } from "bun:test";',
          'import { isTrue } from "./target.ts";',
          'test("isTrue", () => { isTrue(); });',
          "",
        ].join("\n"),
      });
    });

    afterAll(() => rmSync(tempDir, { recursive: true, force: true }));

    test("exits 1 and reports SURVIVED", () => {
      const result = Bun.spawnSync(
        ["bun", "run", cli, "--test-command", "bun test", "src/target.ts"],
        { cwd: tempDir },
      );
      expect(result.stdout.toString()).toContain("SURVIVED");
      expect(result.exitCode).toBe(1);
    });
  });

  describe("exit code 3 when a mutation errors", () => {
    let tempDir: string;

    beforeAll(() => {
      tempDir = mkdtempSync(join(tmpdir(), "mutate4ts-error-"));
      writeTempProject(tempDir, {
        "src/target.ts": "export function isTrue() { return true; }\n",
      });
    });

    afterAll(() => rmSync(tempDir, { recursive: true, force: true }));

    test("exits 3 when the test command cannot be spawned after the baseline", () => {
      // Passes the baseline run, then deletes itself, so spawning it for the first mutant throws.
      const script = join(tempDir, "once.sh");
      writeFileSync(script, '#!/bin/sh\nrm -- "$0"\n', { mode: 0o755 });
      const result = Bun.spawnSync(["bun", "run", cli, "--test-command", script, "src/target.ts"], {
        cwd: tempDir,
      });
      expect(result.stdout.toString()).toContain("ERROR");
      expect(result.exitCode).toBe(3);
    });
  });

  describe("exit code 4 when restoring the source fails", () => {
    let tempDir: string;

    beforeAll(() => {
      tempDir = mkdtempSync(join(tmpdir(), "mutate4ts-restore-"));
      writeTempProject(tempDir, {
        "src/target.ts": "export function isTrue() { return true; }\n",
      });
    });

    afterAll(() => rmSync(tempDir, { recursive: true, force: true }));

    test("exits 4 and names the file that may still be mutated", () => {
      // Baseline passes. The first mutant run swaps the source for a directory of the same
      // name, so Bun.write fails with EISDIR when the original is restored. No chmod, so it
      // behaves the same for root and for ordinary users.
      const script = join(tempDir, "break-restore.sh");
      const body = [
        "#!/bin/sh",
        "if [ -e .baseline-done ]; then rm -f src/target.ts; mkdir src/target.ts; exit 1; fi",
        ": > .baseline-done",
        "",
      ].join("\n");
      writeFileSync(script, body, { mode: 0o755 });
      const result = Bun.spawnSync(["bun", "run", cli, "--test-command", script, "src/target.ts"], {
        cwd: tempDir,
      });
      const stderr = result.stderr.toString();
      expect(result.exitCode).toBe(4);
      expect(stderr).toMatch(/^Error: /m);
      expect(stderr).toContain("src/target.ts");
      expect(stderr).toContain("may still contain a mutation");
      expect(stderr).not.toContain("    at ");
    });
  });

  describe("baseline test failure exits with code 2", () => {
    let tempDir: string;

    beforeAll(() => {
      tempDir = mkdtempSync(join(tmpdir(), "mutate4ts-fail-"));
      writeTempProject(tempDir, {
        "src/target.ts": "export function f() { return 1; }\n",
        "src/target.test.ts": [
          'import { test, expect } from "bun:test";',
          'import { f } from "./target.ts";',
          'test("f", () => { expect(1).toBe(2); });',
          "",
        ].join("\n"),
      });
    });

    afterAll(() => {
      rmSync(tempDir, { recursive: true, force: true });
    });

    test("exits with code 2, an Error line and no stack trace when baseline tests fail", () => {
      const result = Bun.spawnSync(
        ["bun", "run", cli, "--test-command", "bun test", "src/target.ts"],
        { cwd: tempDir },
      );
      expect(result.exitCode).toBe(2);
      expect(result.stderr.toString()).toContain("Error: BaselineFailedError");
      expect(result.stderr.toString()).not.toContain("    at ");
    });
  });

  test("skips a missing source file in --scan mode", () => {
    const result = run(["--scan", "test/fixtures/does-not-exist.ts"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("No mutation sites found");
  });

  test("rejects invalid --lines value", () => {
    const result = run(["--lines", "abc", "test/fixtures/sample.ts"]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("Invalid");
  });

  test("--scan on generics fixture ignores generic angle brackets", () => {
    const result = run(["--scan", "test/fixtures/generics.ts"]);
    expect(result.exitCode).toBe(0);
    const siteLines = result.stdout.split("\n").filter((l) => l.includes("generics.ts:"));
    const hasCompare = siteLines.some((l) => l.includes("generics.ts:11:"));
    expect(hasCompare).toBe(true);
    const hasGenericAngle = siteLines.some(
      (l) => l.includes("generics.ts:2:") || l.includes("generics.ts:6:"),
    );
    expect(hasGenericAngle).toBe(false);
  });
});
