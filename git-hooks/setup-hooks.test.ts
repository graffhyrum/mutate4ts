import { expect, test, describe, beforeAll } from "bun:test";
import { chmod, mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { exclusive } from "./lock.test-utils.ts";
import { exitCodeOf, gitText, main, setupHooks } from "./setup-hooks.ts";

test("exit codes and git text are normalized", () => {
  expect(exitCodeOf(null)).toBe(1);
  expect(exitCodeOf(0)).toBe(0);
  expect(exitCodeOf(4)).toBe(4);
  expect(gitText("true\n")).toBe("true");
  expect(gitText("true\r\n")).toBe("true");
  expect(gitText("true")).toBe("true");
  expect(gitText(Buffer.from("false\n"))).toBe("false");
});

describe("a git root gets core.hooksPath set to .githooks", () => {
  let exit: number;
  let pathValue: string | undefined;

  beforeAll(async () => {
    await withRepo(async (dir) => {
      exit = setupHooks(dir);

      pathValue = await hooksPath(dir);
    });
  });

  test("a git root gets core.hooksPath set to .githooks", () => {
    expect(exit).toBe(0);
    expect(pathValue).toBe(".githooks");
  });
});

describe("a subdirectory and a non-repo skip the config write", () => {
  let subExit: number;
  let rootPath: string | undefined;
  let outsideExit: number;
  let missingExit: number;

  beforeAll(async () => {
    await withRepo(async (dir) => {
      const sub = path.join(dir, "pkg");

      await mkdir(sub);

      subExit = setupHooks(sub);

      rootPath = await hooksPath(dir);
    });

    const outside = await mkdtemp(path.join(tmpdir(), "mutate4ts-hooks-"));

    try {
      outsideExit = setupHooks(outside);

      missingExit = setupHooks(path.join(outside, "missing"));
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  test("a subdirectory and a non-repo skip the config write", () => {
    expect(subExit).toBe(0);
    expect(rootPath).toBeUndefined();
    expect(outsideExit).toBe(0);
    expect(missingExit).toBe(0);
  });
});

describe("main points core.hooksPath at .githooks", () => {
  let exit: number;
  let pathValue: string | undefined;

  beforeAll(async () => {
    await withRepo(async (dir) => {
      await exclusive(async () => {
        const cwd = process.cwd();

        process.chdir(dir);

        try {
          exit = main();
        } finally {
          process.chdir(cwd);
        }
      });

      pathValue = await hooksPath(dir);
    });
  });

  test("main points core.hooksPath at .githooks", () => {
    expect(exit).toBe(0);
    expect(pathValue).toBe(".githooks");
  });
});

describe("a read-only git dir returns the git failure", () => {
  let exit: number;

  beforeAll(async () => {
    await withRepo(async (dir) => {
      const gitDir = path.join(dir, ".git");

      await chmod(gitDir, 0o555);

      try {
        exit = setupHooks(dir);
      } finally {
        await chmod(gitDir, 0o755);
      }
    });
  });

  test("a read-only git dir returns the git failure", () => {
    expect(exit).not.toBe(0);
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

test("a stale lock from a dead process is reclaimed", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "mutate4ts-lock-stale-"));

  const lockPath = path.join(dir, "lock");

  try {
    await Bun.write(lockPath, "99999999");

    expect(await exclusive(async () => "ran", lockPath)).toBe("ran");

    expect(await Bun.file(lockPath).exists()).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an empty lock from a killed process is reclaimed", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "mutate4ts-lock-empty-"));

  const lockPath = path.join(dir, "lock");

  try {
    await Bun.write(lockPath, "");

    expect(await exclusive(async () => "ran", lockPath)).toBe("ran");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an abandoned reclaim claim is reclaimed", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "mutate4ts-lock-reclaim-"));

  const lockPath = path.join(dir, "lock");
  const reclaimPath = `${lockPath}.reclaim`;

  try {
    await Bun.write(lockPath, "99999999");

    await Bun.write(reclaimPath, "99999999");

    const waiting = exclusive(async () => "ran", lockPath);

    const acquiredBeforeCleanup = await Promise.race([
      waiting.then(() => true),
      Bun.sleep(100).then(() => false),
    ]);

    if (!acquiredBeforeCleanup) await rm(reclaimPath, { force: true });

    expect(await waiting).toBe("ran");

    expect(acquiredBeforeCleanup).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a lock whose owner dies while another caller waits is reclaimed", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "mutate4ts-lock-crash-"));

  const lockPath = path.join(dir, "lock");

  try {
    await Bun.write(lockPath, String(process.pid));

    const waiting = exclusive(async () => "ran", lockPath);

    await Bun.write(lockPath, "99999999");

    expect(await waiting).toBe("ran");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a lock path whose parent is missing still works", async () => {
  const parent = path.join(tmpdir(), `mutate4ts-lock-missing-${process.pid}`);
  const lockPath = path.join(parent, "lock");

  try {
    expect(await exclusive(async () => 1, lockPath)).toBe(1);

    expect(await Bun.file(lockPath).exists()).toBe(false);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

describe("lock mutual exclusion across processes", () => {
  let intervals: { start: number; end: number }[];

  beforeAll(async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "mutate4ts-lock-procs-"));

    const lockPath = path.join(dir, "lock");
    const utils = path.join(import.meta.dir, "lock.test-utils.ts");

    const script = [
      `const { exclusive } = await import("${utils}");`,
      "await exclusive(async () => {",
      "  const start = Date.now();",
      "  await Bun.sleep(150);",
      "  await Bun.write(process.env.MARKER, JSON.stringify({ start, end: Date.now() }));",
      "}, process.env.LOCK);",
    ].join("\n");

    const markers = [path.join(dir, "a.json"), path.join(dir, "b.json")];

    try {
      const procs = markers.map((marker) =>
        Bun.spawn(["bun", "-e", script], {
          env: { ...process.env, LOCK: lockPath, MARKER: marker },
          stdout: "pipe",
          stderr: "pipe",
        }),
      );

      await Promise.all(procs.map((proc) => proc.exited));

      intervals = await Promise.all(
        markers.map(async (marker) => JSON.parse(await Bun.file(marker).text())),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("two processes never hold the lock together", () => {
    const [first, second] = intervals;

    expect(first).toBeDefined();

    expect(second).toBeDefined();

    expect(first.end <= second.start || second.end <= first.start).toBe(true);
  });
});

test("hook entrypoints invoke the bun scripts", async () => {
  const preCommit = await Bun.file(".githooks/pre-commit").text();

  const prePush = await Bun.file(".githooks/pre-push").text();

  const preMerge = await Bun.file(".githooks/pre-merge-commit").text();

  expect(preCommit).toContain('["bun", "git-hooks/pre-commit.ts"]');
  expect(prePush).toContain('["bun", "git-hooks/pre-push.ts", "pre-push"]');
  expect(preMerge).toContain('["bun", "git-hooks/pre-push.ts", "pre-merge-commit"]');

  const stop = await Bun.file(".cursor/hooks.json").json();

  expect(stop).toEqual({
    version: 1,
    hooks: { stop: [{ command: "bun run vet --quiet" }] },
  });
});

async function withRepo(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), "mutate4ts-hooks-"));

  try {
    await runGit(["init", "-q", "-b", "main"], dir);

    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function hooksPath(dir: string) {
  const proc = Bun.spawn(["git", "config", "--get", "core.hooksPath"], {
    cwd: dir,
    stdout: "pipe",
    stderr: "pipe",
  });

  const stdout = await new Response(proc.stdout).text();

  if ((await proc.exited) !== 0) return undefined;

  return stdout.trim();
}

async function runGit(args: readonly string[], cwd: string) {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });

  const code = await proc.exited;

  if (code !== 0) throw new Error(await new Response(proc.stderr).text());
}
