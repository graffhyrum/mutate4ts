import { describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const projectRoot = join(import.meta.dir, "..");
const cli = join(projectRoot, "src/index.ts");

function project(dir: string): void {
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "bunfig.toml"), "[test]\ncoverageThreshold = 0\n");
  writeFileSync(
    join(dir, "src", "target.ts"),
    "export function pick(flag: boolean): number {\n  if (flag) return 1;\n  return 0;\n}\n",
  );
  writeFileSync(
    join(dir, "src", "target.test.ts"),
    [
      'import { test, expect } from "bun:test";',
      'import { pick } from "./target";',
      'test("true", () => { expect(pick(true)).toBe(1); });',
      'test("false", () => { expect(pick(false)).toBe(0); });',
      "",
    ].join("\n"),
  );
}

function snapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const entry of readdirSync(dir, { recursive: true })) {
    const rel = String(entry);
    const abs = join(dir, rel);
    if (!statSync(abs).isFile()) continue;
    out.set(rel, new Bun.CryptoHasher("sha256").update(readFileSync(abs)).digest("hex"));
  }
  return out;
}

describe("working-tree isolation", () => {
  test("a mutation run leaves every target file unchanged, including during the run", async () => {
    const temp = mkdtempSync(join(tmpdir(), "mutate4ts-isolation-"));
    project(temp);
    try {
      const before = snapshot(temp);
      const source = join(temp, "src", "target.ts");
      const original = readFileSync(source, "utf8");
      let changedDuringRun = false;
      const proc = Bun.spawn(
        [
          "bun",
          "run",
          cli,
          "--test-command",
          "bun test",
          "--concurrency",
          "4",
          "--no-cache",
          "src/target.ts",
        ],
        { cwd: temp, stdout: "pipe", stderr: "pipe" },
      );
      const watcher = setInterval(() => {
        if (readFileSync(source, "utf8") !== original) changedDuringRun = true;
      }, 10);
      const [stdout, stderr] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      await proc.exited;
      clearInterval(watcher);
      expect(stdout).toContain("KILLED");
      expect(stderr).toBe("");
      expect(changedDuringRun).toBe(false);
      expect(snapshot(temp)).toEqual(before);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});
