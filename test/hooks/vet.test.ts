import { expect, test } from "bun:test";
import { Capture } from "../../scripts/gate/capture.ts";
import { execute, main, runMain, runVet, stepRows } from "../../scripts/vet.ts";

const labels = [
  "fmt",
  "audit",
  "typecheck",
  "lint",
  "test:coverage",
  "stepdown",
  "rule-validator",
  "crap4ts",
  "deslop",
  "mutate4ts",
];

test("vet lists the ten gates in order", () => {
  const rows = stepRows();
  expect(rows.map((row) => row[0])).toEqual(labels);
  expect(rows[0]?.slice(2)).toEqual(["bun", "run", "fmt"]);
  expect(rows[1]?.slice(2)).toEqual(["bun", "audit"]);
  expect(rows[4]?.slice(2)).toEqual(["bun", "run", "test:coverage"]);
  expect(rows[9]?.slice(2)).toEqual(["bun", "run", "self-gate"]);
  expect(rows[9]?.[1]).toBe("live");
  expect(rows[0]?.[1]).toBe("quiet");
});

test("help and unknown arguments do not run gates", async () => {
  let calls = 0;
  const run = async () => {
    calls += 1;
    return new Capture(0, "", "");
  };
  const out: string[] = [];
  const err: string[] = [];
  expect(await runMain(["bun", "vet.ts", "--help"], run, push(out), push(err))).toBe(0);
  expect(await runMain(["bun", "vet.ts", "-h"], run, push(out), push(err))).toBe(0);
  expect(out.join("")).toContain("bun run vet");
  expect(out.join("")).toContain("--quiet");
  expect(calls).toBe(0);
  expect(await runMain(["bun", "vet.ts", "--nope"], run, push(out), push(err))).toBe(2);
  expect(await runMain(["bun", "vet.ts", "--quiet", "--extra"], run, push(out), push(err))).toBe(2);
  expect(err.join("")).toContain("unknown argument --nope");
  expect(err.join("")).toContain("unknown argument --extra");
  expect(calls).toBe(0);
});

test("main prints help", async () => {
  expect(await main(["bun", "vet.ts", "--help"])).toBe(0);
});

test("main rejects an unknown argument", async () => {
  expect(await main(["bun", "vet.ts", "--nope"])).toBe(2);
});

test("quiet and the default both run every gate", async () => {
  const seen: boolean[] = [];
  const run = async (_argv: readonly string[], live: boolean) => {
    seen.push(live);
    return new Capture(0, "", "");
  };
  const err: string[] = [];
  expect(await runVet(true, run, push([]), push(err))).toBe(0);
  expect(err).toEqual([]);
  expect(seen).toEqual([false, false, false, false, false, false, false, false, false, true]);
  seen.length = 0;
  err.length = 0;
  expect(await runVet(false, run, push([]), push(err))).toBe(0);
  expect(err[0]).toBe("vet: fmt\n");
  expect(err.at(-1)).toBe("vet: mutate4ts ok\n");
  expect(seen[9]).toBe(true);
});

test("a failing gate stops the run and prints its output", async () => {
  let calls = 0;
  const run = async () => {
    calls += 1;
    if (calls === 1) return new Capture(0, "", "");
    return new Capture(4, "out", "bad");
  };
  const out: string[] = [];
  const err: string[] = [];
  expect(await runVet(false, run, push(out), push(err))).toBe(4);
  expect(calls).toBe(2);
  expect(out).toEqual(["out"]);
  expect(err.join("")).toContain('vet: step "audit" failed (exit 4)');
  expect(err.join("")).toContain("bad");
});

test("a quiet failure still prints the captured output", async () => {
  const run = async () => new Capture(3, "", "");
  const err: string[] = [];
  expect(await runVet(true, run, push([]), push(err))).toBe(3);
  expect(err).toEqual(['vet: step "fmt" failed (exit 3)\n']);
});

test("runMain selects quiet or the default runner", async () => {
  const modes: boolean[] = [];
  const run = async (_argv: readonly string[], live: boolean) => {
    modes.push(live);
    return new Capture(1, "", "");
  };
  expect(
    await runMain(
      ["bun", "vet.ts", "--quiet"],
      run,
      () => {},
      () => {},
    ),
  ).toBe(1);
  expect(
    await runMain(
      ["bun", "vet.ts"],
      run,
      () => {},
      () => {},
    ),
  ).toBe(1);
  expect(modes).toEqual([false, false]);
});

test("execute is the runner main uses for a real process", async () => {
  const result = await execute(["bun", "-e", "process.exit(0)"], false);
  expect(result.exitCode).toBe(0);
});

function push(target: string[]): (text: string) => void {
  return (text) => {
    target.push(text);
  };
}
