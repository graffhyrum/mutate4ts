import { beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { main } from "./index.ts";

let stdout = "";
let exitCode = -1;

beforeAll(async () => {
  const indexPath = join(import.meta.dir, "index.ts");

  const proc = Bun.spawn(["bun", indexPath, "--help"], {
    cwd: join(import.meta.dir, ".."),
    stdout: "pipe",
    stderr: "pipe",
  });

  stdout = await new Response(proc.stdout).text();

  exitCode = await proc.exited;
});

test("index entry runs main for subprocess invocation", () => {
  expect(exitCode).toBe(0);
  expect(stdout).toContain("Usage: mutate4ts");
});

test("index entry rethrows unexpected parse errors", async () => {
  await Promise.resolve(expect(main(null as never, (() => undefined) as never)).rejects.toThrow());
});

test("index entry exits on a parse error through the injected exit", async () => {
  let code: number | undefined;

  await main(["bun", "mutate4ts", "--nope"], ((c: number) => {
    code = c;

    return undefined as never;
  }) as never);

  expect(code).toBe(2);
});
