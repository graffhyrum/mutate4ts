import { formatQualityReportJson } from "../../file-contract/report/quality-report.ts";
import type { QualityReport } from "../../file-contract/report/types.ts";
import { formatReport } from "../../engine/score/report.ts";
import type { AggregatedRun } from "../../engine/score/count.ts";
import type { ParsedCli } from "../options.ts";

export function filterReportedViolations(
  violations: Map<string, number>,
  selectedKeys: Set<string>,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const key of selectedKeys) {
    out.set(key, violations.get(key) ?? 0);
  }
  return out;
}

export function emitOutput(
  opts: ParsedCli,
  report: QualityReport,
  agg: AggregatedRun,
  targetKeys: readonly string[] = [],
): void {
  if (opts.report === "json") {
    process.stdout.write(formatQualityReportJson(report));
    return;
  }
  if (agg.perFileResults.size > 1) {
    const paths =
      targetKeys.length > 0
        ? targetKeys.filter((key) => agg.perFileResults.has(key))
        : [...agg.perFileResults.keys()];
    for (const path of paths) {
      const results = agg.perFileResults.get(path);
      if (results !== undefined && results.length > 0) {
        console.log(`\n=== ${path} ===\n${formatReport(results)}`);
      }
    }
  }
}
