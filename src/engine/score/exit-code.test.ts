import { test, expect, describe } from "bun:test";
import { exitCodeFor, fatalExitCode, fatalMessage, fatalOutcome } from "./exit-code.ts";
import { FileError, RestoreError } from "../io/file-ops.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Cause, Effect } from "effect";
import { executeMutations } from "../run/execute.ts";
import { mutationResult, type MutationOutcome } from "./result.ts";
import { mutationSpan } from "../ast/span.ts";
import { mutationSite } from "../../mutations/types.ts";

async function runRealMutation(testCommand: readonly string[], timeoutMs: number) {
  const dir = mkdtempSync(join(tmpdir(), "exit-code-"));

  try {
    const filePath = join(dir, "fixture.ts");
    const originalSource = "export const flag = true;\n";

    await Bun.write(filePath, originalSource);

    const start = originalSource.indexOf("true");

    const site = mutationSite({
      filePath,
      span: mutationSpan(start, start + 4),
      originalText: "true",
      mutatedText: "false",
      category: { kind: "null-return" },
      description: "d",
      line: 1,
      column: 1,
    });

    return await Effect.runPromise(
      executeMutations({
        sites: [site],
        filePath,
        originalSource,
        testCommand,
        timeoutMs,
        onProgress: () => undefined,
      }),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const baseSite = mutationSite({
  filePath: "a.ts",
  span: mutationSpan(0, 1),
  originalText: "a",
  mutatedText: "b",
  category: { kind: "null-return" },
  description: "d",
  line: 1,
  column: 1,
});

const killed = resultWith({ status: "killed", exitCode: 1 });
const survived = resultWith({ status: "survived" });
const timeout = resultWith({ status: "timeout", timeoutMs: 10 });
const errored = resultWith({ status: "error", message: "boom" });

function resultWith(outcome: MutationOutcome) {
  return mutationResult({
    site: baseSite,
    outcome,
    durationMs: 0,
    testOutput: "",
  });
}

describe("exitCodeFor through executeMutations", () => {
  test("a test command that outlives timeoutMs is a timeout and exits 0", async () => {
    const results = await runRealMutation(["bun", "-e", "await Bun.sleep(3000)"], 300);

    expect(results.map((r) => r.outcome.status)).toEqual(["timeout"]);
    expect(exitCodeFor(results)).toBe(0);
  });

  test("a command that cannot be spawned is an error and exits 3", async () => {
    const results = await runRealMutation(["mutate4ts-no-such-binary"], 1000);

    expect(results.map((r) => r.outcome.status)).toEqual(["error"]);
    expect(exitCodeFor(results)).toBe(3);
  });
});

describe("fatalOutcome", () => {
  const restoreError = new RestoreError({ path: "a.ts", cause: new Error("denied") });
  const interrupt = Cause.interrupt();

  test("an interrupt alone exits 130 with no message", () => {
    expect(fatalOutcome(interrupt)).toEqual({ exitCode: 130, message: null });
  });

  test("a failed source restore exits 4 and names the path", () => {
    const outcome = fatalOutcome(Cause.die(restoreError));

    expect(fatalExitCode(outcome)).toBe(4);
    expect(fatalMessage(outcome)).toContain("a.ts may still contain a mutation");
  });

  test("a typed source restore failure exits 4", () => {
    expect(fatalExitCode(fatalOutcome(Cause.fail(restoreError)))).toBe(4);
  });

  const restoreMessage =
    "Error: a.ts may still contain a mutation. Restore it (for example from version control). Cause: denied";

  test("a failed restore after an interrupt wins", () => {
    expect(fatalOutcome(Cause.combine(interrupt, Cause.die(restoreError)))).toEqual({
      exitCode: 4,
      message: restoreMessage,
    });
  });

  test("a failed restore before an interrupt wins", () => {
    expect(fatalOutcome(Cause.combine(Cause.die(restoreError), interrupt))).toEqual({
      exitCode: 4,
      message: restoreMessage,
    });
  });

  test("a failed restore alongside an interrupt wins", () => {
    expect(fatalOutcome(Cause.combine(interrupt, Cause.die(restoreError)))).toEqual({
      exitCode: 4,
      message: restoreMessage,
    });
  });

  test("a typed failure exits 2 with its description", () => {
    const outcome = fatalOutcome(Cause.fail(new FileError({ path: "b.ts", cause: "x" })));

    expect(fatalExitCode(outcome)).toBe(2);
    expect(fatalMessage(outcome)).toStartWith("Error: b.ts");
  });

  test("any other defect exits 2", () => {
    expect(fatalOutcome(Cause.die(new Error("boom")))).toEqual({
      exitCode: 2,
      message: "Error: boom",
    });
  });
});

describe("exitCodeFor", () => {
  test("maps killed 0, survived 1, timeout 0, error 3 (ADR 0001)", () => {
    const codes = [killed, survived, timeout, errored].map((r) => exitCodeFor([r]));

    expect(codes).toEqual([0, 1, 0, 3]);
  });

  test("empty results exit 0", () => {
    expect(exitCodeFor([])).toBe(0);
  });

  test("killed and timeout results exit 0", () => {
    expect(exitCodeFor([killed, timeout])).toBe(0);
  });

  test("survived and error together exit 3, the highest code", () => {
    expect(exitCodeFor([survived, errored, killed])).toBe(3);
  });
});
