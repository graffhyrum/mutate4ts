import { expect, test } from "bun:test";
import { GateStep, validateStepGraph } from "../vet/gate-plan.ts";
import { GateEvent } from "../vet/event.ts";
import { GateOutcome } from "../vet/outcome.ts";
import { runGate } from "../vet/gate-runner.ts";
import { Reporter, type WritableTarget } from "../vet/reporter.ts";
import { EXIT_CODES } from "../vet/exit-codes.ts";
import { FailedStep, StepOutcome, StepReport, StepSummary } from "../vet/step-result.ts";
import { StreamCapture } from "../vet/stream-capture.ts";
import { writeFailures } from "../vet/support/failures.ts";
import { formatDuration, formatSummaryLine, statusGlyph } from "../vet/support/format.ts";
import { attachOsSignals } from "../vet/support/signals.ts";
import { runMain, runVet, stepRows } from "./vet.ts";
import { preflight, recursionBlock, VET_ACTIVE_ENV, type VetStep } from "./vet-plan.ts";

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
];

const passed = async () => StepOutcome.passed();

function gateStep(
  id: string,
  options: {
    readonly after?: readonly string[];
    readonly kind?: "prepare" | "concurrent";
    readonly run?: (signal: AbortSignal) => Promise<StepOutcome>;
  } = {},
) {
  return new GateStep({
    id,
    label: id,
    kind: options.kind ?? "concurrent",
    after: options.after ?? [],
    run: options.run ?? passed,
  });
}

function summary(id: string) {
  return new StepSummary(id, id, "concurrent");
}

function report(
  id: string,
  status: "passed" | "failed" | "cancelled" | "skipped",
  durationMs: number,
) {
  return new StepReport(id, id, status, durationMs);
}

function failure(id: string, exitCode = 1, stderr = "") {
  return new FailedStep(id, id, 1, StepOutcome.failed(exitCode, "", stderr));
}

function memoryStream(details: Partial<WritableTarget> = {}) {
  let value = "";

  return {
    stream: { write: (chunk: string) => (value += chunk), ...details } satisfies WritableTarget,
    text: () => value,
  };
}

test("vet lists the nine gates with fmt first and deslop last", () => {
  const rows = stepRows();

  expect(rows.map((row) => row[0])).toEqual(labels);
  expect(rows[0]?.slice(1)).toEqual(["bun", "run", "fmt"]);
  expect(rows[1]?.slice(1)).toEqual(["bun", "audit"]);
  expect(rows[4]?.slice(1)).toEqual(["bun", "run", "test:coverage"]);
  expect(rows[8]?.slice(1)).toEqual(["bun", "run", "deslop"]);
});

async function noGateRun(argv: string[]) {
  let calls = 0;

  const run = async () => {
    calls += 1;

    return passed();
  };

  const out: string[] = [];
  const err: string[] = [];

  const code = await runMain(argv, run, push(out), push(err));

  return { code, out: out.join(""), err: err.join(""), calls };
}

test("--help prints usage without running gates", async () => {
  expect(await noGateRun(["bun", "vet.ts", "--help"])).toEqual({
    code: 0,
    out: expect.stringContaining("bun run vet"),
    err: "",
    calls: 0,
  });
});

test("-h prints the quiet flag without running gates", async () => {
  expect(await noGateRun(["bun", "vet.ts", "-h"])).toEqual({
    code: 0,
    out: expect.stringContaining("--quiet"),
    err: "",
    calls: 0,
  });
});

test("an unknown argument is rejected without running gates", async () => {
  expect(await noGateRun(["bun", "vet.ts", "--nope"])).toEqual({
    code: 2,
    out: "",
    err: "vet: unknown argument --nope\n",
    calls: 0,
  });
});

test("an unknown argument after a known one is rejected", async () => {
  const result = await noGateRun(["bun", "vet.ts", "--quiet", "--extra"]);

  expect(result.code).toBe(2);
  expect(result.err).toContain("unknown argument --extra");
  expect(result.calls).toBe(0);
});

test("preflight rejects a bun subcommand that is not a built-in", () => {
  expect(preflight([])).toBeNull();

  const step = {
    id: "bad",
    label: "bad",
    argv: ["bun", "unknown"],
    phase: "concurrent",
    after: [],
    rule: "none",
    fix: "none",
  } satisfies VetStep;

  expect(preflight([step])).toContain('no built-in "unknown"');
});

test("quiet and the default both run every gate", async () => {
  const seen: string[] = [];

  const run = async (id: string) => {
    seen.push(id);

    return passed();
  };

  const out: string[] = [];
  const err: string[] = [];

  expect(await runVet(true, run, push(out), push(err))).toBe(0);

  expect(err).toEqual([]);
  expect(out).toEqual([]);
  expect(new Set(seen)).toEqual(new Set(labels));
  expect(seen[0]).toBe("fmt");

  seen.length = 0;

  err.length = 0;

  expect(await runVet(false, run, push([]), push(err), { CI: "1" })).toBe(0);

  expect(err[0]).toBe("vet: running 9 checks\n");
  expect(err.at(-1)).toMatch(/^vet: 9\/9 checks passed \(\d+ms\)\n$/);
  expect(new Set(seen)).toEqual(new Set(labels));
});

test("a failing gate cancels the rest and prints structured output", async () => {
  let calls = 0;

  const run = async (id: string) => {
    calls += 1;

    if (id === "typecheck") return StepOutcome.failed(4, "out", "bad");

    return passed();
  };

  const out: string[] = [];
  const err: string[] = [];

  expect(await runVet(false, run, push(out), push(err))).toBe(4);

  expect(calls).toBeLessThan(labels.length);
  expect(out.join("")).toContain("out");
  expect(err.join("")).toContain('vet: step "typecheck" failed (exit 4)');
  expect(err.join("")).toContain("gate: FAILED at typecheck (exit 4)");
  expect(err.join("")).toContain("  rule: TypeScript reports no errors.");
  expect(err.join("")).toContain("  command: bun run typecheck");
  expect(err.join("")).toContain("  fix: Correct the reported type errors.");
  expect(err.join("")).toContain("  rerun: bun run vet");
});

test("a reporter write failure cannot turn a failed check into success", async () => {
  const run = async (id: string) =>
    id === "typecheck" ? StepOutcome.failed(4, "", "bad") : passed();

  const writeErr = (chunk: string) => {
    if (chunk.includes("✗ typecheck")) throw new Error("writer failed");
  };

  expect(await runVet(false, run, () => undefined, writeErr, { CI: "1" })).not.toBe(0);
});

test("recursive invocation is rejected before a check runs", () => {
  expect(recursionBlock(["bun", "vet.ts"], {})).toBeNull();

  expect(recursionBlock(["bun", "vet.ts", "--help"], { [VET_ACTIVE_ENV]: "fmt" })).toContain(
    'recursive invocation inside "fmt"',
  );
});

test("an empty gate plan is valid", () => {
  expect(validateStepGraph([]).ok).toBe(true);
});

test("a dependency on an existing step is valid", () => {
  expect(validateStepGraph([gateStep("test"), gateStep("coverage", { after: ["test"] })]).ok).toBe(
    true,
  );
});

test("a duplicate step id is rejected", () => {
  expect(validateStepGraph([gateStep("same"), gateStep("same")]).error).toBe(
    'duplicate step id "same"',
  );
});

test("a dependency on a missing step is rejected", () => {
  expect(validateStepGraph([gateStep("coverage", { after: ["missing"] })]).ok).toBe(false);
});

test("a concurrent step cannot depend on a prepared step", () => {
  expect(
    validateStepGraph([gateStep("fix", { kind: "prepare" }), gateStep("check", { after: ["fix"] })])
      .ok,
  ).toBe(false);
});

test("a dependency cycle is rejected", () => {
  expect(
    validateStepGraph([gateStep("a", { after: ["b"] }), gateStep("b", { after: ["a"] })]).ok,
  ).toBe(false);
});

test("preparation checks run serially before concurrent checks", async () => {
  const ran: string[] = [];
  const events: GateEvent[] = [];

  const outcome = await runGate(
    [
      gateStep("format-fix", {
        kind: "prepare",
        run: async () => {
          ran.push("fmt");

          return passed();
        },
      }),
      gateStep("lint-fix", {
        kind: "prepare",
        run: async () => {
          ran.push("lint");

          return passed();
        },
      }),
      gateStep("typecheck", {
        run: async () => {
          ran.push("typecheck");

          return passed();
        },
      }),
    ],
    { onEvent: (event) => events.push(event) },
  );

  expect(outcome.ok).toBe(true);
  expect(ran).toEqual(["fmt", "lint", "typecheck"]);

  expect(events.filter((event) => event.type === "step:started").map((event) => event.id)).toEqual([
    "format-fix",
    "lint-fix",
    "typecheck",
  ]);
});

test("independent checks overlap and dependencies wait for their prerequisites", async () => {
  const started = new Set<string>();
  let releaseBoth = () => {};

  const bothStarted = new Promise<void>((resolve) => {
    releaseBoth = resolve;
  });

  const work = (id: string) => async () => {
    started.add(id);

    if (started.size === 2) releaseBoth();

    await bothStarted;

    return passed();
  };

  let testFinished = false;

  const outcome = await runGate([
    gateStep("fmt", { run: work("fmt") }),
    gateStep("test", {
      run: async () => {
        await work("test")();

        testFinished = true;

        return passed();
      },
    }),
    gateStep("coverage", {
      after: ["test"],
      run: async () => {
        expect(testFinished).toBe(true);

        return passed();
      },
    }),
  ]);

  expect(outcome.ok).toBe(true);
  expect(started).toEqual(new Set(["fmt", "test"]));
});

test("a failed check cancels in-flight work and skips unscheduled dependents", async () => {
  const events: GateEvent[] = [];

  const outcome = await runGate(
    [
      gateStep("slow", {
        run: (signal) =>
          new Promise((resolve) => {
            signal.addEventListener("abort", () => resolve(StepOutcome.cancelled()), {
              once: true,
            });
          }),
      }),
      gateStep("broken", {
        run: async () => StepOutcome.failed(7, "", "failure"),
      }),
      gateStep("dependent", { after: ["broken"] }),
    ],
    { onEvent: (event) => events.push(event) },
  );

  expect(outcome.ok).toBe(false);
  expect(outcome.reason).toBe("step-failed");

  expect(outcome.steps.map((step) => [step.id, step.status])).toEqual([
    ["slow", "cancelled"],
    ["broken", "failed"],
    ["dependent", "skipped"],
  ]);

  expect(events.some((event) => event.type === "step:started" && event.id === "dependent")).toBe(
    false,
  );
});

test("a preparation failure prevents later preparation and concurrent checks", async () => {
  const ran: string[] = [];

  const outcome = await runGate([
    gateStep("fix", { kind: "prepare", run: async () => StepOutcome.failed(3, "", "failed") }),
    gateStep("format", {
      kind: "prepare",
      run: async () => {
        ran.push("format");

        return passed();
      },
    }),
    gateStep("check", {
      run: async () => {
        ran.push("check");

        return passed();
      },
    }),
  ]);

  expect(outcome.ok).toBe(false);
  expect(ran).toEqual([]);
  expect(outcome.steps.map((step) => step.status)).toEqual(["failed", "skipped", "skipped"]);
});

test("stream mode prints incremental checks and the final total", () => {
  const err = memoryStream({ isTTY: false });
  const reporter = new Reporter({ mode: "auto", stream: err.stream, env: {} });
  const outcome = GateOutcome.passed([report("fmt", "passed", 7)], 137);

  const events = [
    GateEvent.started([summary("fmt")]),
    GateEvent.stepStarted(summary("fmt")),
    GateEvent.stepFinished(report("fmt", "passed", 7)),
    GateEvent.finished(outcome),
  ];

  for (const event of events) reporter.onEvent(event);

  expect(err.text()).toBe("vet: running 1 checks\n✓ fmt (7ms)\nvet: 1/1 checks passed (137ms)\n");

  reporter.dispose();
});

test("TTY mode ends with the aligned summary and rows, then restores the cursor", () => {
  const err = memoryStream({ isTTY: true, rows: 10, columns: 80 });
  let now = 1_000_000;

  const reporter = new Reporter({
    mode: "auto",
    stream: err.stream,
    env: { NO_COLOR: "1" },
    nowNs: () => now,
  });

  const ids = ["fmt", "audit", "later", "next", "cancelled", "cancelled-next", "broken"];

  reporter.onEvent(GateEvent.started(ids.map(summary)));

  reporter.onEvent(GateEvent.stepStarted(summary("fmt")));

  now += 7_000_000;

  reporter.onEvent(GateEvent.stepFinished(report("fmt", "passed", 7)));

  reporter.onEvent(GateEvent.stepFinished(report("audit", "passed", 130)));

  reporter.onEvent(GateEvent.stepFinished(report("broken", "failed", 1)));

  reporter.onEvent(GateEvent.stepSkipped(summary("later")));

  reporter.onEvent(GateEvent.stepSkipped(summary("next")));

  reporter.onEvent(GateEvent.stepFinished(report("cancelled", "cancelled", 1)));

  reporter.onEvent(GateEvent.stepFinished(report("cancelled-next", "cancelled", 1)));

  reporter.onEvent(
    GateEvent.finished(
      new GateOutcome({
        ok: false,
        exitCode: 1,
        reason: "step-failed",
        totalDurationMs: 137,
        steps: [
          report("fmt", "passed", 7),
          report("audit", "passed", 130),
          report("later", "skipped", 0),
          report("next", "skipped", 0),
          report("cancelled", "cancelled", 1),
          report("cancelled-next", "cancelled", 1),
          report("broken", "failed", 1),
        ],
        failures: [failure("broken")],
      }),
    ),
  );

  reporter.dispose();

  expect(err.text()).toContain("vet: 1 failed, 2/7 passed (137ms)\n");
  expect(err.text()).toContain("✓ fmt  7ms\n");
  expect(err.text()).toContain("✓ audit  130ms\n");
  expect(err.text()).toContain("· 2 checks skipped\n");
  expect(err.text()).toContain("⊘ 2 checks cancelled\n");
  expect(err.text()).not.toContain("· later  skipped\n");
  expect(err.text()).not.toContain("⊘ cancelled  ");
  expect(err.text()).toContain("\x1b[J");
  expect(err.text().startsWith("\x1b[?25l")).toBe(true);
  expect(err.text()).toContain("\x1b[?25h");
});

test("stream mode summarizes skipped checks and bounds long failure output", () => {
  const err = memoryStream({ isTTY: false });
  const output = Array.from({ length: 40 }, (_, index) => `diagnostic-${index + 1}`).join("\n");
  const reporter = new Reporter({ mode: "stream", stream: err.stream, env: {} });

  reporter.onEvent(GateEvent.started(["lint", "test", "typecheck"].map(summary)));

  reporter.onEvent(GateEvent.stepFinished(report("lint", "failed", 1)));

  reporter.onEvent(GateEvent.stepSkipped(summary("test")));

  reporter.onEvent(GateEvent.stepFinished(report("typecheck", "cancelled", 1)));

  reporter.onEvent(
    GateEvent.finished(
      new GateOutcome({
        ok: false,
        exitCode: 1,
        reason: "step-failed",
        totalDurationMs: 1,
        steps: [
          report("lint", "failed", 1),
          report("test", "skipped", 0),
          report("typecheck", "cancelled", 1),
        ],
        failures: [failure("lint", 1, output)],
      }),
    ),
  );

  expect(err.text()).toContain("vet: 1 check skipped, 1 check cancelled\n");
  expect(err.text()).toContain("diagnostic-1\n");
  expect(err.text()).toContain("… 28 lines omitted …\n");
  expect(err.text()).toContain("diagnostic-40\n");
  expect(err.text()).not.toContain("diagnostic-20");

  reporter.dispose();
});

test("quiet mode stays silent on success and preserves both output streams on failure", () => {
  const err = memoryStream();
  const out = memoryStream();

  const reporter = new Reporter({
    mode: "quiet",
    stream: err.stream,
    stdout: out.stream,
    env: {},
  });

  reporter.onEvent(GateEvent.started([summary("test")]));

  reporter.onEvent(
    GateEvent.finished(
      new GateOutcome({
        ok: false,
        exitCode: 9,
        reason: "step-failed",
        totalDurationMs: 10,
        steps: [report("test", "failed", 10)],
        failures: [
          new FailedStep(
            "test",
            "test",
            10,
            StepOutcome.failed(9, "stdout detail\n", "stderr detail\n"),
          ),
        ],
      }),
    ),
  );

  expect(err.text()).toBe('vet: step "test" failed (exit 9)\nstderr detail\n');
  expect(out.text()).toBe("stdout detail\n");

  reporter.dispose();
});

test("an invalid gate plan is rejected", async () => {
  const outcome = await runGate([gateStep("a"), gateStep("a")]);

  expect(outcome.reason).toBe("invalid-plan");
  expect(outcome.exitCode).toBe(EXIT_CODES.invalidPlan);
});

test("an aborted signal stops the gate runner", async () => {
  const controller = new AbortController();

  controller.abort();

  const outcome = await runGate([gateStep("never")], { signal: controller.signal });

  expect(outcome.reason).toBe("aborted");
  expect(outcome.exitCode).toBe(EXIT_CODES.aborted);
});

test("a thrown step becomes an unexpected failure", async () => {
  const outcome = await runGate([
    gateStep("boom", {
      run: async () => {
        throw new Error("boom");
      },
    }),
  ]);

  expect(outcome.reason).toBe("step-failed");
  expect(outcome.failures[0]?.exitCode).toBe(EXIT_CODES.unexpectedError);
});

test("a null stream captures empty text", async () => {
  expect(await new StreamCapture(null).wait(null)).toMatchObject({ ok: true, text: "" });
});

test("a numeric stream captures empty text", async () => {
  expect(await new StreamCapture(1).wait(10)).toMatchObject({ ok: true, text: "" });
});

test("a closed stream captures its text", async () => {
  const text = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("hello"));

      controller.close();
    },
  });

  expect(await new StreamCapture(text).wait(null)).toMatchObject({ ok: true, text: "hello" });
});

test("a pending stream times out with empty text", async () => {
  const pending = new ReadableStream<Uint8Array>({ cancel: () => {} });

  expect(await new StreamCapture(pending).wait(5)).toMatchObject({ ok: true, text: "" });
});

test("a rejected stream cancellation still returns partial output", async () => {
  const pending = new ReadableStream<Uint8Array>({
    cancel() {
      throw new Error("cancel failed");
    },
  });

  expect(await new StreamCapture(pending).wait(5)).toMatchObject({ ok: true, text: "" });
});

test("a failing reader is reported as an error", async () => {
  const broken = new ReadableStream<Uint8Array>({
    pull() {
      throw new Error("read failed");
    },
  });

  const result = await new StreamCapture(broken).wait(null);

  expect(result.ok).toBe(false);
  expect(String(result.error)).toContain("read failed");
});

test("render formats durations, glyphs, aborted summaries, and clamped rows", async () => {
  expect(formatDuration(0)).toBe("0ms");
  expect(formatDuration(1500)).toBe("1.50s");
  expect(formatDuration(61_000)).toBe("1m 01s");
  expect(statusGlyph("passed")).toBe("✓");
  expect(statusGlyph("cancelled")).toBe("⊘");

  const aborted = new GateOutcome({
    ok: false,
    exitCode: EXIT_CODES.aborted,
    reason: "aborted",
    totalDurationMs: 1500,
    steps: [report("a", "passed", 7)],
  });

  expect(formatSummaryLine(aborted, 1)).toBe("vet: aborted (1/1 passed, 1.50s)");

  const err = memoryStream({ isTTY: true, rows: 12, columns: 30 });

  const reporter = new Reporter({
    mode: "tty",
    stream: err.stream,
    env: {},
    tickIntervalMs: 1,
  });

  const long = new StepSummary("a-very-long-step-label", "a-very-long-step-label", "prepare");

  reporter.onEvent(GateEvent.started([long, summary("b"), summary("c"), summary("d")]));

  reporter.onEvent(GateEvent.stepStarted(long));

  reporter.onEvent(GateEvent.stepFinished(report("b", "passed", 1500)));

  reporter.onEvent(GateEvent.stepFinished(report("c", "failed", 3)));

  reporter.onEvent(GateEvent.stepFinished(report("d", "cancelled", 4)));

  reporter.onEvent(GateEvent.stepSkipped(summary("b")));

  await Bun.sleep(5);

  reporter.dispose();

  expect(err.text()).toContain("...");
  expect(err.text()).toContain("\x1b[32m");
  expect(err.text()).toContain("\x1b[31m");
  expect(err.text()).toContain("\x1b[33m");
});

test("stream mode announces prepare steps and reports invalid plans", () => {
  const err = memoryStream({ isTTY: false });
  const reporter = new Reporter({ mode: "stream", stream: err.stream, env: {} });

  reporter.onEvent(GateEvent.started([new StepSummary("fmt", "fmt", "prepare")]));

  reporter.onEvent(GateEvent.stepStarted(new StepSummary("fmt", "fmt", "prepare")));

  reporter.onEvent(
    GateEvent.finished(
      new GateOutcome({
        ok: false,
        exitCode: EXIT_CODES.invalidPlan,
        reason: "invalid-plan",
        totalDurationMs: 0,
        steps: [],
        planError: "bad graph",
      }),
    ),
  );

  expect(err.text()).toContain("▸ fmt...\n");
  expect(err.text()).toContain("vet: invalid plan: bad graph\n");

  reporter.dispose();
});

test("failure output elides long diagnostics and honors complete output", () => {
  const err = memoryStream();
  const out = memoryStream();

  const reporter = new Reporter({
    mode: "quiet",
    stream: err.stream,
    stdout: out.stream,
    env: {},
  });

  reporter.onEvent(
    GateEvent.finished(
      new GateOutcome({
        ok: false,
        exitCode: 1,
        reason: "step-failed",
        totalDurationMs: 1,
        steps: [report("lint", "failed", 1)],
        failures: [
          new FailedStep("lint", "lint", 1, StepOutcome.failed(1, "", "x".repeat(10_000))),
        ],
      }),
    ),
  );

  expect(err.text()).toContain("… 4000 characters omitted …");

  reporter.dispose();

  const full = memoryStream();
  const many = Array.from({ length: 40 }, (_, index) => `line-${index}`).join("\n");

  writeFailures(
    new GateOutcome({
      ok: false,
      exitCode: 1,
      reason: "step-failed",
      totalDurationMs: 1,
      steps: [report("lint", "failed", 1)],
      failures: [new FailedStep("lint", "lint", 1, StepOutcome.failed(1, "", many))],
    }),
    full.stream,
    { write: (chunk) => full.text() + chunk },
    new Set(["lint"]),
  );

  expect(full.text()).toContain("line-20");
});

test("the signal guard records interrupts and detaches", () => {
  const controller = new AbortController();
  const guard = attachOsSignals(controller);

  process.emit("SIGTERM", "SIGTERM");

  expect(controller.signal.aborted).toBe(true);
  expect(guard.terminationCode()).toBe(143);

  guard.detach();
});

function push(target: string[]) {
  return (text) => {
    target.push(text);
  };
}
