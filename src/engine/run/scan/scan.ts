import { Data, Effect } from "effect";
import { parseSourceFile } from "../../ast/traverse.ts";
import { causeMessage } from "../../io/cause-message.ts";
import { findAllMutations } from "../../../mutations/registry.ts";
import type { MutationSite } from "../../../mutations/registry.ts";

class ScanError extends Data.TaggedError("ScanError")<{ path: string; cause: unknown }> {
  get message() {
    return `${this.path}: ${causeMessage(this.cause)}`;
  }
}

function scanFile(filePath: string, lines?: readonly number[]) {
  return readFile(filePath).pipe(
    Effect.map((text) => {
      const sites = findAllMutations(parseSourceFile(text, filePath), filePath);

      return lines ? filterByLines(sites, lines) : sites;
    }),
  );
}

function readFile(filePath: string) {
  return Effect.tryPromise({
    try: () => Bun.file(filePath).text(),
    catch: (cause) => new ScanError({ path: filePath, cause }),
  });
}

function filterByLines(sites: readonly MutationSite[], lines: readonly number[]) {
  const lineSet = new Set(lines);

  return sites.filter((s) => lineSet.has(s.line));
}

export { scanFile, readFile, ScanError };
