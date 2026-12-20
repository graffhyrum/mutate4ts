#!/usr/bin/env bun
import { CliExit } from "./cli/exit.ts";
import { parseCliOptions } from "./cli/options/options.ts";
import { runParsed } from "./cli/run/run.ts";

const exitProcess = process.exit.bind(process);

if (import.meta.main) void main();

export async function main(
  argv: readonly string[] = Bun.argv,
  exit: (code: number) => never = exitProcess,
) {
  let opts;

  try {
    opts = parseCliOptions(argv);
  } catch (err) {
    if (err instanceof CliExit) return exit(err.code);

    throw err;
  }

  return exit(await runParsed(opts));
}
