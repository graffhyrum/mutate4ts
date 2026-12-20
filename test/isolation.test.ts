import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const projectRoot = join(import.meta.dir, "..");
const cli = join(projectRoot, "src/index.ts");

async function project(dir: string) {
  mkdirSync(join(dir, "src"), { recursive: true });

  await Bun.write(join(dir, "bunfig.toml"), "[test]\ncoverageThreshold = 0\n");

  await Bun.write(
    join(dir, "src", "target.ts"),
    "export function pick(flag: boolean): number {\n  if (flag) return 1;\n  return 0;\n}\n",
  );

  await Bun.write(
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

async function snapshot(dir: string) {
  const out = new Map<string, string>();

  for (const entry of readdirSync(dir, { recursive: true })) {
    const rel = String(entry);
    const abs = join(dir, rel);

    if (!statSync(abs).isFile()) continue;

    out.set(rel, new Bun.CryptoHasher("sha256").update(await Bun.file(abs).bytes()).digest("hex"));
  }

  return out;
}

describe("working-tree isolation", () => {
  let temp: string;
  let stdout = "";
  let stderr = "";
  let changedDuringRun = false;
  let before: Map<string, string>;
  let after: Map<string, string>;

  beforeAll(async () => {
    temp = mkdtempSync(join(tmpdir(), "mutate4ts-isolation-"));

    await project(temp);

    before = await snapshot(temp);

    const source = join(temp, "src", "target.ts");

    const original = await Bun.file(source).text();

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

    const watcher = setInterval(async () => {
      if ((await Bun.file(source).text()) !== original) changedDuringRun = true;
    }, 10);

    [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);

    await proc.exited;

    clearInterval(watcher);

    after = await snapshot(temp);
  });

  afterAll(() => rmSync(temp, { recursive: true, force: true }));

  test("a mutation run leaves every target file unchanged, including during the run", () => {
    expect(stdout).toContain("KILLED");
    expect(stderr).toBe("");
    expect(changedDuringRun).toBe(false);
    expect(after).toEqual(before);
  });
});
