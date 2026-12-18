import { UsageError } from "../../file-contract/paths/path-key.ts";
import { CliExit } from "../exit.ts";
import { USAGE } from "../usage.ts";

export { UsageError };

export function exitWithJsonError(message: string): never {
  throw new CliExit(reportCliError(message, true));
}

export function exitWithUsage(message: string): never {
  throw new CliExit(reportCliError(message, false));
}

export function reportCliError(message: string, json: boolean) {
  console.error(json ? `Error: ${message}` : `Error: ${message}\n`);

  if (!json) console.error(USAGE);

  return 2;
}
