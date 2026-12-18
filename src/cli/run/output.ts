import { writeBaselineIfChanged } from "../../file-contract/baseline/document.ts";
import { buildSeedBaseline } from "../../file-contract/baseline/transform.ts";
import { buildUpdatedBaseline } from "../../file-contract/baseline/update.ts";
import { reportExitCode, type QualityReport } from "../../file-contract/report/quality.ts";
import {
  baselineWouldFail,
  buildQualityReport,
  formatQualityReportJson,
} from "../../file-contract/report/quality-report.ts";
import type { BaselineDocument } from "../../file-contract/report/types.ts";
import type { AggregatedRun } from "../../engine/score/count.ts";
import { mutationToolExitCode } from "../../engine/score/exit-code.ts";
import { coverageSuffix, formatReport, indentTestOutput } from "../../engine/score/report.ts";
import type { MutationResult } from "../../engine/score/result.ts";
import type { ParsedCli } from "../options/options.ts";

export async function finalizeRun(
  opts: ParsedCli,
  baseline: BaselineDocument | null,
  isFullScan: boolean,
  agg: AggregatedRun,
  targetKeys: readonly string[],
) {
  const selectedKeys = new Set(targetKeys);
  const reported = filterReportedViolations(agg.violationsByFile, selectedKeys);
  const toolCode = mutationToolExitCode(agg.allResults);

  if (opts.seed) {
    const seedDoc = buildSeedBaseline(reported);

    await writeBaselineIfChanged(opts.baselinePath, seedDoc);

    const report = buildQualityReport(reported, seedDoc, toolCode);
    const exitCode = toolCode >= 3 ? 3 : 0;

    emitOutput(opts, { ...report, exitCode, ok: exitCode === 0 }, agg, targetKeys);

    return exitCode;
  }

  const report = buildQualityReport(reported, baseline, toolCode);
  const failsBaseline = baselineWouldFail(reported, baseline, selectedKeys);

  if (opts.updateBaseline) {
    if (failsBaseline) {
      emitOutput(opts, { ...report, exitCode: 1, ok: false }, agg, targetKeys);

      return 1;
    }

    if (baseline) {
      const updated = await buildUpdatedBaseline(baseline, reported, selectedKeys, isFullScan);

      await writeBaselineIfChanged(opts.baselinePath, updated);
    }
  }

  emitOutput(opts, report, agg, targetKeys);

  return reportExitCode(report);
}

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
