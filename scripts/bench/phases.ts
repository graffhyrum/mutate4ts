#!/usr/bin/env bun
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

type CoverageModule = typeof import("../../src/engine/speed/coverage-index/collect.ts");
type SandboxModule = typeof import("../../src/engine/speed/sandbox.ts");

const HELP = `Usage: bun scripts/bench/phases.ts --engine <dir> --target <dir> [--concurrency <n>] [--coverage-module <path>]`;

async function main(): Promise<void> {
  const parsed = parseArgs({
    args: process.argv.slice(2),
    options: {
      engine: { type: "string" },
      target: { type: "string" },
      concurrency: { type: "string" },
      "coverage-module": { type: "string" },
      help: { type: "boolean" },
    },
    strict: true,
  });
  const v = parsed.values;
  if (v.help === true) {
    console.log(HELP);
    return;
  }
  if (v.engine === undefined || v.target === undefined) {
    console.error(HELP);
    process.exit(2);
  }
  const requested = v.concurrency;
  if (requested !== undefined && (!Number.isInteger(Number(requested)) || Number(requested) < 1)) {
    console.error("--concurrency must be a positive integer");
    process.exit(2);
  }
  const concurrency = requested === undefined ? 4 : Number(requested);
  const engine = resolve(v.engine);
  const modulePath = v["coverage-module"] ?? "src/engine/speed/coverage-index/collect.ts";
  const coverage: CoverageModule = await import(join(engine, modulePath));
  const sandbox: SandboxModule = await import(join(engine, "src/engine/speed/sandbox.ts"));

  const timed = async (label: string, work: () => Promise<unknown>): Promise<void> => {
    const started = performance.now();
    await work();
    console.log(`${label}: ${(performance.now() - started).toFixed(1)}ms`);
  };

  await timed("one sandbox copy", async () => {
    const box = await sandbox.createSandbox(v.target as string);
    await box.remove();
  });
  await timed(`${concurrency} sequential sandbox copies`, async () => {
    for (let i = 0; i < concurrency; i++) {
      const box = await sandbox.createSandbox(v.target as string);
      await box.remove();
    }
  });
  await timed("coverage concurrency=1", () =>
    coverage.collectCoverage({
      projectRoot: v.target as string,
      command: ["bun", "test"],
      concurrency: 1,
      noCache: true,
    }),
  );
  await timed(`coverage concurrency=${concurrency}`, () =>
    coverage.collectCoverage({
      projectRoot: v.target as string,
      command: ["bun", "test"],
      concurrency,
      noCache: true,
    }),
  );
}

if (import.meta.main) await main();
