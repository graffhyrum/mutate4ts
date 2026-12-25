import { test, expect, describe } from "bun:test";
import { countSurvivors, createAggregatedRun, mergeResults, recordFileResults } from "./count.ts";
import { hasMutationError } from "./count.ts";
import { mutationToolExitCode } from "./exit-code.ts";
import { fromStored, mutationResult, type MutationOutcome } from "./result.ts";
import { mutationSpan } from "../ast/span.ts";
import { mutationSite } from "../../mutations/types.ts";

const site = mutationSite({
  filePath: "a.ts",
  line: 1,
  column: 1,
  description: "x",
  originalText: "true",
  mutatedText: "false",
  span: mutationSpan(0, 4),
  category: { kind: "literal", from: "true", to: "false" },
});

const killed = result("killed");
const survived = result("survived");
const timeout = result("timeout");
const errored = result("error");

function result(status: MutationOutcome["status"]) {
  const outcome: MutationOutcome =
    status === "survived"
      ? { status: "survived" }
      : status === "error"
        ? { status: "error", message: "e" }
        : status === "timeout"
          ? { status: "timeout", timeoutMs: 1 }
          : { status: "killed", exitCode: 1 };

  return mutationResult({ site, outcome, durationMs: 1, testOutput: "" });
}

describe("countSurvivors", () => {
  test("one survived result among killed results", () => {
    expect(countSurvivors([survived, killed])).toBe(1);
  });

  test("no survived results", () => {
    expect(countSurvivors([killed, timeout, errored])).toBe(0);
  });
});

describe("mutationToolExitCode", () => {
  test("a killed result exits 0", () => {
    expect(mutationToolExitCode([killed])).toBe(0);
  });

  test("a survived result exits 1", () => {
    expect(mutationToolExitCode([survived])).toBe(1);
  });

  test("a timeout result exits 0", () => {
    expect(mutationToolExitCode([timeout])).toBe(0);
  });

  test("an error result exits 3", () => {
    expect(mutationToolExitCode([errored])).toBe(3);
  });

  test("an error wins over a survivor", () => {
    expect(mutationToolExitCode([survived, errored, killed])).toBe(3);
  });

  test("no results exit 0", () => {
    expect(mutationToolExitCode([])).toBe(0);
  });
});

describe("hasMutationError", () => {
  test("killed results have no error", () => {
    expect(hasMutationError([killed, survived, timeout])).toBe(false);
  });

  test("an error result is detected", () => {
    expect(hasMutationError([killed, errored])).toBe(true);
  });
});

describe("mergeResults", () => {
  test("a second merge adds to the stored count", () => {
    const counts = new Map([["a.ts", 1]]);

    mergeResults(counts, "a.ts", [survived]);

    expect([...counts]).toEqual([["a.ts", 2]]);
  });
});

describe("recordFileResults", () => {
  test("records the results under their file", () => {
    const agg = createAggregatedRun();

    recordFileResults(agg, "a.ts", [survived]);

    expect([...agg.violationsByFile]).toEqual([["a.ts", 1]]);
    expect([...agg.perFileResults]).toEqual([["a.ts", [survived]]]);
    expect(agg.allResults).toEqual([survived]);
  });
});

describe("mutationResult", () => {
  test("keeps the outcome and the measured values", () => {
    expect(killed.site).toBe(site);
    expect(killed.outcome).toEqual({ status: "killed", exitCode: 1 });
    expect(killed.durationMs).toBe(1);
    expect(killed.testOutput).toBe("");
  });
});

describe("fromStored", () => {
  test("a killed result keeps its exit code", () => {
    expect(fromStored(site, { status: "killed", exitCode: 7 }).outcome).toEqual({
      status: "killed",
      exitCode: 7,
    });
  });

  test("a timeout result keeps its timeout", () => {
    expect(fromStored(site, { status: "timeout", timeoutMs: 100 }).outcome).toEqual({
      status: "timeout",
      timeoutMs: 100,
    });
  });

  test("an error result keeps its message", () => {
    expect(fromStored(site, { status: "error", message: "boom" }).outcome).toEqual({
      status: "error",
      message: "boom",
    });
  });
});
