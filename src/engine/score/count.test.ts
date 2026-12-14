import { test, expect, describe } from "bun:test";
import {
  countSurvivors,
  createAggregatedRun,
  hasMutationError,
  mergeResults,
  mutationToolExitCode,
  recordFileResults,
} from "./count.ts";
import { mutationResult, type MutationOutcome } from "../run/execute.ts";
import { mutationSpan } from "../ast/span.ts";
import { mutationSite } from "../../mutations/types.ts";

function result(status: MutationOutcome["status"]) {
  const outcome: MutationOutcome =
    status === "survived"
      ? { status: "survived" }
      : status === "error"
        ? { status: "error", message: "e" }
        : status === "timeout"
          ? { status: "timeout", timeoutMs: 1 }
          : { status: "killed", exitCode: 1 };
  return mutationResult({
    site: mutationSite({
      filePath: "a.ts",
      line: 1,
      column: 1,
      description: "x",
      originalText: "true",
      mutatedText: "false",
      span: mutationSpan(0, 4),
      category: { kind: "literal", from: "true", to: "false" },
    }),
    outcome,
    durationMs: 1,
    testOutput: "",
  });
}

describe("mutation-count", () => {
  test("counts survivors and exit codes", () => {
    expect(countSurvivors([result("survived"), result("killed")])).toBe(1);
    expect(mutationToolExitCode([result("error")])).toBe(3);
    const agg = createAggregatedRun();
    recordFileResults(agg, "a.ts", [result("survived")]);
    mergeResults(agg.violationsByFile, "a.ts", [result("survived")]);
    expect(agg.violationsByFile.get("a.ts")).toBe(2);
    expect(hasMutationError([result("killed")])).toBe(false);
    expect(hasMutationError([result("error")])).toBe(true);
    expect(mutationToolExitCode([result("survived")])).toBe(1);
    expect(mutationToolExitCode([result("timeout")])).toBe(0);
    const sample = result("killed");
    expect(sample.durationMs).toBe(1);
    expect(sample.testOutput).toBe("");
    expect(sample.outcome).toEqual({ status: "killed", exitCode: 1 });
  });
});
