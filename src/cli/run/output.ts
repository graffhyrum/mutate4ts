import { formatQualityReportJson } from "../../file-contract/report/quality-report.ts";
import type { QualityReport } from "../../file-contract/report/types.ts";
import { coverageSuffix, formatReport, indentTestOutput } from "../../engine/score/report.ts";
import type { MutationResult } from "../../engine/score/result.ts";
import type { AggregatedRun } from "../../engine/score/count.ts";
import type { ParsedCli } from "../options/options.ts";

export function filterReportedViolations(
  violations: Map<string, number>,
  selectedKeys: Set<string>,
) {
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
) {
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

export function verboseProgress(current: number, total: number, result: MutationResult) {
  defaultProgress(current, total, result);

  console.log(`  - ${result.site.originalText}`);

  console.log(`  + ${result.site.mutatedText}`);

  if (result.testOutput) console.log(indentTestOutput(result.testOutput));

  console.log();
}

export function defaultProgress(current: number, total: number, result: MutationResult) {
  const status = result.outcome.status.toUpperCase();
  const loc = `${result.site.filePath}:${result.site.line}`;
  const note = coverageSuffix(result);

  console.log(`[${current}/${total}] ${status} ${loc} ${result.site.description}${note}`);
}
