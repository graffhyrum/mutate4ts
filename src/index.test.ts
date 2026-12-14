import { test, expect } from "bun:test";
import { join } from "node:path";

test("index entry runs main for subprocess invocation", async () => {
  const indexPath = join(import.meta.dir, "index.ts");
  const proc = Bun.spawn(["bun", indexPath, "--help"], {
    cwd: join(import.meta.dir, ".."),
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = await new Response(proc.stdout).text();
  expect(await proc.exited).toBe(0);
  expect(stdout).toContain("Usage: mutate4ts");
});
