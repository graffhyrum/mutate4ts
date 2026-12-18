#!/usr/bin/env bun
import { CliExit } from "./cli/exit.ts";
import { parseCliOptions } from "./cli/options.ts";
import { runParsed } from "./cli/run/run.ts";

const exitProcess = process.exit.bind(process);

export async function main(
  argv: readonly string[] = Bun.argv,
  exit: (code: number) => never = exitProcess,
): Promise<void> {
  let opts;
  try {
    opts = parseCliOptions(argv);
  } catch (err) {
    if (err instanceof CliExit) return exit(err.code);
    throw err;
  }
  return exit(await runParsed(opts));
}

if (import.meta.main) void main();
