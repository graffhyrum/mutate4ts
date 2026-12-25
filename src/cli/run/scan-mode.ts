import { Effect, Exit } from "effect";
import type { ParsedCli } from "../options/options.ts";
import { scanFile } from "../../engine/run/scan/scan.ts";
import { fatalOutcome } from "../../engine/score/exit-code.ts";
import type { MutationSite } from "../../mutations/registry.ts";

export async function runScanMode(opts: ParsedCli, targetKeys: readonly string[]) {
  if (targetKeys.length === 0) {
    console.log("No mutation sites found.");

    return 0;
  }

  let totalSites = 0;

  for (const key of targetKeys) {
    const exit = await Effect.runPromiseExit(scanFile(key, opts.lines));

    if (Exit.isFailure(exit)) {
      const { exitCode, message } = fatalOutcome(exit.cause);

      if (message !== null) console.error(message);

      return exitCode;
    }

    const sites = exit.value;

    totalSites += sites.length;

    if (targetKeys.length === 1) {
      printScanResults(sites);
    } else if (sites.length !== 0) {
      console.log(`\n${key}:`);

      for (const site of sites) printSite(site);
    }
  }

  if (targetKeys.length > 1) {
    console.log(`\nFound ${totalSites} mutation sites across ${targetKeys.length} files.`);
  }

  return 0;
}

function printScanResults(sites: readonly MutationSite[]) {
  console.log(`Found ${sites.length} mutation sites:\n`);

  for (const site of sites) printSite(site);
}

function printSite(site: MutationSite) {
  console.log(`  ${site.filePath}:${site.line}:${site.column} ${site.description}`);
}
