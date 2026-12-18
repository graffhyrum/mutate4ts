import { expect, test } from "bun:test";
import { chmod, mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { exclusive } from "./lock.ts";
import { exitCodeOf, gitText, main, setupHooks } from "../../scripts/setup-hooks.ts";

test("exit codes and git text are normalized", () => {
  expect(exitCodeOf(null)).toBe(1);
  expect(exitCodeOf(0)).toBe(0);
  expect(exitCodeOf(4)).toBe(4);
  expect(gitText("true\n")).toBe("true");
  expect(gitText("true\r\n")).toBe("true");
  expect(gitText("true")).toBe("true");
  expect(gitText(Buffer.from("false\n"))).toBe("false");
});

test("a git root gets core.hooksPath set to .githooks", async () => {
  await withRepo(async (dir) => {
    expect(setupHooks(dir)).toBe(0);
    expect(await hooksPath(dir)).toBe(".githooks");
  });
});

test("a subdirectory and a non-repo skip the config write", async () => {
  await withRepo(async (dir) => {
    const sub = path.join(dir, "pkg");
    await mkdir(sub);
    expect(setupHooks(sub)).toBe(0);
    expect(await hooksPath(dir)).toBeUndefined();
  });
  const outside = await mkdtemp(path.join(tmpdir(), "mutate4ts-hooks-"));
  try {
    expect(setupHooks(outside)).toBe(0);
    expect(setupHooks(path.join(outside, "missing"))).toBe(0);
  } finally {
    await rm(outside, { recursive: true, force: true });
  }
});

test("main points core.hooksPath at .githooks", async () => {
  await withRepo(async (dir) => {
    await exclusive(async () => {
      const cwd = process.cwd();
      process.chdir(dir);
      try {
        expect(main()).toBe(0);
      } finally {
        process.chdir(cwd);
      }
    });
    expect(await hooksPath(dir)).toBe(".githooks");
  });
});

test("a read-only git dir returns the git failure", async () => {
  await withRepo(async (dir) => {
    const gitDir = path.join(dir, ".git");
    await chmod(gitDir, 0o555);
    try {
      expect(setupHooks(dir)).not.toBe(0);
    } finally {
      await chmod(gitDir, 0o755);
    }
  });
});

test("exclusive runs one body at a time and releases after a throw", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "mutate4ts-lock-"));
  const lockPath = path.join(dir, "lock");
  const order: string[] = [];
  let markFirstStarted = () => {};
  const firstStarted = new Promise<void>((resolve) => {
    markFirstStarted = resolve;
  });
  try {
    const first = exclusive(async () => {
      order.push("first-start");
      markFirstStarted();
      await Bun.sleep(40);
      order.push("first-end");
      return 1;
    }, lockPath);
    await firstStarted;
    const second = exclusive(async () => {
      order.push("second");
      return 2;
    }, lockPath);
    expect(await first).toBe(1);
    expect(await second).toBe(2);
    expect(order).toEqual(["first-start", "first-end", "second"]);
    let boom = "";
    try {
      await exclusive(async () => {
        throw new Error("boom");
      }, lockPath);
    } catch (error) {
      boom = error instanceof Error ? error.message : "";
    }
    expect(boom).toBe("boom");
    expect(await exclusive(async () => "after", lockPath)).toBe("after");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a lock path whose parent is missing fails instead of waiting", async () => {
  const missing = path.join(tmpdir(), "mutate4ts-lock-missing", "lock");
  let failed = false;
  try {
    await exclusive(async () => 1, missing);
  } catch {
    failed = true;
  }
  expect(failed).toBe(true);
});

test("hook entrypoints invoke the bun scripts", async () => {
  const preCommit = await Bun.file(".githooks/pre-commit").text();
  const prePush = await Bun.file(".githooks/pre-push").text();
  const preMerge = await Bun.file(".githooks/pre-merge-commit").text();
  expect(preCommit).toContain('["bun", "scripts/pre-commit.ts"]');
  expect(prePush).toContain('["bun", "scripts/gate/pre-push.ts", "pre-push"]');
  expect(preMerge).toContain('["bun", "scripts/gate/pre-push.ts", "pre-merge-commit"]');
  const stop = await Bun.file(".cursor/hooks.json").json();
  expect(stop).toEqual({
    version: 1,
    hooks: { stop: [{ command: "bun run vet --quiet" }] },
  });
});

async function withRepo(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), "mutate4ts-hooks-"));
  try {
    await runGit(["init", "-q", "-b", "main"], dir);
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function hooksPath(dir: string): Promise<string | undefined> {
  const proc = Bun.spawn(["git", "config", "--get", "core.hooksPath"], {
    cwd: dir,
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = await new Response(proc.stdout).text();
  if ((await proc.exited) !== 0) return undefined;
  return stdout.trim();
}

async function runGit(args: readonly string[], cwd: string): Promise<void> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const code = await proc.exited;
  if (code !== 0) throw new Error(await new Response(proc.stderr).text());
}
