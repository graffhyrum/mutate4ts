import { allowedCount } from "../baseline/transform.ts";
import { comparePath } from "../paths/path-key.ts";
import type { BaselineDocument } from "./types.ts";
import {
  QUALITY_REPORT_SCHEMA,
  tallyReportFiles,
  type QualityReport,
  type QualityReportFile,
} from "./quality.ts";

export function buildQualityReport(
  violationsByFile: Map<string, number>,
  baseline: BaselineDocument | null,
  toolExitCode: number,
) {
  const files: QualityReportFile[] = [];
  const sortedKeys = [...violationsByFile.keys()].sort(comparePath);

  for (const path of sortedKeys) {
    const violations = violationsByFile.get(path) ?? 0;
    const base = allowedCount(baseline, path);
    const status = violations <= base ? "ok" : "fail";

    files.push({ path, violations, baseline: base, status });
  }

  const [failed, violations] = tallyReportFiles(files);
  const baselineFail = failed > 0;
  const exitCode = computeProcessExit(baseline, baselineFail, toolExitCode);

  return {
    schema: QUALITY_REPORT_SCHEMA,
    tool: "mutate4ts",
    exitCode,
    ok: exitCode === 0,
    files,
    totals: { files: files.length, violations, failed },
  } satisfies QualityReport;
}

function computeProcessExit(
  baseline: BaselineDocument | null,
  baselineFail: boolean,
  toolExitCode: number,
) {
  if (baselineFail) return Math.max(1, toolExitCode);

  if (baseline) {
    return toolExitCode >= 3 ? toolExitCode : 0;
  }

  return toolExitCode;
}

export function formatQualityReportJson(report: QualityReport) {
  return `${JSON.stringify(report)}\n`;
}

export function baselineWouldFail(
  violationsByFile: Map<string, number>,
  baseline: BaselineDocument | null,
  selectedKeys: Iterable<string>,
) {
  for (const key of selectedKeys) {
    const violations = violationsByFile.get(key) ?? 0;

    if (violations > allowedCount(baseline, key)) return true;
  }

  return false;
}
